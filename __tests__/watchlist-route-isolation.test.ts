/**
 * watchlist-route-isolation.test.ts
 *
 * Handler-level cross-owner isolation tests.
 * Invokes the actual auth-gated route handlers (GET /api/watchlist/results and
 * GET /api/watchlist/history/{address}) with requireAuth mocked to return two
 * distinct owner addresses. Verifies that each owner sees only their own data.
 */

import { describe, it, expect, vi, beforeEach } from "vitest";

// ─── In-memory KV mock (same NX-aware impl as watchlist-cron.test.ts) ─────────
let kvStore: Map<string, unknown> = new Map();

vi.mock("@vercel/kv", () => ({
  kv: {
    set: vi.fn(async (key: string, value: unknown, opts?: { nx?: boolean; ex?: number }) => {
      if (opts?.nx && kvStore.has(key)) return null;
      kvStore.set(key, value);
      return "OK";
    }),
    get: vi.fn(async (key: string) => kvStore.get(key) ?? null),
    sadd: vi.fn(async (key: string, ...members: string[]) => {
      const set = (kvStore.get(key) as Set<string>) ?? new Set<string>();
      members.forEach((m) => set.add(m));
      kvStore.set(key, set);
      return members.length;
    }),
    smembers: vi.fn(async (key: string) => {
      const set = kvStore.get(key) as Set<string> | undefined;
      return set ? [...set] : [];
    }),
    srem: vi.fn(async (key: string, ...members: string[]) => {
      const set = (kvStore.get(key) as Set<string>) ?? new Set<string>();
      let removed = 0;
      members.forEach((m) => { if (set.delete(m)) removed++; });
      kvStore.set(key, set);
      return removed;
    }),
    lpush: vi.fn(async (key: string, ...values: string[]) => {
      const list = (kvStore.get(key) as string[]) ?? [];
      list.unshift(...[...values].reverse());
      kvStore.set(key, list);
      return list.length;
    }),
    lrange: vi.fn(async (key: string, start: number, stop: number) => {
      const list = (kvStore.get(key) as string[]) ?? [];
      return list.slice(start, stop === -1 ? undefined : stop + 1);
    }),
    ltrim: vi.fn(async (key: string, start: number, stop: number) => {
      const list = (kvStore.get(key) as string[]) ?? [];
      kvStore.set(key, list.slice(start, stop + 1));
    }),
  },
}));

// ─── Mock requireAuth — returns owner address or auth error ───────────────────
vi.mock("@/app/lib/auth", () => ({
  requireAuth: vi.fn(),
}));

// ─── Import route handlers and DB helpers after mocks ────────────────────────
import { GET as getResults } from "@/app/api/watchlist/results/route";
import { GET as getHistory } from "@/app/api/watchlist/history/[address]/route";
import { requireAuth } from "@/app/lib/auth";
import { addToWatchlist, saveCheckResult, type CheckResult } from "@/app/lib/watchlist-db";
import type { NextRequest } from "next/server";

// ─── Fixtures ─────────────────────────────────────────────────────────────────
const OWNER_A = "0xaaaa000000000000000000000000000000000001";
const OWNER_B = "0xbbbb000000000000000000000000000000000002";
const ADDR_1  = "0x1111000000000000000000000000000000000001";
const ADDR_2  = "0x2222000000000000000000000000000000000002";
const DATE    = "2026-08-18";

// Minimal NextRequest that satisfies handlers: needs url with searchParams.
function fakeReq(ownerAddr: string): NextRequest {
  return {
    url: `https://example.com/api/watchlist/results?address=${ownerAddr}&nonce=test-nonce&signature=test-sig`,
  } as unknown as NextRequest;
}

function fakeHistoryReq(ownerAddr: string): NextRequest {
  return {
    url: `https://example.com/api/watchlist/history/${ADDR_1}?address=${ownerAddr}&nonce=test-nonce&signature=test-sig`,
  } as unknown as NextRequest;
}

function makeResult(owner: string, addr: string, receiptId: string): CheckResult {
  return {
    owner,
    address: addr,
    checkDate: DATE,
    erc8004Registered: true,
    reputationValue: "good",
    txCountBucket: "high",
    riskFlags: [],
    hasRisk: false,
    receiptId,
    agentWalletAddress: "0xwallet0000000000000000000000000000000001",
    billingStatus: "pending_settlement",
    amountUsdc: 0.15,
    checkedAt: new Date().toISOString(),
  };
}

beforeEach(() => {
  kvStore = new Map();
  vi.clearAllMocks();
});

// ─── GET /api/watchlist/results cross-owner isolation ─────────────────────────

