/**
 * escrow-trust-precheck.ts — escrow embedded trust pre-check orchestrator.
 *
 * AC-E1: runs before the escrow lock action; never blocks the lock.
 * AC-E2: default basic check; returns riskFlags for upsell decision.
 * AC-E3: settlement logged via logEscrowPrecheckCall (internal-use, not external revenue).
 * AC-E4: trigger/cache policy imported exclusively from trust-precheck-policy.ts
 *        (single source — no local re-definitions).
 * AC-E5: free-tier fallback for two edge cases; reuses isFreeBasicEdgeCase from policy.
 * AC-PRICE: deep report upsell price is $0.49 (X402_DEEP_PRICE_USDC from x402-agent-trust).
 */

import { kv } from "@vercel/kv";
import {
  TRUST_PRECHECK_TTL_SEC,
  shouldRunPrecheck,
  precheckVerdictCacheKey,
  isFreeBasicEdgeCase,
  type FreeBasicTierReason,
} from "@/app/lib/trust-precheck-policy";
import {
  gatherTrustData,
  computeRiskFlags,
  logEscrowPrecheckCall,
  X402_DEEP_PRICE_USDC,
  type RiskFlag,
} from "@/app/lib/x402-agent-trust";

// ─── Types ────────────────────────────────────────────────────────────────────

export interface EscrowPrecheckParams {
  /** The off-chain escrow record id (esc_…). */
  escrowId: string;
  /** Counterparty (seller) address to check. */
  counterparty: string;
  /**
   * True when no cached verdict exists for this counterparty — used as the
   * "first-time interaction" signal per AC-E4 / shouldRunPrecheck.
   */
  isFirstTime: boolean;
  /** Escrow amount expressed as a USD-equivalent number (USDC/USDT ≈ 1:1). */
  amountUsd: number;
  /**
   * Buyer's USDC balance on the x402 payment rail (Base mainnet), in human
   * units.  Pass `null` when unknown (e.g. owner-EOA path without an on-chain
   * lookup): the free-tier edge case (a) check is skipped and the call is
   * treated as a paid check.
   */
  buyerUsdcBalance: number | null;
  /**
   * Whether the buyer holds any USDC at all.  Pass `false` when the escrow
   * token is a non-USDC rail asset (e.g. USDT) and no separate USDC balance
   * is available — this triggers free-tier edge case (b).
   */
  buyerHasUsdc: boolean;
}

export interface EscrowPrecheckVerdict {
  /** Normalised counterparty address. */
  counterparty: string;
  /** Risk flags from the basic trust check.  Empty when clean or degraded. */
  riskFlags: RiskFlag[];
  /** True if any risk flags were found. */
  hasRisks: boolean;
  /** True if the verdict came from the 7-day cache (no re-charge). */
  fromCache: boolean;
  /** True when the free basic tier fallback was used (AC-E5). */
  isFreeBasic: boolean;
  /** Reason for free-tier fallback; present when isFreeBasic === true and
   *  the cause is a balance edge case (absent when precheck was simply
   *  not triggered or when a data error caused a silent degrade). */
  degradationReason?: FreeBasicTierReason;
  /**
   * Present when hasRisks === true.  The /trust/{address} deep report URL at
   * $0.49 (AC-E2: upsell hint; non-mandatory).
   * AC-PRICE: upsell price is $0.49 (X402_DEEP_PRICE_USDC).
   */
  deepReportUpsell?: {
    url: string;
    priceUsdc: number;
  };
}

// ─── Cached verdict shape (stored in KV) ─────────────────────────────────────

interface CachedVerdict {
  riskFlags: RiskFlag[];
  hasRisks: boolean;
  cachedAt: string; // ISO
}

// ─── Timeout ─────────────────────────────────────────────────────────────────

/** Hard cap on the trust-data + risk-flag phase (AC-E1: never block the lock). */
const PRECHECK_TIMEOUT_MS = 2500;

// ─── Main precheck runner ─────────────────────────────────────────────────────

/**
 * Run the trust pre-check for an escrow counterparty before the lock action.
 *
 * Contract:
 * - NEVER throws — always returns a verdict (possibly degraded).
 * - NEVER blocks the caller's lock path; degrade on any error or timeout.
 * - If a cached verdict exists (within 7-day TTL), returns it without a
 *   second settlement charge.
 * - If the trigger conditions (shouldRunPrecheck) are not met, returns a
 *   no-op verdict (no charge, no cache write).
 */
