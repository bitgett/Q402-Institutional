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
