/**
 * What one account may use on the remote MCP server: its live key(s) and the
 * Agent Wallet that pays. Read again for every call and never sent to a client.
 */
import { getActiveAgenticWallet, getDefaultAgenticWallet, isWalletLocked } from "@/app/lib/agentic-wallet";
import { getWalletHookConfig } from "@/app/lib/hooks/config";
import { liveKeysFor, type LiveKeys } from "./account";

/** The tools paid from an Agent Wallet. Each one waits for Approve. */
export const MOVES_FUNDS = /^q402_(pay|batch_pay|request_pay|bridge_send|oft_send|yield_(deposit|withdraw|cancel)|stake|unstake)$/;

export interface StoredCall {
  name: string;
  args: Record<string, unknown>;
}

export function keyValues(keys: LiveKeys): Record<string, string> {
  const values: Record<string, string> = { Q402_ENABLE_REAL_PAYMENTS: "1" };
  // The paid key is the Multichain key; passing it as the legacy slot made the
  // library pick the trial key for BNB/Base batches and memory calls.
  if (keys.paid && !keys.paidIsTrial) values.Q402_MULTICHAIN_API_KEY = keys.paid;
  // Older trial accounts keep the trial key in the paid slot.
  const trialKey = keys.trial ?? (keys.paidIsTrial ? keys.paid : null);
  if (trialKey) values.Q402_TRIAL_API_KEY = trialKey;
  return values;
}

/** The default Agent Wallet, and the paying wallet's address when it can't sign any more. */
export async function payer(owner: string, call: StoredCall | null): Promise<{ wallet: string | null; locked: string | null }> {
  const main = await getDefaultAgenticWallet(owner);
  const wallet = main ? main.address.toLowerCase() : null;
  if (!call) return { wallet, locked: null };
  const id = call.args.walletId;
  const pays = typeof id === "string" && id ? await getActiveAgenticWallet(owner, id) : main;
  return { wallet, locked: pays && isWalletLocked(pays) ? pays.address : null };
}

/** The wallet's Spend Cap threshold when it would hold this payment, else null. */
async function holdsAt(wallet: string, intent: string): Promise<number | null> {
  const o = JSON.parse(intent) as { t?: unknown; token?: unknown; amount?: unknown; recipients?: Array<{ amount?: unknown }> };
  if (!/^(pay|batch|request_pay)$/.test(String(o.t)) || o.token === "Q") return null;
  const cap = (await getWalletHookConfig(wallet))?.spendCap;
  const limit = cap?.enabled ? cap.perCallApprovalUsd : null;
  if (typeof limit !== "number") return null;
  const amounts = Array.isArray(o.recipients) ? o.recipients.map(r => r.amount) : [o.amount];
  return amounts.some(a => Number(a) >= limit) ? limit : null;
}

/** Everything a stored call needs to run, or why it can't. */
export async function scopeFor(owner: string, keyFp: string, call: StoredCall, intent: string): Promise<
  { values: Record<string, string> } | { error: "key" } | { error: "locked"; wallet: string } | { error: "held"; limit: number }
> {
  const keys = await liveKeysFor(owner);
  if (!keys || keys.fp !== keyFp) return { error: "key" };
  const { wallet, locked } = await payer(owner, call);
  if (locked) return { error: "locked", wallet: locked };
  const id = call.args.walletId;
  const from = typeof id === "string" && id ? id.toLowerCase() : wallet;
  const limit = from ? await holdsAt(from, intent) : null;
  if (limit !== null) return { error: "held", limit };
  return { values: { ...keyValues(keys), ...(wallet ? { Q402_AGENT_WALLET_ADDRESS: wallet } : {}) } };
}
