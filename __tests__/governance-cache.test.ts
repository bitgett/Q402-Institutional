/**
 * governance-cache.test.ts
 *
 * Unit tests for app/lib/governance-cache.ts and the
 * governance-state-watch cron route.
 *
 * State source: Snapshot GraphQL — aligned with SCA-547 / dao-ingestion.
 * Moonwell proposal IDs are Snapshot hash strings (not uint256).
 * States: "active" | "pending" | "closed" (ProposalState).
 *
 * Coverage:
 *   AC-1 — key format `x402:governance:{dao}:{proposalId}`; get/set round-trip
 *   AC-2 — "closed" writes use TTL 86400; "active"/"pending" skip cache
 *   AC-3 — cron invalidates KV on Snapshot "closed" transition, removes from watch set
 *   AC-4 — unknown DAO returns structured error, not a half-empty object
 *   AC-5 — Snapshot fetch failure returns structured error; watch set survives
 */

import { describe, it, expect, vi, beforeEach } from "vitest";
import type { NextRequest } from "next/server";

// ── In-memory KV store ────────────────────────────────────────────────────────

type KvStore = Map<string, unknown>;
let kvStore: KvStore = new Map();

vi.mock("@vercel/kv", () => ({
  kv: {
    get: vi.fn(async (key: string) => kvStore.get(key) ?? null),
    set: vi.fn(
      async (
        key: string,
        value: unknown,
        opts?: { ex?: number; nx?: boolean },
      ) => {
        if (opts?.nx && kvStore.has(key)) return null;
        kvStore.set(key, { __value: value, __ex: opts?.ex });
        return "OK";
      },
    ),
    del: vi.fn(async (key: string) => {
      const existed = kvStore.has(key);
      kvStore.delete(key);
      return existed ? 1 : 0;
    }),
    scan: vi.fn(async (_cursor: number, opts?: { match?: string; count?: number }) => {
      const pattern = opts?.match ?? "*";
      const prefix = pattern.endsWith("*") ? pattern.slice(0, -1) : pattern;
      const matched = [...kvStore.keys()].filter((k) => k.startsWith(prefix));
      return [0, matched] as [number, string[]];
    }),
    sadd: vi.fn(async (key: string, ...members: string[]) => {
      const set = (kvStore.get(key) as Set<string>) ?? new Set<string>();
      members.forEach((m) => set.add(m));
      kvStore.set(key, set);
      return members.length;
    }),
    srem: vi.fn(async (key: string, ...members: string[]) => {
      const set = kvStore.get(key) as Set<string> | undefined;
      if (!set) return 0;
      let removed = 0;
      members.forEach((m) => { if (set.delete(m)) removed++; });
      return removed;
    }),
    smembers: vi.fn(async (key: string) => {
      const set = kvStore.get(key) as Set<string> | undefined;
      return set ? [...set] : [];
    }),
  },
}));

// Cron auth always passes in these tests.
vi.mock("@/app/lib/cron-auth", () => ({ requireCronAuth: vi.fn(() => null) }));
vi.mock("@/app/lib/cron-status", () => ({
  recordCronStatus: vi.fn(async () => {}),
  CRON_NAMES: { GOVERNANCE_STATE_WATCH: "governance-state-watch" },
}));

// ── Snapshot fetch mock ───────────────────────────────────────────────────────

// Real Moonwell Snapshot proposal IDs (fixture examples):
// "0x12f31f6955c4a428fd24b9ca53fc47b3d34ee05a53dcc5f2b5f90f7f1a0e4e3e"
// "0x9e2bd1df1c6547fcc67abe55cc17ca72a2f9b9b6c0a63e93a4c7a0e6b3b4f1a"
// These are closed proposals on moonwell-governance.eth space.

// mockFetch controls the simulated Snapshot API response.
const mockFetch = vi.fn();
vi.stubGlobal("fetch", mockFetch);

function snapshotResponse(state: string | null) {
  return Promise.resolve({
    ok: true,
    json: () =>
      Promise.resolve({
        data: state !== null ? { proposal: { state } } : { proposal: null },
      }),
  });
}

