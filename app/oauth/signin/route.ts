/**
 * GET /oauth/signin?return=/oauth/... - "Sign in" and "Use another account".
 * Remembers which /oauth page to come back to, then opens the sign-in dialog.
 * Only same-site /oauth pages are remembered, so this is not an open redirect.
 */
import { NextRequest, NextResponse } from "next/server";
import { RETURN_COOKIE, RETURN_COOKIE_TTL_SEC, SIGNIN_PATH } from "@/app/lib/oauth/config";
import { safeOAuthReturnPath } from "@/app/lib/oauth/validate";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export function GET(req: NextRequest) {
  const resp = new NextResponse(null, { status: 303, headers: { Location: SIGNIN_PATH, "Cache-Control": "no-store" } });
  const back = safeOAuthReturnPath(req.nextUrl.searchParams.get("return"));
  if (back) {
    resp.cookies.set(RETURN_COOKIE, back, {
      httpOnly: true,
      secure: process.env.NODE_ENV === "production",
      sameSite: "lax",
      path: "/",
      maxAge: RETURN_COOKIE_TTL_SEC,
    });
  }
  return resp;
}
