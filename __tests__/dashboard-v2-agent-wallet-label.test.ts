/**
 * dashboard-v2-agent-wallet-label.test.ts
 *
 * Regression guard for Defect A: the account chip in the v2 sidebar
 * previously rendered a hard-coded "Agent Wallet" secondary label
 * (<div className="e">Agent Wallet</div>) that is incorrect for EOA
 * users.  The fix removes this element entirely.
 *
 * We grep the source rather than mounting a component to keep the test
 * dependency-free while still pinning the structural contract.
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const source = readFileSync(
  resolve(__dirname, "..", "app", "dashboard", "v2", "DashboardV2.tsx"),
  "utf8",
);

describe("DashboardV2 — account chip", () => {
  it("does not contain the hard-coded 'Agent Wallet' label", () => {
    expect(source).not.toMatch(/Agent Wallet/);
  });

  it("does not contain a <div className=\"e\"> inside the account chip", () => {
    expect(source).not.toMatch(/className=["']e["']/);
  });

  it("still renders the address line (.n)", () => {
    // The .n element (short address) must remain
    expect(source).toMatch(/className=["']n["']/);
  });
});

// ── CSS guard — ensure the orphaned .e rule was removed ─────────────────────

const consoleCss = readFileSync(
  resolve(__dirname, "..", "app", "dashboard", "console.css"),
  "utf8",
);

describe("console.css — orphaned .e rule", () => {
  it("no longer defines .side .acct .who .e", () => {
    expect(consoleCss).not.toMatch(/\.side\s+\.acct\s+\.who\s+\.e\b/);
  });
});
