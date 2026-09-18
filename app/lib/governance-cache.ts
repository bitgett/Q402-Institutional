/**
 * governance-cache.ts — KV cache layer for x402 governance routing.
 *
 * Stores opaque analysis results keyed by DAO + proposalId. Values are
 * treated as black boxes (generic JSON); the field schema is owned by the
 * caller (x402 governance router / engine), not this module.
 *
 * Key structure (allowlist route): `x402:governance:{dao}:{proposalId}`
 * Key structure (x402 open route): `x402:governance:{dao}:{proposalId}:{fingerprint}`
 *   where fingerprint = first 16 hex chars of SHA-256 over sorted weights or customPrompt.
 * Watch set: `x402:governance:watch:{dao}` - Redis set of proposalIds
 *            that the cron should monitor for state transitions.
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

import { createHash } from "node:crypto";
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

// ── Input fingerprint (x402 open route) ──────────────────────────────────────

/**
 * Source object for cache key fingerprinting.
 * Either a customPrompt string or the four preset dimension weights.
 * Optional language is included when present so different language requests
 * for the same proposal do not share a cached result.
 */
export type InputFingerprintSource =
  | { customPrompt: string; language?: string }
  | { Risk_Control: number; Decentralization: number; Sustainability: number; Community_Impact: number; language?: string };

/**
 * Compute a 16-hex-char fingerprint over the buyer's input configuration.
 * Used to key x402 open-route cache entries so different weight configurations
 * for the same proposal do not share a single cached result.
 */
export function computeInputFingerprint(source: InputFingerprintSource): string {
  let normalized: string;
  if ("customPrompt" in source) {
    normalized = source.language
      ? JSON.stringify({ customPrompt: source.customPrompt, language: source.language })
      : source.customPrompt;
  } else {
    const base = {
      Community_Impact: source.Community_Impact,
      Decentralization: source.Decentralization,
      Risk_Control: source.Risk_Control,
      Sustainability: source.Sustainability,
    };
    normalized = source.language
      ? JSON.stringify({ ...base, language: source.language })
      : JSON.stringify(base);
  }
  return createHash("sha256").update(normalized).digest("hex").slice(0, 16);
}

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
 * Delete all cache entries for a proposal (exact key + all fingerprinted variants).
 * Used by the governance-state-watch cron when a proposal transitions to "closed".
 * Prefix scan covers `x402:governance:{dao}:{proposalId}` (non-fingerprinted) and
 * `x402:governance:{dao}:{proposalId}:{fingerprint}` (x402 open-route variants).
 */
export async function governanceCacheInvalidate(
  dao: string,
  proposalId: string,
): Promise<void> {
  const exactKey = governanceCacheKey(dao, proposalId);
  // Scan for fingerprinted variants keyed as `{exactKey}:{fingerprint}`
  const toDelete: string[] = [exactKey];
  let cursor: string | number = 0;
  do {
    const res: [string | number, string[]] = await kv.scan(cursor, {
      match: `${exactKey}:*`,
      count: 100,
    });
    toDelete.push(...res[1]);
    cursor = res[0];
  } while (String(cursor) !== "0");
  await Promise.all(toDelete.map((k) => kv.del(k)));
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
//
// fingerprint is the first 16 hex chars of SHA-256 over the buyer's input
// weights or customPrompt (see computeInputFingerprint). Including it in the
// key prevents buyers with different weight configurations from sharing a
// cached result for the same proposal.

/**
 * Retrieve a cached analysis result for any DAO (no allowlist check).
 * Returns null on cache miss.
 */
export async function governanceCacheGetOpen<T = unknown>(
  dao: string,
  proposalId: string,
  fingerprint: string,
): Promise<T | null> {
  const key = `${governanceCacheKey(dao, proposalId)}:${fingerprint}`;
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
  fingerprint: string,
): Promise<boolean> {
  if (isTerminalState(state)) {
    const key = `${governanceCacheKey(dao, proposalId)}:${fingerprint}`;
    await kv.set(key, value, { ex: TERMINAL_TTL_SECONDS });
    return true;
  }
  return false;
}
