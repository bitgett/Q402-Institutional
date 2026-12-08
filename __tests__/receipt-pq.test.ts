/**
 * receipt-pq.test.ts — ML-DSA-65 (FIPS 204) co-signature on Trust Receipts.
 *
 *   1. Round trip: the server co-signs the same digest the ECDSA path signs,
 *      and the client-side verifier accepts it against the anchored key.
 *   2. Tampering any signed field, using a different key, or dropping the
 *      FIPS 204 context makes verification fail.
 *   3. The key loader refuses to sign when the seed is missing, malformed,
 *      unanchored, or derives to a different key than the anchored one.
 *   4. Backward compatible: with no seed configured, signReceiptFields returns
 *      exactly the old ECDSA-only shape, and old receipts still verify.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { ml_dsa65 } from "@noble/post-quantum/ml-dsa.js";
import { Wallet, getBytes, hexlify } from "ethers";

const TEST_SEED = "11".repeat(32);

vi.mock("@/app/lib/receipt-pq-key", async (importOriginal) => {
  const orig = await importOriginal<typeof import("@/app/lib/receipt-pq-key")>();
  const { ml_dsa65 } = await import("@noble/post-quantum/ml-dsa.js");
  const { hexlify } = await import("ethers");
  const pk = hexlify(ml_dsa65.keygen(new Uint8Array(32).fill(0x11)).publicKey);
  return { ...orig, RECEIPT_PQ_PUBLIC_KEY: pk };
});

vi.mock("@/app/lib/relayer-key", async () => {
  const { Wallet } = await import("ethers");
  return {
    loadRelayerKey: () => {
      const pk = process.env.RELAYER_PRIVATE_KEY;
      if (!pk) return { ok: false, reason: "missing", detail: "RELAYER_PRIVATE_KEY not set" };
      return { ok: true, privateKey: pk, address: new Wallet(pk).address };
    },
  };
});

import { RECEIPT_PQ_PUBLIC_KEY } from "@/app/lib/receipt-pq-key";
import {
  loadReceiptPqKey,
  signReceiptDigestPq,
  _resetReceiptPqCacheForTesting,
} from "@/app/lib/receipt-pq";
import {
  canonicalize,
  receiptDigest,
  signReceiptFields,
  verifyReceiptSignature,
  verifyReceiptPqSignature,
  publicView,
  type Receipt,
  type ReceiptSignedFields,
} from "@/app/lib/receipt";

const TEST_RELAYER_PK = "0x" + "22".repeat(32);

function fields(over: Partial<ReceiptSignedFields> = {}): ReceiptSignedFields {
  return {
    receiptId:      "rct_0123456789abcdef01234567",
    createdAt:      "2026-12-07T00:00:00.000Z",
    txHash:         "0x" + "ab".repeat(32),
    chain:          "bnb",
    payer:          "0x" + "01".repeat(20),
    recipient:      "0x" + "02".repeat(20),
    token:          "USDT",
    tokenAmount:    "12.5",
    tokenAmountRaw: "12500000000000000000",
    method:         "eip7702",
    sandbox:        false,
    ...over,
  };
}

const digestOf = (f: ReceiptSignedFields) => receiptDigest(canonicalize(f));

beforeEach(() => {
  _resetReceiptPqCacheForTesting();
  process.env.RELAYER_PRIVATE_KEY = TEST_RELAYER_PK;
  delete process.env.RECEIPT_PQ_SEED;
});
afterEach(() => {
  delete process.env.RELAYER_PRIVATE_KEY;
  delete process.env.RECEIPT_PQ_SEED;
});

describe("ML-DSA-65 round trip", () => {
  it("anchored key is a real 1,952-byte ML-DSA-65 public key", () => {
    expect(getBytes(RECEIPT_PQ_PUBLIC_KEY).length).toBe(1952);
  });

  it("a co-signature verifies against the anchored key", async () => {
    const f = fields();
    const proof = signReceiptDigestPq(digestOf(f), loadReceiptPqKey(TEST_SEED));
    expect(proof).not.toBeNull();
    expect(proof!.pqAlg).toBe("ML-DSA-65");
    expect(getBytes(proof!.pqSignature).length).toBe(3309);
    expect(await verifyReceiptPqSignature(f, proof!.pqSignature, RECEIPT_PQ_PUBLIC_KEY)).toBe(true);
  });

  it("fails when any signed field is tampered with", async () => {
    const f = fields();
    const proof = signReceiptDigestPq(digestOf(f), loadReceiptPqKey(TEST_SEED))!;
    expect(await verifyReceiptPqSignature(fields({ tokenAmount: "125" }), proof.pqSignature, RECEIPT_PQ_PUBLIC_KEY)).toBe(false);
    expect(await verifyReceiptPqSignature(fields({ recipient: "0x" + "03".repeat(20) }), proof.pqSignature, RECEIPT_PQ_PUBLIC_KEY)).toBe(false);
  });

  it("fails against a different public key", async () => {
    const f = fields();
    const proof = signReceiptDigestPq(digestOf(f), loadReceiptPqKey(TEST_SEED))!;
    const otherPk = hexlify(ml_dsa65.keygen(new Uint8Array(32).fill(0x33)).publicKey);
    expect(await verifyReceiptPqSignature(f, proof.pqSignature, otherPk)).toBe(false);
  });

  it("fails for a signature made without the receipt context", async () => {
    const f = fields();
    const { secretKey } = ml_dsa65.keygen(new Uint8Array(32).fill(0x11));
    const noCtx = hexlify(ml_dsa65.sign(getBytes(digestOf(f)), secretKey));
    expect(await verifyReceiptPqSignature(f, noCtx, RECEIPT_PQ_PUBLIC_KEY)).toBe(false);
  });

  it("rejects junk and empty inputs without throwing", async () => {
    const f = fields();
    expect(await verifyReceiptPqSignature(f, "0x1234", RECEIPT_PQ_PUBLIC_KEY)).toBe(false);
    expect(await verifyReceiptPqSignature(f, "", RECEIPT_PQ_PUBLIC_KEY)).toBe(false);
    expect(await verifyReceiptPqSignature(f, "0x" + "00".repeat(3309), "")).toBe(false);
  });
});

describe("loadReceiptPqKey refuses bad configuration", () => {
  it("missing seed", () => {
    const r = loadReceiptPqKey(undefined);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.reason).toBe("missing");
  });
  it("malformed seed", () => {
    const r = loadReceiptPqKey("abc");
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.reason).toBe("invalid");
  });
  it("no anchored public key", () => {
    const r = loadReceiptPqKey(TEST_SEED, "");
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.reason).toBe("unanchored");
  });
  it("seed that derives to a different key than the anchored one", () => {
    const r = loadReceiptPqKey("44".repeat(32));
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.reason).toBe("mismatch");
    expect(signReceiptDigestPq(digestOf(fields()), r)).toBeNull();
  });
});

describe("signReceiptFields integration", () => {
  it("with RECEIPT_PQ_SEED set: carries ECDSA and a verifying ML-DSA co-signature", async () => {
    process.env.RECEIPT_PQ_SEED = TEST_SEED;
    const f = fields();
    const proof = await signReceiptFields(f);
    const relayer = new Wallet(TEST_RELAYER_PK).address;
    expect(verifyReceiptSignature(f, proof.signature, relayer)).toBe(true);
    expect(proof.pqAlg).toBe("ML-DSA-65");
    expect(await verifyReceiptPqSignature(f, proof.pqSignature!, RECEIPT_PQ_PUBLIC_KEY)).toBe(true);
  });

  it("without RECEIPT_PQ_SEED: exactly the old ECDSA-only shape", async () => {
    const proof = await signReceiptFields(fields());
    expect(Object.keys(proof).sort()).toEqual(["signature", "signedAt", "signedBy"]);
  });

  it("publicView keeps the post-quantum fields", async () => {
    process.env.RECEIPT_PQ_SEED = TEST_SEED;
    const f = fields();
    const proof = await signReceiptFields(f);
    const receipt = {
      ...f,
      ...proof,
      showTier: false,
      apiKeyId: "k1",
      webhook: { configured: false, event: "payment.settled", deliveryStatus: "skipped" },
    } as unknown as Receipt;
    const view = publicView(receipt);
    expect(view.pqSignature).toBe(proof.pqSignature);
    expect(await verifyReceiptPqSignature(f, view.pqSignature!, RECEIPT_PQ_PUBLIC_KEY)).toBe(true);
  });
});
