/**
 * Which Q402 account a signed-in browser session connects, and that
 * account's live API key.
 *
 * Owner = the wallet bound to the session (bound only through a signed
 * challenge in /api/auth/wallet-bind), else the email account namespace
 * (email_to_addr). Synthetic preview sessions are never accepted.
 */

import { kv } from "@vercel/kv";
import { getApiKeyRecord, getSubscription } from "@/app/lib/db";
import type { SessionRecord } from "@/app/lib/session";
import { maskOwner } from "./util";

export interface OwnerInfo {
  owner: string;
  label: string;
}

export async function resolveOwner(session: SessionRecord | null): Promise<OwnerInfo | null> {
  if (!session || session.synthetic === true) return null;
  const bound = typeof session.address === "string" ? session.address.toLowerCase() : null;
  if (bound && /^0x[0-9a-f]{40}$/.test(bound)) {
    return { owner: bound, label: `${maskOwner(bound)} (${session.email})` };
  }
  if (typeof session.email !== "string" || !session.email) return null;
  const pseudo = await kv.get<string>(`email_to_addr:${session.email.toLowerCase()}`);
  if (typeof pseudo !== "string" || !pseudo) return null;
  return { owner: pseudo, label: session.email };
}

/**
 * The account's CURRENT live API key, re-read on every MCP request so a
 * rotated or deactivated key stops working immediately. Never returned to
 * the client.
 */
export async function liveApiKeyFor(owner: string): Promise<string | null> {
  const sub = await getSubscription(owner);
  const key = sub?.apiKey;
  if (typeof key !== "string" || !key.startsWith("q402_live_")) return null;
  const rec = await getApiKeyRecord(key);
  if (!rec || rec.active !== true || rec.isSandbox === true) return null;
  if (typeof rec.address !== "string" || rec.address.toLowerCase() !== owner.toLowerCase()) return null;
  return key;
}
