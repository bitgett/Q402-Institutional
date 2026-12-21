/**
 * What the approval page says happened, for the answers the MCP library really
 * gives (shapes copied from @quackai/q402-mcp and the routes it calls).
 * "Sent" needs a transaction; "failed" needs a sure no.
 */
import { describe, it, expect, vi } from "vitest";
vi.mock("@vercel/kv", () => ({ kv: {} }));
import { readOutcome } from "@/app/lib/oauth/mcp-run";

const TX = "0x" + "ab".repeat(32), TX2 = "0x" + "cd".repeat(32), RCT = "rct_" + "1".repeat(24);
const said = (value: unknown, isError = false, lead?: string) => ({
  ...(isError ? { isError } : {}),
  content: [...(lead ? [{ type: "text", text: lead }] : []), { type: "text", text: typeof value === "string" ? value : JSON.stringify(value, null, 2) }],
});
const pay = (result: object, more: object = {}) => said({ result: { success: false, sandbox: false, txHash: "", ...result }, guardsApplied: ["wallet=agentic-server", "mode=live"], ...more });
const batch = (status: string, results: object[], more: object = {}) =>
  said({ mode: "live", status, result: { ok: status === "success", totalSuccess: results.length, totalFailed: 0, results }, guardsApplied: [], ...more });

