/**
 * POST /oauth/token
 *
 * authorization_code: one-time code (GETDEL) + PKCE S256 verifier + the
 *   same client_id and redirect_uri that started the flow → creates the
 *   grant (replacing this client's earlier one) and returns an opaque access
 *   token (≤1 h) and refresh token. A code presented again revokes the grant
 *   it produced.
 * refresh_token: rotation. A rotated token presented again within a few
 *   seconds is a retry (refused, connection kept); later, it revokes the
 *   connection. A changed account key also ends the connection.
 *
 * Responses never contain the user's Q402 API key.
 */
import { NextRequest } from "next/server";
import { getClientIP, rateLimit } from "@/app/lib/ratelimit";
import { MCP_RESOURCE, OAUTH_SCOPE, rl } from "@/app/lib/oauth/config";
import {
  createGrant,
  getClient,
  getLiveGrant,
  issueTokens,
  markCodeUsed,
  revokeGrant,
  revokeIfCodeReplayed,
  takeCode,
  takeRefreshToken,
  rememberRotation,
  type IssuedTokens,
} from "@/app/lib/oauth/store";
import { liveKeysFor } from "@/app/lib/oauth/account";
import { clientDisplay, ipBucket, isValidCodeVerifier } from "@/app/lib/oauth/validate";
import { pkceS256, safeEqual, sha256Hex } from "@/app/lib/oauth/util";
import { oauthError, oauthJson, preflight, rateLimited } from "@/app/lib/oauth/http";

export const runtime = "nodejs";

async function readForm(req: NextRequest): Promise<URLSearchParams | null> {
  const ctype = req.headers.get("content-type") ?? "";
  const raw = (await req.text()).slice(0, 8192);
  if (ctype.startsWith("application/x-www-form-urlencoded")) return new URLSearchParams(raw);
  if (ctype.startsWith("application/json")) {
    try {
      const j = JSON.parse(raw) as Record<string, unknown>;
      const p = new URLSearchParams();
      for (const [k, v] of Object.entries(j)) if (typeof v === "string") p.set(k, v);
      return p;
    } catch {
      return null;
    }
  }
  return null;
}

function tokenResponse(t: IssuedTokens) {
  return oauthJson({
    access_token: t.accessToken,
    token_type: "Bearer",
    expires_in: t.expiresIn,
    refresh_token: t.refreshToken,
    scope: OAUTH_SCOPE,
  });
}

export async function POST(req: NextRequest) {
  if (!(await rateLimit(ipBucket(getClientIP(req)), rl("token-ip"), 6000, 600))) return rateLimited();
  const p = await readForm(req);
  if (!p) return oauthError("invalid_request", "Use application/x-www-form-urlencoded");

  const grantType = p.get("grant_type");
  const clientId = p.get("client_id");
  if (clientId && !(await rateLimit(`${sha256Hex(clientId).slice(0, 32)}|${ipBucket(getClientIP(req))}`, rl("token-client"), 60, 600))) {
    return rateLimited();
  }
  const resource = p.get("resource");
  if (resource !== null && resource !== MCP_RESOURCE) return oauthError("invalid_target", "unknown resource");

  if (grantType === "authorization_code") {
    const verifier = p.get("code_verifier");
    const redirectUri = p.get("redirect_uri");
    const rawCode = p.get("code");
    if (!clientId || !redirectUri || !isValidCodeVerifier(verifier)) {
      return oauthError("invalid_request", "code, client_id, redirect_uri and a valid code_verifier are required");
    }
    // Consumed here no matter what: a code is never usable twice.
    const code = await takeCode(rawCode);
    if (!code) {
      await revokeIfCodeReplayed(rawCode);
      return oauthError("invalid_grant", "Invalid or expired code");
    }
    if (code.clientId !== clientId || code.redirectUri !== redirectUri) {
      return oauthError("invalid_grant", "Code was issued to a different client or redirect_uri");
    }
    if (!safeEqual(pkceS256(verifier), code.codeChallenge)) {
      return oauthError("invalid_grant", "PKCE verification failed");
    }
    const client = await getClient(clientId);
    if (!client) return oauthError("invalid_client", "Unknown client", 401);
    const keys = await liveKeysFor(code.owner);
    if (!keys) return oauthError("invalid_grant", "Account has no active live API key");
    let grant;
    try {
      grant = await createGrant(code.owner, client, clientDisplay(code.redirectUri, client.clientName).title, keys.fp);
    } catch {
      return oauthError("server_error", "Could not save the connection, try again", 500);
    }
    if (!grant) return oauthError("invalid_grant", "Another connection of this app was just completed; use that one");
    await markCodeUsed(rawCode as string, grant.grantId);
    const tokens = await issueTokens(
      { grantId: grant.grantId, owner: code.owner, clientId, scope: code.scope, resource: code.resource },
      grant,
    );
    if (!tokens) return oauthError("server_error", "Could not issue tokens", 500);
    return tokenResponse(tokens);
  }

  if (grantType === "refresh_token") {
    if (!clientId) return oauthError("invalid_request", "client_id is required");
    const presented = p.get("refresh_token");
    // 3d (accepted risk): within the 30s grace a replay of the old token gets
    // the same live pair; any later replay, or one from another client, revokes.
    const rec = await takeRefreshToken(presented, clientId);
    if (rec && typeof rec === "object" && "retry" in rec) return tokenResponse(rec.retry);
    if (rec === "retry") return oauthError("invalid_grant", "Refresh token was just used; use the newest one");
    if (rec === "reused") return oauthError("invalid_grant", "Refresh token was already used; the connection has been revoked");
    if (!rec) return oauthError("invalid_grant", "Invalid or expired refresh token");
    if (rec.clientId !== clientId) {
      await revokeGrant(rec.grantId);
      return oauthError("invalid_grant", "Refresh token was issued to a different client");
    }
    const grant = await getLiveGrant(rec.grantId);
    if (!grant || grant.owner !== rec.owner || grant.clientId !== rec.clientId) {
      return oauthError("invalid_grant", "Connection was revoked or has ended");
    }
    const keys = await liveKeysFor(rec.owner);
    if (!keys || keys.fp !== grant.keyFp) {
      // Key rotated or deactivated since approval: end this connection.
      await revokeGrant(grant.grantId);
      return oauthError("invalid_grant", "The account's API key changed; reconnect the app");
    }
    const tokens = await issueTokens(rec, grant);
    if (!tokens) return oauthError("invalid_grant", "Connection has ended; reconnect the app");
    await rememberRotation(presented as string, tokens);
    return tokenResponse(tokens);
  }

  return oauthError("unsupported_grant_type", "grant_type must be authorization_code or refresh_token");
}

export function OPTIONS() {
  return preflight();
}
