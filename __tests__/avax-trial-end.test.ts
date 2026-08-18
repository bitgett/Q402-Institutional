/**
 * avax-trial-end.test.ts
 *
 * AC-1..5 coverage for ending the Avalanche (AVAX) trial gate (SCA-452).
 *
 *   AC-1  isTrialChainAllowed uses a closed avax window (not permanent);
 *          pattern mirrors Mantle; concept preserved for audit.
 *   AC-2  at current time: isTrialChainAllowed(avax) → false;
 *          bnb → true (permanent); mantle window-aware.
 *   AC-3  relay, send routes return the specific "Avalanche trial has ended"
 *          message for avax (not a generic unsupported-chain error).
 *   AC-4  avax withdraw-to-owner and clear-delegation are never chain-gated.
 *   AC-5  trial-antifarming cron and stats/tier logic have no residual
 *          assumptions treating avax as a valid active trial chain.
 */
import { describe, it, expect, vi } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import {
  AVAX_TRIAL_START_UTC,
  AVAX_TRIAL_END_EXCLUSIVE_UTC,
  MANTLE_TRIAL_START_UTC,
  MANTLE_TRIAL_END_EXCLUSIVE_UTC,
} from "../app/lib/feature-flags";

vi.mock("@vercel/kv", () => ({ kv: {} }));

import { isTrialChainAllowed } from "../app/lib/trial-guards";

const ROOT = resolve(__dirname, "..");

// Reference times
const WITHIN_AVAX_WINDOW = new Date("2026-08-07T12:00:00.000Z"); // between Aug 4 and Aug 11
const AFTER_AVAX_WINDOW   = new Date("2026-08-18T00:00:00.000Z"); // today — trial has ended
const WITHIN_MANTLE_WINDOW = new Date("2026-08-24T12:00:00.000Z");
const AFTER_MANTLE_WINDOW  = new Date("2026-08-29T00:00:00.000Z");

// ── AC-1: avax uses a closed window (not permanent) ──────────────────────────