const CASES: Array<[string, string, object, string]> = [
  ["pay: settled", "q402_pay", pay({ success: true, txHash: TX, receiptId: RCT }), "sent"],
  ["pay: no answer in time", "q402_pay", pay({ unconfirmed: true }, { outcomeUnknown: "check first" }), "unsure"],
  ["pay: held or in flight (202)", "q402_pay", pay({ pending: true, retryAfterSec: 5 }), "unsure"],
  ["pay: refused", "q402_pay", pay({}), "failed"],
  ["pay: library threw", "q402_pay", said({ error: "boom", tool: "q402_pay" }, true), "unsure"],
  ["pay: split, all legs", "q402_pay", pay({ success: true, split: true, txHash: TX, legs: [{ txHash: TX }, { txHash: TX2 }] }), "sent"],
  ["pay: split, one leg", "q402_pay", pay({ split: true, partial: true, txHash: TX, legs: [{ txHash: TX }, { error: "x" }] }), "partial"],
  ["pay: trial key outside its chains", "q402_pay", pay({ sandbox: true, txHash: TX, receiptId: RCT }, { setupHint: "needs a Multichain key" }), "failed"],
  ["batch: settled", "q402_batch_pay", batch("success", [{ success: true, txHash: TX }, { success: true, txHash: TX2 }]), "sent"],
  ["batch: held by the Spend Cap (202, no results)", "q402_batch_pay", batch("success", []), "unsure"],
  ["batch: some rows", "q402_batch_pay", batch("partial_failure", [{ success: true, txHash: TX }, { success: false, error: "x" }]), "partial"],
  ["batch: stopped before the first row", "q402_batch_pay", batch("aborted", [{ success: false, error: "x" }]), "failed"],
  ["batch: not confirmed", "q402_batch_pay", said({ mode: "live", status: "settlement_uncertain", error: "timeout" }), "unsure"],
  ["request: paid", "q402_request_pay", said({ ok: true, status: "paid", txHash: TX, receiptId: RCT }), "sent"],
  ["request: not confirmed", "q402_request_pay", said({ ok: false, status: "unconfirmed", txHash: null, error: "OUTCOME_UNKNOWN" }), "unsure"],
  ["request: refused", "q402_request_pay", said({ ok: false, status: "failed", txHash: null, error: "EXPIRED" }), "failed"],
  ["bridge: submitted", "q402_bridge_send", said({ sandbox: false, success: true, messageId: "0x1", txHash: TX }), "sent"],
  ["bridge: refused", "q402_bridge_send", said({ sandbox: false, httpStatus: 402, error: "GAS_TANK_LOW" }, true), "failed"],
  ["bridge: server error", "q402_bridge_send", said({ sandbox: false, httpStatus: 502, error: "x" }, true), "unsure"],
  ["bridge: no answer", "q402_bridge_send", said("Bridge fetch failed: timeout. Retry; the bridge may still be in flight", true), "unsure"],
  ["bridge: trial", "q402_bridge_send", said({ sandbox: true, success: false, txHash: "0x" + "0".repeat(64) }), "failed"],
  ["oft: submitted", "q402_oft_send", said({ success: true, txHash: TX, guid: "0x2" }), "sent"],
  ["oft: refused", "q402_oft_send", said('Bridge failed (HTTP 409): {"error":"BUSY"}', true), "failed"],
  ["deposit: settled", "q402_yield_deposit", said({ action: "yield_deposit", txHash: TX, status: "ok" }, false, "Supplied 1 USDT"), "sent"],
  ["deposit: unconfirmed", "q402_yield_deposit", said({ status: "uncertain", success: false, txHash: TX }, true), "unsure"],
  ["withdraw: queued at Zircuit", "q402_yield_withdraw", said({ action: "yield_withdraw_request", pending: true, requestId: "7", txHash: TX }, false, "Withdrawal requested"), "sent"],
  ["cancel: done", "q402_yield_cancel", said({ requestId: "7", txHash: TX }, false, "Canceled"), "sent"],
  ["stake: settled", "q402_stake", said({ status: "settled", txHash: TX }, false, "Staked 5 Q"), "sent"],
  ["stake: same one still running", "q402_stake", said({ status: "processing", idempotent: true }, false, "Q stake submitted on BNB."), "unsure"],
  ["unstake: all", "q402_unstake", said({ action: "unstake", status: "settled", settled: 2, failed: 0, total: 2, results: [{ status: "settled", txHash: TX }, { status: "settled", txHash: TX2 }] }), "sent"],
  ["unstake: refused", "q402_unstake", said({ action: "unstake", status: "partial_failure", settled: 0, failed: 1, total: 1, results: [{ status: "failed", error: "WALLET_BUSY" }] }, true), "failed"],
  ["unstake: one unconfirmed", "q402_unstake", said({ action: "unstake", status: "partial_uncertain", settled: 0, failed: 0, total: 1, results: [{ status: "uncertain", txHash: TX }] }, true), "unsure"],
  ["unstake: one of two", "q402_unstake", said({ action: "unstake", status: "partial_failure", settled: 1, failed: 1, total: 2, results: [{ status: "settled", txHash: TX }, { status: "failed" }] }, true), "partial"],
  ["unstake: replay without a transaction", "q402_unstake", said({ action: "unstake", status: "settled", settled: 1, failed: 0, total: 1, results: [{ status: "settled" }] }), "unsure"],
  ["nothing readable", "q402_pay", {}, "failed"],
];

describe("readOutcome", () => {
  it.each(CASES)("%s", (_name, tool, result, state) => {
    expect(readOutcome(tool, result, true).state).toBe(state);
  });

  it("nothing ran when the approval wasn't claimed, whatever the text says", () => {
    expect(readOutcome("q402_pay", pay({ success: true, txHash: TX }), false)).toMatchObject({ state: "failed", tx: [], receiptId: null });
  });

  it("a made-up answer carries no transaction or receipt", () => {
    expect(readOutcome("q402_pay", pay({ sandbox: true, txHash: TX, receiptId: RCT }), true)).toMatchObject({ tx: [], receiptId: null });
  });

  it("collects every transaction once and never repeats a key", () => {
    expect(readOutcome("q402_batch_pay", batch("success", [{ success: true, txHash: TX }, { success: true, txHash: TX2 }, { success: true, txHash: TX }]), true).tx).toEqual([TX, TX2]);
    expect(readOutcome("q402_pay", pay({}, { guardsApplied: ["server_message=bad key q402_live_abc123"] }), true).message).toBe("bad key (key)");
  });
});
