// @vitest-environment happy-dom
/**
 * onboarding-render.test.tsx
 *
 * Render tests for the redesigned /onboarding page (SCA-690 Batch 3).
 * The page is a server-driven state machine: state is set via ?state= param.
 *
 * Covered behaviors:
 *   - Default (no state param) → locked panel renders
 *   - state=locked            → sign-in options panel renders
 *   - state=processing        → spinner + progress list panel renders
 *   - state=success           → API key panel renders with [PLACEHOLDER] keys
 *   - state=error             → error panel renders with retry CTA
 *   - state=retry             → retry-in-progress panel renders
 *   - state=timeout           → 12s timeout panel renders
 *   - Invalid state           → defaults to locked panel
 */

import { describe, it, expect, vi, afterEach } from "vitest";
import { render, screen, cleanup } from "@testing-library/react";
import React, { Suspense } from "react";

// ── Auto-cleanup after each test ──────────────────────────────────────────────
afterEach(cleanup);

// ── Next.js module mocks ──────────────────────────────────────────────────────

const mockUseSearchParams = vi.fn(() => new URLSearchParams(""));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
  useSearchParams: () => mockUseSearchParams(),
  usePathname: () => "/onboarding",
}));

vi.mock("next/link", () => ({
  default: ({
    href,
    children,
    className,
    style,
  }: {
    href: string;
    children: React.ReactNode;
    className?: string;
    style?: React.CSSProperties;
  }) => React.createElement("a", { href, className, style }, children),
}));

// ── Stub heavy Navbar / Footer components ─────────────────────────────────────
vi.mock("@/app/components/Navbar", () => ({
  default: () => React.createElement("nav", { "data-testid": "stub-navbar" }),
}));
vi.mock("@/app/components/Footer", () => ({
  default: () => React.createElement("footer", { "data-testid": "stub-footer" }),
}));

// ── Import page AFTER mocks ───────────────────────────────────────────────────
import OnboardingPage from "../app/onboarding/page";

// ── Helpers ───────────────────────────────────────────────────────────────────

function renderPage(state?: string) {
  mockUseSearchParams.mockReturnValue(new URLSearchParams(state ? `state=${state}` : ""));
  // Wrap in Suspense to satisfy the Suspense boundary inside the component
  return render(
    React.createElement(
      Suspense,
      { fallback: null },
      React.createElement(OnboardingPage),
    ),
  );
}

// ── Tests ─────────────────────────────────────────────────────────────────────

