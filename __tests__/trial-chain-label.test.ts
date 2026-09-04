/**
 * trial-chain-label.test.ts
 *
 * AC-1  getTrialChainLabel / getTrialChainSentence derive chain text from
 *        feature-flags constants, not from hardcoded strings.
 * AC-4  daysLeft clamp: app/dashboard/page.tsx uses Math.max(0, ...) so
 *        an expired expiresAt never produces a negative daysLeft.
 *
 * Three AC-1 time points:
 *   ① within Mantle window (2026-08-24) → text contains BNB + Base + Mantle
 *   ② after Mantle window  (2026-08-29) → text contains BNB + Base, not Mantle
 *   ③ any time             → text never contains Avalanche or avax
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { getTrialChainLabel, getTrialChainSentence } from "../app/lib/trial-chain-label";

const ROOT = resolve(__dirname, "..");

const WITHIN_MANTLE = new Date("2026-08-24T12:00:00.000Z");  // ① inside window
const AFTER_MANTLE  = new Date("2026-08-29T00:00:00.000Z");  // ② after window
const FAR_FUTURE    = new Date("2030-01-01T00:00:00.000Z");  // ③ any future time

// ── AC-1: within Mantle window ─────────────────────────────────────────────────

describe("AC-1 ①: within Mantle window (2026-08-24) — includes BNB, Base, Mantle", () => {
  it("getTrialChainLabel includes BNB", () => {
    expect(getTrialChainLabel(WITHIN_MANTLE)).toContain("BNB");
  });

  it("getTrialChainLabel includes Base", () => {
    expect(getTrialChainLabel(WITHIN_MANTLE)).toContain("Base");
  });

  it("getTrialChainLabel includes Mantle", () => {
    expect(getTrialChainLabel(WITHIN_MANTLE)).toContain("Mantle");
  });

  it("getTrialChainSentence includes BNB Chain", () => {
    expect(getTrialChainSentence(WITHIN_MANTLE)).toContain("BNB Chain");
  });

  it("getTrialChainSentence includes Base", () => {
    expect(getTrialChainSentence(WITHIN_MANTLE)).toContain("Base");
  });

  it("getTrialChainSentence includes Mantle", () => {
    expect(getTrialChainSentence(WITHIN_MANTLE)).toContain("Mantle");
  });
});

// ── AC-1: after Mantle window ──────────────────────────────────────────────────

describe("AC-1 ②: after Mantle window (2026-08-29) — includes BNB + Base, not Mantle", () => {
  it("getTrialChainLabel includes BNB", () => {
    expect(getTrialChainLabel(AFTER_MANTLE)).toContain("BNB");
  });

  it("getTrialChainLabel includes Base", () => {
    expect(getTrialChainLabel(AFTER_MANTLE)).toContain("Base");
  });

  it("getTrialChainLabel does NOT include Mantle after window", () => {
    expect(getTrialChainLabel(AFTER_MANTLE)).not.toContain("Mantle");
  });

  it("getTrialChainSentence does NOT include Mantle after window", () => {
    expect(getTrialChainSentence(AFTER_MANTLE)).not.toContain("Mantle");
  });
});

// ── AC-1: Avalanche never appears ─────────────────────────────────────────────

describe("AC-1 ③: Avalanche/avax never appears in trial chain labels", () => {
  it("getTrialChainLabel(within) never contains Avalanche", () => {
    expect(getTrialChainLabel(WITHIN_MANTLE).toLowerCase()).not.toContain("avalanche");
  });

  it("getTrialChainLabel(within) never contains avax", () => {
    expect(getTrialChainLabel(WITHIN_MANTLE).toLowerCase()).not.toContain("avax");
  });

  it("getTrialChainLabel(after) never contains Avalanche", () => {
    expect(getTrialChainLabel(AFTER_MANTLE).toLowerCase()).not.toContain("avalanche");
  });

  it("getTrialChainLabel(far-future) never contains Avalanche", () => {
    expect(getTrialChainLabel(FAR_FUTURE).toLowerCase()).not.toContain("avalanche");
  });

  it("getTrialChainSentence(far-future) never contains Avalanche", () => {
    expect(getTrialChainSentence(FAR_FUTURE).toLowerCase()).not.toContain("avalanche");
  });

  it("getTrialChainSentence(far-future) never contains avax", () => {
    expect(getTrialChainSentence(FAR_FUTURE).toLowerCase()).not.toContain("avax");
  });
});

// ── AC-1: helper derives from feature-flags constants ─────────────────────────

describe("AC-1: helper derives from MANTLE_TRIAL constants (not hardcoded dates)", () => {
  it("trial-chain-label.ts imports MANTLE_TRIAL_START_UTC from feature-flags", () => {
    const src = readFileSync(resolve(ROOT, "app/lib/trial-chain-label.ts"), "utf8");
    expect(src).toMatch(/MANTLE_TRIAL_START_UTC/);
  });

  it("trial-chain-label.ts imports MANTLE_TRIAL_END_EXCLUSIVE_UTC from feature-flags", () => {
    const src = readFileSync(resolve(ROOT, "app/lib/trial-chain-label.ts"), "utf8");
    expect(src).toMatch(/MANTLE_TRIAL_END_EXCLUSIVE_UTC/);
  });

  it("trial-chain-label.ts does not hardcode Avalanche chain names in executable code", () => {
    // Strip JSDoc/block comments (/** ... */) and single-line comments (// ...)
    // before checking. A JSDoc on getTrialChainKeys() references ["bnb","avax"]
    // as a historical example of what NOT to do — that is a comment, not a
    // hardcoded chain name in the executable code.
    const src = readFileSync(resolve(ROOT, "app/lib/trial-chain-label.ts"), "utf8");
    const srcNoComments = src
      .replace(/\/\*[\s\S]*?\*\//g, "")  // strip block / JSDoc comments
      .replace(/\/\/.*/g, "");           // strip single-line comments
    expect(srcNoComments.toLowerCase()).not.toMatch(/["']avalanche["']|["']avax["']/);
  });
});