export async function runEscrowPrecheck(params: EscrowPrecheckParams): Promise<EscrowPrecheckVerdict> {
  const addr = params.counterparty.toLowerCase();

  // ── Step 1: check cache first (7-day TTL, no re-charge in TTL) — AC-E4 ──
  const cacheKey = precheckVerdictCacheKey(addr);
  let cachedVerdict: CachedVerdict | null = null;
  try {
    cachedVerdict = await kv.get<CachedVerdict>(cacheKey);
  } catch {
    // cache read failure — treat as miss, proceed to live check
  }
  if (cachedVerdict) {
    // Cache hit: log as internal-use (isFreeBasic=false — original was a paid check)
    logEscrowPrecheckCall(params.escrowId, addr, false).catch(() => {});
    return {
      counterparty: addr,
      riskFlags: cachedVerdict.riskFlags,
      hasRisks: cachedVerdict.hasRisks,
      fromCache: true,
      isFreeBasic: false,
      ...(cachedVerdict.hasRisks ? { deepReportUpsell: { url: `/trust/${addr}`, priceUsdc: X402_DEEP_PRICE_USDC } } : {}),
    };
  }

  // ── Step 2: decide whether to trigger — AC-E4 (shouldRunPrecheck) ──────
  const trigger = shouldRunPrecheck(params.isFirstTime, params.amountUsd);
  if (!trigger) {
    // Below threshold + non-first-time: no check, no charge
    return {
      counterparty: addr,
      riskFlags: [],
      hasRisks: false,
      fromCache: false,
      isFreeBasic: true,
    };
  }

  // ── Step 3: determine free-tier status — AC-E5 ──────────────────────────
  let freeReason: FreeBasicTierReason | null = null;
  if (!params.buyerHasUsdc) {
    // Edge case (b): buyer holds no USDC, only non-USDC rail token
    freeReason = "no_usdc_for_fee";
  } else if (params.buyerUsdcBalance !== null) {
    // Edge case (a): exact-balance check when we know the USDC balance
    freeReason = isFreeBasicEdgeCase(params.buyerUsdcBalance, params.amountUsd, params.buyerHasUsdc);
  }
  const isFreeBasic = freeReason !== null;

  // ── Step 4: run trust data + risk flags — AC-E2 basic check ─────────────
  // Hard timeout (AC-E1): gatherTrustData makes RPC + Basescan calls that can
  // stall for tens of seconds.  Race against PRECHECK_TIMEOUT_MS so a slow
  // upstream can never 504 the escrow action.
  let riskFlags: RiskFlag[] = [];
  try {
    const timeoutP = new Promise<never>((_, reject) =>
      setTimeout(() => reject(new Error("precheck_timeout")), PRECHECK_TIMEOUT_MS),
    );
    riskFlags = await Promise.race([
      (async () => {
        const trustData = await gatherTrustData(addr);
        return computeRiskFlags(addr, trustData);
      })(),
      timeoutP,
    ]);
  } catch {
    // Data error or timeout: degrade silently — never block the lock (AC-E1 / AC-E5 principle)
    logEscrowPrecheckCall(params.escrowId, addr, true, "trust_data_error").catch(() => {});
    return {
      counterparty: addr,
      riskFlags: [],
      hasRisks: false,
      fromCache: false,
      isFreeBasic: true,
    };
  }

  const hasRisks = riskFlags.length > 0;

  // ── Step 5: write to cache (7-day TTL) — AC-E4 ───────────────────────────
  kv.set(cacheKey, { riskFlags, hasRisks, cachedAt: new Date().toISOString() } satisfies CachedVerdict, {
    ex: TRUST_PRECHECK_TTL_SEC,
  }).catch(() => {});

  // ── Step 6: log internal-use settlement record — AC-E3(a) ────────────────
  logEscrowPrecheckCall(params.escrowId, addr, isFreeBasic, freeReason ?? undefined).catch(() => {});

  return {
    counterparty: addr,
    riskFlags,
    hasRisks,
    fromCache: false,
    isFreeBasic,
    ...(freeReason ? { degradationReason: freeReason } : {}),
    ...(hasRisks ? { deepReportUpsell: { url: `/trust/${addr}`, priceUsdc: X402_DEEP_PRICE_USDC } } : {}),
  };
}
