/**
 * POST /oauth/reauth — "Confirm it's you" before approving a connection.
 * Ends the current (stale) session and remembers the consent URL, so the
 * user signs in again and lands straight back on the consent screen.
 * Same-origin form POST only.
 */
import { NextRequest } from "next/server";
import { attachClearSessionCookie, destroySession, getSession } from "@/app/lib/session";
import { RETURN_COOKIE, RETURN_COOKIE_TTL_SEC, SIGNIN_PATH } from "@/app/lib/oauth/config";
import { rememberProvenWallet } from "@/app/lib/oauth/rebind";
import { safeOAuthReturnPath } from "@/app/lib/oauth/validate";
import { htmlPage, sameOriginPostError } from "@/app/lib/oauth/http";

export const runtime = "nodejs";

export async function POST(req: NextRequest) {
  if (sameOriginPostError(req)) {
    return htmlPage(403, "Blocked", "<h1>Blocked</h1><p>This request didn't come from Q402.</p>");
  }
  const form = new URLSearchParams((await req.text()).slice(0, 4096));
  const returnPath = safeOAuthReturnPath(form.get("return"));
  const session = await getSession(req);
  const resp = htmlPage(
    200,
    "Sign in to Q402",
    `<h1>Sign in to Q402</h1><p>Sign in again with the same Google account or email, and you'll come straight back.</p>
<div class="row"><a class="btn" href="${SIGNIN_PATH}">Sign in</a></div>`,
  );
  await rememberProvenWallet(session, resp);
  await destroySession(req);
  attachClearSessionCookie(resp);
  if (returnPath) {
    resp.cookies.set(RETURN_COOKIE, returnPath, {
      httpOnly: true,
      secure: process.env.NODE_ENV === "production",
      sameSite: "lax",
      path: "/",
      maxAge: RETURN_COOKIE_TTL_SEC,
    });
  }
  return resp;
}
