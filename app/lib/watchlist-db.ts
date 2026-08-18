/**
 * watchlist-db.ts — KV data layer for the monitoring dashboard.
 *
 * KV schema:
 *   wl:owner:{owner}              → Set<address>      watchlist entries (sadd/srem/smembers)
 *   wl:_index                     → Set<owner>         owners who have watchlists (for cron fan-out)
 *   wl:result:{owner}:{addr}:{d}  → CheckResult        one result per address per day
 *   wl:result:idx:{owner}:{addr}  → string[] (list)    date strings, newest-first, capped 60
 *   wl:alert:{owner}              → AlertConfig         email + webhook settings
 *   wl:receipt:{receiptId}        → WatchlistReceipt    per-check receipt
 *   wl:receipt:idx:{owner}        → string[] (list)     receiptIds, newest-first, capped 200
 *   wl:daily:{owner}:{date}       → DailyUsage          aggregated count + totalUsdc per day
 *
 * Pricing: $0.15 per address per day (X402_MONITOR_PRICE_USDC from x402-agent-trust.ts:76).
 */

import { kv } from "@vercel/kv";
import { randomBytes } from "node:crypto";

// ─── price constant (mirrors X402_MONITOR_PRICE_USDC from x402-agent-trust.ts:76) ─
export const MONITOR_PRICE_USDC = 0.15;

const RESULT_CAP = 60;  // per-address history depth
const RECEIPT_CAP = 200; // per-owner receipt index depth
const RESULT_TTL_SEC = 90 * 24 * 60 * 60;  // 90 days
const RECEIPT_TTL_SEC = 365 * 24 * 60 * 60; // 1 year
const DAILY_TTL_SEC = 90 * 24 * 60 * 60;
// Short TTL for retryable transient errors (balance_unreadable).
// Expires before the next daily cron so the slot can be re-claimed.
export const BALANCE_UNREADABLE_TTL_SEC = 4 * 60 * 60; // 4h

// ─── key helpers ─────────────────────────────────────────────────────────────

const wlSetKey    = (owner: string) => `wl:owner:${owner.toLowerCase()}`;
const wlIndexKey  = () => `wl:_index`;
const resultKey   = (owner: string, addr: string, date: string) =>
  `wl:result:${owner.toLowerCase()}:${addr.toLowerCase()}:${date}`;
const resultIdxKey = (owner: string, addr: string) =>
  `wl:result:idx:${owner.toLowerCase()}:${addr.toLowerCase()}`;
const alertKey    = (owner: string) => `wl:alert:${owner.toLowerCase()}`;
const receiptKey  = (id: string) => `wl:receipt:${id}`;
const receiptIdxKey = (owner: string) => `wl:receipt:idx:${owner.toLowerCase()}`;
const dailyKey    = (owner: string, date: string) =>
  `wl:daily:${owner.toLowerCase()}:${date}`;
// Separate key for transient balance_unreadable state — does NOT conflict with
// the NX claim slot (resultKey) so the next daily cron can retry normally.
const balanceErrKey = (owner: string, addr: string, date: string) =>
  `wl:buerr:${owner.toLowerCase()}:${addr.toLowerCase()}:${date}`;

export function todayDate(): string {
  return new Date().toISOString().slice(0, 10); // YYYY-MM-DD
}

// ─── types ───────────────────────────────────────────────────────────────────

export interface CheckResult {
  owner: string;
  address: string;
  checkDate: string;
  erc8004Registered: boolean;
  reputationValue: string | null;
  txCountBucket: string;
  riskFlags: Array<{ flag: string; severity: string; evidence: string }>;
  hasRisk: boolean;
  receiptId: string;
  agentWalletAddress: string;
  /** pending_settlement: check ran, real USDC transfer deferred to [MONEY] PR.
   *  check_failed: gatherTrustData threw; $0 owed, no usage recorded.
   *  balance_unreadable: Base RPC returned null usdc or threw — slot not claimed, next cron retries.
   *  settled: reserved for when settle.ok+txHash is confirmed (future [MONEY] PR). */
  billingStatus: "pending_settlement" | "check_failed" | "insufficient_balance" | "no_wallet" | "balance_unreadable";
  amountUsdc: number;
  checkedAt: string;
}

