/**
 * /oauth/wallet - sign in with a wallet to connect an app.
 * GET  ?address=0x..            -> { nonce, message } to sign
 * POST { nonce, signature }     -> wallet session cookie + { returnTo }
 * DELETE                        -> end it (the wallet was disconnected)
 * Called by the sign-in dialog and the wallet context. Same-origin only.
 */
import { NextRequest, NextResponse } from "next/server";
import { getClientIP, rateLimit } from "@/app/lib/ratelimit";
import { RETURN_COOKIE, rl } from "@/app/lib/oauth/config";
import { sameOriginPostError } from "@/app/lib/oauth/http";
import { ipBucket, safeOAuthReturnPath } from "@/app/lib/oauth/validate";
import { attachWalletCookie, completeWalletSignin, endWalletSession, issueWalletSignin } from "@/app/lib/oauth/wallet-session";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const json = (body: unknown, status = 200) => NextResponse.json(body, { status, headers: { "Cache-Control": "no-store" } });

export async function GET(req: NextRequest) {
  if (!(await rateLimit(ipBucket(getClientIP(req)), rl("wallet-start"), 30, 600))) return json({ error: "Too many requests" }, 429);
  const r = await issueWalletSignin(req.nextUrl.searchParams.get("address"));
  return r ? json(r) : json({ error: "Valid address required" }, 400);
}

export async function POST(req: NextRequest) {
  if (!(await rateLimit(ipBucket(getClientIP(req)), rl("wallet-finish"), 30, 600))) return json({ error: "Too many requests" }, 429);
  if (sameOriginPostError(req)) return json({ error: "Blocked" }, 403);
  if (!(req.headers.get("content-type") ?? "").startsWith("application/json")) return json({ error: "JSON required" }, 415);
  let body: { nonce?: unknown; signature?: unknown };
  try {
    body = JSON.parse((await req.text()).slice(0, 2048));
  } catch {
    return json({ error: "Invalid JSON" }, 400);
  }
  const token = await completeWalletSignin(body?.nonce, body?.signature);
  if (!token) return json({ error: "The signature didn't match, or it took too long. Please try again." }, 401);
  const resp = json({ ok: true, returnTo: safeOAuthReturnPath(req.cookies.get(RETURN_COOKIE)?.value) ?? "/oauth/connections" });
  await endWalletSession(req, resp);
  attachWalletCookie(resp, token);
  if (req.cookies.get(RETURN_COOKIE)) resp.cookies.delete(RETURN_COOKIE);
  return resp;
}

export async function DELETE(req: NextRequest) {
  if (sameOriginPostError(req)) return json({ error: "Blocked" }, 403);
  const resp = json({ ok: true });
  await endWalletSession(req, resp);
  return resp;
}
