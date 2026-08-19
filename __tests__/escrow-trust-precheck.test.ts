/**
 * escrow-trust-precheck.test.ts
 *
 * Unit tests for the escrow embedded trust pre-check (AC-E4 / AC-E5).
 *
 * AC-E4: trigger policy (shouldRunPrecheck) and cache TTL imported from
 *   trust-precheck-policy — single source, no re-definitions here.
 * AC-E5: free-tier edge cases:
 *   (a) exact-balance transfer: balance covers main but not main + $0.02 fee.
 *   (b) USDT-only buyer: no USDC for the x402 fee.
 *   Funded user (USDC with room): gets a paid (non-free-basic) verdict.
 * AC-E1: main lock never blocked — precheck errors degrade silently.
 */
import { describe, it, expect, beforeEach, vi, type Mock } from "vitest";

// ─── KV mock ──────────────────────────────────────────────────────────────────

const store = new Map<string, unknown>();

vi.mock("@vercel/kv", () => ({
  kv: {
    get: vi.fn(async (k: string) => store.get(k) ?? null),
    set: vi.fn(async (k: string, v: unknown) => { store.set(k, v); return "OK"; }),
    lpush: vi.fn(async () => 1),
    expire: vi.fn(async () => 1),
  },
}));

// ─── Trust-data + risk-flag mocks ────────────────────────────────────────────

const mockGatherTrustData = vi.fn();
const mockComputeRiskFlags = vi.fn();
const mockLogEscrowPrecheckCall = vi.fn();

vi.mock("@/app/lib/x402-agent-trust", () => ({
  gatherTrustData: (...args: unknown[]) => mockGatherTrustData(...args),
  computeRiskFlags: (...args: unknown[]) => mockComputeRiskFlags(...args),
  logEscrowPrecheckCall: (...args: unknown[]) => mockLogEscrowPrecheckCall(...args),
  X402_DEEP_PRICE_USDC: 0.49,
}));

// ─── Import after mocks are set ───────────────────────────────────────────────

import { runEscrowPrecheck } from "@/app/lib/escrow-trust-precheck";
import {
  shouldRunPrecheck,
  isFreeBasicEdgeCase,
  TRUST_PRECHECK_AMOUNT_THRESHOLD_USD,
  TRUST_PRECHECK_FEE_USDC,
  TRUST_PRECHECK_TTL_SEC,
  precheckVerdictCacheKey,
} from "@/app/lib/trust-precheck-policy";

const SELLER = "0x00000000000000000000000000000000000000aa";
const ESCROW_ID = "esc_aabbccddeeff001122334455";
const CLEAN_FLAGS: never[] = [];
const RISK_FLAGS = [{ flag: "new_wallet" as const, severity: "low" as const, evidence: "new address" }];

function makeParams(overrides: Partial<Parameters<typeof runEscrowPrecheck>[0]> = {}): Parameters<typeof runEscrowPrecheck>[0] {
  return {
    escrowId: ESCROW_ID,
    counterparty: SELLER,
    isFirstTime: true,
    amountUsd: 10,
    buyerHasUsdc: true,
    buyerUsdcBalance: 100,
    ...overrides,
  };
}

beforeEach(() => {
  store.clear();
  vi.clearAllMocks();
  mockGatherTrustData.mockResolvedValue({});
  mockComputeRiskFlags.mockResolvedValue(CLEAN_FLAGS);
  mockLogEscrowPrecheckCall.mockResolvedValue(undefined);
});

// ─── AC-E4: trigger policy (shouldRunPrecheck) ────────────────────────────────

describe("trust-precheck-policy / shouldRunPrecheck (AC-E4 single source)", () => {
  it("fires when isFirstTime is true regardless of amount", () => {
    expect(shouldRunPrecheck(true, 0)).toBe(true);
    expect(shouldRunPrecheck(true, 0.5)).toBe(true);
  });

  it("fires when amount meets the $1 threshold", () => {
    expect(shouldRunPrecheck(false, TRUST_PRECHECK_AMOUNT_THRESHOLD_USD)).toBe(true);
    expect(shouldRunPrecheck(false, 5)).toBe(true);
  });

  it("does NOT fire when not first-time AND amount below threshold", () => {
    expect(shouldRunPrecheck(false, 0.99)).toBe(false);
    expect(shouldRunPrecheck(false, 0)).toBe(false);
  });
});

// ─── AC-E4: cache hit returns without re-charging ────────────────────────────

