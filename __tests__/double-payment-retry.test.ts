/**
 * double-payment-retry.test.ts
 *
 * SCA-690 Batch 3 redesign: the /payment page is now a pure visual state
 * machine (server-driven via ?state=). The previous ERC20 transfer /
 * double-charge guard logic has been removed from the client.
 *
 * These source-grep tests verify AC4 compliance for the payment page.
 *
 * Covered ACs:
 *   AC4-2  — 5 payment states (locked/processing/settled/failed/retry)
 *   AC4-3  — yellow swipe (q-swipe) only on locked panel, absent from settled
 *   AC4-4  — gas fee uses var(--q-ok) semantic color, never decorative yellow
 *   AC4-5  — primary CTAs use q-btn-primary (navy)
 *   AC4-9  — prefers-reduced-motion on spinner animations
 *   AC4-10 — all amounts/addresses/hashes use [PLACEHOLDER]
 */

import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const src = readFileSync(
  resolve(__dirname, "..", "app", "payment", "page.tsx"),
  "utf8",
).replace(/\r\n/g, "\n");

// ── AC4-2: 5-state payment state machine ─────────────────────────────────────

describe("AC4-2 — payment state machine with 5 valid states", () => {
  it("declares VALID_PMT_STATES with all 5 state strings", () => {
    expect(src).toMatch(/VALID_PMT_STATES\s*=\s*new Set/);
    expect(src).toMatch(/"locked"/);
    expect(src).toMatch(/"processing"/);
    expect(src).toMatch(/"settled"/);
    expect(src).toMatch(/"failed"/);
    expect(src).toMatch(/"retry"/);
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

  it("renders SettledPanel for state=settled", () => {
    expect(src).toMatch(/state === ["']settled["']\s*&&\s*<SettledPanel/);
  });

  it("renders FailedPanel for state=failed", () => {
    expect(src).toMatch(/state === ["']failed["']\s*&&\s*<FailedPanel/);
  });

  it("renders RetryPanel for state=retry", () => {
    expect(src).toMatch(/state === ["']retry["']\s*&&\s*<RetryPanel/);
  });

  it("wraps searchParam reads in a Suspense boundary", () => {
    expect(src).toMatch(/Suspense/);
    expect(src).toMatch(/fallback/);
  });
});

// ── AC4-3: Yellow swipe focal discipline ─────────────────────────────────────

describe("AC4-3 — yellow swipe is the unique focal accent (locked only)", () => {
  it("AmountFocal uses q-swipe class for the yellow underline gradient", () => {
    expect(src).toMatch(/q-swipe pmt-amount-swipe/);
  });

  it("LockedPanel renders AmountFocal (locked screen has yellow amount focal)", () => {
    expect(src).toMatch(/data-panel="pmt-locked"[\s\S]+?AmountFocal/);
  });

  it("SettledPanel does NOT use q-swipe (success screen has no forced yellow)", () => {
    const settledFn = src.match(/function SettledPanel\([^)]*\)[\s\S]+?\n\}\n/);
    expect(settledFn).not.toBeNull();
    expect(settledFn![0]).not.toMatch(/q-swipe/);
  });

  it("FailedPanel does NOT use q-swipe", () => {
    const failedFn = src.match(/function FailedPanel\(\)[\s\S]+?\n\}\n/);
    expect(failedFn).not.toBeNull();
    expect(failedFn![0]).not.toMatch(/q-swipe/);
  });
});

// ── AC4-4: Semantic gas fee color ────────────────────────────────────────────

describe("AC4-4 — gas fee color is semantic var(--q-ok), not decorative yellow", () => {
  it("gas fee row uses var(--q-ok) for the free/sponsored indicator", () => {
    expect(src).toMatch(/color:\s*["']?var\(--q-ok\)["']?/);
  });

  it("gas fee displays $0.00 (correct value for sponsored gas)", () => {
    expect(src).toMatch(/\$0\.00/);
  });

  it("the Network fee row does not reference --q-yellow", () => {
    expect(src).not.toMatch(/Network fee[\s\S]{0,300}--q-yellow/);
  });
});

// ── AC4-5: Navy primary buttons ──────────────────────────────────────────────

describe("AC4-5 — primary buttons use navy (q-btn-primary)", () => {
  it("at least one q-btn-primary CTA exists", () => {
    expect(src).toMatch(/q-btn-primary/);
  });

  it("does not use bg-yellow class on any element", () => {
    expect(src).not.toMatch(/\bbg-yellow\b/);
  });

  it("processing CTA is disabled while payment is in flight", () => {
    expect(src).toMatch(/Processing/);
    expect(src).toMatch(/disabled/);
  });
});

// ── AC4-9: Reduced-motion ────────────────────────────────────────────────────

describe("AC4-9 — prefers-reduced-motion on payment spinner", () => {
  it("declares @keyframes for the payment spinner", () => {
    expect(src).toMatch(/@keyframes pmt-sp/);
  });

  it("includes prefers-reduced-motion media query that disables spinner animations", () => {
    expect(src).toMatch(/@media\s*\(\s*prefers-reduced-motion:\s*reduce\s*\)/);
    expect(src).toMatch(/pmt-spin.*animation.*none/);
  });
});

// ── AC4-10: No fabricated amounts or addresses ───────────────────────────────

// 2026-11-05: the preview used to echo ?recipient=&addr=&amount= next to a
// "Verified" badge, which let anyone build a fake verified payment page on
// q402.quackai.ai. It now shows fixed, obviously-example values only.
describe("AC4-10 — preview never echoes payee, amount or hashes from the URL", () => {
  it("does not read amount, recipient, addr, chain, txid or receiptId from URL params", () => {
    for (const k of ["amount", "recipient", "addr", "chain", "txid", "receiptId"]) {
      expect(src).not.toContain(`params.get("${k}")`);
      expect(src).not.toContain(`params.get('${k}')`);
    }
  });

  it("labels itself as a preview, not a payment", () => {
    expect(src).toMatch(/PREVIEW_VALUES/);
    expect(src).toContain("This is not a payment request");
  });

  it("does not embed hardcoded Ethereum addresses (0x + 40 hex chars)", () => {
    expect(src).not.toMatch(/0x[a-fA-F0-9]{40}/);
  });

  it("does not embed hardcoded API keys", () => {
    expect(src).not.toMatch(/sk_live_[a-zA-Z0-9]/);
    expect(src).not.toMatch(/sk_test_[a-zA-Z0-9]/);
  });

  it("has honest empty state (NoSessionPanel) when no ?state= param", () => {
    expect(src).toMatch(/NoSessionPanel/);
    expect(src).toMatch(/rawState === null/);
  });
});

// ── No ERC20 transfer logic in redesigned payment page ───────────────────────

describe("No ERC20 transfer / double-charge logic in redesigned payment page", () => {
  it("does not contain submittedTxHash state (ERC20 flow removed)", () => {
    expect(src).not.toMatch(/submittedTxHash/);
  });

  it("does not call sendErc20Transfer or any wallet SDK write method", () => {
    expect(src).not.toMatch(/sendErc20Transfer/);
    expect(src).not.toMatch(/sendTransaction/);
    expect(src).not.toMatch(/writeContract/);
  });

  it("does not call any server-side payment activation endpoint", () => {
    expect(src).not.toMatch(/\/api\/payment\/activate/);
    expect(src).not.toMatch(/\/api\/relay/);
  });
});
