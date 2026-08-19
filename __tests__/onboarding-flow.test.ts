/**
 * onboarding-flow.test.ts
 *
 * Source-file assertions for SCA-422 (Work Flow C: Agentic-wallet onboarding).
 *
 * Covered ACs:
 *   AC-C1  — 4-step flow exists and is reachable from Google sign-in
 *   AC-C2  — wallet provision uses /api/wallet/agentic/ensure (idempotent)
 *   AC-C3  — funding page copy: self-fund instruction + no-platform-transfer disclaimer
 *   AC-C4  — no outbound transfer logic in the onboarding page
 *   AC-C6  — fee-reserve copy: ~$1 / ~50 checks / "prevents checks from being skipped"
 *   AC-PRICE — only $0.02 price value appears (no $0.49, $0.15, or founding price)
 */

import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const ROOT = resolve(__dirname, "..");

const onboardingSource = readFileSync(
  resolve(ROOT, "app", "onboarding", "page.tsx"),
  "utf8",
).replace(/\r\n/g, "\n");

const connectModalSource = readFileSync(
  resolve(ROOT, "app", "components", "ConnectModal.tsx"),
  "utf8",
).replace(/\r\n/g, "\n");

const googleButtonSource = readFileSync(
  resolve(ROOT, "app", "components", "GoogleSigninButton.tsx"),
  "utf8",
).replace(/\r\n/g, "\n");

const ensureRouteSource = readFileSync(
  resolve(ROOT, "app", "api", "wallet", "agentic", "ensure", "route.ts"),
  "utf8",
).replace(/\r\n/g, "\n");

// ── AC-C1: 4-step flow existence ─────────────────────────────────────────────