export interface AlertConfig {
  email: string;
  webhookUrl: string;
  enabled: boolean;
  updatedAt: string;
}

export interface WatchlistReceipt {
  receiptId: string;
  owner: string;
  address: string;
  checkDate: string;
  agentWalletAddress: string;
  amountUsdc: number;
  billingStatus: "pending_settlement" | "check_failed" | "insufficient_balance" | "no_wallet" | "balance_unreadable";
  checkedAt: string;
}

export interface DailyUsage {
  date: string;
  count: number;
  totalUsdc: number;
}

// ─── watchlist CRUD ──────────────────────────────────────────────────────────

/** Validate EVM address (0x + 40 hex chars). */
export function isEvmAddress(s: string): boolean {
  return /^0x[0-9a-fA-F]{40}$/.test(s);
}

/** Return all watched addresses for `owner` (lowercase). */
export async function listWatchlist(owner: string): Promise<string[]> {
  const members = await kv.smembers(wlSetKey(owner));
  return (members ?? []) as string[];
}

/**
 * Add an address to the owner's watchlist.
 * Returns false if the address is invalid.
 */
export async function addToWatchlist(owner: string, address: string): Promise<boolean> {
  if (!isEvmAddress(address)) return false;
  const addr = address.toLowerCase();
  await kv.sadd(wlSetKey(owner), addr);
  await kv.sadd(wlIndexKey(), owner.toLowerCase());
  return true;
}

/**
 * Remove an address from the owner's watchlist.
 * Returns true if the address was present and removed.
 */
export async function removeFromWatchlist(owner: string, address: string): Promise<boolean> {
  if (!isEvmAddress(address)) return false;
  const removed = await kv.srem(wlSetKey(owner), address.toLowerCase());
  return removed > 0;
}

/** All owners with non-empty watchlists (for cron fan-out). */
export async function listWatchlistOwners(): Promise<string[]> {
  const members = await kv.smembers(wlIndexKey());
  return (members ?? []) as string[];
}

// ─── check results ────────────────────────────────────────────────────────────

/** Returns true if a check result already exists for (owner, address, date). */
export async function hasCheckResult(owner: string, address: string, date: string): Promise<boolean> {
  const existing = await kv.get(resultKey(owner, address, date));
  return existing !== null;
}

/**
 * Atomically claims the (owner, address, date) check slot using SET NX.
 * Returns true if this call is the first to claim the slot (caller should proceed).
 * Returns false if the slot already exists — another run got there first; caller should skip.
 *
 * After claiming, saveCheckResult overwrites the sentinel with the real result (no NX,
 * so the actual result always lands). Second cron fire sees the real result via NX → null → skip.
 */
export async function claimCheckSlot(owner: string, address: string, date: string): Promise<boolean> {
  const key = resultKey(owner, address, date);
  const res = await kv.set(key, "__claimed__", { nx: true, ex: RESULT_TTL_SEC });
  return res !== null;
}

/** Store a check result for (owner, address, date). */
export async function saveCheckResult(result: CheckResult): Promise<void> {
  const rKey = resultKey(result.owner, result.address, result.checkDate);
  await kv.set(rKey, result, { ex: RESULT_TTL_SEC });

  const idxKey = resultIdxKey(result.owner, result.address);
  await kv.lpush(idxKey, result.checkDate);
  // Trim to RESULT_CAP — ltrim(key, 0, cap-1)
  await kv.ltrim(idxKey, 0, RESULT_CAP - 1);
}

/**
 * Store a transient balance_unreadable result to a SEPARATE key that does NOT
 * overlap with the NX claim slot (resultKey). This ensures the next daily cron
 * can still claim the slot and retry the check when the RPC recovers.
 *
 * TTL is BALANCE_UNREADABLE_TTL_SEC (4h) — short enough to expire well before
 * the next daily run so the slot remains claimable.
 */
