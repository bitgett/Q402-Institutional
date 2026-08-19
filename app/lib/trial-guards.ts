/**
 * trial-guards.ts — pure anti-abuse helpers for the trial activation path.
 *
 * Exported as pure functions so unit tests can exercise them directly
 * without importing server-only route handlers that carry @vercel/kv and
 * other Next.js server-only dependencies.
 */
import type { Subscription } from "@/app/lib/db";
import {
  ANTI_ABUSE_ENABLED,
  TRIAL_IP_FRESH_COMBINED_THRESHOLD,
  DISPOSABLE_EMAIL_DOMAINS,
  AVAX_TRIAL_START_UTC,
  AVAX_TRIAL_END_EXCLUSIVE_UTC,
  MANTLE_TRIAL_START_UTC,
  MANTLE_TRIAL_END_EXCLUSIVE_UTC,
} from "@/app/lib/feature-flags";

/**
 * AC-7: classify whether a wallet is "fresh" to Q402.
 *
 * A wallet with no prior subscription record has never interacted with the
 * Q402 relay and is treated as fresh. This is a WEIGHTING signal only —
 * a single fresh wallet always passes; the signal is combined with IP
 * velocity by isFreshVelocityBlocked().
 */
export function classifyWalletFreshness(
  existing: Subscription | null,
): "fresh" | "seen" {
  return existing === null ? "fresh" : "seen";
}

/**
 * AC-7 combined check: fresh wallet + IP success count at or above the
 * combined threshold → block. A single fresh wallet (ipSuccessCount=0)
 * always passes so legitimate new developers are never blocked alone.
 *
 * Returns false when ANTI_ABUSE_ENABLED is off (rollback switch).
 */
export function isFreshVelocityBlocked(
  freshness: "fresh" | "seen",
  ipSuccessCount: number,
): boolean {
  if (!ANTI_ABUSE_ENABLED) return false;
  return freshness === "fresh" && ipSuccessCount >= TRIAL_IP_FRESH_COMBINED_THRESHOLD;
}

/**
 * AC-8: returns true when the email's domain is on the disposable-address
 * blacklist. Only verified emails (from the session cookie) trigger this
 * check — unverified body.email values are never passed here.
 */
export function isDisposableEmailDomain(email: string): boolean {
  const domain = email.split("@")[1]?.toLowerCase() ?? "";
  return DISPOSABLE_EMAIL_DOMAINS.has(domain);
}

/**
 * AC-1: Returns true when `chain` is eligible for trial-key relay at `atTime`.
 *
 * Permanent trial chains: "bnb", "base" — always allowed, no time gate.
 * Ended trial chain: "avax" — trial window 2026-08-04~08-11 (UTC) has elapsed;
 *   eligibility is preserved as a closed window for audit, pattern mirrors Mantle.
 * Limited-time trial chain: "mantle" — allowed only within the activity window
 *   2026-08-21 00:00 ~ 2026-08-28 23:59 (UTC+9); stored as UTC constants
 *   MANTLE_TRIAL_START_UTC (inclusive) and MANTLE_TRIAL_END_EXCLUSIVE_UTC (exclusive).
 *
 * All callers should use this function as the single source of truth for
 * chain eligibility across relay, send, and clear-delegation routes.
 */
export function isTrialChainAllowed(chain: string, atTime: Date = new Date()): boolean {
  if (chain === "bnb" || chain === "base") return true;
  if (chain === "avax") {
    return atTime >= AVAX_TRIAL_START_UTC && atTime < AVAX_TRIAL_END_EXCLUSIVE_UTC;
  }
  if (chain === "mantle") {
    return atTime >= MANTLE_TRIAL_START_UTC && atTime < MANTLE_TRIAL_END_EXCLUSIVE_UTC;
  }
  return false;
}
