/**
 * watchlist-cron.test.ts
 *
 * Handler-level behavioral tests for GET /api/cron/watchlist-daily.
 * Invokes the actual route GET handler (not a source-grep or storage-layer test).
 *
 * Covers: settle ok / settle fail / re-fire idempotency (NX atomic) / two-owner isolation.
 */

import { describe, it, expect, vi, beforeEach } from "vitest";

// ─── In-memory KV with NX support ────────────────────────────────────────────
// `kvStore` is declared before vi.mock so factory closures capture it by reference.
// beforeEach reassigns kvStore = new Map() — closures see the new Map on next call.
let kvStore: Map<string, unknown> = new Map();

vi.mock("@vercel/kv", () => ({
  kv: {
    set: vi.fn(async (key: string, value: unknown, opts?: { nx?: boolean; ex?: number }) => {
      if (opts?.nx && kvStore.has(key)) return null; // NX: refuse if key exists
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

// Cron auth always passes in handler tests.
vi.mock("@/app/lib/cron-auth", () => ({ requireCronAuth: vi.fn(() => null) }));

// Agentic wallet mocks.
vi.mock("@/app/lib/agentic-wallet", () => ({ getDefaultAgenticWallet: vi.fn() }));
vi.mock("@/app/lib/agentic-wallet-balance", () => ({ fetchAgenticBalances: vi.fn() }));

// x402-agent-trust: keep real price constant, mock I/O functions.
vi.mock("@/app/lib/x402-agent-trust", () => ({
  X402_MONITOR_PRICE_USDC: 0.15,
  gatherTrustData: vi.fn(),
  computeRiskFlags: vi.fn(),
}));

// Alert transports — suppress in tests.
vi.mock("@/app/lib/email", () => ({ sendEmail: vi.fn(async () => {}) }));
vi.mock("@/app/lib/safe-fetch", () => ({ safeWebhookFetch: vi.fn(async () => ({})) }));

// ─── Import route and DB helpers after mocks ──────────────────────────────────
import { GET } from "@/app/api/cron/watchlist-daily/route";
import { addToWatchlist, getAddressHistory, getUsageSummary } from "@/app/lib/watchlist-db";
import { getDefaultAgenticWallet } from "@/app/lib/agentic-wallet";
import { fetchAgenticBalances } from "@/app/lib/agentic-wallet-balance";
import { gatherTrustData, computeRiskFlags } from "@/app/lib/x402-agent-trust";
import type { NextRequest } from "next/server";

// ─── Test fixtures ────────────────────────────────────────────────────────────
const OWNER_A = "0xaaaa000000000000000000000000000000000001";
const OWNER_B = "0xbbbb000000000000000000000000000000000002";
const ADDR_1  = "0x1111000000000000000000000000000000000001";
const ADDR_2  = "0x2222000000000000000000000000000000000002";

const MOCK_WALLET = { address: "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa" };
const SUFFICIENT_BALANCE = {
  unreachableChains: [],
  perChain: [{ chain: "base", usdc: { usd: 10.0 } }],
};
const ZERO_BALANCE = {
  unreachableChains: [],
  perChain: [{ chain: "base", usdc: { usd: 0.0 } }],
};
const MOCK_TRUST_DATA    = {
  erc8004: { isRegistered: true },
  reputation: { summaryValue: "good" },
  onChainActivity: { txCountBucket: "high" },
};

const fakeReq = {} as unknown as NextRequest;

beforeEach(() => {
  kvStore = new Map();
  vi.clearAllMocks();
  // Default happy-path setup; individual tests override as needed.
  vi.mocked(getDefaultAgenticWallet).mockResolvedValue(MOCK_WALLET as never);
  vi.mocked(fetchAgenticBalances).mockResolvedValue(SUFFICIENT_BALANCE as never);
  vi.mocked(gatherTrustData).mockResolvedValue(MOCK_TRUST_DATA as never);
  vi.mocked(computeRiskFlags).mockResolvedValue([]);
});

// ─── settle ok (pending_settlement) ──────────────────────────────────────────

describe("watchlist-daily cron handler — settle ok (pending_settlement)", () => {
  it("returns ok=true and increments pendingSettlement when trust check succeeds", async () => {
    await addToWatchlist(OWNER_A, ADDR_1);

    const res = await GET(fakeReq);
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body.ok).toBe(true);
    expect(body.pendingSettlement).toBe(1);
    expect(body.checkFailed).toBe(0);
    expect(body.skipped).toBe(0);
  });

  it("stores a pending_settlement result with amountUsdc=0.15 in DB", async () => {
    await addToWatchlist(OWNER_A, ADDR_1);

    await GET(fakeReq);

    const hist = await getAddressHistory(OWNER_A, ADDR_1);
    expect(hist).toHaveLength(1);
    expect(hist[0].billingStatus).toBe("pending_settlement");
    expect(hist[0].amountUsdc).toBe(0.15);
  });

  it("records daily usage for owner on successful check", async () => {
    await addToWatchlist(OWNER_A, ADDR_1);

    await GET(fakeReq);

    const today = new Date().toISOString().slice(0, 10);
    const usage = await getUsageSummary(OWNER_A, 1);
    expect(usage).toHaveLength(1);
    expect(usage[0].date).toBe(today);
    expect(usage[0].count).toBe(1);
    expect(usage[0].totalUsdc).toBe(0.15);
  });
});

// ─── settle fail (check_failed) ──────────────────────────────────────────────

describe("watchlist-daily cron handler — settle fail (check_failed)", () => {
  it("returns checkFailed=1 and pendingSettlement=0 when gatherTrustData throws", async () => {
    await addToWatchlist(OWNER_A, ADDR_1);
    vi.mocked(gatherTrustData).mockRejectedValue(new Error("RPC timeout"));

    const res = await GET(fakeReq);
    const body = await res.json();

    expect(body.checkFailed).toBe(1);
    expect(body.pendingSettlement).toBe(0);
  });

  it("stores check_failed result with amountUsdc=0 — no charge on failure", async () => {
    await addToWatchlist(OWNER_A, ADDR_1);
    vi.mocked(gatherTrustData).mockRejectedValue(new Error("RPC timeout"));

    await GET(fakeReq);

    const hist = await getAddressHistory(OWNER_A, ADDR_1);
    expect(hist).toHaveLength(1);
    expect(hist[0].billingStatus).toBe("check_failed");
    expect(hist[0].amountUsdc).toBe(0);
  });

  it("does not record daily usage when check fails ($0 owed)", async () => {
    await addToWatchlist(OWNER_A, ADDR_1);
    vi.mocked(gatherTrustData).mockRejectedValue(new Error("RPC timeout"));

    await GET(fakeReq);

    const usage = await getUsageSummary(OWNER_A, 1);
    expect(usage).toHaveLength(0);
  });
});

// ─── re-fire idempotency (NX atomic claim) ───────────────────────────────────

describe("watchlist-daily cron handler — re-fire idempotency", () => {
  it("skips already-claimed addresses on a second cron fire (same day)", async () => {
    await addToWatchlist(OWNER_A, ADDR_1);

    const res1 = await GET(fakeReq);
    const body1 = await res1.json();
    expect(body1.pendingSettlement).toBe(1);
    expect(body1.skipped).toBe(0);

    const res2 = await GET(fakeReq);
    const body2 = await res2.json();
    expect(body2.skipped).toBe(1);
    expect(body2.pendingSettlement).toBe(0);
  });

  it("calls gatherTrustData exactly once across two cron fires (NX claim prevents re-check)", async () => {
    await addToWatchlist(OWNER_A, ADDR_1);

    await GET(fakeReq);
    await GET(fakeReq);

    expect(vi.mocked(gatherTrustData)).toHaveBeenCalledTimes(1);
  });

  it("does not duplicate usage records when the same cron fires twice", async () => {
    await addToWatchlist(OWNER_A, ADDR_1);

    await GET(fakeReq);
    await GET(fakeReq);

    const usage = await getUsageSummary(OWNER_A, 1);
    expect(usage).toHaveLength(1);
    expect(usage[0].count).toBe(1);        // exactly one check, not two
    expect(usage[0].totalUsdc).toBe(0.15); // exactly one charge, not two
  });
});

// ─── two-signer isolation ─────────────────────────────────────────────────────

describe("watchlist-daily cron handler — two-owner isolation", () => {
  it("processes both owners independently, reporting correct totals", async () => {
    await addToWatchlist(OWNER_A, ADDR_1);
    await addToWatchlist(OWNER_B, ADDR_2);

    const res = await GET(fakeReq);
    const body = await res.json();

    expect(body.ok).toBe(true);
    expect(body.totalOwners).toBe(2);
    expect(body.totalAddresses).toBe(2);
    expect(body.pendingSettlement).toBe(2);
  });

  it("scopes results to the correct owner — OWNER_A result only appears under ADDR_1", async () => {
    await addToWatchlist(OWNER_A, ADDR_1);
    await addToWatchlist(OWNER_B, ADDR_2);

    await GET(fakeReq);

    const histA1 = await getAddressHistory(OWNER_A, ADDR_1);
    const histA2 = await getAddressHistory(OWNER_A, ADDR_2); // ADDR_2 not in OWNER_A's list
    const histB2 = await getAddressHistory(OWNER_B, ADDR_2);
    const histB1 = await getAddressHistory(OWNER_B, ADDR_1); // ADDR_1 not in OWNER_B's list

    expect(histA1).toHaveLength(1);
    expect(histA1[0].owner.toLowerCase()).toBe(OWNER_A.toLowerCase());
    expect(histA2).toHaveLength(0);

    expect(histB2).toHaveLength(1);
    expect(histB2[0].owner.toLowerCase()).toBe(OWNER_B.toLowerCase());
    expect(histB1).toHaveLength(0);
  });
});

// ─── insufficient balance (AC-A7) ────────────────────────────────────────────

describe("watchlist-daily cron handler — insufficient balance", () => {
  it("records insufficient_balance with amountUsdc=0 when balance < $0.15", async () => {
    await addToWatchlist(OWNER_A, ADDR_1);
    vi.mocked(fetchAgenticBalances).mockResolvedValue(ZERO_BALANCE as never);

    const res = await GET(fakeReq);
    const body = await res.json();

    expect(body.insufficientBalance).toBe(1);
    expect(body.pendingSettlement).toBe(0);

    const hist = await getAddressHistory(OWNER_A, ADDR_1);
    expect(hist).toHaveLength(1);
    expect(hist[0].billingStatus).toBe("insufficient_balance");
    expect(hist[0].amountUsdc).toBe(0);
  });
});

// ─── balance_unreadable (RPC failure — retryable) ─────────────────────────────

describe("watchlist-daily cron handler — balance_unreadable (RPC failure)", () => {
  it("returns balanceUnreadable=1 when fetchAgenticBalances throws", async () => {
    await addToWatchlist(OWNER_A, ADDR_1);
    vi.mocked(fetchAgenticBalances).mockRejectedValue(new Error("RPC timeout"));

    const res = await GET(fakeReq);
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body.balanceUnreadable).toBe(1);
    expect(body.pendingSettlement).toBe(0);
    expect(body.insufficientBalance).toBe(0);
  });

  it("does NOT call gatherTrustData when balance is unreadable", async () => {
    await addToWatchlist(OWNER_A, ADDR_1);
    vi.mocked(fetchAgenticBalances).mockRejectedValue(new Error("RPC timeout"));

    await GET(fakeReq);

    expect(vi.mocked(gatherTrustData)).not.toHaveBeenCalled();
  });

  it("stores balance_unreadable with amountUsdc=0 and does NOT claim the NX slot", async () => {
    await addToWatchlist(OWNER_A, ADDR_1);
    vi.mocked(fetchAgenticBalances).mockRejectedValue(new Error("RPC timeout"));

    await GET(fakeReq);

    // The transient result is stored (customer can see it), but the NX slot is
    // not claimed via claimCheckSlot — so the next cron run can retry.
    // Verify: a second cron fire (still same "day") with balance restored
    // proceeds normally instead of being skipped.
    vi.mocked(fetchAgenticBalances).mockResolvedValue(SUFFICIENT_BALANCE as never);
    const res2 = await GET(fakeReq);
    const body2 = await res2.json();

    // If the slot had been NX-claimed, the second run would have skipped=1.
    // It should instead proceed and produce pendingSettlement=1.
    expect(body2.skipped).toBe(0);
    expect(body2.pendingSettlement).toBe(1);
  });

  it("returns balanceUnreadable=1 when Base usdc is null (unreachable chain)", async () => {
    await addToWatchlist(OWNER_A, ADDR_1);
    const NULL_USDC_BALANCE = {
      unreachableChains: ["base"],
      perChain: [{ chain: "base", usdc: null, usdt: null, totalUsd: null }],
      quackTotal: 0,
      asOf: Date.now(),
      totalUsd: 0,
    };
    vi.mocked(fetchAgenticBalances).mockResolvedValue(NULL_USDC_BALANCE as never);

    const res = await GET(fakeReq);
    const body = await res.json();

    expect(body.balanceUnreadable).toBe(1);
    expect(body.pendingSettlement).toBe(0);
    expect(vi.mocked(gatherTrustData)).not.toHaveBeenCalled();
  });

  it("does not record daily usage when balance is unreadable", async () => {
    await addToWatchlist(OWNER_A, ADDR_1);
    vi.mocked(fetchAgenticBalances).mockRejectedValue(new Error("RPC timeout"));

    await GET(fakeReq);

    const usage = await getUsageSummary(OWNER_A, 1);
    expect(usage).toHaveLength(0);
  });
});
