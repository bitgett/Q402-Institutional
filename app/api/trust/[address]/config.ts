/**
 * Rate-limit constants for the /trust/{address} public report endpoints.
 * Kept separate from route.ts so they can be imported by tests without
 * triggering Next.js's "invalid Route export field" type error.
 *
 * AC-B5: threshold values are defined here and referenced in PR description.
 * Source: app/api/trust/[address]/config.ts
 */

/** Max requests per IP per window for the free public trust report endpoint. */
export const TRUST_PAGE_RL_LIMIT = 30;

/** Rate-limit window in seconds. */
export const TRUST_PAGE_RL_WINDOW = 60;