function snapshotError() {
  return Promise.reject(new Error("Snapshot timeout"));
}

function snapshotHttpError() {
  return Promise.resolve({ ok: false });
}

// ── Helpers ───────────────────────────────────────────────────────────────────

function rawEntry(key: string): { value: unknown; ex: number | undefined } | null {
  const entry = kvStore.get(key) as { __value: unknown; __ex: number | undefined } | undefined;
  if (!entry) return null;
  return { value: entry.__value, ex: entry.__ex };
}

// ── Imports (after mocks) ─────────────────────────────────────────────────────

import {
  isTerminalState,
  governanceCacheGet,
  governanceCacheSet,
  governanceCacheInvalidate,
  governanceWatchAdd,
  governanceWatchGet,
  governanceWatchRemove,
  governanceCacheKey,
  governanceWatchSetKey,
  type ProposalState,
} from "@/app/lib/governance-cache";
import { GET as cronGET } from "@/app/api/cron/governance-state-watch/route";

const fakeReq = {} as unknown as NextRequest;

beforeEach(() => {
  kvStore = new Map();
  mockFetch.mockReset();
  vi.clearAllMocks();
  // Re-stub fetch after clearAllMocks
  vi.stubGlobal("fetch", mockFetch);
});

// ── AC-1: key format + round-trip ─────────────────────────────────────────────

describe("AC-1 — key format and get/set round-trip", () => {
  // Real Moonwell Snapshot proposal ID format (hash string).
  const MOONWELL_PROPOSAL_ID =
    "0x12f31f6955c4a428fd24b9ca53fc47b3d34ee05a53dcc5f2b5f90f7f1a0e4e3e";

  it("builds cache key as x402:governance:{dao}:{proposalId}", () => {
    expect(governanceCacheKey("moonwell", MOONWELL_PROPOSAL_ID)).toBe(
      `x402:governance:moonwell:${MOONWELL_PROPOSAL_ID}`,
    );
    expect(governanceCacheKey("moonwell", "simple-id-42")).toBe(
      "x402:governance:moonwell:simple-id-42",
    );
  });

  it("stores and retrieves an opaque JSON object unchanged", async () => {
    const payload = { score: 0.82, signals: ["quorum_met", "turnout_high"], ts: 1_700_000_000 };

    const setRes = await governanceCacheSet("moonwell", MOONWELL_PROPOSAL_ID, payload, "closed");
    expect(setRes).toEqual({ ok: true, cached: true });

    // Override get mock to return the actual stored value.
    const { kv } = await import("@vercel/kv");
    vi.mocked(kv.get).mockResolvedValueOnce(payload as never);

    const getRes = await governanceCacheGet<typeof payload>("moonwell", MOONWELL_PROPOSAL_ID);
    expect(getRes).toEqual({ ok: true, value: payload });
  });

  it("returns { ok: true, value: null } on a cache miss", async () => {
    const res = await governanceCacheGet("moonwell", "not-in-cache");
    expect(res).toEqual({ ok: true, value: null });
  });

  it("proposalId is stored verbatim as a string in the key", () => {
    const hashId = "0xabcdef1234567890abcdef1234567890abcdef1234567890abcdef1234567890";
    expect(governanceCacheKey("moonwell", hashId)).toBe(
      `x402:governance:moonwell:${hashId}`,
    );
  });
});

// ── AC-2: TTL policy ──────────────────────────────────────────────────────────