describe("GET /api/watchlist/results — cross-owner isolation", () => {
  it("returns only OWNER_A's results when requireAuth returns OWNER_A", async () => {
    await addToWatchlist(OWNER_A, ADDR_1);
    await addToWatchlist(OWNER_B, ADDR_2);
    await saveCheckResult(makeResult(OWNER_A, ADDR_1, "wlr_owner_a_001"));
    await saveCheckResult(makeResult(OWNER_B, ADDR_2, "wlr_owner_b_001"));

    vi.mocked(requireAuth).mockResolvedValue(OWNER_A);
    const res = await getResults(fakeReq(OWNER_A));
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body.results).toHaveLength(1);
    expect(body.results[0].owner.toLowerCase()).toBe(OWNER_A.toLowerCase());
    expect(body.results[0].receiptId).toBe("wlr_owner_a_001");
  });

  it("returns only OWNER_B's results when requireAuth returns OWNER_B", async () => {
    await addToWatchlist(OWNER_A, ADDR_1);
    await addToWatchlist(OWNER_B, ADDR_2);
    await saveCheckResult(makeResult(OWNER_A, ADDR_1, "wlr_owner_a_002"));
    await saveCheckResult(makeResult(OWNER_B, ADDR_2, "wlr_owner_b_002"));

    vi.mocked(requireAuth).mockResolvedValue(OWNER_B);
    const res = await getResults(fakeReq(OWNER_B));
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body.results).toHaveLength(1);
    expect(body.results[0].owner.toLowerCase()).toBe(OWNER_B.toLowerCase());
    expect(body.results[0].receiptId).toBe("wlr_owner_b_002");
  });

  it("OWNER_A cannot see OWNER_B's receiptId in results response", async () => {
    await addToWatchlist(OWNER_A, ADDR_1);
    await addToWatchlist(OWNER_B, ADDR_2);
    await saveCheckResult(makeResult(OWNER_A, ADDR_1, "wlr_owner_a_003"));
    await saveCheckResult(makeResult(OWNER_B, ADDR_2, "wlr_owner_b_003"));

    vi.mocked(requireAuth).mockResolvedValue(OWNER_A);
    const res = await getResults(fakeReq(OWNER_A));
    const body = await res.json();

    const receiptIds = (body.results as CheckResult[]).map((r) => r.receiptId);
    expect(receiptIds).not.toContain("wlr_owner_b_003");
  });

  it("returns 401 when requireAuth returns an error object", async () => {
    vi.mocked(requireAuth).mockResolvedValue({ error: "unauthorized", status: 401 } as never);
    const res = await getResults(fakeReq(OWNER_A));
    expect(res.status).toBe(401);
  });
});

// ─── GET /api/watchlist/history/{address} cross-owner isolation ───────────────

describe("GET /api/watchlist/history/{address} — cross-owner isolation", () => {
  it("returns only OWNER_A's history for ADDR_1, not OWNER_B's", async () => {
    // Both owners have a result for ADDR_1 on the same date.
    await saveCheckResult(makeResult(OWNER_A, ADDR_1, "wlr_hist_a_001"));
    await saveCheckResult(makeResult(OWNER_B, ADDR_1, "wlr_hist_b_001"));

    vi.mocked(requireAuth).mockResolvedValue(OWNER_A);
    const res = await getHistory(
      fakeHistoryReq(OWNER_A),
      { params: Promise.resolve({ address: ADDR_1 }) },
    );
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body.history).toHaveLength(1);
    expect(body.history[0].owner.toLowerCase()).toBe(OWNER_A.toLowerCase());
    expect(body.history[0].receiptId).toBe("wlr_hist_a_001");
  });

  it("OWNER_B sees their own history for ADDR_1, not OWNER_A's", async () => {
    await saveCheckResult(makeResult(OWNER_A, ADDR_1, "wlr_hist_a_002"));
    await saveCheckResult(makeResult(OWNER_B, ADDR_1, "wlr_hist_b_002"));

    vi.mocked(requireAuth).mockResolvedValue(OWNER_B);
    const res = await getHistory(
      fakeHistoryReq(OWNER_B),
      { params: Promise.resolve({ address: ADDR_1 }) },
    );
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body.history).toHaveLength(1);
    expect(body.history[0].owner.toLowerCase()).toBe(OWNER_B.toLowerCase());
    expect(body.history[0].receiptId).toBe("wlr_hist_b_002");
  });

  it("returns HTTP 200 with empty history when owner has no records for address", async () => {
    // OWNER_B has a result; OWNER_A has none.
    await saveCheckResult(makeResult(OWNER_B, ADDR_1, "wlr_hist_b_003"));

    vi.mocked(requireAuth).mockResolvedValue(OWNER_A);
    const res = await getHistory(
      fakeHistoryReq(OWNER_A),
      { params: Promise.resolve({ address: ADDR_1 }) },
    );
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body.history).toHaveLength(0);
  });

  it("returns 401 when requireAuth returns an error object", async () => {
    vi.mocked(requireAuth).mockResolvedValue({ error: "unauthorized", status: 401 } as never);
    const res = await getHistory(
      fakeHistoryReq(OWNER_A),
      { params: Promise.resolve({ address: ADDR_1 }) },
    );
    expect(res.status).toBe(401);
  });
});
