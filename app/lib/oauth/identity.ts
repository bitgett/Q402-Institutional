/**
 * Who is signed in on the /oauth pages: a wallet (wallet-session.ts) or the
 * site's Google / email session. A wallet session exists only when it was the
 * last sign-in, so it comes first.
 */
import type { NextRequest } from "next/server";
import { getSession, SESSION_COOKIE } from "@/app/lib/session";
import { isFreshLogin, isOwner, linkedWallet, resolveOwner, type OwnerResult } from "./account";
import { maskOwner, sha256Hex } from "./util";
import { getWalletSession } from "./wallet-session";

export interface Identity {
  owner: string;
  label: string;
  /** Binds a consent ticket to this exact sign-in. */
  sidHash: string;
  /** Signed in within the last hour. */
  fresh: boolean;
  /** Signed in by email only: the email, to point at its linked wallet account. */
  emailOnly: string | null;
}
export type IdentityError = Exclude<OwnerResult, { owner: string }>["error"];

export async function walletIdentity(req: NextRequest): Promise<Identity | null> {
  const w = await getWalletSession(req);
  return w && { owner: w.address, label: w.address, sidHash: w.sidHash, fresh: true, emailOnly: null };
}

export async function emailIdentity(req: NextRequest): Promise<Identity | { error: IdentityError }> {
  const sid = req.cookies.get(SESSION_COOKIE)?.value;
  const session = await getSession(req);
  if (!session || !sid) return { error: "no_session" };
  const r = await resolveOwner(session);
  if (!isOwner(r)) return { error: r.error };
  return { owner: r.owner, label: r.label, sidHash: sha256Hex(sid), fresh: isFreshLogin(session), emailOnly: session.address ? null : session.email };
}

export async function currentIdentity(req: NextRequest): Promise<Identity | { error: IdentityError }> {
  return (await walletIdentity(req)) ?? (await emailIdentity(req));
}

export const isIdentity = (r: Identity | { error: IdentityError } | null): r is Identity => !!r && "owner" in r;

/** The wallet account this email-only person also has, when it isn't the one in use. */
export async function otherWalletAccount(id: Identity): Promise<{ address: string; masked: string } | null> {
  const w = id.emailOnly ? await linkedWallet(id.emailOnly) : null;
  return w ? { address: w, masked: maskOwner(w) } : null;
}
