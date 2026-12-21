/**
 * Keep a proven wallet across "Confirm it's you".
 *
 * A wallet joins a session only through /api/auth/wallet-bind (a fresh wallet
 * signature). Google and email sign-in then create a NEW session without it,
 * so a wallet account that signed in again would silently turn into its email
 * account: the wrong account gets connected, and a pending approval looks
 * gone. /oauth/reauth therefore leaves a one-time note, tied to this browser
 * by an httpOnly cookie, that this session had proven wallet X for email Y.
 * The next sign-in gets X back only if it is the same email and the
 * wallet-email link still agrees in both directions. An email sign-in on its
 * own never gains a wallet.
 */
import { kv } from "@vercel/kv";
import type { NextRequest, NextResponse } from "next/server";
import type { SessionRecord } from "@/app/lib/session";
import { linkedWallet } from "./account";
import { KV_NS, REBIND_COOKIE, RETURN_COOKIE_TTL_SEC } from "./config";
import { randomToken, sha256Hex } from "./util";

const key = (token: string) => `${KV_NS}:rebind:${sha256Hex(token)}`;

/** Call before the old session is destroyed. */
export async function rememberProvenWallet(session: SessionRecord | null, resp: NextResponse): Promise<void> {
  if (!session || session.synthetic === true || !session.address || !session.email) return;
  const email = session.email.toLowerCase();
  const address = session.address.toLowerCase();
  if ((await linkedWallet(email)) !== address) return;
  const token = randomToken(32);
  await kv.set(key(token), { email, address }, { ex: RETURN_COOKIE_TTL_SEC });
  resp.cookies.set(REBIND_COOKIE, token, {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax",
    path: "/",
    maxAge: RETURN_COOKIE_TTL_SEC,
  });
}

/** The wallet to put into the new session for this email, or undefined. Single use; never throws. */
export async function takeProvenWallet(req: NextRequest, email: string): Promise<string | undefined> {
  const token = req.cookies.get(REBIND_COOKIE)?.value;
  if (!token || !/^[A-Za-z0-9_-]{43}$/.test(token)) return undefined;
  try {
    const note = await kv.getdel<{ email?: unknown; address?: unknown }>(key(token));
    if (!note || typeof note.address !== "string" || note.email !== email.toLowerCase()) return undefined;
    return (await linkedWallet(email)) === note.address ? note.address : undefined;
  } catch {
    return undefined;
  }
}
