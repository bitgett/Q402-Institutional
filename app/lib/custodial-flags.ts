/**
 * Feature flags for custodial (email-identity) Agent Wallet onboarding.
 *
 * Phase 1 (onboarding) uses a NEXT_PUBLIC flag so the client dashboard and
 * the server /ensure endpoint read the SAME build-time value — they must
 * agree on whether custodial mode is active. Toggling requires a redeploy
 * (NEXT_PUBLIC is inlined at build), which is the intended staged-rollout
 * gate: ship the code dark, verify on a preview, then flip + redeploy.
 *
 * Phase 2 (self-custody migration) is server-only, so it uses a plain
 * runtime env var that flips WITHOUT a redeploy — letting us disable the
 * key-re-encryption path instantly if anything looks wrong in prod.
 */

function truthy(v: string | undefined): boolean {
  return v === "1" || v === "true";
}

/** Phase 1 gate — custodial onboarding + custodial dashboard. Build-time. */
export function custodialOnboardingEnabled(): boolean {
  return truthy(process.env.NEXT_PUBLIC_CUSTODIAL_ONBOARDING_ENABLED);
}

/** Phase 2 gate — self-custody re-key migration on wallet-bind. Runtime. */
export function custodialMigrationEnabled(): boolean {
  return truthy(process.env.CUSTODIAL_MIGRATION_ENABLED);
}
