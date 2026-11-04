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
// The KBW 2026 event ended 2026-09-29; /event now renders the "Event ended" page.
export const EVENT_MODE = false;

/**
 * New Q staking through the Agent Wallet. Quack AI closed new staking at the
 * contract level (team topic 2026-11-04): existing positions keep earning and
 * can still be unstaked, but a new stake would revert and burn relayer gas.
 * Off = the dashboard shows only Unstake and the API refuses action "stake".
 */
export const QUACK_NEW_STAKING_OPEN = false;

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

/** KBW 2026 in-person event details — real values, no placeholders. */
export const KBW_EVENT_NAME = "Han River Sunset · The Next Onchain Economy";
export const KBW_EVENT_DATETIME = "2026-09-29 (Tue) 16:00–19:00 KST";
export const KBW_EVENT_LOCATION = "VIEW376 카페 · Apgujeong-dong 376-1, Gangnam, Seoul";
export const KBW_EVENT_RSVP_URL = "https://luma.com/w4cjeate";

/**
 * Free-trial parameters — independent of EVENT_MODE so the trial program
 * itself keeps working after the event-page visibility flips off. The
 * 30 days × 500 TX shape matches the plan's no-friction onboarding
 * pitch and the paid 30-day subscription window.
 */
export const TRIAL_DURATION_DAYS = 30;
export const TRIAL_CREDITS = 500;
export const TRIAL_PLAN_NAME = "trial";

/**
 * Avalanche (AVAX) trial activity window.
 * The 7-day trial agreement with Avalanche expired; eligibility has ended.
 * UTC equivalents used for code comparisons:
 *   Start (inclusive):  2026-08-04T00:00:00.000Z
 *   End (exclusive):    2026-08-11T00:00:00.000Z
 *
 * Preserved as a closed window for audit; current time is always past the end.
 */
export const AVAX_TRIAL_START_UTC = new Date("2026-08-04T00:00:00.000Z");
export const AVAX_TRIAL_END_EXCLUSIVE_UTC = new Date("2026-08-11T00:00:00.000Z");

/**
 * Mantle limited-time trial activity window (AC-8).
 * Activity period: 2026-08-21 00:00 ~ 2026-08-28 23:59 (UTC+9).
 * UTC equivalents used for code comparisons:
 *   Start (inclusive):  2026-08-21 00:00 UTC+9 = 2026-08-20T15:00:00Z
 *   End (exclusive):    2026-08-29 00:00 UTC+9 = 2026-08-28T15:00:00Z
 *   Last valid second:  2026-08-28 23:59:59 UTC+9 = 2026-08-28T14:59:59Z
 */
export const MANTLE_TRIAL_START_UTC = new Date("2026-08-20T15:00:00.000Z");
export const MANTLE_TRIAL_END_EXCLUSIVE_UTC = new Date("2026-08-28T15:00:00.000Z");

/**
 * Anti-abuse rollback switch (AC-5..8). All new trial guards sit behind this
 * single flag. Set ANTI_ABUSE_ENABLED=false in Vercel env to roll back all
 * guards at once without a code deploy.
 */
export const ANTI_ABUSE_ENABLED = process.env.ANTI_ABUSE_ENABLED !== "false";

/** AC-5: max successful trial activations per IP per 24-hour rolling window. */
export const TRIAL_IP_SUCCESS_LIMIT = 3;

/**
 * AC-7: fresh-wallet + IP combined threshold. A fresh wallet (no prior Q402
 * subscription) is still allowed through alone, but blocks when the same IP
 * has already succeeded at least this many times in the 24-hour window.
 */
export const TRIAL_IP_FRESH_COMBINED_THRESHOLD = 2;

/**
 * AC-6: global velocity circuit-breaker thresholds (per 60-minute window).
 * SOFT: ops alert (optional throttle). HARD: auto-pause issuance + alert.
 * Baseline from the 2026-07-24 pulse: 162 activations in 63 min (~154/hr).
 */
export const TRIAL_GLOBAL_SOFT_THRESHOLD = 40;
export const TRIAL_GLOBAL_HARD_THRESHOLD = 120;

/**
 * AC-9: code-level comped wallet allowlist. Addresses in this set always
 * satisfy hasMultichainScope() regardless of subscription state, plan, or
 * pool balance. Format: lowercase hex (lookup is case-insensitive).
 * Use for internal demo / regression accounts only — not for revenue grants.
 */
export const COMPED_WALLETS: ReadonlySet<string> = new Set([
  "0xc79a25a96f64d9bd00630b1c946bbfb25dc3e5cd",
]);

/**
 * AC-8: disposable / one-time email domain blacklist. Verified-email trial
 * activations whose domain appears here are rejected before credits are
 * issued. Domains are matched case-insensitively against the right side
 * of the @ sign.
 */
export const DISPOSABLE_EMAIL_DOMAINS: ReadonlySet<string> = new Set([
  "mailinator.com",
  "guerrillamail.com",
  "guerrillamailblock.com",
  "grr.la",
  "sharklasers.com",
  "throwaway.email",
  "yopmail.com",
  "yopmail.fr",
  "tempmail.com",
  "10minutemail.com",
  "10minutemail.net",
  "spam4.me",
  "trashmail.com",
  "trashmail.me",
  "dispostable.com",
  "maildrop.cc",
  "getnada.com",
  "burnermail.io",
  "fakeinbox.com",
  "spamgourmet.com",
  "mailnull.com",
  "mintemail.com",
  "tempr.email",
  "discard.email",
  "spamfree24.org",
  "byom.de",
  "nwldx.com",
  "zetmail.com",
]);
