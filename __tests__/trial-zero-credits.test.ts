/**
 * trial-zero-credits.test.ts
 *
 * AC-1..4 coverage for the 0-credit display bug and its fix.
 *
 * Root cause (ebb91ac regression): page.tsx initialised sessionTrial.credits
 * as 0 (a number), not null. Before the /api/keys/email-sandbox fetch
 * returned, this 0 flowed into the custodial context as credits=0. The
 * WalletsView gate `typeof custodial?.credits === "number" && custodial.credits
 * <= 0` then fired — showing the "used all 2,000 credits" banner and
 * disabling Send even though the actual trial credits were intact in KV.
 *
 * Fix: change the initial type to `number | null` and initialise to null.
 * When credits is null, the typeof guard returns false and the gate doesn't
 * fire. The email-sandbox fetch populates a real number; only then can the
 * gate trigger — correctly.
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { TRIAL_CREDITS } from "../app/lib/feature-flags";

const ROOT = resolve(__dirname, "..");
const activateSource = readFileSync(
  resolve(ROOT, "app", "api", "trial", "activate", "route.ts"),
  "utf8",
);
const pageSource = readFileSync(
  resolve(ROOT, "app", "dashboard", "page.tsx"),
  "utf8",
);
const walletsViewSource = readFileSync(
  resolve(ROOT, "app", "dashboard", "v2", "views", "WalletsView.tsx"),
  "utf8",
);

// ── AC-1: activation response always returns credits = TRIAL_CREDITS ─────────

describe("AC-1: trial/activate returns credits = TRIAL_CREDITS in the response", () => {
  it("activate route response includes credits: TRIAL_CREDITS constant (not a literal)", () => {
    // The response must use the constant, not a hard-coded number, so a future
    // change to TRIAL_CREDITS in feature-flags.ts flows through automatically.
    expect(activateSource).toMatch(/credits:\s*TRIAL_CREDITS/);
  });

  it("TRIAL_CREDITS is 2000", () => {
    expect(TRIAL_CREDITS).toBe(2_000);
  });

  it("activate route imports TRIAL_CREDITS from feature-flags", () => {
    expect(activateSource).toMatch(/import\s*\{[\s\S]*?TRIAL_CREDITS[\s\S]*?\}\s*from\s*["']@\/app\/lib\/feature-flags["']/);
  });
});

// ── AC-2: custodialTrialSpent gate requires typeof guard ──────────────────────

describe("AC-2: custodialTrialSpent only fires when credits is a number AND <= 0", () => {
  it("WalletsView gate checks typeof before comparing credits", () => {
    // The gate must have `typeof custodial?.credits === "number"` so null
    // credits (loading state) never triggers the spent warning.
    expect(walletsViewSource).toMatch(
      /typeof\s+custodial\?\.credits\s*===\s*["']number["']\s*&&\s*custodial\.credits\s*<=\s*0/,
    );
  });

  it("typeof null === 'number' is false in JS (semantic proof)", () => {
    // This documents the invariant: null credits must not satisfy the gate.
    expect(typeof null === "number").toBe(false);
    expect(typeof 0 === "number" && 0 <= 0).toBe(true);   // 0 WOULD fire (the bug)
    expect(typeof null === "number" && (null as unknown as number) <= 0).toBe(false); // null does not fire (the fix)
  });
});

// ── AC-3: sessionTrial initial state uses null, not 0 ────────────────────────

describe("AC-3: dashboard initialises sessionTrial.credits to null (not 0)", () => {
  it("sessionTrial type declaration uses 'number | null' for credits", () => {
    // The union type ensures TypeScript catches any downstream `.toLocaleString()`
    // call that forgot to null-check.
    expect(pageSource).toMatch(/credits:\s*number\s*\|\s*null/);
  });

  it("sessionTrial initial state has credits: null", () => {
    // The actual useState call must start with null so the loading state
    // never passes a 0 to custodial context.
    const initBlock = pageSource.match(
      /useState<\{[\s\S]+?\}>\(\{[\s\S]+?\}\)/,
    );
    expect(initBlock).toBeTruthy();
    // We look for `credits: null` inside the init value — the null here is the fix.
    expect(initBlock![0]).toMatch(/credits:\s*null/);
  });

  it("email-sandbox fetch sets credits to null (not 0) when data.credits is not a number", () => {
    // The fetch callback fallback must be null, not 0, so a missing field
    // in the API response doesn't trigger the spent gate.
    expect(pageSource).toMatch(
      /credits:\s*typeof\s+data\.credits\s*===\s*["']number["']\s*\?\s*data\.credits\s*:\s*null/,
    );
  });
});

// ── AC-4: regression guard — loading-state 0 no longer reaches custodial ─────

describe("AC-4: loading-state credits=null does not reach custodial context as 0", () => {
  it("custodial context carries null when sessionTrial.credits is not a number", () => {
    // This is the line that was introduced by ebb91ac. It already guards
    // with typeof; our fix makes the initial value null so the guard
    // returns null (correct) instead of 0 (the regression).
    expect(pageSource).toMatch(
      /credits:\s*typeof\s+sessionTrial\.credits\s*===\s*["']number["']\s*\?\s*sessionTrial\.credits\s*:\s*null/,
    );
  });

  it("creditsPct (email-only view) guards null credits with explicit check", () => {
    // Without the null guard, creditsPct = 0/2000 = 0% = bar empty.
    // With the guard: null → 100 (bar full, optimistic).
    expect(pageSource).toMatch(/sessionTrial\.credits\s*==\s*null[\s\S]{0,80}?\?\s*100/);
  });

  it("credits display (email-only view) falls back to TRIAL_CREDITS when null", () => {
    // Prevents displaying '0' before the fetch returns.
    expect(pageSource).toMatch(/\(sessionTrial\.credits\s*\?\?\s*TRIAL_CREDITS\)\.toLocaleString\(\)/);
  });
});