describe("AC-1: avax uses a closed eligibility window, not a permanent flag", () => {
  it("AVAX_TRIAL_START_UTC and AVAX_TRIAL_END_EXCLUSIVE_UTC are exported Date constants", () => {
    expect(AVAX_TRIAL_START_UTC).toBeInstanceOf(Date);
    expect(AVAX_TRIAL_END_EXCLUSIVE_UTC).toBeInstanceOf(Date);
  });

  it("AVAX_TRIAL_END_EXCLUSIVE_UTC is in the past relative to current date (2026-08-18)", () => {
    expect(AVAX_TRIAL_END_EXCLUSIVE_UTC.getTime()).toBeLessThan(AFTER_AVAX_WINDOW.getTime());
  });

  it("avax is allowed within its trial window", () => {
    expect(isTrialChainAllowed("avax", WITHIN_AVAX_WINDOW)).toBe(true);
  });

  it("avax window start is inclusive", () => {
    expect(isTrialChainAllowed("avax", AVAX_TRIAL_START_UTC)).toBe(true);
  });

  it("avax window end is exclusive", () => {
    expect(isTrialChainAllowed("avax", AVAX_TRIAL_END_EXCLUSIVE_UTC)).toBe(false);
  });

  it("trial-guards.ts imports AVAX_TRIAL_START_UTC and AVAX_TRIAL_END_EXCLUSIVE_UTC", () => {
    const src = readFileSync(resolve(ROOT, "app", "lib", "trial-guards.ts"), "utf8");
    expect(src).toMatch(/AVAX_TRIAL_START_UTC/);
    expect(src).toMatch(/AVAX_TRIAL_END_EXCLUSIVE_UTC/);
  });

  it("isTrialChainAllowed avax branch uses window comparison, not a boolean literal", () => {
    const src = readFileSync(resolve(ROOT, "app", "lib", "trial-guards.ts"), "utf8");
    // Must NOT contain `chain === "bnb" || chain === "avax"` (old permanent pattern)
    expect(src).not.toMatch(/chain\s*===\s*["']bnb["']\s*\|\|\s*chain\s*===\s*["']avax["']/);
    // Must NOT contain `chain === "avax") return true` (hard permanent return)
    expect(src).not.toMatch(/chain\s*===\s*["']avax["']\s*\)\s*return\s+true/);
    // Must contain the window comparison for avax
    expect(src).toMatch(/AVAX_TRIAL_START_UTC/);
    expect(src).toMatch(/AVAX_TRIAL_END_EXCLUSIVE_UTC/);
  });
});

// ── AC-2: current-time behaviour ─────────────────────────────────────────────

describe("AC-2: at current time, avax returns false; bnb true; mantle window-aware", () => {
  it("isTrialChainAllowed('avax') returns false (trial ended, default atTime = now)", () => {
    // Current date is 2026-08-18, past AVAX_TRIAL_END_EXCLUSIVE_UTC (2026-08-11)
    expect(isTrialChainAllowed("avax")).toBe(false);
  });

  it("isTrialChainAllowed('avax', after-avax-window) returns false", () => {
    expect(isTrialChainAllowed("avax", AFTER_AVAX_WINDOW)).toBe(false);
  });

  it("isTrialChainAllowed('bnb') returns true (permanent)", () => {
    expect(isTrialChainAllowed("bnb")).toBe(true);
  });

  it("isTrialChainAllowed('bnb', any-time) always returns true", () => {
    expect(isTrialChainAllowed("bnb", AFTER_AVAX_WINDOW)).toBe(true);
    expect(isTrialChainAllowed("bnb", WITHIN_AVAX_WINDOW)).toBe(true);
    expect(isTrialChainAllowed("bnb", WITHIN_MANTLE_WINDOW)).toBe(true);
  });

  it("isTrialChainAllowed('mantle', within-window) returns true", () => {
    expect(isTrialChainAllowed("mantle", WITHIN_MANTLE_WINDOW)).toBe(true);
  });

  it("isTrialChainAllowed('mantle', after-mantle-window) returns false", () => {
    expect(isTrialChainAllowed("mantle", AFTER_MANTLE_WINDOW)).toBe(false);
  });

  it("isTrialChainAllowed('mantle', at-mantle-start) returns true (inclusive)", () => {
    expect(isTrialChainAllowed("mantle", MANTLE_TRIAL_START_UTC)).toBe(true);
  });

  it("isTrialChainAllowed('mantle', at-mantle-end) returns false (exclusive)", () => {
    expect(isTrialChainAllowed("mantle", MANTLE_TRIAL_END_EXCLUSIVE_UTC)).toBe(false);
  });
});

// ── AC-3: specific "Avalanche trial has ended" error messages ─────────────────

describe("AC-3: avax attempts return specific 'Avalanche trial has ended' message", () => {
  const RELAY_SRC = readFileSync(
    resolve(ROOT, "app", "api", "relay", "route.ts"),
    "utf8",
  );
  const SEND_SRC = readFileSync(
    resolve(ROOT, "app", "api", "wallet", "agentic", "send", "route.ts"),
    "utf8",
  );

  it("relay route contains 'Avalanche trial has ended' message for avax", () => {
    expect(RELAY_SRC).toMatch(/The Avalanche trial has ended/);
  });

  it("relay route avax message points to /payment (Multichain upgrade)", () => {
    expect(RELAY_SRC).toMatch(/The Avalanche trial has ended[\s\S]*\/payment/);
  });

  it("relay route avax message is conditional on chain === 'avax'", () => {
    // The message must be behind a `chain === "avax"` check
    expect(RELAY_SRC).toMatch(/chain\s*===\s*["']avax["'][\s\S]{0,200}The Avalanche trial has ended/);
  });

  it("relay route generic message no longer mentions Avalanche as permanent", () => {
    // After avax trial ended, the generic fallback message should not say
    // "Avalanche (permanent)" or similar — avax is no longer always allowed.
    expect(RELAY_SRC).not.toMatch(/BNB Chain.*Avalanche.*permanent/);
  });

  it("send route contains 'Avalanche trial has ended' message for avax", () => {
    expect(SEND_SRC).toMatch(/The Avalanche trial has ended/);
  });

  it("send route avax message points to /payment (Multichain upgrade)", () => {
    expect(SEND_SRC).toMatch(/The Avalanche trial has ended[\s\S]*\/payment/);
  });

  it("send route avax message is conditional on body.chain === 'avax'", () => {
    expect(SEND_SRC).toMatch(/body\.chain\s*===\s*["']avax["'][\s\S]{0,300}The Avalanche trial has ended/);
  });

  it("send route generic message no longer mentions Avalanche as permanent", () => {
    expect(SEND_SRC).not.toMatch(/BNB Chain.*Avalanche.*permanent/);
  });

  it("both routes preserve TRIAL_BNB_ONLY error code for backward compatibility", () => {
    expect(RELAY_SRC).toMatch(/TRIAL_BNB_ONLY/);
    expect(SEND_SRC).toMatch(/TRIAL_BNB_ONLY/);
  });
});

// ── AC-4: avax withdraw-to-owner and clear-delegation are never chain-gated ──

describe("AC-4: avax withdraw-to-owner and clear-delegation always succeed", () => {
  const SEND_SRC = readFileSync(
    resolve(ROOT, "app", "api", "wallet", "agentic", "send", "route.ts"),
    "utf8",
  );
  const CLEAR_SRC = readFileSync(
    resolve(ROOT, "app", "api", "wallet", "agentic", "clear-delegation", "route.ts"),
    "utf8",
  );

  it("send route has avax+isWithdrawToOwner exception in trial key gate", () => {
    // The TRIAL_BNB_ONLY block must be skipped for avax withdraw-to-owner.
    // Pattern: `body.chain === "avax" && isWithdrawToOwner` (in any form)
    expect(SEND_SRC).toMatch(/body\.chain\s*===\s*["']avax["'][\s\S]{0,50}isWithdrawToOwner/);
  });

  it("send route auto-pick uses trial key for avax withdraw-to-owner", () => {
    // Pattern: `isAvaxWithdraw` or equivalent logic feeding into trialApiKey selection
    expect(SEND_SRC).toMatch(/isAvaxWithdraw|avax.*isWithdrawToOwner.*trialApiKey/);
  });

  it("clear-delegation route never gates avax (chain !== 'avax' guard present)", () => {
    // The TRIAL_BNB_ONLY gate must include `chain !== "avax"` so avax always passes.
    expect(CLEAR_SRC).toMatch(/chain\s*!==\s*["']avax["']/);
  });

  it("clear-delegation still carries TRIAL_BNB_ONLY for other non-trial chains", () => {
    expect(CLEAR_SRC).toMatch(/TRIAL_BNB_ONLY/);
  });

  it("clear-delegation message no longer describes avax as 'permanent'", () => {
    expect(CLEAR_SRC).not.toMatch(/Avalanche permanent/);
  });
});

// ── AC-5: no residual avax-as-active-trial assumptions in cron / stats ───────

describe("AC-5: no residual avax-as-valid-trial assumptions in cron/stats/tier logic", () => {
  it("trial-antifarming cron has no avax-specific trial assumption", () => {
    const src = readFileSync(
      resolve(ROOT, "app", "api", "cron", "trial-antifarming", "route.ts"),
      "utf8",
    );
    // The antifarming cron is chain-agnostic — it must not special-case avax.
    expect(src).not.toMatch(/["']avax["']/);
  });

  it("relay route uses isTrialChainAllowed (not raw bnb/avax literals) in the trial gate", () => {
    const src = readFileSync(resolve(ROOT, "app", "api", "relay", "route.ts"), "utf8");
    // isTrialChainAllowed must be referenced
    expect(src).toMatch(/isTrialChainAllowed/);
    // The trial-scope gate must delegate to isTrialChainAllowed, not hard-code avax
    expect(src).toMatch(/isTrialScopedKey\s*&&\s*!isTrialChainAllowed/);
  });

  it("send route uses isTrialChainAllowed (not raw bnb/avax literals) in trial gate", () => {
    const src = readFileSync(
      resolve(ROOT, "app", "api", "wallet", "agentic", "send", "route.ts"),
      "utf8",
    );
    expect(src).toMatch(/isTrialChainAllowed/);
  });

  it("clear-delegation route uses isTrialChainAllowed in trial gate", () => {
    const src = readFileSync(
      resolve(ROOT, "app", "api", "wallet", "agentic", "clear-delegation", "route.ts"),
      "utf8",
    );
    expect(src).toMatch(/isTrialChainAllowed/);
  });
});
