/**
 * trial-batch-chain-fix.test.ts
 *
 * AC-1..7 regression guards for SCA-502: eliminating the hardcoded
 * TRIAL_BATCH_CHAINS / TRIAL_CHAINS duplicates and routing all batch
 * trial-chain judgments through isTrialChainAllowed() (the single truth source).
 *
 *   AC-1  TRIAL_BATCH_CHAINS removed from batch/route.ts; TRIAL_CHAINS removed
 *          from TreasuryView.tsx; both now delegate to isTrialChainAllowed().
 *   AC-2  isTrialChainAllowed("mantle", within-window) → true (batch gate passes).
 *   AC-3  isTrialChainAllowed("base")                  → true (permanent).
 *   AC-4  isTrialChainAllowed("mantle", after-window)  → false (time gate holds).
 *   AC-5  Batch route rejection message never contains "Avalanche".
 *   AC-6  Treasury visible-chain filter correctly reflects base+mantle (in-window)
 *          or base-only (out-of-window); avax never appears.
 *   AC-7  Existing non-chain-gate limits (TRIAL_MAX_RECIPIENTS, paid path,
 *          IDEMPOTENCY_TTL_SEC) are structurally intact in batch/route.ts.
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { isTrialChainAllowed } from "../app/lib/trial-guards";

const ROOT = resolve(__dirname, "..");

const BATCH_SRC = readFileSync(
  resolve(ROOT, "app", "api", "wallet", "agentic", "batch", "route.ts"),
  "utf8",
);
const TREASURY_SRC = readFileSync(
  resolve(ROOT, "app", "dashboard", "v2", "views", "TreasuryView.tsx"),
  "utf8",
);

// Representative times
const WITHIN_MANTLE = new Date("2026-08-24T12:00:00.000Z");
const AFTER_MANTLE  = new Date("2026-08-29T00:00:00.000Z");

// ── AC-1: hardcoded duplicate constants removed ────────────────────────────────

describe("AC-1: TRIAL_BATCH_CHAINS / TRIAL_CHAINS duplicates eliminated", () => {
  it("batch/route.ts has no TRIAL_BATCH_CHAINS declaration or usage", () => {
    expect(BATCH_SRC).not.toMatch(/TRIAL_BATCH_CHAINS/);
  });

  it("batch/route.ts imports and uses isTrialChainAllowed", () => {
    expect(BATCH_SRC).toMatch(/isTrialChainAllowed/);
  });

  it("batch/route.ts delegates trial chain gate to isTrialChainAllowed(body.chain)", () => {
    expect(BATCH_SRC).toMatch(/isTrialChainAllowed\(body\.chain\)/);
  });

  it("TreasuryView.tsx has no TRIAL_CHAINS declaration or usage", () => {
    expect(TREASURY_SRC).not.toMatch(/TRIAL_CHAINS/);
  });

  it("TreasuryView.tsx imports and uses isTrialChainAllowed", () => {
    expect(TREASURY_SRC).toMatch(/isTrialChainAllowed/);
  });

  it("TreasuryView.tsx filters visibleChains via isTrialChainAllowed", () => {
    expect(TREASURY_SRC).toMatch(/isTrialChainAllowed\(c\.key\)/);
  });
});

// ── AC-2: mantle within window is eligible ────────────────────────────────────

describe("AC-2: chain=mantle within trial window passes the truth-source gate", () => {
  it("isTrialChainAllowed('mantle', within-window) returns true", () => {
    expect(isTrialChainAllowed("mantle", WITHIN_MANTLE)).toBe(true);
  });
});

// ── AC-3: base is always eligible ─────────────────────────────────────────────

describe("AC-3: chain=base is permanently trial-eligible", () => {
  it("isTrialChainAllowed('base') returns true regardless of time", () => {
    expect(isTrialChainAllowed("base")).toBe(true);
    expect(isTrialChainAllowed("base", WITHIN_MANTLE)).toBe(true);
    expect(isTrialChainAllowed("base", AFTER_MANTLE)).toBe(true);
  });
});

// ── AC-4: mantle outside window is rejected ───────────────────────────────────

describe("AC-4: chain=mantle outside trial window is correctly rejected", () => {
  it("isTrialChainAllowed('mantle', after-window) returns false", () => {
    expect(isTrialChainAllowed("mantle", AFTER_MANTLE)).toBe(false);
  });
});

// ── AC-5: batch rejection message never contains "Avalanche" ─────────────────

describe("AC-5: batch/route.ts rejection messages contain no hardcoded 'Avalanche'", () => {
  it("SUBSCRIPTION_REQUIRED rejection message text has no 'Avalanche'", () => {
    // Find the why-string block for SUBSCRIPTION_REQUIRED and assert it has no "Avalanche".
    // The entire SUBSCRIPTION_REQUIRED block is present in the source:
    const subReqIdx = BATCH_SRC.indexOf("SUBSCRIPTION_REQUIRED");
    expect(subReqIdx).toBeGreaterThan(-1);
    // Extract a generous window around the SUBSCRIPTION_REQUIRED block
    const window = BATCH_SRC.slice(Math.max(0, subReqIdx - 600), subReqIdx + 200);
    expect(window).not.toMatch(/Avalanche/);
  });

  it("currentTrialChainsDesc helper is defined and derives chains from isTrialChainAllowed", () => {
    expect(BATCH_SRC).toMatch(/currentTrialChainsDesc/);
    expect(BATCH_SRC).toMatch(/isTrialChainAllowed\(c,/);
  });
});

// ── AC-6: Treasury visible-chain derivation ───────────────────────────────────

describe("AC-6: Treasury visible-chain filter behaviour (via truth source)", () => {
  const CHAIN_META_KEYS = ["bnb", "eth", "avax", "xlayer", "stable", "mantle",
                           "injective", "monad", "scroll", "arbitrum", "base", "robinhood"];

  it("within Mantle window: base and mantle are visible to trial users", () => {
    const visible = CHAIN_META_KEYS.filter((k) => isTrialChainAllowed(k, WITHIN_MANTLE));
    expect(visible).toContain("base");
    expect(visible).toContain("mantle");
  });

  it("within Mantle window: avax is NOT visible to trial users (trial ended)", () => {
    const visible = CHAIN_META_KEYS.filter((k) => isTrialChainAllowed(k, WITHIN_MANTLE));
    expect(visible).not.toContain("avax");
  });

  it("after Mantle window: base is still visible; mantle is not", () => {
    const visible = CHAIN_META_KEYS.filter((k) => isTrialChainAllowed(k, AFTER_MANTLE));
    expect(visible).toContain("base");
    expect(visible).not.toContain("mantle");
  });

  it("avax is never visible at any tested time", () => {
    expect(isTrialChainAllowed("avax", WITHIN_MANTLE)).toBe(false);
    expect(isTrialChainAllowed("avax", AFTER_MANTLE)).toBe(false);
  });
});

// ── AC-7: existing structural limits untouched ────────────────────────────────

describe("AC-7: non-chain-gate limits and paid path remain intact in batch/route.ts", () => {
  it("TRIAL_MAX_RECIPIENTS constant is still declared", () => {
    expect(BATCH_SRC).toMatch(/TRIAL_MAX_RECIPIENTS/);
  });

  it("MAX_RECIPIENTS constant is still declared", () => {
    expect(BATCH_SRC).toMatch(/const MAX_RECIPIENTS/);
  });

  it("IDEMPOTENCY_TTL_SEC constant is still declared", () => {
    expect(BATCH_SRC).toMatch(/IDEMPOTENCY_TTL_SEC/);
  });

  it("hasMultichainScope check (paid path) still present", () => {
    expect(BATCH_SRC).toMatch(/hasMultichainScope/);
  });

  it("paid scope always bypasses the trial chain gate (paidScope short-circuits)", () => {
    // The trialBatchAllowed assignment starts with !paidScope so paid users never hit the gate.
    expect(BATCH_SRC).toMatch(/!paidScope\s*&&\s*!!sub\?\.trialApiKey\s*&&\s*isTrialChainAllowed/);
  });
});
