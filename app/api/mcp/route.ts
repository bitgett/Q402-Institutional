/**
 * /api/mcp — remote Q402 MCP endpoint (Streamable HTTP, stateless, JSON).
 *
 * Every request must carry an OAuth access token issued by this site
 * (/oauth/*). The token names a grant (one connected app on one account);
 * the account's CURRENT live API key is looked up here on every request and
 * is never sent to the client. The request then runs inside the MCP
 * package's per-user scope with a per-connection consent store, so tools
 * see only this user's key and fund-moving tools still need preview → confirm.
 */
import { NextRequest, NextResponse } from "next/server";
import { handleRemoteMcpRequest } from "@quackai/q402-mcp/remote";
import { getClientIP, rateLimit } from "@/app/lib/ratelimit";
import { MCP_RESOURCE, OAUTH_ISSUER } from "@/app/lib/oauth/config";
import { verifyAccessToken } from "@/app/lib/oauth/store";
import { liveApiKeyFor } from "@/app/lib/oauth/account";
import { consentBackendFor } from "@/app/lib/oauth/mcp-consent";
import { NO_STORE } from "@/app/lib/oauth/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

const MAX_BODY_BYTES = 1024 * 1024;
const RESOURCE_METADATA = `${OAUTH_ISSUER}/.well-known/oauth-protected-resource/api/mcp`;

const CORS: Record<string, string> = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, DELETE, OPTIONS",
  "Access-Control-Allow-Headers": "Authorization, Content-Type, Accept, Mcp-Session-Id, MCP-Protocol-Version, Last-Event-ID",
  "Access-Control-Expose-Headers": "WWW-Authenticate, Mcp-Session-Id",
  "Access-Control-Max-Age": "600",
};

function unauthorized(error?: "invalid_token"): NextResponse {
  const parts = [`Bearer resource_metadata="${RESOURCE_METADATA}"`];
  if (error) parts.push(`error="${error}"`);
  return NextResponse.json(
    { error: error ?? "unauthorized", error_description: "Connect this server through Q402 sign-in (OAuth)." },
    { status: 401, headers: { ...CORS, ...NO_STORE, "WWW-Authenticate": parts.join(", ") } },
  );
}

function withCors(res: Response): Response {
  const headers = new Headers(res.headers);
  for (const [k, v] of Object.entries(CORS)) headers.set(k, v);
  for (const [k, v] of Object.entries(NO_STORE)) headers.set(k, v);
  return new Response(res.body, { status: res.status, statusText: res.statusText, headers });
}

async function handle(req: NextRequest): Promise<Response> {
  if (!(await rateLimit(getClientIP(req), "mcp-ip", 300, 60))) {
    return NextResponse.json({ error: "Too many requests" }, { status: 429, headers: { ...CORS, "Retry-After": "60" } });
  }

  const auth = req.headers.get("authorization") ?? "";
  const m = /^Bearer ([A-Za-z0-9_-]{43})$/.exec(auth);
  if (!m) return unauthorized(auth ? "invalid_token" : undefined);
  const rec = await verifyAccessToken(m[1], MCP_RESOURCE);
  if (!rec) return unauthorized("invalid_token");

  if (!(await rateLimit(rec.grantId, "mcp-grant", 120, 60))) {
    return NextResponse.json({ error: "Too many requests" }, { status: 429, headers: { ...CORS, "Retry-After": "60" } });
  }

  const apiKey = await liveApiKeyFor(rec.owner);
  if (!apiKey) {
    return NextResponse.json(
      { error: "no_active_key", error_description: "This Q402 account has no active live API key." },
      { status: 403, headers: { ...CORS, ...NO_STORE } },
    );
  }

  const len = Number(req.headers.get("content-length") ?? "0");
  if (Number.isFinite(len) && len > MAX_BODY_BYTES) {
    return NextResponse.json({ error: "Request too large" }, { status: 413, headers: CORS });
  }

  const res = await handleRemoteMcpRequest(req, {
    values: {
      Q402_API_KEY: apiKey,
      Q402_ENABLE_REAL_PAYMENTS: "1",
    },
    backends: { consent: consentBackendFor(rec.grantId) },
    relayBaseUrl: `${OAUTH_ISSUER}/api`,
  });
  return withCors(res);
}

export const POST = handle;
export const GET = handle;
export const DELETE = handle;

export function OPTIONS() {
  return new NextResponse(null, { status: 204, headers: CORS });
}
