/**
 * base-permanent-trial.test.ts
 *
 * AC-B1..B2 coverage for adding Base as a permanent trial chain (SCA-459).
 *
 *   AC-B1  isTrialChainAllowed adds base to the permanent set (like bnb);
 *           base returns true at any time, no window comparison.
 *   AC-B2  relay, send, and clear-delegation routes no longer gate on base;
 *           error messages list BNB Chain, Base, and Mantle as trial-eligible.
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { isTrialChainAllowed } from "../app/lib/trial-guards";

const ROOT = resolve(__dirname, "..");

// Reference times — base must be allowed at all of them
const FAR_PAST   = new Date("2020-01-01T00:00:00.000Z");
const NOW        = new Date("2026-08-19T00:00:00.000Z");
const FAR_FUTURE = new Date("2030-12-31T23:59:59.999Z");

// ── AC-B1: base is permanently allowed ───────────────────────────────────────

describe("AC-B1: base is a permanent trial chain (no time gate)", () => {
  it("isTrialChainAllowed('base') returns true with default atTime", () => {
    expect(isTrialChainAllowed("base")).toBe(true);
  });

  it("isTrialChainAllowed('base', far-past) returns true", () => {
    expect(isTrialChainAllowed("base", FAR_PAST)).toBe(true);
  });

  it("isTrialChainAllowed('base', now) returns true", () => {
    expect(isTrialChainAllowed("base", NOW)).toBe(true);
  });

  it("isTrialChainAllowed('base', far-future) returns true", () => {
    expect(isTrialChainAllowed("base", FAR_FUTURE)).toBe(true);
  });

  it("trial-guards.ts uses chain === 'bnb' || chain === 'base' return true pattern", () => {
    const src = readFileSync(resolve(ROOT, "app", "lib", "trial-guards.ts"), "utf8");
    // base must be in the permanent (unconditional return true) branch
    expect(src).toMatch(/chain\s*===\s*["']base["']/);
    // base must NOT use window comparisons
    expect(src).not.toMatch(/BASE_TRIAL_START/);
    expect(src).not.toMatch(/BASE_TRIAL_END/);
  });

  it("JSDoc in trial-guards.ts mentions base as a permanent trial chain", () => {
    const src = readFileSync(resolve(ROOT, "app", "lib", "trial-guards.ts"), "utf8");
    expect(src).toMatch(/base.*permanent|permanent.*base/i);
  });

  it("bnb remains permanently allowed (regression guard)", () => {
    expect(isTrialChainAllowed("bnb", FAR_PAST)).toBe(true);
    expect(isTrialChainAllowed("bnb", NOW)).toBe(true);
    expect(isTrialChainAllowed("bnb", FAR_FUTURE)).toBe(true);
  });

  it("avax is still ended (regression guard)", () => {
    expect(isTrialChainAllowed("avax", NOW)).toBe(false);
  });

  it("non-trial chains are still rejected (regression guard)", () => {
    expect(isTrialChainAllowed("eth", NOW)).toBe(false);
    expect(isTrialChainAllowed("arbitrum", NOW)).toBe(false);
    expect(isTrialChainAllowed("scroll", NOW)).toBe(false);
  });
});

// ── AC-B2: three trial-gate error messages updated ───────────────────────────

describe("AC-B2: relay, send, clear-delegation error messages include Base", () => {
  const RELAY_SRC = readFileSync(
    resolve(ROOT, "app", "api", "relay", "route.ts"),
    "utf8",
  );
  const SEND_SRC = readFileSync(
    resolve(ROOT, "app", "api", "wallet", "agentic", "send", "route.ts"),
    "utf8",
  );
  const CLEAR_SRC = readFileSync(
    resolve(ROOT, "app", "api", "wallet", "agentic", "clear-delegation", "route.ts"),
    "utf8",
  );

  it("relay route generic error message mentions Base as trial-eligible", () => {
    // The fallback (non-avax) message must list Base alongside BNB and Mantle
    expect(RELAY_SRC).toMatch(/BNB Chain, Base/);
  });

  it("relay route error comment mentions Base as permanent", () => {
    expect(RELAY_SRC).toMatch(/Base.*permanently|permanently.*Base/);
  });

  it("relay route still gates on isTrialChainAllowed (not hardcoded chain list)", () => {
    expect(RELAY_SRC).toMatch(/!isTrialChainAllowed\(chain\)/);
  });

  it("relay route preserves TRIAL_BNB_ONLY code for backward compatibility", () => {
    expect(RELAY_SRC).toMatch(/TRIAL_BNB_ONLY/);
  });

  it("send route generic error message mentions Base as trial-eligible", () => {
    expect(SEND_SRC).toMatch(/BNB Chain, Base/);
  });

  it("send route still gates on isTrialChainAllowed (regression guard)", () => {
    expect(SEND_SRC).toMatch(/isTrialChainAllowed/);
  });

  it("send route preserves TRIAL_BNB_ONLY code for backward compatibility", () => {
    expect(SEND_SRC).toMatch(/TRIAL_BNB_ONLY/);
  });

  it("clear-delegation route error message mentions Base as trial-eligible", () => {
    expect(CLEAR_SRC).toMatch(/BNB Chain, Base/);
  });

  it("clear-delegation route still gates on isTrialChainAllowed (regression guard)", () => {
    expect(CLEAR_SRC).toMatch(/isTrialChainAllowed/);
  });

  it("clear-delegation route preserves avax exemption (chain !== 'avax')", () => {
    expect(CLEAR_SRC).toMatch(/chain\s*!==\s*["']avax["']/);
  });

  it("clear-delegation route preserves TRIAL_BNB_ONLY code for backward compatibility", () => {
    expect(CLEAR_SRC).toMatch(/TRIAL_BNB_ONLY/);
  });
});
