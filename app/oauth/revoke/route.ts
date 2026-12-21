/**
 * POST /oauth/revoke — RFC 7009. Revoking any token of a connection
 * (access or refresh) ends the whole connection (grant). Always 200 so the
 * endpoint can't be used to probe which tokens exist.
 */
import { NextRequest } from "next/server";
import { getClientIP, rateLimit } from "@/app/lib/ratelimit";
import { grantForAnyToken, revokeGrant } from "@/app/lib/oauth/store";
import { oauthJson, preflight, rateLimited } from "@/app/lib/oauth/http";
import { ipBucket } from "@/app/lib/oauth/validate";
import { rl } from "@/app/lib/oauth/config";

export const runtime = "nodejs";

export async function POST(req: NextRequest) {
  if (!(await rateLimit(ipBucket(getClientIP(req)), rl("revoke"), 120, 600))) return rateLimited();
  const p = new URLSearchParams((await req.text()).slice(0, 4096));
  const rec = await grantForAnyToken(p.get("token"));
  const clientId = p.get("client_id");
  if (rec && (!clientId || clientId === rec.clientId)) await revokeGrant(rec.grantId);
  return oauthJson({});
}

export function OPTIONS() {
  return preflight();
}
