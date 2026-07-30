/**
 * feature-flags.ts
 *
 * Build-time feature constants. Reversibility comes from git —
 * Vercel can swap branches without a code revert.
 *
 * If you need a runtime toggle, swap a constant for
 * `process.env.NEXT_PUBLIC_*` *but* keep the import surface identical
 * so callers don't have to change.
 */

/**
 * EVENT_MODE — toggles the dedicated `/event` page that hosts the free-
 * trial signup + event narrative. The main landing, relay route, SDK,
 * MCP server, and UI all stay on the full 12-chain + RLUSD matrix
 * regardless of this flag.
 *
 * When EVENT_MODE is true:
 *   - /event renders the event page (Hero CTA stack, trial activation,
 *     Google / Email / Wallet signup, event marketing copy)
 *   - Navbar adds an "Event" link pointing at /event
 *
 * When EVENT_MODE is false:
 *   - /event returns a small "Event ended — multichain back to normal"
 *     page (no 404 so any stale shared links still resolve gracefully)
 *   - Navbar omits the Event link
 *
 * The free-trial backend (`/api/trial/activate`, sessions, email magic
 * link, Google OAuth) is independent of this flag — the trial program
 * itself stays callable; this flag only controls promotion.
 *
 * Legacy export name `BNB_FOCUS_MODE` is kept as an alias for the
 * handful of test files that still import it, but new code should
 * prefer `EVENT_MODE`.
 */
// Free-trial event promotion is OFF — the event ended. This hides the Navbar
// "Free trial" pill, the mobile Event link, and degrades /event to a graceful
// "event ended" placeholder. The trial BACKEND (grants, /api/trial/activate,
// a2mcp key, the public /pay relay) stays fully callable — this flag only
// controls user-facing promotion, which is exactly what we want removed.
export const EVENT_MODE = false;

/**
 * Optional BNB-only narrowing of the relay/SDK/MCP chain matrix. When
 * true, every non-BNB chain's supportedTokens collapses to [] and the
 * matching server-side guards reject non-BNB calls. Currently disabled;
 * the constant is still exported so existing source-grep tests that
 * look for the symbol resolve cleanly.
 */
export const BNB_FOCUS_MODE = false;
export const BNB_FOCUS_REJECTION_MESSAGE = "";

export function getSprintAllowedChains(): readonly string[] {
  return [];
}

export function getSprintAllowedTokens(chain: string): readonly string[] {
  void chain;
  return ["USDC", "USDT", "RLUSD"];
}

/**
 * Free-trial parameters — independent of EVENT_MODE so the trial program
 * itself keeps working after the event-page visibility flips off. The
 * 30 days × 2,000 TX shape matches the plan's no-friction onboarding
 * pitch and the paid 30-day subscription window.
 */
export const TRIAL_DURATION_DAYS = 30;
export const TRIAL_CREDITS = 2_000;
export const TRIAL_PLAN_NAME = "trial";

/**
 * FREE_TIER_FULL_ACCESS — the Free Trial event has ended and, for now, every
 * account gets full access to ALL features + ALL chains (no paywall). Runtime
 * env flag (server-side) so the test suite keeps the paid-gating behavior by
 * default and production opts in. When ON:
 *   - hasMultichainScope() returns true for any provisioned account, unlocking
 *     the 12-chain matrix, the 10-wallet cap, and batch/bridge/yield/stake/
 *     recurring/redstone for everyone.
 *   - the agentic-send trial "BNB-only" restriction is dropped.
 * Q402 still sponsors gas ONLY on BNB; non-BNB gas comes from the user's own
 * Gas Tank, and the per-wallet daily USD caps stay, so free gas exposure stays
 * bounded. The strict cash-payment check (isCashPaidSubscription) is untouched,
 * so billing + paid-expiry math still apply only to real payers. Monetization
 * returns later via a recurring/escrow/bridge paywall. Set FREE_TIER_FULL_ACCESS=1.
 */
export function freeTierFullAccess(): boolean {
  return (
    process.env.FREE_TIER_FULL_ACCESS === "1" ||
    process.env.FREE_TIER_FULL_ACCESS === "true"
  );
}
