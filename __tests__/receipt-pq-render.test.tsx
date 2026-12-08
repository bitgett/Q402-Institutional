// @vitest-environment happy-dom
/**
 * receipt-pq-render.test.tsx — the public receipt card with a post-quantum
 * co-signature: the extra row renders only when the receipt carries one, and
 * the Verify button checks it locally against the anchored key.
 */
import { describe, it, expect, vi, afterEach } from "vitest";
import { render, screen, cleanup, fireEvent, waitFor } from "@testing-library/react";
import React from "react";
import { Wallet, getBytes, hexlify, toUtf8Bytes } from "ethers";
import { ml_dsa65 } from "@noble/post-quantum/ml-dsa.js";

afterEach(cleanup);

const RELAYER_PK = "0x" + "22".repeat(32);
const PQ_SEED = new Uint8Array(32).fill(0x11);

vi.mock("@/app/lib/receipt-pq-key", async (importOriginal) => {
  const orig = await importOriginal<typeof import("@/app/lib/receipt-pq-key")>();
  const { ml_dsa65 } = await import("@noble/post-quantum/ml-dsa.js");
  const { hexlify } = await import("ethers");
  return {
    ...orig,
    RECEIPT_PQ_PUBLIC_KEY: hexlify(ml_dsa65.keygen(new Uint8Array(32).fill(0x11)).publicKey),
    RECEIPT_PQ_REQUIRED_FROM: "2026-12-05T00:00:00.000Z",
  };
});

vi.mock("@/app/lib/wallets", async (importOriginal) => {
  const orig = await importOriginal<typeof import("@/app/lib/wallets")>();
  const { Wallet } = await import("ethers");
  return { ...orig, RELAYER_ADDRESS: new Wallet("0x" + "22".repeat(32)).address };
});

import ReceiptCard from "@/app/receipt/[id]/ReceiptCard";
import { canonicalize, receiptDigest, type Receipt, type ReceiptSignedFields } from "@/app/lib/receipt-shared";
import { RECEIPT_PQ_CONTEXT, receiptPqKeyId, RECEIPT_PQ_PUBLIC_KEY } from "@/app/lib/receipt-pq-key";

async function makeReceipt(opts: { pq: boolean; tamperPq?: boolean; createdAt?: string }): Promise<Receipt> {
  const fields: ReceiptSignedFields = {
    receiptId:      "rct_0123456789abcdef01234567",
    createdAt:      opts.createdAt ?? "2026-12-07T00:00:00.000Z",
    txHash:         "0x" + "ab".repeat(32),
    chain:          "bnb",
    payer:          "0x" + "01".repeat(20),
    recipient:      "0x" + "02".repeat(20),
    token:          "USDT",
    tokenAmount:    "12.5",
    tokenAmountRaw: "12500000000000000000",
    method:         "eip7702",
    sandbox:        false,
  };
  const digest = receiptDigest(canonicalize(fields));
  const relayer = new Wallet(RELAYER_PK);
  const receipt = {
    ...fields,
    showTier: false,
    webhook: { configured: false, event: "payment.settled", deliveryStatus: "skipped" },
    signature: await relayer.signMessage(getBytes(digest)),
    signedBy:  relayer.address.toLowerCase(),
    signedAt:  "2026-12-07T00:00:01.000Z",
  } as unknown as Receipt;
  if (opts.pq) {
    const { secretKey } = ml_dsa65.keygen(PQ_SEED);
    const sig = ml_dsa65.sign(getBytes(digest), secretKey, { context: toUtf8Bytes(RECEIPT_PQ_CONTEXT) });
    if (opts.tamperPq) sig[10] ^= 0xff;
    receipt.pqSignature = hexlify(sig);
    receipt.pqAlg = "ML-DSA-65";
    receipt.pqKeyId = receiptPqKeyId(RECEIPT_PQ_PUBLIC_KEY);
  }
  return receipt;
}

describe("ReceiptCard post-quantum row", () => {
  it("shows the row and verifies both signatures on click", async () => {
    render(<ReceiptCard initialReceipt={await makeReceipt({ pq: true })} />);
    expect(screen.getByText("Quantum-resistant signature")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /verify this receipt/i }));
    await waitFor(() => expect(screen.getByText("Quantum-resistant signature verified")).toBeTruthy(), { timeout: 3000 });
    expect(screen.getByText(/Verified — ECDSA signature matched/)).toBeTruthy();
  });

  it("flags a broken post-quantum signature", async () => {
    render(<ReceiptCard initialReceipt={await makeReceipt({ pq: true, tamperPq: true })} />);
    fireEvent.click(screen.getByRole("button", { name: /verify this receipt/i }));
    await waitFor(() => expect(screen.getByText("Quantum-resistant signature did not verify")).toBeTruthy(), { timeout: 3000 });
  });

  it("old receipts (before the required date) without a co-signature show no extra row", async () => {
    render(<ReceiptCard initialReceipt={await makeReceipt({ pq: false, createdAt: "2026-11-01T00:00:00.000Z" })} />);
    expect(screen.queryByText(/Quantum-resistant/)).toBeNull();
  });

  it("a newer receipt with the co-signature stripped fails instead of hiding the row", async () => {
    render(<ReceiptCard initialReceipt={await makeReceipt({ pq: false })} />);
    expect(screen.getByText("Quantum-resistant signature")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /verify this receipt/i }));
    await waitFor(() => expect(screen.getByText("Quantum-resistant signature missing")).toBeTruthy(), { timeout: 3000 });
  });

  it("shows the algorithm and key id from the verifier, not from the receipt", async () => {
    const r = await makeReceipt({ pq: true });
    r.pqAlg = "FAKE" as unknown as "ML-DSA-65";
    r.pqKeyId = "0xdeadbeef";
    render(<ReceiptCard initialReceipt={r} />);
    expect(screen.queryByText(/FAKE|0xdeadbeef/)).toBeNull();
    expect(screen.getByText(new RegExp(receiptPqKeyId(RECEIPT_PQ_PUBLIC_KEY)))).toBeTruthy();
  });
});
