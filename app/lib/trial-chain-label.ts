/**
 * trial-chain-label.ts — derives human-readable trial-chain labels from
 * the authoritative constants in feature-flags.ts.
 *
 * Import these helpers instead of hardcoding chain names in UI copy.
 * All logic mirrors isTrialChainAllowed() in trial-guards.ts (permanent +
 * time-gated sets); only the presentation format differs.
 *
 * Permanent trial chains: BNB, Base.
 * Limited-time trial chain: Mantle (within MANTLE_TRIAL_START/END window).
 * Ended trial chain: Avalanche — never appears in output.
 */
import {
  MANTLE_TRIAL_START_UTC,
  MANTLE_TRIAL_END_EXCLUSIVE_UTC,
} from "@/app/lib/feature-flags";

/** Returns true when Mantle's trial window is active at `atTime`. */
function isMantleActive(atTime: Date): boolean {
  return atTime >= MANTLE_TRIAL_START_UTC && atTime < MANTLE_TRIAL_END_EXCLUSIVE_UTC;
}

/**
 * Short label for badges and chips.
 * e.g. "BNB + Base + Mantle" (within window) or "BNB + Base" (outside window).
 */
export function getTrialChainLabel(atTime: Date = new Date()): string {
  const chains = ["BNB", "Base"];
  if (isMantleActive(atTime)) chains.push("Mantle");
  return chains.join(" + ");
}

/**
 * Full-name sentence fragment for descriptive UI copy.
 * e.g. "BNB Chain + Base + Mantle" or "BNB Chain + Base".
 */
export function getTrialChainSentence(atTime: Date = new Date()): string {
  const parts = ["BNB Chain", "Base"];
  if (isMantleActive(atTime)) parts.push("Mantle");
  return parts.join(" + ");
}
