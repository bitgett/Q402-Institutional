/**
 * Wallet sign-in for connecting apps.
 *
 * A Q402 wallet account isn't tied to an email, so its owner couldn't connect
 * Claude: Google and email sign-in only reach email accounts. Here the wallet
 * signs a one-time EIP-4361 message that says exactly what it is for. Nothing
 * else on Q402 accepts that message, and no message signed elsewhere on Q402
 * is accepted here.
 *
 * The result is a separate, short session that only the /oauth pages read. It
 * is not a site login, links no email, and ends after an hour, so it always
 * counts as a fresh sign-in.
 */
import { ethers } from "ethers";
import { kv } from "@vercel/kv";
import type { NextRequest, NextResponse } from "next/server";
import { buildSiweMessage } from "@/app/lib/auth";
import { FRESH_LOGIN_SEC, KV_NS, WALLET_COOKIE } from "./config";
import { randomToken, sha256Hex } from "./util";

export const WALLET_SIGNIN_STATEMENT =
  "Sign in to Q402 for one hour to connect an app, such as Claude, to this wallet's account and to approve its payments. A connected app stays connected for up to 90 days. Signing this does not move funds.";
const NONCE_TTL_SEC = 5 * 60;
const TOKEN_RE = /^[A-Za-z0-9_-]{43}$/;

const nonceKey = (n: string) => `${KV_NS}:wallet_nonce:${sha256Hex(n)}`;
const sessionKey = (t: string) => `${KV_NS}:wallet_session:${sha256Hex(t)}`;

interface PendingSignin { address: string; message: string; expiresAtMs: number }
interface WalletSession { address: string; createdAtMs: number }

/** The message to sign, or null for a bad address. */
export async function issueWalletSignin(address: unknown): Promise<{ nonce: string; message: string } | null> {
  if (typeof address !== "string" || !/^0x[0-9a-fA-F]{40}$/.test(address)) return null;
  const addr = address.toLowerCase();
  // EIP-4361 nonces are alphanumeric only.
  const nonce = ethers.hexlify(ethers.randomBytes(16)).slice(2);
  const now = Date.now();
  const message = buildSiweMessage({
    address: addr,
    statement: WALLET_SIGNIN_STATEMENT,
    nonce,
    issuedAt: new Date(now).toISOString(),
    expirationTime: new Date(now + NONCE_TTL_SEC * 1000).toISOString(),
  });
  await kv.set(nonceKey(nonce), { address: addr, message, expiresAtMs: now + NONCE_TTL_SEC * 1000 } satisfies PendingSignin, { ex: NONCE_TTL_SEC });
  return { nonce, message };
}

/** Verify the signature (the nonce is used up either way) and open the session. null = refused. */
export async function completeWalletSignin(nonce: unknown, signature: unknown): Promise<string | null> {
  if (typeof nonce !== "string" || !/^[0-9a-f]{32}$/.test(nonce)) return null;
  if (typeof signature !== "string" || !/^0x[0-9a-fA-F]{130}$/.test(signature)) return null;
  const pending = await kv.getdel<PendingSignin>(nonceKey(nonce));
  if (!pending || typeof pending.address !== "string" || typeof pending.message !== "string" || !(pending.expiresAtMs > Date.now())) return null;
  let signer: string;
  try {
    signer = ethers.verifyMessage(pending.message, signature).toLowerCase();
  } catch {
    return null;
  }
  if (signer !== pending.address) return null;
  const token = randomToken(32);
  await kv.set(sessionKey(token), { address: signer, createdAtMs: Date.now() } satisfies WalletSession, { ex: FRESH_LOGIN_SEC });
  return token;
}

const walletToken = (req: NextRequest): string | null => {
  const t = req.cookies.get(WALLET_COOKIE)?.value;
  return t && TOKEN_RE.test(t) ? t : null;
};

/** The wallet signed in on this browser, with a hash that binds consent tickets to it. */
export async function getWalletSession(req: NextRequest): Promise<{ address: string; sidHash: string } | null> {
  const token = walletToken(req);
  if (!token) return null;
  const s = await kv.get<WalletSession>(sessionKey(token));
  if (!s || typeof s.address !== "string" || !/^0x[0-9a-f]{40}$/.test(s.address)) return null;
  const age = Date.now() - s.createdAtMs;
  if (!(age >= -5_000 && age <= FRESH_LOGIN_SEC * 1000)) return null;
  return { address: s.address, sidHash: sha256Hex(`wallet|${token}`) };
}

function setCookie(resp: NextResponse, value: string, maxAge: number): void {
  resp.cookies.set(WALLET_COOKIE, value, {
    httpOnly: true,
    // A __Host- cookie must be Secure even when it is being cleared.
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax",
    path: "/",
    maxAge,
  });
}
export const attachWalletCookie = (resp: NextResponse, token: string): void => setCookie(resp, token, FRESH_LOGIN_SEC);

/** Another sign-in or a sign-out ends the wallet session: the last sign-in wins. */
export async function endWalletSession(req: NextRequest, resp: NextResponse): Promise<void> {
  if (!req.cookies.get(WALLET_COOKIE)) return;
  setCookie(resp, "", 0);
  const token = walletToken(req);
  if (token) await kv.del(sessionKey(token)).catch(() => {});
}
