/**
 * receipt-pq-loadfail.test.ts — if the post-quantum signer module cannot load
 * at all, receipts must still be issued with their ECDSA signature.
 */
import { describe, it, expect, vi, afterEach } from "vitest";
import { Wallet } from "ethers";

vi.mock("@/app/lib/receipt-pq", () => {
  throw new Error("simulated ML-DSA module load failure");
});

vi.mock("@/app/lib/relayer-key", async () => {
  const { Wallet } = await import("ethers");
  return {
    loadRelayerKey: () => {
      const pk = process.env.RELAYER_PRIVATE_KEY!;
      return { ok: true, privateKey: pk, address: new Wallet(pk).address };
    },
  };
});

import { signReceiptFields, verifyReceiptSignature, type ReceiptSignedFields } from "@/app/lib/receipt";

afterEach(() => { delete process.env.RELAYER_PRIVATE_KEY; delete process.env.RECEIPT_PQ_SEED; });

describe("PQ module load failure", () => {
  it("still returns a valid ECDSA-only receipt proof", async () => {
    process.env.RELAYER_PRIVATE_KEY = "0x" + "22".repeat(32);
    process.env.RECEIPT_PQ_SEED = "11".repeat(32);
    const errSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const f: ReceiptSignedFields = {
      receiptId: "rct_0123456789abcdef01234567", createdAt: "2026-12-07T00:00:00.000Z",
      txHash: "0x" + "ab".repeat(32), chain: "bnb", payer: "0x" + "01".repeat(20),
      recipient: "0x" + "02".repeat(20), token: "USDT", tokenAmount: "1", tokenAmountRaw: "1000000000000000000",
      method: "eip7702", sandbox: false,
    };
    const proof = await signReceiptFields(f);
    expect(Object.keys(proof).sort()).toEqual(["signature", "signedAt", "signedBy"]);
    expect(verifyReceiptSignature(f, proof.signature, new Wallet(process.env.RELAYER_PRIVATE_KEY).address)).toBe(true);
    expect(errSpy).toHaveBeenCalled();
    errSpy.mockRestore();
  });
});