export async function saveBalanceUnreadable(result: CheckResult): Promise<void> {
  const errKey = balanceErrKey(result.owner, result.address, result.checkDate);
  await kv.set(errKey, result, { ex: BALANCE_UNREADABLE_TTL_SEC });
}

/** Get all check results for the owner (across all addresses). */
export async function listOwnerResults(owner: string): Promise<CheckResult[]> {
  const addresses = await listWatchlist(owner);
  const allResults: CheckResult[] = [];
  for (const addr of addresses) {
    const history = await getAddressHistory(owner, addr);
    allResults.push(...history);
  }
  allResults.sort(
    (a, b) => new Date(b.checkedAt).getTime() - new Date(a.checkedAt).getTime(),
  );
  return allResults;
}

/** Get check results for a single address (newest-first). */
export async function getAddressHistory(
  owner: string,
  address: string,
): Promise<CheckResult[]> {
  const idxKey = resultIdxKey(owner, address);
  const dates = await kv.lrange<string>(idxKey, 0, RESULT_CAP - 1);
  if (!dates || dates.length === 0) return [];

  const results = await Promise.all(
    dates.map((date) => kv.get<CheckResult>(resultKey(owner, address, date))),
  );
  return results.filter((r): r is CheckResult => r !== null);
}

// ─── alert config ─────────────────────────────────────────────────────────────

export async function getAlertConfig(owner: string): Promise<AlertConfig | null> {
  return await kv.get<AlertConfig>(alertKey(owner));
}

export async function saveAlertConfig(
  owner: string,
  config: Omit<AlertConfig, "updatedAt">,
): Promise<AlertConfig> {
  const record: AlertConfig = { ...config, updatedAt: new Date().toISOString() };
  await kv.set(alertKey(owner), record);
  return record;
}

// ─── receipts ─────────────────────────────────────────────────────────────────

export function newReceiptId(): string {
  return `wlr_${randomBytes(10).toString("hex")}`;
}

export async function saveReceipt(receipt: WatchlistReceipt): Promise<void> {
  await kv.set(receiptKey(receipt.receiptId), receipt, { ex: RECEIPT_TTL_SEC });
  const idxKey = receiptIdxKey(receipt.owner);
  await kv.lpush(idxKey, receipt.receiptId);
  await kv.ltrim(idxKey, 0, RECEIPT_CAP - 1);
}

export async function getReceipt(id: string): Promise<WatchlistReceipt | null> {
  return await kv.get<WatchlistReceipt>(receiptKey(id));
}

export async function listReceipts(owner: string, limit = 50): Promise<WatchlistReceipt[]> {
  const idxKey = receiptIdxKey(owner);
  const ids = await kv.lrange<string>(idxKey, 0, limit - 1);
  if (!ids || ids.length === 0) return [];
  const receipts = await Promise.all(ids.map((id) => kv.get<WatchlistReceipt>(receiptKey(id))));
  return receipts.filter((r): r is WatchlistReceipt => r !== null);
}

// ─── daily usage ──────────────────────────────────────────────────────────────

export async function recordDailyUsage(
  owner: string,
  date: string,
  amountUsdc: number,
): Promise<void> {
  const dKey = dailyKey(owner, date);
  const existing = await kv.get<DailyUsage>(dKey);
  const updated: DailyUsage = {
    date,
    count: (existing?.count ?? 0) + 1,
    totalUsdc: (existing?.totalUsdc ?? 0) + amountUsdc,
  };
  await kv.set(dKey, updated, { ex: DAILY_TTL_SEC });
}

/** Returns daily usage records for the past `days` days. */
export async function getUsageSummary(owner: string, days = 30): Promise<DailyUsage[]> {
  const result: DailyUsage[] = [];
  const now = new Date();
  for (let i = 0; i < days; i++) {
    const d = new Date(now);
    d.setDate(d.getDate() - i);
    const dateStr = d.toISOString().slice(0, 10);
    const usage = await kv.get<DailyUsage>(dailyKey(owner, dateStr));
    if (usage) result.push(usage);
  }
  return result.sort((a, b) => b.date.localeCompare(a.date));
}