describe("state=locked (default)", () => {
  it("renders the sign-in panel with Google and email options", () => {
    renderPage();
    expect(screen.getByText(/Create your Q402 account/i)).toBeDefined();
    expect(screen.getByText(/Continue with Google/i)).toBeDefined();
    expect(screen.getByText(/Continue with email/i)).toBeDefined();
    expect(screen.getByText(/Connect a wallet/i)).toBeDefined();
  });

  it("renders perks list (Sandbox + live keys, Gas on us)", () => {
    renderPage("locked");
    expect(screen.getByText(/Sandbox \+ live keys/i)).toBeDefined();
    expect(screen.getByText(/Gas on us/i)).toBeDefined();
  });

  it("shows the step 1 (Sign in) as active in the stepper", () => {
    renderPage("locked");
    // Stepper renders step labels
    expect(screen.getByText(/^Sign in$/i)).toBeDefined();
    expect(screen.getByText(/^Workspace$/i)).toBeDefined();
    expect(screen.getByText(/^API keys$/i)).toBeDefined();
    expect(screen.getByText(/^Live$/i)).toBeDefined();
  });

  it("does NOT render any other state panels", () => {
    renderPage("locked");
    expect(screen.queryByText(/Setting up your workspace/i)).toBeNull();
    expect(screen.queryByText(/You're live/i)).toBeNull();
    expect(screen.queryByText(/couldn't finish setup/i)).toBeNull();
    expect(screen.queryByText(/Retrying setup/i)).toBeNull();
    expect(screen.queryByText(/taking longer than expected/i)).toBeNull();
  });
});

describe("state=processing", () => {
  it("renders the processing panel with spinner description", () => {
    renderPage("processing");
    expect(screen.getByText(/Setting up your workspace/i)).toBeDefined();
    expect(screen.getByText(/Provisioning your workspace/i)).toBeDefined();
  });

  it("renders the progress list items", () => {
    renderPage("processing");
    expect(screen.getByText(/Account created/i)).toBeDefined();
    expect(screen.getByText(/Generating sandbox and live API keys/i)).toBeDefined();
  });

  it("renders the CTA button in disabled/setting-up state", () => {
    renderPage("processing");
    const btn = screen.getByRole("button", { name: /Setting up/i });
    expect(btn).toBeDefined();
    expect(btn.hasAttribute("disabled")).toBe(true);
  });
});

describe("state=success", () => {
  it("renders the success panel with 'You're live.' headline", () => {
    renderPage("success");
    // The headline h2 contains "You're live." — check for the swipe span text
    // using getAllByText since the parent h2 also matches the substring regex
    expect(screen.getAllByText(/live\./i).length).toBeGreaterThan(0);
  });

  it("renders the sandbox key row", () => {
    renderPage("success");
    // Use getAllByText to handle parent containers that also contain the text
    expect(screen.getAllByText(/Sandbox key/i).length).toBeGreaterThan(0);
    expect(screen.getAllByText(/Test mode/i).length).toBeGreaterThan(0);
  });

  it("renders the live key row", () => {
    renderPage("success");
    expect(screen.getAllByText(/Live key/i).length).toBeGreaterThan(0);
    expect(screen.getAllByText(/Handle with care/i).length).toBeGreaterThan(0);
  });

  it("renders the next-steps navigation links", () => {
    renderPage("success");
    expect(screen.getAllByText(/Read the quickstart/i).length).toBeGreaterThan(0);
    expect(screen.getAllByText(/Install the MCP server/i).length).toBeGreaterThan(0);
    expect(screen.getAllByText(/Make a test payment/i).length).toBeGreaterThan(0);
    expect(screen.getAllByText(/Open dashboard/i).length).toBeGreaterThan(0);
  });
});

describe("state=error", () => {
  it("renders the error panel headline", () => {
    renderPage("error");
    expect(screen.getByText(/couldn't finish setup/i)).toBeDefined();
  });

  it("renders the error reason band", () => {
    renderPage("error");
    expect(screen.getByText(/Provisioning error/i)).toBeDefined();
    expect(screen.getByText(/not a problem with your account/i)).toBeDefined();
  });

  it("renders 'Try again' CTA", () => {
    renderPage("error");
    expect(screen.getByRole("button", { name: /Try again/i })).toBeDefined();
  });

  it("renders 'Contact support' link", () => {
    renderPage("error");
    expect(screen.getByText(/Contact support/i)).toBeDefined();
  });
});

describe("state=retry", () => {
  it("renders the retry panel headline", () => {
    renderPage("retry");
    expect(screen.getByText(/Retrying setup/i)).toBeDefined();
  });

  it("renders the warn reason band", () => {
    renderPage("retry");
    expect(screen.getByText(/Previous attempt timed out/i)).toBeDefined();
    expect(screen.getByText(/not create a duplicate workspace/i)).toBeDefined();
  });

  it("renders the attempt counter", () => {
    renderPage("retry");
    expect(screen.getByText(/Attempt 2 of 5/i)).toBeDefined();
  });
});

describe("state=timeout (12s timeout state)", () => {
  it("renders the timeout panel headline", () => {
    renderPage("timeout");
    expect(screen.getByText(/Setup is taking longer than expected/i)).toBeDefined();
  });

  it("renders the 12s timeout reason", () => {
    renderPage("timeout");
    expect(screen.getByText(/12-second timeout reached/i)).toBeDefined();
  });

  it("renders 'Retry' CTA", () => {
    renderPage("timeout");
    expect(screen.getByRole("button", { name: /^Retry/i })).toBeDefined();
  });
});

describe("invalid state → defaults to locked", () => {
  it("shows the locked panel for an unknown state value", () => {
    renderPage("invalid-state-xyz");
    expect(screen.getByText(/Create your Q402 account/i)).toBeDefined();
    expect(screen.queryByText(/Setting up your workspace/i)).toBeNull();
  });
});