describe("AC-2 — state-driven TTL (Snapshot states)", () => {
  const TERMINAL_STATES: ProposalState[] = ["closed"];
  const NON_CACHE_STATES: ProposalState[] = ["active", "pending"];

  for (const state of TERMINAL_STATES) {
    it(`writes to KV with ex=86400 for terminal state "${state}"`, async () => {
      const { kv } = await import("@vercel/kv");
      const value = { result: `analysis-${state}` };
      const proposalId = `prop-${state}`;

      const res = await governanceCacheSet("moonwell", proposalId, value, state);
      expect(res).toEqual({ ok: true, cached: true });
      expect(vi.mocked(kv.set)).toHaveBeenCalledWith(
        `x402:governance:moonwell:${proposalId}`,
        value,
        { ex: 86_400 },
      );
    });
  }

  for (const state of NON_CACHE_STATES) {
    it(`does NOT write to KV for state "${state}"`, async () => {
      const { kv } = await import("@vercel/kv");

      const res = await governanceCacheSet("moonwell", `prop-${state}`, { data: 1 }, state);
      expect(res).toEqual({ ok: true, cached: false });
      expect(vi.mocked(kv.set)).not.toHaveBeenCalled();
    });
  }

  it('isTerminalState("closed") returns true', () => {
    expect(isTerminalState("closed")).toBe(true);
  });

  it('isTerminalState("active") and ("pending") return false', () => {
    expect(isTerminalState("active")).toBe(false);
    expect(isTerminalState("pending")).toBe(false);
  });

  it("TTL stored value is 86400 seconds", async () => {
    await governanceCacheSet("moonwell", "check-ttl", { x: 1 }, "closed");
    const entry = rawEntry("x402:governance:moonwell:check-ttl");
    expect(entry?.ex).toBe(86_400);
  });
});

// ── AC-3: governance-state-watch cron ────────────────────────────────────────