describe("AC-C1 — four-step onboarding flow", () => {
  it("renders a wallet provision step (step 1)", () => {
    expect(onboardingSource).toMatch(/data-testid="onboarding-step-provision"/);
  });

  it("renders a funding instructions step (step 2)", () => {
    expect(onboardingSource).toMatch(/data-testid="onboarding-step-funding"/);
  });

  it("renders a watchlist setup step (step 3)", () => {
    expect(onboardingSource).toMatch(/data-testid="onboarding-step-watchlist"/);
  });

  it("redirects to /dashboard after step 4 completes", () => {
    expect(onboardingSource).toMatch(/router\.push\(["']\/dashboard["']\)/);
  });

  it("routes new Google users to /onboarding (not /dashboard)", () => {
    expect(connectModalSource).toMatch(/data\.isNew/);
    expect(connectModalSource).toMatch(/router\.push\(["']\/onboarding["']\)/);
  });

  it("returning Google users still go to /dashboard", () => {
    expect(connectModalSource).toMatch(/router\.push\(["']\/dashboard\?signin=google["']\)/);
  });
});

// ── AC-C2: Idempotent wallet provision ───────────────────────────────────────

describe("AC-C2 — wallet provision via /api/wallet/agentic/ensure", () => {
  it("calls POST /api/wallet/agentic/ensure to provision the wallet", () => {
    expect(onboardingSource).toMatch(/\/api\/wallet\/agentic\/ensure/);
    expect(onboardingSource).toMatch(/method:\s*["']POST["']/);
  });

  it("displays the provisioned wallet address on screen", () => {
    expect(onboardingSource).toMatch(/data-testid="onboarding-wallet-address"/);
    expect(onboardingSource).toMatch(/wallet\.address/);
  });

  it("uses a ref to prevent double-provisioning on re-render", () => {
    expect(onboardingSource).toMatch(/ensuredRef\.current/);
    expect(onboardingSource).toMatch(/ensuredRef\.current\s*=\s*true/);
  });

  it("ensure route is idempotent (returns existing wallet if one exists)", () => {
    expect(ensureRouteSource).toMatch(/getDefaultAgenticWallet/);
    expect(ensureRouteSource).toMatch(/created:\s*false/);
  });
});

// ── AC-C3: Funding copy — self-fund + no-platform-transfer ──────────────────

describe("AC-C3 — funding page copy: self-fund instruction", () => {
  it("instructs user to fund from their own wallet or exchange", () => {
    // QA DOM assertion: text "Fund from your own wallet or exchange to this address"
    expect(onboardingSource).toMatch(
      /Fund from your own wallet or exchange to this address/,
    );
  });

  it("explicitly states the platform will not transfer funds to the user's wallet", () => {
    // QA DOM assertion: text "The platform will not transfer funds to your wallet"
    expect(onboardingSource).toMatch(
      /The platform will not transfer funds to your wallet/,
    );
  });

  it("contains the funding instructions container with testid", () => {
    expect(onboardingSource).toMatch(
      /data-testid="onboarding-funding-instructions"/,
    );
  });
});

// ── AC-C4: No outbound transfer logic ────────────────────────────────────────

describe("AC-C4 — no platform-to-customer-wallet transfer logic", () => {
  it("does not call any send/transfer/withdraw API from the onboarding page", () => {
    // None of these transfer-initiating API paths should appear in the
    // onboarding page. Gas sponsorship is server-side; this page never
    // calls it.
    expect(onboardingSource).not.toMatch(/\/api\/wallet\/agentic\/send/);
    expect(onboardingSource).not.toMatch(/\/api\/relay/);
    expect(onboardingSource).not.toMatch(/\/api\/gas-tank/);
    expect(onboardingSource).not.toMatch(/sendTransaction/);
    expect(onboardingSource).not.toMatch(/transferFunds/);
    expect(onboardingSource).not.toMatch(/withdraw/i);
  });

  it("only POSTs to /api/wallet/agentic/ensure (no other writes from this page)", () => {
    // Extract all fetch() calls from the onboarding source and verify the
    // only write endpoint is the ensure route.
    const fetchCalls = onboardingSource.match(/fetch\([^)]+\)/g) ?? [];
    const writeFetches = fetchCalls.filter((call) => call.includes("POST"));
    expect(writeFetches.length).toBeGreaterThan(0);
    writeFetches.forEach((call) => {
      // Every POST call must reference the ensure endpoint only.
      expect(call).toMatch(/\/api\/wallet\/agentic\/ensure/);
    });
  });
});

// ── AC-C6: Fee-reserve prompt ─────────────────────────────────────────────────

describe("AC-C6 — fee-reserve prompt copy", () => {
  it("contains the fee-reserve section with testid", () => {
    expect(onboardingSource).toMatch(/data-testid="onboarding-fee-reserve"/);
  });

  it("(a) recommends topping up ~$1 as a fee reserve", () => {
    // QA assertion: DOM contains text about ~$1 fee reserve.
    expect(onboardingSource).toMatch(/\$1/);
    expect(onboardingSource).toMatch(/fee reserve/i);
  });

  it("(b) states ~50 checks covered by the reserve", () => {
    // QA assertion: DOM contains "~50 checks".
    expect(onboardingSource).toMatch(/~50 checks/);
  });

  it("(c) explains the reserve prevents checks from being skipped", () => {
    // QA assertion: DOM contains "prevents checks from being skipped".
    expect(onboardingSource).toMatch(/prevents checks from being skipped/);
  });

  it("reserve is user-funded (not platform-funded) — copy clarification present", () => {
    expect(onboardingSource).toMatch(/This reserve is funded by you/);
  });
});

// ── AC-PRICE: price value single source of truth ─────────────────────────────

describe("AC-PRICE — only allowed price values in onboarding", () => {
  it("references $0.02 as the per-check fee (trust-check fee price)", () => {
    expect(onboardingSource).toMatch(/\$0\.02/);
  });

  it("does NOT reference any unapproved price values (only $0.02 is used in this flow)", () => {
    // Extract price-like strings from JSX string literals only (not comments).
    // The onboarding page uses $0.02 for fee calculations only; $0.49 and $0.15
    // are not needed here. No fourth price (e.g. $0.50, $1.50) must appear.
    // We test this by asserting the ONLY dollar-amount constant in the
    // constants block is $0.02.
    const constantsBlock = onboardingSource.match(
      /\/\/ ── Constants[\s\S]+?\/\/ ── Types/,
    );
    expect(constantsBlock).toBeTruthy();
    // The constants block must mention $0.02 and may mention $1 (reserve amount)
    // but must NOT have any other dollar-decimal price.
    const otherPrices = (constantsBlock![0].match(/\$\d+\.\d{2}/g) ?? []).filter(
      (p) => p !== "$0.02",
    );
    expect(otherPrices).toHaveLength(0);
  });

  it("does NOT contain any founding price reference", () => {
    // "founding" / "创始价" must not appear anywhere in the file.
    expect(onboardingSource).not.toMatch(/\bfounding\b/i);
    expect(onboardingSource).not.toMatch(/创始价/);
  });

  it("TRUST_CHECK_FEE_USD constant equals $0.02", () => {
    expect(onboardingSource).toMatch(/TRUST_CHECK_FEE_USD\s*=\s*["']\$0\.02["']/);
  });

  it("FEE_RESERVE_USD constant equals $1", () => {
    expect(onboardingSource).toMatch(/FEE_RESERVE_USD\s*=\s*["']\$1["']/);
  });
});

// ── GoogleSigninButton type update ───────────────────────────────────────────

describe("GoogleSigninButton — isNew field in onSuccess callback", () => {
  it("onSuccess callback type includes isNew field", () => {
    expect(googleButtonSource).toMatch(/isNew\?\s*:\s*boolean/);
  });
});
