// Server-only: ML-DSA-65 (NIST FIPS 204) co-signing for Trust Receipts.
//
// The secret is a 32-byte seed in RECEIPT_PQ_SEED (hex). The keypair is
// derived from it deterministically and must match the anchored public key in
// ./receipt-pq-key, the same way loadRelayerKey() refuses a relayer key that
// doesn't derive to RELAYER_ADDRESS. If the seed is missing, malformed or
// derives to a different key, we simply don't co-sign: the receipt keeps its
// ECDSA signature and nothing else changes.

import { ml_dsa65 } from "@noble/post-quantum/ml-dsa.js";
import { getBytes, hexlify, keccak256, toUtf8Bytes } from "ethers";
import {
  RECEIPT_PQ_ALG,
  RECEIPT_PQ_CONTEXT,
  RECEIPT_PQ_PUBLIC_KEY,
  receiptPqKeyId,
} from "@/app/lib/receipt-pq-key";

export type ReceiptPqKeyResult =
  | { ok: true; secretKey: Uint8Array; publicKeyHex: string; keyId: string }
  | { ok: false; reason: "missing" | "invalid" | "unanchored" | "mismatch"; detail: string };

export type ReceiptPqProof = {
  pqSignature: string;
  pqAlg:       typeof RECEIPT_PQ_ALG;
  pqKeyId:     string;
};

// Cache keyed by a hash of the seed so the raw seed string is not retained.
let cache: { seedHash: string; anchored: string; result: ReceiptPqKeyResult } | null = null;
let warned = false;

export function loadReceiptPqKey(
  seed: string | undefined = process.env.RECEIPT_PQ_SEED,
  anchoredPublicKey: string = RECEIPT_PQ_PUBLIC_KEY,
): ReceiptPqKeyResult {
  const seedHash = seed ? keccak256(toUtf8Bytes(seed)) : "";
  if (cache && cache.seedHash === seedHash && cache.anchored === anchoredPublicKey) return cache.result;
  const result = deriveKey(seed, anchoredPublicKey);
  cache = { seedHash, anchored: anchoredPublicKey, result };
  return result;
}

function deriveKey(seed: string | undefined, anchored: string): ReceiptPqKeyResult {
  if (!seed) return { ok: false, reason: "missing", detail: "RECEIPT_PQ_SEED not set" };
  const hex = seed.startsWith("0x") ? seed.slice(2) : seed;
  if (!/^[0-9a-fA-F]{64}$/.test(hex)) {
    return { ok: false, reason: "invalid", detail: "RECEIPT_PQ_SEED must be 32 bytes of hex" };
  }
  if (!anchored) {
    return { ok: false, reason: "unanchored", detail: "RECEIPT_PQ_PUBLIC_KEY is empty" };
  }
  const keys = ml_dsa65.keygen(getBytes("0x" + hex));
  const publicKeyHex = hexlify(keys.publicKey);
  if (publicKeyHex.toLowerCase() !== anchored.toLowerCase()) {
    return { ok: false, reason: "mismatch", detail: "RECEIPT_PQ_SEED does not derive to RECEIPT_PQ_PUBLIC_KEY" };
  }
  return { ok: true, secretKey: keys.secretKey, publicKeyHex, keyId: receiptPqKeyId(publicKeyHex) };
}

/**
 * Co-sign a receipt digest (0x-hex, 32 bytes). Returns null when the feature
 * is off or misconfigured, so callers can spread the result unconditionally.
 */
export function signReceiptDigestPq(
  digestHex: string,
  key: ReceiptPqKeyResult = loadReceiptPqKey(),
): ReceiptPqProof | null {
  if (!key.ok) {
    if (key.reason !== "missing" && key.reason !== "unanchored" && !warned) {
      warned = true;
      console.error(`[receipt-pq] not co-signing: ${key.reason} (${key.detail})`);
    }
    return null;
  }
  const signature = ml_dsa65.sign(getBytes(digestHex), key.secretKey, {
    context: toUtf8Bytes(RECEIPT_PQ_CONTEXT),
  });
  return { pqSignature: hexlify(signature), pqAlg: RECEIPT_PQ_ALG, pqKeyId: key.keyId };
}

export function _resetReceiptPqCacheForTesting(): void {
  cache = null;
  warned = false;
}
