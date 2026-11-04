/**
 * onboarding-flow.test.ts
 *
 * Source-file assertions for SCA-690 Batch 3 (Ledger Direction A redesign).
 * The /onboarding page is now a server-driven visual state machine.
 * The previous agentic-wallet (SCA-422) logic has been removed.
 *
 * Covered ACs:
 *   AC4-1  — state machine with 6 valid states (locked/processing/success/error/retry/timeout)
 *   AC4-5  — primary buttons use navy q-btn-primary (no bg-yellow on CTAs)
 *   AC4-8  — no dead legacy classes (bg-yellow, text-navy)
 *   AC4-9  — prefers-reduced-motion on spinner animations
 *   AC4-10 — no fabricated keys or addresses; [PLACEHOLDER] used throughout
 */

import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const ROOT = resolve(__dirname, "..");

const src = readFileSync(
  resolve(ROOT, "app", "onboarding", "page.tsx"),
  "utf8",
).replace(/\r\n/g, "\n");

// ── AC4-1: six-state onboarding state machine ────────────────────────────────

describe("AC4-1 — six-state onboarding state machine", () => {
  it("declares VALID_STATES with all 6 state strings", () => {
    expect(src).toMatch(/VALID_STATES\s*=\s*new Set/);
    expect(src).toMatch(/"locked"/);
    expect(src).toMatch(/"processing"/);
    expect(src).toMatch(/"success"/);
    expect(src).toMatch(/"error"/);
    expect(src).toMatch(/"retry"/);
    expect(src).toMatch(/"timeout"/);
  });

  it("reads state from useSearchParams", () => {
    expect(src).toMatch(/useSearchParams/);
    expect(src).toMatch(/params\.get\(["']state["']\)/);
  });

  it("renders LockedPanel for state=locked", () => {
    expect(src).toMatch(/state === ["']locked["']\s*&&\s*<LockedPanel/);
  });

  it("renders ProcessingPanel for state=processing", () => {
    expect(src).toMatch(/state === ["']processing["']\s*&&\s*<ProcessingPanel/);
  });

  it("renders SuccessPanel for state=success", () => {
    expect(src).toMatch(/state === ["']success["']\s*&&\s*<SuccessPanel/);
  });

  it("renders ErrorPanel for state=error", () => {
    expect(src).toMatch(/state === ["']error["']\s*&&\s*<ErrorPanel/);
  });

  it("renders RetryPanel for state=retry", () => {
    expect(src).toMatch(/state === ["']retry["']\s*&&\s*<RetryPanel/);
  });

  it("renders TimeoutPanel for state=timeout", () => {
    expect(src).toMatch(/state === ["']timeout["']\s*&&\s*<TimeoutPanel/);
  });

  it("falls back to 'locked' for unknown state values (VALID_STATES guard)", () => {
    expect(src).toMatch(/VALID_STATES\.has/);
  });

  it("wraps searchParam reads in a Suspense boundary", () => {
    expect(src).toMatch(/Suspense/);
    expect(src).toMatch(/fallback/);
  });
});

// ── AC4-5: Navy primary buttons ──────────────────────────────────────────────

describe("AC4-5 — primary buttons use navy (q-btn-primary)", () => {
  it("uses q-btn-primary class on CTAs", () => {
    expect(src).toMatch(/q-btn-primary/);
  });

  it("does not use bg-yellow class on any button", () => {
    expect(src).not.toMatch(/\bbg-yellow\b/);
  });

  it("processing CTA button is disabled while setting up", () => {
    expect(src).toMatch(/Setting up/);
    expect(src).toMatch(/disabled/);
  });
});

// ── AC4-8: No dead legacy classes ────────────────────────────────────────────

describe("AC4-8 — no dead legacy Tailwind classes", () => {
  it("does not reference bg-yellow anywhere in the file", () => {
    expect(src).not.toMatch(/\bbg-yellow\b/);
  });

  it("does not reference text-navy anywhere in the file", () => {
    expect(src).not.toMatch(/\btext-navy\b/);
  });
});

// ── AC4-9: Reduced-motion ────────────────────────────────────────────────────

describe("AC4-9 — prefers-reduced-motion on spinner animations", () => {
  it("declares @keyframes for the spinner", () => {
    expect(src).toMatch(/@keyframes onb-sp/);
  });

  it("includes prefers-reduced-motion media query that disables spinner animations", () => {
    expect(src).toMatch(/@media\s*\(\s*prefers-reduced-motion:\s*reduce\s*\)/);
    expect(src).toMatch(/onb-spin.*animation.*none/);
  });
});

// ── AC4-10: No fabricated values ─────────────────────────────────────────────

// 2026-11-05: the preview no longer echoes ?sandboxKey= / ?ref= into the page
// (a link could otherwise show "your key" or instructions of anyone's choosing).
describe("AC4-10 — preview never echoes keys or reference codes from the URL", () => {
  it("shows a masked example key, not ?sandboxKey=", () => {
    expect(src).not.toMatch(/params\.get\(["']sandboxKey["']\)/);
    expect(src).toMatch(/sandboxKey/);
  });

  it("does not read ?ref= for error/timeout reference codes", () => {
    expect(src).not.toMatch(/params\.get\(["']ref["']\)/);
    expect(src).toMatch(/errorRef/);
  });

  it("does not embed hardcoded API key patterns (sk_live_, sk_test_)", () => {
    expect(src).not.toMatch(/sk_live_[a-zA-Z0-9]/);
    expect(src).not.toMatch(/sk_test_[a-zA-Z0-9]/);
  });

  it("does not embed hardcoded Ethereum addresses", () => {
    expect(src).not.toMatch(/0x[a-fA-F0-9]{40}/);
  });
});

// ── No outbound transfer or provision logic ───────────────────────────────────

describe("No outbound payment / transfer / provision logic in redesigned page", () => {
  it("does not call any send/transfer/withdraw API", () => {
    expect(src).not.toMatch(/\/api\/wallet\/agentic\/send/);
    expect(src).not.toMatch(/\/api\/relay/);
    expect(src).not.toMatch(/\/api\/gas-tank/);
    expect(src).not.toMatch(/sendTransaction/);
    expect(src).not.toMatch(/transferFunds/);
  });

  it("does not call the agentic-wallet provision endpoint (SCA-422 removed)", () => {
    expect(src).not.toMatch(/\/api\/wallet\/agentic\/ensure/);
  });

  it("makes no outbound fetch() POST calls (purely presentational page)", () => {
    const fetchPosts = src.match(/method:\s*["']POST["']/g) ?? [];
    expect(fetchPosts).toHaveLength(0);
  });
});
