// @vitest-environment happy-dom
/**
 * hero-stats-card.test.tsx
 *
 * Fixture tests for the Hero stats card (app/components/Hero.tsx).
 * Fixture field names are taken verbatim from PublicStats defined in
 * app/api/stats/public/route.ts L52-60 and the response body at L65-73:
 *   totalSettlements, uniquePayers, uniqueRecipients, totalVolumeUsd,
 *   perChain: Record<string, { settlements, volumeUsd }>, tierSplit, asOf (ISO string)
 *
 * Covered behaviors:
 *   AC-3  Happy path: full fixture → three stats formatted, none a dash
 *   AC-4  Graceful degrade: 6 bad-data variants → no throw + dash for each
 *   AC-5  Fallback fields: payingWallets / volumeSettledUsd → still formatted
 */

import { describe, it, expect, vi, afterEach } from "vitest";
import { render, screen, cleanup, waitFor } from "@testing-library/react";
import React from "react";

afterEach(cleanup);
afterEach(() => vi.restoreAllMocks());

vi.mock("next/link", () => ({
  default: ({
    href,
    children,
    style,
  }: {
    href: string;
    children: React.ReactNode;
    style?: React.CSSProperties;
  }) => React.createElement("a", { href, style }, children),
}));

// Full fixture — fields match PublicStats in app/api/stats/public/route.ts L52-60:
//   totalSettlements (number), uniquePayers (number), uniqueRecipients (number),
//   totalVolumeUsd (number), perChain ({ settlements, volumeUsd }), tierSplit, asOf (ISO string)
const FULL_FIXTURE = {
  totalSettlements: 500,
  uniquePayers: 5,
  uniqueRecipients: 7,
  totalVolumeUsd: 1_500_000,
  perChain: {
    bnb: { settlements: 400, volumeUsd: 1_000_000 },
  },
  tierSplit: {
    trial: { settlements: 100, volumeUsd: 50_000 },
    paid:  { settlements: 400, volumeUsd: 1_450_000 },
  },
  asOf: "2026-09-10T12:00:00.000Z",
};

function mockFetch(data: unknown, ok = true) {
  vi.spyOn(global, "fetch").mockResolvedValueOnce({
    ok,
    json: () => Promise.resolve(data),
  } as Response);
}

// Import Hero after mocks are registered
import Hero from "../app/components/Hero";

// ── AC-3: happy path ──────────────────────────────────────────────────────────
describe("happy path — full PublicStats fixture", () => {
  it("renders totalSettlements via toLocaleString() — not dash", async () => {
    mockFetch(FULL_FIXTURE);
    render(React.createElement(Hero));
    // totalSettlements: 500 → (500).toLocaleString() = "500"
    await waitFor(() => {
      expect(screen.getByText((500).toLocaleString())).toBeDefined();
    });
  });

  it("renders uniquePayers via toLocaleString() — not dash", async () => {
    mockFetch(FULL_FIXTURE);
    render(React.createElement(Hero));
    // uniquePayers: 5 → (5).toLocaleString() = "5"
    await waitFor(() => {
      expect(screen.getAllByText((5).toLocaleString()).length).toBeGreaterThan(0);
    });
  });

  it("renders totalVolumeUsd via formatUsd() as $1.5M — not dash", async () => {
    mockFetch(FULL_FIXTURE);
    render(React.createElement(Hero));
    // totalVolumeUsd: 1_500_000 → "$1.5M" (1_500_000 / 1_000_000 = 1.5 → "$1.5M")
    await waitFor(() => {
      expect(screen.getByText("$1.5M")).toBeDefined();
    });
  });
});

// ── AC-4: no-throw + degrade ──────────────────────────────────────────────────
describe("graceful degrade — never throws, affected stat renders dash", () => {
  it("(a) missing totalSettlements → big number renders —", async () => {
    const { totalSettlements: _s, ...fixture } = FULL_FIXTURE;
    mockFetch(fixture);
    expect(() => render(React.createElement(Hero))).not.toThrow();
    await waitFor(() => expect(screen.getAllByText("—").length).toBeGreaterThan(0));
  });

  it("(b) missing uniquePayers → wallets renders —", async () => {
    const { uniquePayers: _p, ...fixture } = FULL_FIXTURE;
    mockFetch(fixture);
    expect(() => render(React.createElement(Hero))).not.toThrow();
    await waitFor(() => expect(screen.getAllByText("—").length).toBeGreaterThan(0));
  });

  it("(c) missing totalVolumeUsd → volume renders —", async () => {
    const { totalVolumeUsd: _v, ...fixture } = FULL_FIXTURE;
    mockFetch(fixture);
    expect(() => render(React.createElement(Hero))).not.toThrow();
    await waitFor(() => expect(screen.getAllByText("—").length).toBeGreaterThan(0));
  });

  it("(d) stats = {} → all three render —", async () => {
    mockFetch({});
    expect(() => render(React.createElement(Hero))).not.toThrow();
    await waitFor(() => expect(screen.getAllByText("—").length).toBeGreaterThanOrEqual(3));
  });

  it("(e) stats = null → all three render —", async () => {
    mockFetch(null);
    expect(() => render(React.createElement(Hero))).not.toThrow();
    await waitFor(() => expect(screen.getAllByText("—").length).toBeGreaterThanOrEqual(3));
  });

  it("(f) non-numeric field values (string / NaN) → affected stats render —", async () => {
    mockFetch({
      ...FULL_FIXTURE,
      totalSettlements: "not-a-number",
      uniquePayers: NaN,
      totalVolumeUsd: "abc",
    });
    expect(() => render(React.createElement(Hero))).not.toThrow();
    await waitFor(() => expect(screen.getAllByText("—").length).toBeGreaterThanOrEqual(3));
  });
});

// ── AC-5: fallback field names ────────────────────────────────────────────────
describe("fallback field names — payingWallets / volumeSettledUsd", () => {
  it("renders wallet count and volume from legacy fields — not dash", async () => {
    mockFetch({
      totalSettlements: 500,
      payingWallets: 9,             // legacy fallback for uniquePayers
      volumeSettledUsd: 2_000_000,  // legacy fallback for totalVolumeUsd
      asOf: "2026-09-10T12:00:00.000Z",
    });
    render(React.createElement(Hero));
    await waitFor(() => {
      // payingWallets: 9 → (9).toLocaleString() = "9"
      expect(screen.getAllByText((9).toLocaleString()).length).toBeGreaterThan(0);
      // volumeSettledUsd: 2_000_000 → formatUsd(2_000_000) = "$2.0M"
      expect(screen.getByText("$2.0M")).toBeDefined();
    });
  });
});