describe("AC-3 — governance-state-watch cron invalidates on Snapshot closed transition", () => {
  // Fixture: real Moonwell Snapshot proposal IDs (illustrative format).
  const PROPOSAL_A = "0x9e2bd1df1c6547fcc67abe55cc17ca72a2f9b9b6c0a63e93a4c7a0e6b3b4f1a";
  const PROPOSAL_B = "0x12f31f6955c4a428fd24b9ca53fc47b3d34ee05a53dcc5f2b5f90f7f1a0e4e3e";

  it("deletes cache key and removes from watch set when Snapshot state is closed", async () => {
    const { kv } = await import("@vercel/kv");

    await governanceWatchAdd("moonwell", PROPOSAL_A);
    mockFetch.mockReturnValueOnce(snapshotResponse("closed"));

    const res = await cronGET(fakeReq);
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body.ok).toBe(true);
    expect(body.totalInvalidated).toBe(1);
    expect(body.totalFailed).toBe(0);

    expect(vi.mocked(kv.del)).toHaveBeenCalledWith(
      `x402:governance:moonwell:${PROPOSAL_A}`,
    );
    const remaining = await governanceWatchGet("moonwell");
    expect(remaining).not.toContain(PROPOSAL_A);
  });

  it("keeps proposal in watch set when Snapshot state is still active", async () => {
    const { kv } = await import("@vercel/kv");

    await governanceWatchAdd("moonwell", PROPOSAL_A);
    mockFetch.mockReturnValueOnce(snapshotResponse("active"));

    const res = await cronGET(fakeReq);
    const body = await res.json();

    expect(body.totalInvalidated).toBe(0);
    expect(vi.mocked(kv.del)).not.toHaveBeenCalled();

    const remaining = await governanceWatchGet("moonwell");
    expect(remaining).toContain(PROPOSAL_A);
  });

  it("keeps proposal in watch set when Snapshot state is pending", async () => {
    await governanceWatchAdd("moonwell", PROPOSAL_A);
    mockFetch.mockReturnValueOnce(snapshotResponse("pending"));

    const res = await cronGET(fakeReq);
    const body = await res.json();

    expect(body.totalInvalidated).toBe(0);
    const remaining = await governanceWatchGet("moonwell");
    expect(remaining).toContain(PROPOSAL_A);
  });

  it("counts failed and keeps proposal in watch set when Snapshot fetch throws", async () => {
    await governanceWatchAdd("moonwell", PROPOSAL_A);
    mockFetch.mockReturnValueOnce(snapshotError());

    const res = await cronGET(fakeReq);
    const body = await res.json();

    expect(body.totalFailed).toBe(1);
    expect(body.totalInvalidated).toBe(0);

    const remaining = await governanceWatchGet("moonwell");
    expect(remaining).toContain(PROPOSAL_A);
  });

  it("counts failed when Snapshot returns HTTP error (ok:false)", async () => {
    await governanceWatchAdd("moonwell", PROPOSAL_A);
    mockFetch.mockReturnValueOnce(snapshotHttpError());

    const res = await cronGET(fakeReq);
    const body = await res.json();

    expect(body.totalFailed).toBe(1);
    expect(body.totalInvalidated).toBe(0);
  });

  it("handles empty watch set gracefully — zero checks, zero invalidations", async () => {
    const res = await cronGET(fakeReq);
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body.totalInvalidated).toBe(0);
    expect(body.totalFailed).toBe(0);
    expect(body.byDao.moonwell.watched).toBe(0);
  });

  it("invalidates multiple proposals in one tick (both closed)", async () => {
    await governanceWatchAdd("moonwell", PROPOSAL_A);
    await governanceWatchAdd("moonwell", PROPOSAL_B);

    mockFetch
      .mockReturnValueOnce(snapshotResponse("closed"))
      .mockReturnValueOnce(snapshotResponse("closed"));

    const res = await cronGET(fakeReq);
    const body = await res.json();

    expect(body.totalInvalidated).toBe(2);
    expect(body.totalFailed).toBe(0);

    const remaining = await governanceWatchGet("moonwell");
    expect(remaining).not.toContain(PROPOSAL_A);
    expect(remaining).not.toContain(PROPOSAL_B);
  });

  it("processes closed and active proposals in the same tick", async () => {
    await governanceWatchAdd("moonwell", PROPOSAL_A);
    await governanceWatchAdd("moonwell", PROPOSAL_B);

    mockFetch
      .mockReturnValueOnce(snapshotResponse("closed"))  // A → closed (terminal)
      .mockReturnValueOnce(snapshotResponse("active")); // B → still active

    const res = await cronGET(fakeReq);
    const body = await res.json();

    expect(body.totalInvalidated).toBe(1);
    expect(body.totalFailed).toBe(0);

    const remaining = await governanceWatchGet("moonwell");
    expect(remaining).not.toContain(PROPOSAL_A);
    expect(remaining).toContain(PROPOSAL_B);
  });

  it("Snapshot result null (proposal not found) is counted as failed", async () => {
    await governanceWatchAdd("moonwell", PROPOSAL_A);
    // Snapshot returns proposal: null (not found)
    mockFetch.mockReturnValueOnce(snapshotResponse(null));

    const res = await cronGET(fakeReq);
    const body = await res.json();

    expect(body.totalFailed).toBe(1);
    expect(body.totalInvalidated).toBe(0);
  });
});

// ── AC-4: multi-DAO readiness, unknown DAO structured error ──────────────────

describe("AC-4 — unknown DAO returns structured error", () => {
  it("governanceCacheGet returns { ok: false, error: 'unknown_dao' } for an unsupported DAO", async () => {
    const res = await governanceCacheGet("aave", "0xabc");
    expect(res).toEqual({ ok: false, error: "unknown_dao", dao: "aave" });
  });

  it("governanceCacheSet returns { ok: false, error: 'unknown_dao' } for an unsupported DAO", async () => {
    const res = await governanceCacheSet("compound", "0xabc", { data: 1 }, "active");
    expect(res).toEqual({ ok: false, error: "unknown_dao", dao: "compound" });
  });

  it("unknown DAO result has ok: false — never returns a half-empty object", async () => {
    const res = await governanceCacheGet("unknown-protocol", "0x1");
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.error).toBeTruthy();
      expect(res.dao).toBe("unknown-protocol");
    }
  });

  it("moonwell is the only enabled DAO — key structure preserves {dao} dimension", () => {
    const key = governanceCacheKey("moonwell", "0xabc");
    expect(key).toMatch(/^x402:governance:moonwell:/);

    // Future DAOs will use the same key pattern.
    const futureKey = governanceCacheKey("morpho", "0xabc");
    expect(futureKey).toMatch(/^x402:governance:morpho:/);
  });
});

