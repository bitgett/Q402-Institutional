/**
 * Which Q402 account a signed-in browser session connects, and that
 * account's live API key(s).
 *
 * Owner = the wallet bound to the session ONLY when the wallet↔email bridge
 * (written by the signed /api/auth/wallet-bind flow) agrees in both
 * directions; otherwise the email account namespace (email_to_addr). A
 * session whose wallet field isn't backed by the bridge is refused, so a
 * victim can't be steered into connecting someone else's wallet (audit 2, M2).
 * Synthetic preview sessions are never accepted.
 */

import { kv } from "@vercel/kv";
import { getApiKeyRecord, getSubscription } from "@/app/lib/db";
import type { SessionRecord } from "@/app/lib/session";
import { FRESH_LOGIN_SEC } from "./config";
import { sha256Hex } from "./util";

export interface OwnerInfo {
  owner: string;
  label: string;
}

export type OwnerResult = OwnerInfo | { error: "no_session" | "wallet_not_verified" | "not_provisioned" };

export async function resolveOwner(session: SessionRecord | null): Promise<OwnerResult> {
  if (!session || session.synthetic === true) return { error: "no_session" };
  const email = typeof session.email === "string" ? session.email.toLowerCase() : "";
  if (!email) return { error: "no_session" };
  const bound = typeof session.address === "string" ? session.address.toLowerCase() : null;
  if (bound) {
    if (!/^0x[0-9a-f]{40}$/.test(bound)) return { error: "wallet_not_verified" };
    const [linkedEmail, linkedWallet] = await Promise.all([
      kv.get<string>(`wallet_email_link:${bound}`),
      kv.get<string>(`email_to_wallet:${email}`),
    ]);
    if (typeof linkedEmail !== "string" || linkedEmail.toLowerCase() !== email) return { error: "wallet_not_verified" };
    if (typeof linkedWallet !== "string" || linkedWallet.toLowerCase() !== bound) return { error: "wallet_not_verified" };
    return { owner: bound, label: `${bound} (${email})` };
  }
  const pseudo = await kv.get<string>(`email_to_addr:${email}`);
  if (typeof pseudo !== "string" || !pseudo) return { error: "not_provisioned" };
  return { owner: pseudo, label: email };
}

/**
 * The wallet linked to this email when both directions of the 1:1 link agree,
 * else null. For hints and re-sign-in only: it says which wallet account
 * exists, not that this session may use it.
 */
export async function linkedWallet(email: string): Promise<string | null> {
  const e = email.toLowerCase();
  const wallet = await kv.get<string>(`email_to_wallet:${e}`);
  if (typeof wallet !== "string" || !/^0x[0-9a-fA-F]{40}$/.test(wallet)) return null;
  const back = await kv.get<string>(`wallet_email_link:${wallet.toLowerCase()}`);
  return typeof back === "string" && back.toLowerCase() === e ? wallet.toLowerCase() : null;
}

export function isOwner(r: OwnerResult): r is OwnerInfo {
  return (r as OwnerInfo).owner !== undefined;
}

/** Approving a connection requires a recent sign-in (stolen / shared-computer sessions can't). */
export function isFreshLogin(session: SessionRecord | null): boolean {
  if (!session || typeof session.createdAt !== "string") return false;
  const age = Date.now() - Date.parse(session.createdAt);
  return Number.isFinite(age) && age >= 0 && age <= FRESH_LOGIN_SEC * 1000;
}

export interface LiveKeys {
  /** Paid / legacy key (sub.apiKey) when live and active. */
  paid: string | null;
  /** Trial key (sub.trialApiKey) when live and active. */
  trial: string | null;
  /** Fingerprint of both; a rotation or deactivation changes it. */
  fp: string;
  /** sub.apiKey is a trial-plan key (older trial accounts store it there). */
  paidIsTrial: boolean;
}

async function checkKey(key: unknown, owner: string): Promise<{ key: string; plan: string } | null> {
  if (typeof key !== "string" || !key.startsWith("q402_live_")) return null;
  const rec = await getApiKeyRecord(key);
  if (!rec || rec.active !== true || rec.isSandbox === true) return null;
  if (typeof rec.address !== "string" || rec.address.toLowerCase() !== owner.toLowerCase()) return null;
  return { key, plan: typeof rec.plan === "string" ? rec.plan : "" };
}

/**
 * The account's CURRENT live key(s), re-read on every MCP request so a
 * rotated or deactivated key stops working immediately. Never returned to
 * the client. null = no usable key.
 */
export async function liveKeysFor(owner: string): Promise<LiveKeys | null> {
  const sub = await getSubscription(owner);
  if (!sub) return null;
  const paidRec = await checkKey(sub.apiKey, owner);
  const trialRec = sub.trialApiKey && sub.trialApiKey !== sub.apiKey ? await checkKey(sub.trialApiKey, owner) : null;
  const paid = paidRec?.key ?? null;
  const trial = trialRec?.key ?? null;
  if (!paid && !trial) return null;
  return {
    paid,
    trial,
    fp: sha256Hex(`q402-grant-key|${paid ?? ""}|${trial ?? ""}`),
    paidIsTrial: paidRec?.plan === "trial",
  };
}
