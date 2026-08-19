/**
 * trust-precheck-policy.ts — single-source trust-precheck trigger and cache policy.
 *
 * Both the escrow-embedded pre-check (workflow E, Q402-Institutional) and the
 * client pre-check defaults (workflow D, q402-mcp) must use the SAME trigger
 * threshold and cache TTL.  This module is the canonical source for
 * Q402-Institutional.  The q402-mcp repo imports equivalent constants from its
 * own copy — PR descriptions for both D and E cite lines from each repo to
 * prove alignment (single source within each repo, matched across repos).
 *
 * AC-E4 (single-source requirement): escrow-trust-precheck.ts imports ONLY from
 * this module for trigger and cache policy — no local re-definitions allowed.
 */

// ─── Trigger policy ──────────────────────────────────────────────────────────

/** USD amount at or above which a precheck fires regardless of prior history. */
export const TRUST_PRECHECK_AMOUNT_THRESHOLD_USD = 1.0;

/**
 * Whether the pre-check should fire for this interaction.
 *
 * Fires when EITHER:
 *   - it is the first interaction with this counterparty (no cached verdict), OR
 *   - the transfer amount meets or exceeds the $1 threshold.
 *
 * If neither condition holds the caller MUST skip the check entirely (no charge,
 * no cache write).
 */
export function shouldRunPrecheck(isFirstTime: boolean, amountUsd: number): boolean {
  return isFirstTime || amountUsd >= TRUST_PRECHECK_AMOUNT_THRESHOLD_USD;
}

// ─── Cache policy ─────────────────────────────────────────────────────────────

/** Verdict cache lifetime in milliseconds (7 days). */
export const TRUST_PRECHECK_TTL_MS = 7 * 24 * 60 * 60 * 1000;

/** Verdict cache lifetime in seconds (for KV `ex` option). */
export const TRUST_PRECHECK_TTL_SEC = Math.floor(TRUST_PRECHECK_TTL_MS / 1000);

/** KV key for the cached trust-check verdict for a given counterparty address. */
export function precheckVerdictCacheKey(counterparty: string): string {
  return `precheck:verdict:${counterparty.toLowerCase()}`;
}

// ─── Fee ─────────────────────────────────────────────────────────────────────

/** Trust-check fee in USDC (human units). AC-PRICE: $0.02. */
export const TRUST_PRECHECK_FEE_USDC = 0.02;

// ─── Free-basic-tier edge case detection ─────────────────────────────────────

/**
 * Reason codes for the two edge cases that trigger a free basic verdict
 * fallback instead of a paid check (AC-D4 / AC-E5).
 *
 *  "insufficient_fee_balance"
 *    Wallet balance covers the main transfer amount but NOT main + $0.02 fee.
 *    (Edge case (a):余额够主转账不够手续费.)
 *
 *  "no_usdc_for_fee"
 *    Buyer holds no USDC at all — only non-USDC rail-supported tokens such as
 *    USDT.  Cannot pay the $0.02 fee on the x402 payment rail.
 *    (Edge case (b): 持非 USDC rail 代币无 USDC.)
 */
export type FreeBasicTierReason = "insufficient_fee_balance" | "no_usdc_for_fee";

/**
 * Determine whether a free basic verdict fallback applies.
 *
 * Returns the reason code if a free-tier edge case applies, or `null` when the
 * buyer can afford the standard paid check.
 *
 * IMPORTANT: trial users WITH USDC pay normally (the trial-blanket-free rule has
 * been removed per the 2026-08-14 Lynn refinement).  This function only checks
 * the two balance-edge cases.
 *
 * @param usdcBalance        Buyer's total USDC balance on the payment rail (human
 *                           units, e.g. 0.05 for 50000 atomic).
 * @param transferAmountUsdc Main escrow transfer amount expressed in USDC-equivalent
 *                           USD (1:1 for USDC; for USDT treat as equivalent).
 * @param hasUsdc            Whether the buyer holds ANY USDC (even a fraction).
 */
export function isFreeBasicEdgeCase(
  usdcBalance: number,
  transferAmountUsdc: number,
  hasUsdc: boolean,
): FreeBasicTierReason | null {
  // (b) No USDC at all — cannot pay the x402 fee regardless of USDT holdings.
  if (!hasUsdc) return "no_usdc_for_fee";
  // (a) Balance covers the main transfer but not transfer + $0.02 fee.
  if (usdcBalance >= transferAmountUsdc && usdcBalance < transferAmountUsdc + TRUST_PRECHECK_FEE_USDC) {
    return "insufficient_fee_balance";
  }
  return null;
}
