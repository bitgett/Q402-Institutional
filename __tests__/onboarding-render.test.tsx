// @vitest-environment happy-dom
/**
 * onboarding-render.test.tsx
 *
 * Behavioral render tests for the /onboarding page (SCA-422 Work Flow C).
 * These tests exercise real component logic via rendered output and user
 * interaction — not source-file string assertions.
 *
 * Covered behaviors:
 *   - Auth gate: unauthenticated session → router.replace("/") redirect
 *   - Auth gate: authenticated session → step 1 (provision) renders
 *   - Step 1: POST /api/wallet/agentic/ensure called with correct URL + method
 *   - Step 1: fetch failure → error state renders
 *   - Step 1 → Step 2: successful provision + Continue click → funding step
 *   - Step 3 (monitoring preview): shows education step with "Go to Dashboard" CTA
 */

import { describe, it, expect, vi, afterEach } from "vitest";
import { render, screen, waitFor, fireEvent, cleanup } from "@testing-library/react";
import React from "react";
import OnboardingPage from "../app/onboarding/page";

// ── Auto-cleanup after each test ──────────────────────────────────────────────
afterEach(cleanup);

// ── Next.js module mocks ──────────────────────────────────────────────────────

const mockRouterPush = vi.fn();
const mockRouterReplace = vi.fn();

vi.mock("next/navigation", () => ({
  useRouter: () => ({
    push: mockRouterPush,
    replace: mockRouterReplace,
  }),
}));

vi.mock("next/link", () => ({
  default: ({ href, children, className }: { href: string; children: React.ReactNode; className?: string }) =>
    React.createElement("a", { href, className }, children),
}));

// ── Helpers ───────────────────────────────────────────────────────────────────

function mockOk(body: unknown) {
  return { ok: true, status: 200, json: async () => body } as unknown as Response;
}

function mockErr(status = 500) {
  return { ok: false, status, json: async () => ({}) } as unknown as Response;
}

/** Valid EVM address used across tests. */
const VALID_ADDR = "0xaAbBcCdDeEfF112233445566778899aAbBcCdDeE";
const WALLET_ID = "wallet-abc-123";

/** Mock fetch to return an authenticated session + successful wallet provision. */
function mockAuthAndProvision() {
  const mockFetch = vi.fn()
    .mockResolvedValueOnce(mockOk({ authenticated: true, email: "user@example.com" }))
    .mockResolvedValueOnce(mockOk({ wallet: { walletId: WALLET_ID, address: VALID_ADDR } }));
  vi.stubGlobal("fetch", mockFetch);
  return mockFetch;
}

/** Render the page and navigate to Step 3 (monitoring preview). */
async function renderToWatchlistStep() {
  mockAuthAndProvision();
  render(React.createElement(OnboardingPage));

  // Wait for wallet provision and click Continue to step 2
  fireEvent.click(await screen.findByText(/Continue — Fund wallet/));

  // Click Continue to step 3
  fireEvent.click(await screen.findByText(/Continue — Set up monitoring/));

  // Wait for watchlist step to appear
  await screen.findByTestId("onboarding-step-watchlist");
}

// ── Tests ─────────────────────────────────────────────────────────────────────

describe("Auth gate — unauthenticated redirect", () => {
  it("calls router.replace('/') when /api/auth/me returns authenticated: false", async () => {
    vi.clearAllMocks();
    vi.stubGlobal("fetch", vi.fn().mockResolvedValueOnce(mockOk({ authenticated: false })));

    render(React.createElement(OnboardingPage));

    await waitFor(() => {
      expect(mockRouterReplace).toHaveBeenCalledWith("/");
    });
  });
});

describe("Auth gate — authenticated session", () => {
  it("shows the wallet provision step (step 1) when session is valid", async () => {
    vi.clearAllMocks();
    mockAuthAndProvision();

    render(React.createElement(OnboardingPage));

    await waitFor(() => {
      expect(screen.getByTestId("onboarding-step-provision")).toBeDefined();
    });
  });
});

describe("Step 1 — wallet provision", () => {
  it("calls POST /api/wallet/agentic/ensure with the correct URL and method", async () => {
    vi.clearAllMocks();
    const mockFetch = mockAuthAndProvision();

    render(React.createElement(OnboardingPage));

    await screen.findByTestId("onboarding-wallet-address");

    const ensureCall = mockFetch.mock.calls.find(
      ([url]: [string]) => url === "/api/wallet/agentic/ensure",
    );
    expect(ensureCall).toBeDefined();
    expect(ensureCall![1]).toMatchObject({ method: "POST" });
  });

  it("displays wallet address after successful provision", async () => {
    vi.clearAllMocks();
    mockAuthAndProvision();

    render(React.createElement(OnboardingPage));

    await waitFor(() => {
      const el = screen.getByTestId("onboarding-wallet-address");
      expect(el.textContent).toBe(VALID_ADDR);
    });
  });

  it("shows error state when provision fetch fails (non-2xx)", async () => {
    vi.clearAllMocks();
    vi.stubGlobal("fetch", vi.fn()
      .mockResolvedValueOnce(mockOk({ authenticated: true, email: "user@example.com" }))
      .mockResolvedValueOnce(mockErr(500)));

    render(React.createElement(OnboardingPage));

    await waitFor(() => {
      expect(screen.getByText(/Could not provision your wallet/)).toBeDefined();
    });
  });
});

describe("Step transitions — provision → funding", () => {
  it("advances to the funding step when user clicks Continue after provision", async () => {
    vi.clearAllMocks();
    mockAuthAndProvision();

    render(React.createElement(OnboardingPage));

    fireEvent.click(await screen.findByText(/Continue — Fund wallet/));

    await waitFor(() => {
      expect(screen.getByTestId("onboarding-step-funding")).toBeDefined();
    });
  });
});

describe("Step 3 — monitoring preview (education step)", () => {
  it("renders the monitoring preview step with the watchlist testid", async () => {
    vi.clearAllMocks();
    await renderToWatchlistStep();

    expect(screen.getByTestId("onboarding-step-watchlist")).toBeDefined();
  });

  it("shows 'Go to Dashboard' CTA (no address input — addresses are added on the dashboard)", async () => {
    vi.clearAllMocks();
    await renderToWatchlistStep();

    expect(screen.getByRole("button", { name: /Go to Dashboard/ })).toBeDefined();
    expect(screen.queryByTestId("onboarding-watchlist-input")).toBeNull();
  });
});
