/**
 * preview-guard.ts — server-side gate for the E2E test-session escape hatch.
 *
 * This module is the ONLY authorised place to read VERCEL_ENV for the purpose
 * of enabling the test-session endpoint. Centralised here so:
 *   (a) the production guard can be unit-tested in isolation, and
 *   (b) no ad-hoc VERCEL_ENV reads scatter across the codebase.
 *
 * Guard logic (fail-closed by default):
 *   - VERCEL_ENV=production → disabled. ALWAYS. Even if the secret is set.
 *   - E2E_TEST_SESSION_SECRET unset → disabled.
 *   - VERCEL_ENV=preview or VERCEL_ENV=development → enabled.
 *   - VERCEL_ENV unset + NODE_ENV=development → enabled (local dev server).
 *   - Everything else → disabled.
 *
 * The secret comparison in the route MUST use timingSafeEqual (crypto), not ===.
 * The secret is NEVER logged on any code path (success or failure).
 */

export type GuardResult = "enabled" | "disabled";

/**
 * Returns "enabled" only on an explicitly non-production environment with the
 * secret configured. All other cases return "disabled" (fail-closed).
 *
 * Reads process.env at call time — safe to call on every request.
 * Must be called server-side only (no browser bundle import).
 */
export function previewGuard(): GuardResult {
  // Hard block: production is ALWAYS disabled, even if the secret is set.
  if (process.env.VERCEL_ENV === "production") return "disabled";

  // Secret must be present for the endpoint to operate.
  if (!process.env.E2E_TEST_SESSION_SECRET) return "disabled";

  // Explicit Vercel non-production environments.
  if (
    process.env.VERCEL_ENV === "preview" ||
    process.env.VERCEL_ENV === "development"
  ) {
    return "enabled";
  }

  // Local dev server: VERCEL_ENV is unset but Next.js sets NODE_ENV=development.
  if (!process.env.VERCEL_ENV && process.env.NODE_ENV === "development") {
    return "enabled";
  }

  // Unknown / unset environment — fail closed.
  return "disabled";
}

// ── Synthetic identity constants ──────────────────────────────────────────────

/** Fixed synthetic email for the test identity. Never a real user account. */
export const SYNTHETIC_EMAIL = "e2e-test@q402.internal";

/**
 * Marker wallet for the synthetic identity.
 *
 * Derived as: last 20 bytes of SHA-256("Q402 e2e synthetic identity marker wallet v1"),
 * then EIP-55 checksummed. This address has NO known private key — deriving the secp256k1
 * private key from an arbitrary 20-byte address requires breaking ECDLP, which is
 * computationally infeasible. The derivation string is public so the address is auditable.
 * Never fund or sign from this address; it exists solely as an identity marker.
 */
export const SYNTHETIC_MARKER_WALLET =
  "0x9144CCe3Dbb0E8ed03B848798a9f52bdC1568984";

/**
 * Static synthetic sandbox API key.
 *
 * Format: q402_test_ + 48 hex chars (identical to generateSandboxKey output shape).
 * This key's KV record is written at each mint call with TTL = SESSION_TTL_SEC,
 * so it expires with the session and creates no durable state (AC-11).
 * isSandbox=true on the record ensures relay routes this to sandbox mode (AC-9).
 */
export const SYNTHETIC_SANDBOX_KEY =
  "q402_test_e2e000000000000000000000000000000000000000000000";

/** Returns true when the email belongs to the synthetic test identity. */
export function isSyntheticEmail(email: string): boolean {
  return email.toLowerCase() === SYNTHETIC_EMAIL;
}
