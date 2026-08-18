/**
 * mantle-trial.test.ts
 *
 * AC-1..6 coverage for the Mantle limited-time trial window.
 *
 *   AC-1  isTrialChainAllowed helper centralises chain-eligibility logic
 *   AC-2  within window: chain=mantle with trial key passes (not rejected)
 *   AC-3  outside window (before + after): chain=mantle is rejected
 *   AC-4  exact boundary moments: inclusive start, inclusive last second,
 *          exclusive post-end
 *   AC-5  mantle trial uses trialApiKey — same shared 500-credit pool
 *   AC-6  bnb and avax are always allowed regardless of time
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import {
  MANTLE_TRIAL_START_UTC,
  MANTLE_TRIAL_END_EXCLUSIVE_UTC,
} from "../app/lib/feature-flags";
import { isTrialChainAllowed } from "../app/lib/trial-guards";

const ROOT = resolve(__dirname, "..");

// AC-2 reference time: well within window (2026-08-24 12:00 UTC)
const WITHIN_WINDOW  = new Date("2026-08-24T12:00:00.000Z");
// AC-3 reference times: just before start / exactly at exclusive end
const BEFORE_WINDOW  = new Date("2026-08-20T14:59:59.999Z");
const AFTER_WINDOW   = new Date("2026-08-28T15:00:00.000Z");

// ── AC-1: centralised helper ──────────────────────────────────────────────────

describe("AC-1: isTrialChainAllowed is the central source-of-truth", () => {
  it("is exported from trial-guards.ts", () => {
    expect(typeof isTrialChainAllowed).toBe("function");
  });

  it("relay/route.ts references isTrialChainAllowed (not raw bnb/avax literals in trial gate)", () => {
    const src = readFileSync(resolve(ROOT, "app", "api", "relay", "route.ts"), "utf8");
    expect(src).toMatch(/isTrialChainAllowed/);
  });

  it("send/route.ts references isTrialChainAllowed in both the subscription gate and apiKey gate", () => {
    const src = readFileSync(
      resolve(ROOT, "app", "api", "wallet", "agentic", "send", "route.ts"),
      "utf8",
    );
    const occurrences = (src.match(/isTrialChainAllowed/g) ?? []).length;
    expect(occurrences).toBeGreaterThanOrEqual(2);
  });

  it("clear-delegation/route.ts references isTrialChainAllowed", () => {
    const src = readFileSync(
      resolve(ROOT, "app", "api", "wallet", "agentic", "clear-delegation", "route.ts"),
      "utf8",
    );
    expect(src).toMatch(/isTrialChainAllowed/);
  });
});

// ── AC-2: within window → mantle allowed ─────────────────────────────────────

describe("AC-2: within window, chain=mantle is trial-eligible", () => {
  it("isTrialChainAllowed('mantle', within-window) returns true", () => {
    expect(isTrialChainAllowed("mantle", WITHIN_WINDOW)).toBe(true);
  });
});

// ── AC-3: outside window → mantle rejected ───────────────────────────────────

describe("AC-3: outside window, chain=mantle is rejected", () => {
  it("isTrialChainAllowed('mantle', before-window) returns false", () => {
    expect(isTrialChainAllowed("mantle", BEFORE_WINDOW)).toBe(false);
  });

  it("isTrialChainAllowed('mantle', after-window) returns false", () => {
    expect(isTrialChainAllowed("mantle", AFTER_WINDOW)).toBe(false);
  });
});

// ── AC-4: exact boundary moments ─────────────────────────────────────────────

describe("AC-4: exact boundary moments", () => {
  it("start boundary 2026-08-20T15:00:00Z (= 2026-08-21 00:00 UTC+9) is inclusive", () => {
    expect(isTrialChainAllowed("mantle", MANTLE_TRIAL_START_UTC)).toBe(true);
  });

  it("last valid second 2026-08-28T14:59:59Z (= 2026-08-28 23:59:59 UTC+9) is inclusive", () => {
    const lastValidSecond = new Date("2026-08-28T14:59:59.000Z");
    expect(isTrialChainAllowed("mantle", lastValidSecond)).toBe(true);
  });

  it("exclusive end 2026-08-28T15:00:00Z (= 2026-08-29 00:00 UTC+9) is outside window", () => {
    expect(isTrialChainAllowed("mantle", MANTLE_TRIAL_END_EXCLUSIVE_UTC)).toBe(false);
  });

  it("one millisecond before start is outside window", () => {
    const oneBeforeStart = new Date(MANTLE_TRIAL_START_UTC.getTime() - 1);
    expect(isTrialChainAllowed("mantle", oneBeforeStart)).toBe(false);
  });

  it("one millisecond after the exclusive end boundary is outside window", () => {
    const oneAfterEnd = new Date(MANTLE_TRIAL_END_EXCLUSIVE_UTC.getTime() + 1);
    expect(isTrialChainAllowed("mantle", oneAfterEnd)).toBe(false);
  });
});

// ── AC-5: mantle uses trialApiKey (shared 500-credit pool) ───────────────────

describe("AC-5: mantle trial uses trialApiKey (same shared pool as bnb/avax)", () => {
  it("send/route.ts apiKey selection uses isTrialChainAllowed to pick trialApiKey", () => {
    const src = readFileSync(
      resolve(ROOT, "app", "api", "wallet", "agentic", "send", "route.ts"),
      "utf8",
    );
    // The selection line: isTrialChainAllowed(body.chain) ? sub?.trialApiKey ... : sub?.apiKey
    expect(src).toMatch(/isTrialChainAllowed\(body\.chain\)[^;]*trialApiKey/);
  });

  it("MANTLE_TRIAL_START_UTC and MANTLE_TRIAL_END_EXCLUSIVE_UTC are exported Date constants", () => {
    expect(MANTLE_TRIAL_START_UTC).toBeInstanceOf(Date);
    expect(MANTLE_TRIAL_END_EXCLUSIVE_UTC).toBeInstanceOf(Date);
    expect(MANTLE_TRIAL_START_UTC.toISOString()).toBe("2026-08-20T15:00:00.000Z");
    expect(MANTLE_TRIAL_END_EXCLUSIVE_UTC.toISOString()).toBe("2026-08-28T15:00:00.000Z");
  });
});

// ── AC-6: bnb and avax are always allowed ────────────────────────────────────

describe("AC-6: bnb and avax are permanently allowed regardless of time", () => {
  it("bnb is allowed before the mantle window", () => {
    expect(isTrialChainAllowed("bnb", BEFORE_WINDOW)).toBe(true);
  });

  it("bnb is allowed during the mantle window", () => {
    expect(isTrialChainAllowed("bnb", WITHIN_WINDOW)).toBe(true);
  });

  it("bnb is allowed after the mantle window", () => {
    expect(isTrialChainAllowed("bnb", AFTER_WINDOW)).toBe(true);
  });

  it("avax is allowed before the mantle window", () => {
    expect(isTrialChainAllowed("avax", BEFORE_WINDOW)).toBe(true);
  });

  it("avax is allowed during the mantle window", () => {
    expect(isTrialChainAllowed("avax", WITHIN_WINDOW)).toBe(true);
  });

  it("avax is allowed after the mantle window", () => {
    expect(isTrialChainAllowed("avax", AFTER_WINDOW)).toBe(true);
  });

  it("non-trial chains (eth, arbitrum, scroll) are never allowed even during window", () => {
    expect(isTrialChainAllowed("eth", WITHIN_WINDOW)).toBe(false);
    expect(isTrialChainAllowed("arbitrum", WITHIN_WINDOW)).toBe(false);
    expect(isTrialChainAllowed("scroll", WITHIN_WINDOW)).toBe(false);
  });
});
