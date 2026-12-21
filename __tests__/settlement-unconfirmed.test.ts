/**
 * "Sent, but not confirmed in time" must never look like an ordinary failure:
 * callers sign a failed payment again, which would pay twice.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const chain = vi.hoisted(() => ({ send: vi.fn(), receipt: vi.fn() }));
vi.mock("viem", async orig => ({
  ...(await orig<typeof import("viem")>()),
  createWalletClient: () => ({ sendTransaction: chain.send }),
  createPublicClient: () => ({ waitForTransactionReceipt: chain.receipt, getTransactionCount: async () => 1 }),
}));
vi.mock("@/app/lib/relayer-key", () => ({ loadRelayerKey: () => ({ ok: true, privateKey: "0x" + "11".repeat(32), address: "0x" + "22".repeat(20) }) }));

import { settlePayment, type PayParams } from "@/app/lib/relayer";
import { submitToRelay, type SignedPayment } from "@/app/lib/agentic-wallet-sign";

const HASH = "0x" + "ab".repeat(32);
const A = ("0x" + "33".repeat(20)) as `0x${string}`;
const H = ("0x" + "44".repeat(32)) as `0x${string}`;
const params = { owner: A, facilitator: A, token: A, amount: 1n, to: A, nonce: 1n, deadline: 9999999999n, witnessSig: ("0x" + "55".repeat(65)) as `0x${string}`, authorization: { chainId: 56, address: A, nonce: 0, yParity: 0, r: H, s: H }, chainKey: "bnb" } as PayParams;

describe("the relayer", () => {
  beforeEach(() => { chain.send.mockReset(); chain.receipt.mockReset(); });
  it("no receipt after sending: unconfirmed, with the hash", async () => {
    chain.send.mockResolvedValue(HASH);
    chain.receipt.mockRejectedValue(new Error("Timed out while waiting for transaction"));
    expect(await settlePayment(params)).toMatchObject({ success: false, unconfirmed: true, txHash: HASH });
  });
  it("never sent, or mined and reverted: an ordinary failure", async () => {
    chain.send.mockRejectedValue(new Error("insufficient funds"));
    expect((await settlePayment(params)).unconfirmed).toBeUndefined();
    chain.send.mockResolvedValue(HASH);
    chain.receipt.mockResolvedValue({ status: "reverted", gasUsed: 1n, effectiveGasPrice: 1n, blockNumber: 1n });
    const r = await settlePayment(params);
    expect(r.success).toBe(false);
    expect(r.unconfirmed).toBeUndefined();
  });
});

describe("submitToRelay", () => {
  afterEach(() => vi.unstubAllGlobals());
  const signed = { chain: "bnb", token: "USDT", fromAddr: A, to: A, amountRaw: 1n, nonceUint: 1n, deadline: 1n, witnessSig: "0x", authorization: {} } as unknown as SignedPayment;
  const answer = (r: Response) => { vi.stubGlobal("fetch", vi.fn(async () => r)); return submitToRelay("http://x", "k", signed); };
  const json = (s: number, b: unknown) => new Response(JSON.stringify(b), { status: s, headers: { "content-type": "application/json" } });
  it("throws when the outcome isn't known, so callers don't sign again", async () => {
    await expect(answer(json(400, { code: "SETTLEMENT_UNCONFIRMED", pendingTxHash: HASH }))).rejects.toThrow(HASH);
    await expect(answer(json(500, { code: "SETTLEMENT_UNCONFIRMED" }))).rejects.toThrow(/not confirmed/);
    await expect(answer(new Response("<html>", { status: 504 }))).rejects.toThrow(/no answer/);
  });
  it("returns ordinary answers unread", async () => {
    for (const [s, b] of [[200, { txHash: HASH }], [400, { error: "Relay failed" }], [402, { error: "gas" }], [503, { error: "busy" }], [500, { error: "x", step: "getSubscription" }]] as const) {
      const r = await answer(json(s, b));
      expect(r.status).toBe(s);
      expect(await r.json()).toEqual(b);
    }
  });
});
