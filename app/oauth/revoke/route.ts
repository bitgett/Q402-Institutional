/**
 * POST /oauth/revoke — RFC 7009. Revoking any token of a connection
 * (access or refresh) ends the whole connection (grant). Always 200 so the
 * endpoint can't be used to probe which tokens exist.
 */
import { NextRequest } from "next/server";
import { getClientIP, rateLimit } from "@/app/lib/ratelimit";
import { grantForAnyToken, revokeGrant } from "@/app/lib/oauth/store";
import { oauthError, oauthJson, preflight } from "@/app/lib/oauth/http";

export const runtime = "nodejs";

export async function POST(req: NextRequest) {
  if (!(await rateLimit(getClientIP(req), "oauth-revoke", 60, 600))) {
    return oauthError("slow_down", "Too many requests", 429);
  }
  const p = new URLSearchParams((await req.text()).slice(0, 4096));
  const rec = await grantForAnyToken(p.get("token"));
  const clientId = p.get("client_id");
  if (rec && (!clientId || clientId === rec.clientId)) await revokeGrant(rec.grantId);
  return oauthJson({});
}

export function OPTIONS() {
  return preflight();
}
