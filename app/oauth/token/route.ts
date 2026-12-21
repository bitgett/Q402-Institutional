/**
 * POST /oauth/token
 *
 * authorization_code: one-time code (GETDEL) + PKCE S256 verifier + the
 *   same client_id and redirect_uri that started the flow → creates the
 *   grant and returns an opaque access token (1 h) and refresh token.
 * refresh_token: rotation. Each refresh token works once; presenting a
 *   rotated one again revokes the whole grant (token theft signal).
 *
 * Responses never contain the user's Q402 API key.
 */
import { NextRequest } from "next/server";
import { getClientIP, rateLimit } from "@/app/lib/ratelimit";
import { MCP_RESOURCE, OAUTH_SCOPE } from "@/app/lib/oauth/config";
import {
  createGrant,
  getClient,
  getGrant,
  issueTokens,
  revokeGrant,
  takeCode,
  takeRefreshToken,
} from "@/app/lib/oauth/store";
import { liveApiKeyFor } from "@/app/lib/oauth/account";
import { isValidCodeVerifier } from "@/app/lib/oauth/validate";
import { pkceS256, safeEqual } from "@/app/lib/oauth/util";
import { oauthError, oauthJson, preflight } from "@/app/lib/oauth/http";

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

function tokenResponse(t: { accessToken: string; refreshToken: string; expiresIn: number }) {
  return oauthJson({
    access_token: t.accessToken,
    token_type: "Bearer",
    expires_in: t.expiresIn,
    refresh_token: t.refreshToken,
    scope: OAUTH_SCOPE,
  });
}

export async function POST(req: NextRequest) {
  if (!(await rateLimit(getClientIP(req), "oauth-token", 60, 600))) {
    return oauthError("slow_down", "Too many requests", 429);
  }
  const p = await readForm(req);
  if (!p) return oauthError("invalid_request", "Use application/x-www-form-urlencoded");

  const grantType = p.get("grant_type");
  const clientId = p.get("client_id");
  const resource = p.get("resource");
  if (resource !== null && resource !== MCP_RESOURCE) return oauthError("invalid_target", "unknown resource");

  if (grantType === "authorization_code") {
    const verifier = p.get("code_verifier");
    const redirectUri = p.get("redirect_uri");
    if (!clientId || !redirectUri || !isValidCodeVerifier(verifier)) {
      return oauthError("invalid_request", "code, client_id, redirect_uri and a valid code_verifier are required");
    }
    // Consumed here no matter what: a code is never usable twice.
    const code = await takeCode(p.get("code"));
    if (!code) return oauthError("invalid_grant", "Invalid or expired code");
    if (code.clientId !== clientId || code.redirectUri !== redirectUri) {
      return oauthError("invalid_grant", "Code was issued to a different client or redirect_uri");
    }
    if (!safeEqual(pkceS256(verifier), code.codeChallenge)) {
      return oauthError("invalid_grant", "PKCE verification failed");
    }
    const client = await getClient(clientId);
    if (!client) return oauthError("invalid_client", "Unknown client", 401);
    if (!(await liveApiKeyFor(code.owner))) return oauthError("invalid_grant", "Account has no active live API key");
    let grantId: string;
    try {
      grantId = (await createGrant(code.owner, client)).grantId;
    } catch {
      return oauthError("invalid_grant", "Too many connected apps on this account");
    }
    const tokens = await issueTokens({
      grantId,
      owner: code.owner,
      clientId,
      scope: code.scope,
      resource: code.resource,
    });
    return tokenResponse(tokens);
  }

  if (grantType === "refresh_token") {
    if (!clientId) return oauthError("invalid_request", "client_id is required");
    const rec = await takeRefreshToken(p.get("refresh_token"));
    if (rec === "reused") return oauthError("invalid_grant", "Refresh token was already used; the connection has been revoked");
    if (!rec) return oauthError("invalid_grant", "Invalid or expired refresh token");
    if (rec.clientId !== clientId) {
      await revokeGrant(rec.grantId);
      return oauthError("invalid_grant", "Refresh token was issued to a different client");
    }
    const grant = await getGrant(rec.grantId);
    if (!grant || grant.owner !== rec.owner) return oauthError("invalid_grant", "Connection was revoked");
    if (!(await liveApiKeyFor(rec.owner))) return oauthError("invalid_grant", "Account has no active live API key");
    return tokenResponse(await issueTokens(rec));
  }

  return oauthError("unsupported_grant_type", "grant_type must be authorization_code or refresh_token");
}

export function OPTIONS() {
  return preflight();
}