describe("runEscrowPrecheck / cache hit (AC-E4)", () => {
  it("returns cached verdict and does NOT call gatherTrustData", async () => {
    const cacheKey = precheckVerdictCacheKey(SELLER);
    store.set(cacheKey, { riskFlags: RISK_FLAGS, hasRisks: true, cachedAt: new Date().toISOString() });

    const result = await runEscrowPrecheck(makeParams());

    expect(result.fromCache).toBe(true);
    expect(result.riskFlags).toEqual(RISK_FLAGS);
    expect(result.hasRisks).toBe(true);
    expect(mockGatherTrustData).not.toHaveBeenCalled();
    // No second settlement charge — logEscrowPrecheckCall still fires (internal log)
    expect(mockLogEscrowPrecheckCall).toHaveBeenCalledTimes(1);
    expect(mockLogEscrowPrecheckCall).toHaveBeenCalledWith(ESCROW_ID, SELLER.toLowerCase(), false);
  });

  it("includes deepReportUpsell when cached verdict has risks", async () => {
    store.set(precheckVerdictCacheKey(SELLER), { riskFlags: RISK_FLAGS, hasRisks: true, cachedAt: new Date().toISOString() });
    const result = await runEscrowPrecheck(makeParams());
    expect(result.deepReportUpsell).toBeDefined();
    expect(result.deepReportUpsell?.priceUsdc).toBe(0.49); // AC-PRICE: $0.49
    expect(result.deepReportUpsell?.url).toBe(`/trust/${SELLER.toLowerCase()}`);
  });

  it("omits deepReportUpsell when cached verdict is clean", async () => {
    store.set(precheckVerdictCacheKey(SELLER), { riskFlags: [], hasRisks: false, cachedAt: new Date().toISOString() });
    const result = await runEscrowPrecheck(makeParams());
    expect(result.deepReportUpsell).toBeUndefined();
  });
});

// ─── AC-E4: threshold below $1, non-first-time → no check ───────────────────

describe("runEscrowPrecheck / trigger gate (AC-E4)", () => {
  it("skips check when not first-time AND amount below $1", async () => {
    const result = await runEscrowPrecheck(makeParams({ isFirstTime: false, amountUsd: 0.5 }));

    expect(result.fromCache).toBe(false);
    expect(result.riskFlags).toEqual([]);
    expect(result.hasRisks).toBe(false);
    expect(result.isFreeBasic).toBe(true);
    expect(mockGatherTrustData).not.toHaveBeenCalled();
    expect(mockLogEscrowPrecheckCall).not.toHaveBeenCalled(); // below threshold → no log
  });
});

// ─── AC-E5: free-tier edge case (a) exact-balance ────────────────────────────

describe("isFreeBasicEdgeCase / edge case (a) — exact-balance transfer (AC-E5)", () => {
  it("returns 'insufficient_fee_balance' when balance covers transfer but not transfer + fee", () => {
    const transferAmount = 10;
    const balance = transferAmount; // exact balance, no room for $0.02 fee
    expect(isFreeBasicEdgeCase(balance, transferAmount, true)).toBe("insufficient_fee_balance");
  });

  it("returns null when balance covers transfer + fee", () => {
    const transferAmount = 10;
    const balance = transferAmount + TRUST_PRECHECK_FEE_USDC + 0.01; // room for fee
    expect(isFreeBasicEdgeCase(balance, transferAmount, true)).toBeNull();
  });

  it("runEscrowPrecheck marks isFreeBasic and logs degradation for exact-balance (AC-E5 a)", async () => {
    const amount = 10;
    const result = await runEscrowPrecheck(makeParams({
      amountUsd: amount,
      buyerUsdcBalance: amount, // exact balance: covers transfer but not transfer + $0.02
      buyerHasUsdc: true,
    }));

    expect(result.isFreeBasic).toBe(true);
    expect(result.degradationReason).toBe("insufficient_fee_balance");
    // Trust data still gathered (check runs, just logged as free)
    expect(mockGatherTrustData).toHaveBeenCalled();
    expect(mockLogEscrowPrecheckCall).toHaveBeenCalledWith(
      ESCROW_ID, SELLER.toLowerCase(), true, "insufficient_fee_balance",
    );
  });
});

// ─── AC-E5: free-tier edge case (b) USDT-only buyer ─────────────────────────

describe("isFreeBasicEdgeCase / edge case (b) — no USDC (AC-E5)", () => {
  it("returns 'no_usdc_for_fee' when buyer has no USDC", () => {
    expect(isFreeBasicEdgeCase(0, 10, false)).toBe("no_usdc_for_fee");
  });

  it("runEscrowPrecheck marks isFreeBasic for USDT escrow (buyerHasUsdc=false) (AC-E5 b)", async () => {
    const result = await runEscrowPrecheck(makeParams({
      buyerHasUsdc: false, // USDT-only path
      buyerUsdcBalance: null,
    }));

    expect(result.isFreeBasic).toBe(true);
    expect(result.degradationReason).toBe("no_usdc_for_fee");
    expect(mockLogEscrowPrecheckCall).toHaveBeenCalledWith(
      ESCROW_ID, SELLER.toLowerCase(), true, "no_usdc_for_fee",
    );
  });
});

// ─── AC-E5: funded user pays normally ────────────────────────────────────────

