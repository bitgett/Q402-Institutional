/**
 * Shared input validation helpers for governance analysis endpoints.
 * Imported by both /api/governance/analyze and /api/x402/governance/analyze
 * to prevent validation drift between the two routes.
 */

/** True iff v is an integer in [0, 100]. */
export function isIntegerInRange(v: unknown): v is number {
  return typeof v === "number" && Number.isInteger(v) && v >= 0 && v <= 100;
}