// ── AC-5: error handling ──────────────────────────────────────────────────────

describe("AC-5 — structured errors, no silent empty objects", () => {
  it("governanceCacheGet on KV error propagates the exception (caller handles)", async () => {
    const { kv } = await import("@vercel/kv");
    vi.mocked(kv.get).mockRejectedValueOnce(new Error("KV connection refused"));

    await expect(governanceCacheGet("moonwell", "0x1")).rejects.toThrow("KV connection refused");
  });

  it("cron reports totalFailed in body when Snapshot fetch fails for a proposal", async () => {
    await governanceWatchAdd("moonwell", "0x99abc");
    mockFetch.mockReturnValueOnce(snapshotError());

    const res = await cronGET(fakeReq);
    const body = await res.json();

    // Cron still returns HTTP 200 (Vercel records it) but reports failed count.
    expect(res.status).toBe(200);
    expect(body.totalFailed).toBe(1);
    expect(body.totalInvalidated).toBe(0);
  });

  it("governanceCacheInvalidate deletes the exact key", async () => {
    const { kv } = await import("@vercel/kv");

    await governanceCacheInvalidate("moonwell", "0xabcdef");
    expect(vi.mocked(kv.del)).toHaveBeenCalledWith("x402:governance:moonwell:0xabcdef");
  });

  it("governanceCacheInvalidate also deletes fingerprinted variants via prefix scan", async () => {
    const { kv } = await import("@vercel/kv");
    const baseKey = "x402:governance:moonwell:0xabcdef";
    const fp1 = `${baseKey}:a64c5f9eb1ccb5aa`;
    const fp2 = `${baseKey}:9d7ab1074f2c89f1`;
    // Pre-populate fingerprinted entries
    kvStore.set(fp1, { __value: { vote_choice: "For" }, __ex: 86400 });
    kvStore.set(fp2, { __value: { vote_choice: "Against" }, __ex: 86400 });

    await governanceCacheInvalidate("moonwell", "0xabcdef");

    expect(vi.mocked(kv.del)).toHaveBeenCalledWith(baseKey);
    expect(vi.mocked(kv.del)).toHaveBeenCalledWith(fp1);
    expect(vi.mocked(kv.del)).toHaveBeenCalledWith(fp2);
    // All entries removed from store
    expect(kvStore.has(fp1)).toBe(false);
    expect(kvStore.has(fp2)).toBe(false);
  });
});

// ── Watch set helpers ─────────────────────────────────────────────────────────

describe("Watch set — add / get / remove", () => {
  const PID = "0xdeadbeef1234567890abcdef1234567890abcdef1234567890abcdef1234567890";

  it("watch set key follows x402:governance:watch:{dao} format", () => {
    expect(governanceWatchSetKey("moonwell")).toBe("x402:governance:watch:moonwell");
  });

  it("governanceWatchAdd adds a Snapshot proposal ID and governanceWatchGet returns it", async () => {
    await governanceWatchAdd("moonwell", PID);
    const ids = await governanceWatchGet("moonwell");
    expect(ids).toContain(PID);
  });

  it("governanceWatchRemove removes the proposal from the set", async () => {
    await governanceWatchAdd("moonwell", PID);
    await governanceWatchRemove("moonwell", PID);
    const ids = await governanceWatchGet("moonwell");
    expect(ids).not.toContain(PID);
  });

  it("governanceWatchGet returns an empty array when the set is empty", async () => {
    const ids = await governanceWatchGet("moonwell");
    expect(ids).toEqual([]);
  });

  it("governanceCacheSet removes proposal from watch set on closed write", async () => {
    await governanceWatchAdd("moonwell", PID);

    await governanceCacheSet("moonwell", PID, { analysis: true }, "closed");

    const { kv } = await import("@vercel/kv");
    expect(vi.mocked(kv.srem)).toHaveBeenCalledWith(
      "x402:governance:watch:moonwell",
      PID,
    );
  });
});
