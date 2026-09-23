// Shared colour-matching primitives used by authed-console-check.mjs and unit tests.
// All functions are pure Node.js (no browser APIs) so they can be imported directly
// by vitest without any browser environment.

/** @type {[number, number, number]} RGB triple for the approved focal yellow #FFDA00. */
export const APPROVED_RGB = /** @type {[number, number, number]} */ ([255, 218, 0]);

/** @type {[number, number, number]} RGB triple for the banned yellow #F5C518. */
export const BANNED_RGB = /** @type {[number, number, number]} */ ([245, 197, 24]);

/**
 * Extract every [r, g, b] triple from a CSS property value string.
 * Handles rgb(), rgba(), and composite values such as box-shadow strings.
 * Alpha is intentionally discarded — matching is RGB-only.
 */
export function extractRgbTriples(value) {
  if (!value) return [];
  const triples = [];
  const RE = /rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)/g;
  let m;
  while ((m = RE.exec(value)) !== null) {
    triples.push([parseInt(m[1], 10), parseInt(m[2], 10), parseInt(m[3], 10)]);
  }
  return triples;
}

/**
 * Returns true when `value` contains the given [r, g, b] triple
 * anywhere in the string (alpha-insensitive).
 *
 * @param {string} value
 * @param {number[]} triple
 */
export function containsTriple(value, triple) {
  const [r, g, b] = triple;
  return extractRgbTriples(value).some(([tr, tg, tb]) => tr === r && tg === g && tb === b);
}

/**
 * Returns 'approved', 'banned', or null for a CSS property value string.
 * Checks APPROVED_RGB first; if not found checks BANNED_RGB.
 */
export function classifyColor(value) {
  if (containsTriple(value, APPROVED_RGB)) return 'approved';
  if (containsTriple(value, BANNED_RGB))   return 'banned';
  return null;
}
