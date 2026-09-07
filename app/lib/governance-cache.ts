/**
 * governance-cache.ts — KV cache layer for x402 governance routing.
 *
 * Stores opaque analysis results keyed by DAO + proposalId. Values are
 * treated as black boxes (generic JSON); the field schema is owned by the
 * caller (x402 governance router / engine), not this module.
 *
 * Key structure: `x402:governance:{dao}:{proposalId}`
 * Watch set:     `x402:governance:watch:{dao}` — Redis set of proposalIds
 *                that the cron should monitor for state transitions.
 *
 * State source: Snapshot GraphQL (aligned with SCA-547 / dao-ingestion).
 * Moonwell uses moonwell-governance.eth space; proposal IDs are Snapshot
 * hash strings. States are "active" | "pending" | "closed".
 *
 * DAO dimension is preserved in keys so adding a new DAO is a config
 * change only — core logic is unchanged.
 *
 * v1: only `moonwell` is enabled. Other DAO names return a structured
 * error so callers can distinguish "miss" from "unsupported DAO" without
 * receiving a half-empty object.
 */

import { kv } from "@vercel/kv";

// ── DAO configuration ─────────────────────────────────────────────────────────

export const DAO_CONFIG = {
  moonwell: {
    name: "Moonwell",
    enabled: true,
    snapshotSpace: "moonwell-governance.eth",
  },
} as const;

export type SupportedDao = keyof typeof DAO_CONFIG;

export function isSupportedDao(dao: string): dao is SupportedDao {
  return (
    Object.prototype.hasOwnProperty.call(DAO_CONFIG, dao) &&
    DAO_CONFIG[dao as SupportedDao].enabled
  );
}

// ── Proposal state (aligned with SCA-547 / Snapshot GraphQL) ─────────────────

export type ProposalState = "active" | "pending" | "closed";

/**
 * Returns true when the state is terminal (no further transitions possible).
 * "closed" covers Snapshot's defeated/succeeded/executed/canceled — everything
 * that maps to a final outcome. "active" and "pending" are non-terminal.
 */
export function isTerminalState(state: ProposalState): boolean {
  return state === "closed";
}

/** TTL for terminal-state cache entries: 24 h. */
const TERMINAL_TTL_SECONDS = 86_400;

// ── Key builders ──────────────────────────────────────────────────────────────

export function governanceCacheKey(
  dao: string,
  proposalId: string,
): string {
  return `x402:governance:${dao}:${proposalId}`;
}

export function governanceWatchSetKey(dao: string): string {
  return `x402:governance:watch:${dao}`;
}

// ── Result types ──────────────────────────────────────────────────────────────

export type GetResult<T> =
  | { ok: true; value: T | null }
  | { ok: false; error: "unknown_dao"; dao: string };

export type SetResult =
  | { ok: true; cached: boolean }
  | { ok: false; error: "unknown_dao"; dao: string };

// ── Cache operations ──────────────────────────────────────────────────────────

/**
 * Retrieve a cached analysis result.
 *
 * Returns `{ ok: true, value: null }` on a cache miss (including for
 * active/pending proposals that were never written).
 * Returns `{ ok: false, error: "unknown_dao" }` for unsupported/disabled DAOs.
 */
export async function governanceCacheGet<T = unknown>(
  dao: string,
  proposalId: string,
): Promise<GetResult<T>> {
  if (!isSupportedDao(dao)) {
    return { ok: false, error: "unknown_dao", dao };
  }
  const key = governanceCacheKey(dao, proposalId);
  const value = await kv.get<T>(key);
  return { ok: true, value: value ?? null };
}

/**
 * Write an analysis result to the cache.
 *
 * - "closed" state  → `kv.set(key, value, { ex: 86400 })`, returns `cached: true`.
 * - "active"/"pending" → no write (caller re-fetches on next request), returns `cached: false`.
 * - Unknown DAO     → returns `{ ok: false, error: "unknown_dao" }`.
 *
 * On terminal write the proposalId is also removed from the watch set if it
 * was registered there, since the cron no longer needs to poll it.
 */
export async function governanceCacheSet<T = unknown>(
  dao: string,
  proposalId: string,
  value: T,
  state: ProposalState,
): Promise<SetResult> {
  if (!isSupportedDao(dao)) {
    return { ok: false, error: "unknown_dao", dao };
  }
  if (isTerminalState(state)) {
    const key = governanceCacheKey(dao, proposalId);
    await kv.set(key, value, { ex: TERMINAL_TTL_SECONDS });
    // Best-effort: remove from watch set now that state is final.
    await kv.srem(governanceWatchSetKey(dao), proposalId).catch(() => undefined);
    return { ok: true, cached: true };
  }
  // active / pending → pass-through, no cache write.
  return { ok: true, cached: false };
}

/**
 * Delete a cache entry by key. Used by the governance-state-watch cron when
 * a proposal transitions to "closed" and any stale cached data should be
 * evicted before the next fetch writes the terminal-TTL entry.
 */
export async function governanceCacheInvalidate(
  dao: string,
  proposalId: string,
): Promise<void> {
  const key = governanceCacheKey(dao, proposalId);
  await kv.del(key);
}

// ── Watch set (used by governance-state-watch cron) ───────────────────────────

/**
 * Register a proposalId for cron monitoring.
 *
 * Call this after a caller requests analysis for an active proposal that
 * cannot be cached yet; the cron will watch for the state transition and
 * invalidate stale data when the proposal reaches "closed".
 */
export async function governanceWatchAdd(
  dao: string,
  proposalId: string,
): Promise<void> {
  await kv.sadd(governanceWatchSetKey(dao), proposalId);
}

/**
 * Retrieve all proposalIds currently registered for cron monitoring.
 * The cron calls this to build its polling list each tick.
 */
export async function governanceWatchGet(dao: string): Promise<string[]> {
  const members = await kv.smembers(governanceWatchSetKey(dao));
  return (members as string[]).map(String);
}

/**
 * Remove a proposalId from the cron watch set.
 * Called by the cron after the proposal reaches "closed".
 */
export async function governanceWatchRemove(
  dao: string,
  proposalId: string,
): Promise<void> {
  await kv.srem(governanceWatchSetKey(dao), proposalId);
}

// ── Open cache functions (x402 governance route, any DAO) ────────────────────
//
// The functions above restrict reads/writes to the DAO_CONFIG allowlist.
// The x402 route is open to any Snapshot space, so it uses these variants
// that bypass the allowlist check while keeping the same key structure.

/**
 * Retrieve a cached analysis result for any DAO (no allowlist check).
 * Returns null on cache miss.
 */
export async function governanceCacheGetOpen<T = unknown>(
  dao: string,
  proposalId: string,
): Promise<T | null> {
  const key = governanceCacheKey(dao, proposalId);
  const value = await kv.get<T>(key);
  return value ?? null;
}

/**
 * Write an analysis result for any DAO (no allowlist check).
 *
 * - "closed" state  → persists with a 24 h TTL; returns true (cached).
 * - "active"/"pending" → no write; returns false.
 */
export async function governanceCacheSetOpen<T = unknown>(
  dao: string,
  proposalId: string,
  value: T,
  state: ProposalState,
): Promise<boolean> {
  if (isTerminalState(state)) {
    const key = governanceCacheKey(dao, proposalId);
    await kv.set(key, value, { ex: TERMINAL_TTL_SECONDS });
    return true;
  }
  return false;
}
