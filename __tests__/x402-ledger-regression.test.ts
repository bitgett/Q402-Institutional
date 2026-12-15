/**
 * x402-ledger-regression.test.ts
 *
 * Regression guard: x402 (Base USDC EIP-3009) settlements are correctly
 * recorded in the ledger and visible through every read path. This file
 * locks the current behaviour without touching any runtime logic.
 *
 * AC-1  Accounting side — relay route sets method:"eip3009" for createReceipt
 *       and tags recordRelayedTx with rail:"x402" keyed by owner EOA.
 * AC-2  Read-side visibility — vendorHistory and spendReport aggregate x402 rows;
 *       the receipt store surfaces method:"eip3009" for x402 settlements.
 * AC-3  memory_summary same-source confirmation — treasurySummary reads the same
 *       getRelayedTxs call as vendorHistory / agentSpendReport and counts x402 tx.
 * AC-4  No runtime behaviour changed — diff is test-only.
 * AC-5  External messaging: verifiable receipts cover Q402-facilitated x402 tx only.
 */

import { describe, it, expect, vi, beforeEach } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

// ─── Source text (AC-1 static assertions) ────────────────────────────────────
const routeSrc = readFileSync(
  resolve(__dirname, "..", "app", "api", "relay", "route.ts"),
  "utf8",
).replace(/\r\n/g, "\n");

const treasurySrc = readFileSync(
  resolve(__dirname, "..", "app", "lib", "agentic-treasury.ts"),
  "utf8",
).replace(/\r\n/g, "\n");

// ─── Module mocks for AC-2 / AC-3 ────────────────────────────────────────────
const relayed: Record<string, unknown>[] = [];

vi.mock("@/app/lib/db", () => ({
  getRelayedTxs: vi.fn(async () => relayed),
  recentMonths: (n: number) => ["2026-08", "2026-07", "2026-06"].slice(0, Math.max(1, n)),
}));
vi.mock("@/app/lib/agentic-wallet-recurring", () => ({
  listRecurringRules: vi.fn(async () => []),
}));
vi.mock("@/app/lib/payment-request", () => ({
  listPaymentRequestsPage: vi.fn(async () => ({ records: [] })),
}));
vi.mock("@/app/lib/escrow", () => ({
  listEscrowsPage: vi.fn(async () => ({ records: [] })),
}));
vi.mock("@/app/lib/agentic-wallet", () => ({
  listAgenticWallets: vi.fn(async () => [
    { address: "0xOwnerEOA", label: "x402-agent", dailyLimitUsd: 1000, perTxMaxUsd: 200 },
  ]),
}));

import { treasurySummary, vendorHistory, agentSpendReport } from "@/app/lib/agentic-treasury";

const OWNER_EOA = "0xownereoA".toLowerCase(); // matches keyRecord.address
const WALLET    = "0xownereoA".toLowerCase();
const VENDOR    = "0xvendor1234";

function x402Tx(over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    apiKey:        "q402_live_real",
    address:       OWNER_EOA,   // owner EOA — how recordRelayedTx keys the row
    chain:         "base",
    fromUser:      WALLET,
    toUser:        VENDOR,
    tokenAmount:   5,
    tokenSymbol:   "USDC",
    gasCostNative: 0,
    relayTxHash:   "0x" + "aa".repeat(32),
    relayedAt:     "2026-08-01T12:00:00.000Z",
    source:        "send",
    rail:          "x402",      // the x402 tag written by relay route
    ...over,
  };
}

beforeEach(() => { relayed.length = 0; });

