/**
 * POST /oauth/signout - the Sign out button on the /oauth pages. Ends the
 * wallet sign-in and the site session. Same-origin form POST only.
 */
import { NextRequest } from "next/server";
import { attachClearSessionCookie, destroySession } from "@/app/lib/session";
import { signinLink } from "@/app/lib/oauth/config";
import { htmlPage, sameOriginPostError } from "@/app/lib/oauth/http";
import { endWalletSession } from "@/app/lib/oauth/wallet-session";

export const runtime = "nodejs";

export async function POST(req: NextRequest) {
  if (sameOriginPostError(req)) return htmlPage(403, "Blocked", "<h1>Blocked</h1><p>This request didn't come from Q402.</p>");
  await destroySession(req);
  const resp = htmlPage(200, "Signed out", `<h1>Signed out</h1><p>Apps you connected stay connected. You can disconnect them any time under Connected apps.</p>
<div class="row"><a class="btn" href="${signinLink("/oauth/connections")}">Sign in</a></div>`);
  attachClearSessionCookie(resp);
  await endWalletSession(req, resp);
  return resp;
}