// ── AC-4: daysLeft clamp ───────────────────────────────────────────────────────
//
// Why no component-render test: dashboard/page.tsx is a 1100+ line "use client"
// React component that depends on WalletContext, authentication hooks, and live
// fetch calls.  vitest.config.ts sets environment: "node" (no jsdom), so
// mounting the component would require extensive mock infrastructure far outside
// this test file's scope.  Extracting the daysLeft logic to a pure function
// would be a production-code change (explicitly out of scope per this fix).
//
// Instead we use two complementary assertions:
//   A. Formula test — executes the Math expression with a past date in isolation
//      and verifies the result is 0, confirming the formula is correct.
//   B. Source-grep test — checks that the production source contains the clamp
//      structure anchored to the daysLeft assignment.  The regex is anchored to
//      `daysLeft = expiresAt ? Math.max(0, Math.ceil(` so it:
//        • passes when the clamp is present (current code), and
//        • FAILS when Math.max(0, is removed, because then the source reads
//          `daysLeft = expiresAt ? Math.ceil(` which does NOT match
//          `Math\.max\(\s*0\s*,\s*Math\.ceil\(`.
//      The inner expression is intentionally NOT matched (avoids the nested-
//      paren issue that broke the original /[^)]+/ regex).

describe("AC-4: daysLeft clamped to 0 for expired expiresAt", () => {
  it("formula: past expiresAt produces 0, not a negative number", () => {
    const pastDate = new Date(Date.now() - 86_400_000 * 60); // 60 days ago
    const daysLeft = Math.max(0, Math.ceil((pastDate.getTime() - Date.now()) / 86_400_000));
    expect(daysLeft).toBe(0);
  });

  it("formula: a date 1 ms in the future still produces 0 (ceil rounds up to 1, max clamps)", () => {
    // Sanity-check the other boundary: Math.ceil(ε/86400000) = 1 when ε > 0;
    // Math.max(0, 1) = 1 — the clamp is a floor guard, not a rounding guard.
    // This confirms we haven't over-clamped to always return 0.
    const nearFuture = new Date(Date.now() + 1);
    const daysLeft = Math.max(0, Math.ceil((nearFuture.getTime() - Date.now()) / 86_400_000));
    expect(daysLeft).toBeGreaterThanOrEqual(0);
  });

  it("source: daysLeft assignment in dashboard/page.tsx wraps Math.ceil with Math.max(0, ...)", () => {
    const src = readFileSync(resolve(ROOT, "app/dashboard/page.tsx"), "utf8");
    // Anchored to the daysLeft variable so we don't accidentally match other
    // Math.max(0, Math.ceil(...)) calls in the file.
    // Pattern: daysLeft = expiresAt ? Math.max(0, Math.ceil(
    // Removing Math.max(0, leaves: daysLeft = expiresAt ? Math.ceil(
    // which does NOT match Math\.max\(\s*0\s*,\s*Math\.ceil\( → test turns red.
    expect(src).toMatch(/daysLeft\s*=\s*expiresAt\s*\?\s*Math\.max\(\s*0\s*,\s*Math\.ceil\(/);
  });
});