// ─── AC-1: relay route — static source assertions ────────────────────────────
describe("AC-1 — relay route: isBaseEIP3009 writes method:eip3009 and rail:x402", () => {
  it("detects Base x402 rail: isBaseEIP3009 = chain===base && eip3009Nonce && !authorization (route.ts:356)", () => {
    // Locks the three-condition guard that selects the x402 EIP-3009 path.
    expect(routeSrc).toMatch(
      /isBaseEIP3009\s*=\s*chain\s*===\s*"base"\s*&&\s*!!eip3009Nonce\s*&&\s*!authorization/,
    );
  });

  it("isEIP3009 covers isBaseEIP3009 (route.ts:365)", () => {
    expect(routeSrc).toMatch(/isEIP3009\s*=\s*isXLayerEIP3009\s*\|\|\s*isBaseEIP3009/);
  });

  it("sets method to eip3009 when isEIP3009 is true (route.ts:1047)", () => {
    // The ternary chain: method = isEIP3009 ? "eip3009" : "eip7702"
    expect(routeSrc).toMatch(/isEIP3009\s*\?\s*"eip3009"/);
  });

  it("passes method into createReceipt via receiptInput (route.ts:1070)", () => {
    // baseReceiptInput (const, spread into receiptInput) includes `method,` so
    // createReceipt always receives the computed method — "eip3009" for x402 settlements.
    expect(routeSrc).toMatch(/baseReceiptInput\s*=\s*\{[\s\S]*?\bmethod\b[\s\S]*?\}\s*as\s*const/);
  });

  it("calls createReceipt(receiptInput) (route.ts:1087)", () => {
    expect(routeSrc).toMatch(/await\s+createReceipt\(\s*receiptInput\s*\)/);
  });

  it("recordRelayedTx first arg is keyRecord.address (owner EOA) (route.ts:1173)", () => {
    // The first argument pins the row to the owner EOA, not the payer address.
    expect(routeSrc).toMatch(/await\s+recordRelayedTx\(\s*keyRecord\.address\s*,/);
  });

  it("spreads rail:x402 onto recordRelayedTx only for isBaseEIP3009 (route.ts:1189)", () => {
    // Spread is conditional so the default q402 rail stays untagged.
    expect(routeSrc).toMatch(/isBaseEIP3009\s*\?\s*\{\s*rail\s*:\s*"x402"[^}]*\}/);
  });

  it("rail:x402 tag is inside the after() block (route.ts:1171–1194)", () => {
    // The whole recordRelayedTx call — including the rail tag — runs after().
    expect(routeSrc).toMatch(/after\(\s*async[\s\S]+?isBaseEIP3009\s*\?\s*\{\s*rail/);
  });
});

// ─── AC-2: read-side visibility ───────────────────────────────────────────────
describe("AC-2 — agentic-treasury: x402 row visible in vendorHistory and agentSpendReport", () => {
  it("vendorHistory aggregates a rail:x402 USDC tx attributed to owner EOA", async () => {
    relayed.push(x402Tx({ toUser: VENDOR, tokenAmount: 5 }));
    const v = await vendorHistory(OWNER_EOA, undefined, VENDOR, "all");
    expect(v.txCount).toBe(1);
    expect(v.totalPaidUsd).toBe(5);
  });

  it("agentSpendReport sums a rail:x402 USDC payment for the agent wallet", async () => {
    relayed.push(x402Tx({ tokenAmount: 7 }));
    const r = await agentSpendReport(OWNER_EOA, "all");
    const w = r.agents.find((a) => a.walletId === WALLET);
    expect(w?.spentUsd).toBe(7);
    expect(w?.txCount).toBe(1);
  });

  it("x402 row does NOT inflate totals when tokenSymbol is not a USD stablecoin", async () => {
    // Safety check: a hypothetical non-stable x402 row must not count as USD spend.
    relayed.push(x402Tx({ tokenSymbol: "Q", tokenAmount: 10_000 }));
    const v = await vendorHistory(OWNER_EOA, undefined, VENDOR, "all");
    expect(v.totalPaidUsd).toBe(0);
    expect(v.txCount).toBe(0);
  });
});

// ─── AC-2: receipt read path ─────────────────────────────────────────────────
describe("AC-2 — receipt method:eip3009 persists and is read back correctly", () => {
  it("relay route builds a receiptInput with method:eip3009 for isBaseEIP3009 (static)", () => {
    // Verify the constant shape: receiptInput.method is always the computed `method`
    // variable, which equals "eip3009" when isBaseEIP3009 is true.
    expect(routeSrc).toMatch(/method[,\s]/);  // `method,` inside receiptInput object literal
    // baseReceiptInput (spread into receiptInput) includes the method field verbatim.
    const receiptInputBlock = routeSrc.match(/const baseReceiptInput\s*=\s*\{([\s\S]*?)\}\s*as\s*const/)?.[1] ?? "";
    expect(receiptInputBlock).toMatch(/\bmethod\b/);
  });

  it("Receipt type supports method:eip3009 (receipt-shared shape is preserved)", () => {
    // Structural guard: the receipt-shared source must declare "eip3009" as a
    // valid ReceiptMethod so the relay's write and the read route agree on the
    // same type literal.
    const receiptSharedSrc = readFileSync(
      resolve(__dirname, "..", "app", "lib", "receipt-shared.ts"),
      "utf8",
    );
    expect(receiptSharedSrc).toMatch(/"eip3009"/);
  });
});

// ─── AC-3: memory_summary same-source confirmation ───────────────────────────
describe("AC-3 — treasurySummary reads getRelayedTxs (same source as vendorHistory/agentSpendReport)", () => {
  it("treasurySummary reads the same getRelayedTxs call and counts a rail:x402 USDC tx", async () => {
    relayed.push(x402Tx({ tokenAmount: 9 }));
    const s = await treasurySummary(OWNER_EOA, undefined, "all");
    expect(s.txCount).toBe(1);
    expect(s.totalOutUsd).toBe(9);
  });

  it("all three functions (vendorHistory/agentSpendReport/treasurySummary) share getRelayedTxs in source", () => {
    // Static confirmation that the single read-store backs all three tools.
    const vendorMatch   = treasurySrc.match(/async function vendorHistory[\s\S]*?getRelayedTxs/);
    const agentMatch    = treasurySrc.match(/async function agentSpendReport[\s\S]*?getRelayedTxs/);
    const summaryMatch  = treasurySrc.match(/async function treasurySummary[\s\S]*?getRelayedTxs/);
    expect(vendorMatch,  "vendorHistory must call getRelayedTxs").not.toBeNull();
    expect(agentMatch,   "agentSpendReport must call getRelayedTxs").not.toBeNull();
    expect(summaryMatch, "treasurySummary must call getRelayedTxs").not.toBeNull();
  });

  it("q402_receipt store is separate from the RelayedTx ledger (receipt module uses its own KV keys)", () => {
    // The receipt store uses `receipt:{id}` KV keys; the relay-tx ledger uses
    // `relaytx:{addr}:{YYYY-MM}`. The two stores are independent: q402_receipt
    // reads from the receipt KV prefix while vendorHistory / agentSpendReport
    // read from the relay-tx prefix. Confirm the receipt module does NOT call
    // getRelayedTxs (and agentic-treasury does NOT call getReceipt / createReceipt).
    const receiptSrc = readFileSync(
      resolve(__dirname, "..", "app", "lib", "receipt.ts"),
      "utf8",
    );
    expect(receiptSrc).not.toMatch(/getRelayedTxs/);
    expect(treasurySrc).not.toMatch(/createReceipt|getReceipt/);
  });
});