describe("runEscrowPrecheck / funded user (AC-E5)", () => {
  it("marks isFreeBasic=false when buyer has USDC and room for fee", async () => {
    const amount = 10;
    const result = await runEscrowPrecheck(makeParams({
      amountUsd: amount,
      buyerHasUsdc: true,
      buyerUsdcBalance: amount + 1, // plenty of room for $0.02 fee
    }));

    expect(result.isFreeBasic).toBe(false);
    expect(result.degradationReason).toBeUndefined();
    expect(mockGatherTrustData).toHaveBeenCalled();
    expect(mockLogEscrowPrecheckCall).toHaveBeenCalledWith(ESCROW_ID, SELLER.toLowerCase(), false, undefined);
  });

  it("marks isFreeBasic=false when buyerUsdcBalance is null (unknown — defaults to paid)", async () => {
    const result = await runEscrowPrecheck(makeParams({ buyerUsdcBalance: null }));
    expect(result.isFreeBasic).toBe(false);
  });
});

// ─── AC-E1: main lock never blocked — errors degrade ────────────────────────

describe("runEscrowPrecheck / error resilience (AC-E1)", () => {
  it("degrades silently when gatherTrustData throws — does NOT throw", async () => {
    mockGatherTrustData.mockRejectedValue(new Error("RPC down"));

    const result = await runEscrowPrecheck(makeParams());

    // Returns a safe default — caller lock is never blocked
    expect(result.riskFlags).toEqual([]);
    expect(result.hasRisks).toBe(false);
    expect(result.isFreeBasic).toBe(true);
    // Logs the degradation reason
    expect(mockLogEscrowPrecheckCall).toHaveBeenCalledWith(ESCROW_ID, SELLER.toLowerCase(), true, "trust_data_error");
  });

  it("degrades silently when computeRiskFlags throws", async () => {
    mockComputeRiskFlags.mockRejectedValue(new Error("flags error"));
    // gatherTrustData succeeds
    const result = await runEscrowPrecheck(makeParams());
    expect(result.riskFlags).toEqual([]);
    expect(result.isFreeBasic).toBe(true);
  });
});

// ─── AC-E2: upsell hint present only when riskFlags non-empty ────────────────

describe("runEscrowPrecheck / upsell hint (AC-E2)", () => {
  it("includes deepReportUpsell at $0.49 when risk flags are present", async () => {
    mockComputeRiskFlags.mockResolvedValue(RISK_FLAGS);

    const result = await runEscrowPrecheck(makeParams());

    expect(result.hasRisks).toBe(true);
    expect(result.deepReportUpsell).toBeDefined();
    expect(result.deepReportUpsell?.priceUsdc).toBe(0.49); // AC-PRICE: deep report = $0.49
    expect(result.deepReportUpsell?.url).toContain(SELLER.toLowerCase());
  });

  it("omits deepReportUpsell when no risk flags", async () => {
    mockComputeRiskFlags.mockResolvedValue([]);

    const result = await runEscrowPrecheck(makeParams());

    expect(result.hasRisks).toBe(false);
    expect(result.deepReportUpsell).toBeUndefined();
  });
});

// ─── AC-E4: verdict written to cache after live check ────────────────────────

describe("runEscrowPrecheck / cache write (AC-E4)", () => {
  it("writes verdict to cache with TTL after a live check", async () => {
    const { kv } = await import("@vercel/kv");
    mockComputeRiskFlags.mockResolvedValue(CLEAN_FLAGS);

    await runEscrowPrecheck(makeParams());

    const cacheKey = precheckVerdictCacheKey(SELLER);
    expect(kv.set).toHaveBeenCalledWith(
      cacheKey,
      expect.objectContaining({ hasRisks: false, riskFlags: [] }),
      { ex: TRUST_PRECHECK_TTL_SEC },
    );
  });
});

// ─── AC-E3: internal-use flag on log entry ────────────────────────────────────

const SELLER2 = "0x00000000000000000000000000000000000000bb";

describe("logEscrowPrecheckCall integration (AC-E3)", () => {
  it("logs isFreeBasic=false for a funded paid check", async () => {
    await runEscrowPrecheck(makeParams({ buyerUsdcBalance: 100, buyerHasUsdc: true }));
    expect(mockLogEscrowPrecheckCall).toHaveBeenLastCalledWith(ESCROW_ID, SELLER.toLowerCase(), false, undefined);
  });

  it("logs isFreeBasic=true and degradation reason for a USDT buyer (no-usdc edge case)", async () => {
    // Use a different counterparty address to avoid hitting the cached result from the paid-check test.
    await runEscrowPrecheck(makeParams({ counterparty: SELLER2, buyerHasUsdc: false, buyerUsdcBalance: null }));
    expect(mockLogEscrowPrecheckCall).toHaveBeenLastCalledWith(ESCROW_ID, SELLER2.toLowerCase(), true, "no_usdc_for_fee");
  });
});
