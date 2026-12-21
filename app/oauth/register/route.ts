/**
 * POST /oauth/register — RFC 7591 dynamic client registration (public
 * clients only, PKCE required at authorize time). Registration grants
 * nothing by itself: a client still needs a signed-in user to approve it.
 */
import { NextRequest } from "next/server";
import { getClientIP, rateLimit } from "@/app/lib/ratelimit";
import { rl } from "@/app/lib/oauth/config";
import { registerClient } from "@/app/lib/oauth/store";
import { ipBucket, parseClientMetadata } from "@/app/lib/oauth/validate";
import { oauthError, oauthJson, preflight, rateLimited } from "@/app/lib/oauth/http";

export const runtime = "nodejs";

export async function POST(req: NextRequest) {
  // Registration stores nothing (the client_id carries its metadata), so it
  // can't flood KV. Claude registers from shared server IPs: keep this high.
  if (!(await rateLimit(ipBucket(getClientIP(req)), rl("register"), 1200, 3600))) return rateLimited();
  const raw = await req.text();
  if (raw.length > 8192) return oauthError("invalid_client_metadata", "Body too large");
  let body: unknown;
  try {
    body = JSON.parse(raw);
  } catch {
    return oauthError("invalid_client_metadata", "Body must be JSON");
  }
  const meta = parseClientMetadata(body);
  if (typeof meta === "string") {
    return oauthError(meta.startsWith("redirect_uri") ? "invalid_redirect_uri" : "invalid_client_metadata", meta);
  }
  let client;
  try {
    client = await registerClient(meta.clientName, meta.redirectUris);
  } catch {
    return oauthError("invalid_client_metadata", "Client metadata is too large; use shorter redirect_uris");
  }
  return oauthJson(
    {
      client_id: client.clientId,
      client_id_issued_at: Math.floor(Date.parse(client.createdAt) / 1000),
      client_name: client.clientName,
      redirect_uris: client.redirectUris,
      token_endpoint_auth_method: "none",
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
    },
    201,
  );
}

export function OPTIONS() {
  return preflight();
}
