// Server-side Trust Receipt module.
//
// Storage layout (Vercel KV / Upstash Redis, TTL 1y):
//   receipt:{receiptId}    → JSON Receipt
//   receipt-by-tx:{txHash} → receiptId          (lookup helper)
//
// Pure types + canonical/verify helpers live in ./receipt-shared so they
// can be safely imported by client components (the /receipt/[id] page
// uses verifyReceiptSignature in the browser). This file only adds the
// server-only pieces: KV CRUD, EOA signing with RELAYER_PRIVATE_KEY, and
// id/fingerprint generation that pulls from node:crypto.

import { kv } from "@vercel/kv";
import { Wallet, getBytes } from "ethers";
import { randomBytes, createHash } from "node:crypto";
import { loadRelayerKey } from "@/app/lib/relayer-key";
import type { ReceiptPqProof } from "@/app/lib/receipt-pq";
import {
  canonicalize,
  receiptDigest,
  type Receipt,
  type ReceiptSignedFields,
  type ReceiptWebhook,
} from "@/app/lib/receipt-shared";

// Re-export the shared surface so existing imports of `@/app/lib/receipt`
// keep working without each call site needing to learn about the split.
export {
  canonicalize,
  receiptDigest,
  verifyReceiptSignature,
  verifyReceiptPqSignature,
} from "@/app/lib/receipt-shared";
export type {
  Receipt,
  ReceiptSignedFields,
  ReceiptWebhook,
  ReceiptMethod,
  WebhookDeliveryStatus,
} from "@/app/lib/receipt-shared";

// ─────────────────────────────────────────────────────────────────────────────
// Constants
// ─────────────────────────────────────────────────────────────────────────────

const RECEIPT_TTL_SECONDS = 365 * 24 * 60 * 60;        // 1 year
const RECEIPT_PREFIX      = "rct_";
const RECEIPT_ID_BYTES    = 12;                        // → 24 hex chars

// ─────────────────────────────────────────────────────────────────────────────
// Helpers
// ─────────────────────────────────────────────────────────────────────────────

function receiptKey(id: string)        { return `receipt:${id}`; }
function receiptByTxKey(tx: string)    { return `receipt-by-tx:${tx.toLowerCase()}`; }

export function newReceiptId(): string {
  return RECEIPT_PREFIX + randomBytes(RECEIPT_ID_BYTES).toString("hex");
}

export function apiKeyFingerprint(apiKey: string): string {
  return createHash("sha256").update(apiKey).digest("hex").slice(0, 16);
}

/**
 * Sign a receipt's settlement fields with the relayer's private key.
 *
 * F9: routes through loadRelayerKey() instead of reading RELAYER_PRIVATE_KEY
 * directly. The raw-env path would sign receipts with WHATEVER key is deployed
 * — including a misconfigured wallet — minting attestations whose `signedBy`
 * is an unexpected address. loadRelayerKey asserts the key derives to the
 * canonical RELAYER_ADDRESS (app/lib/wallets.ts) and throws otherwise, so a
 * receipt can never be signed by a key the relay itself wouldn't accept. The
 * relay path already gates on this same loader, so by the time we sign here the
 * key is known-valid; this just closes the receipt-only bypass.
 */
export async function signReceiptFields(fields: ReceiptSignedFields): Promise<{
  signature: string;
  signedBy:  string;
  signedAt:  string;
} & Partial<ReceiptPqProof>> {
  const key = loadRelayerKey();
  if (!key.ok) throw new Error(`Cannot sign receipt: relayer key ${key.reason} (${key.detail})`);
  const wallet    = new Wallet(key.privateKey);
  const canonical = canonicalize(fields);
  const digest    = receiptDigest(canonical);
  const signature = await wallet.signMessage(getBytes(digest));

  // Post-quantum co-signature over the same digest. Best effort: a failure
  // here (including the PQ module failing to load) must never block a
  // receipt, which stays valid on ECDSA alone.
  let pq: ReceiptPqProof | null = null;
  try {
    const { signReceiptDigestPq } = await import("@/app/lib/receipt-pq");
    pq = signReceiptDigestPq(digest);
  } catch (e) {
    console.error("[receipt] ML-DSA co-signing failed; receipt keeps ECDSA only:", e);
  }

  return {
    signature,
    signedBy: wallet.address.toLowerCase(),
    signedAt: new Date().toISOString(),
    ...(pq ?? {}),
  };
}

// ─────────────────────────────────────────────────────────────────────────────
// CRUD
// ─────────────────────────────────────────────────────────────────────────────

export async function createReceipt(input: Omit<Receipt,
  | "receiptId" | "createdAt" | "signature" | "signedBy" | "signedAt"
  | "pqSignature" | "pqAlg" | "pqKeyId"
>): Promise<Receipt> {
  // Atomic idempotency on txHash — uses Redis SET NX so only one worker can
  // claim a given txHash even under highly concurrent retries (the previous
  // read-then-write pattern was vulnerable to a race where two workers both
  // saw "no existing receipt" and each created a fresh one).
  //
  // Three states after the claim:
  //   1. We won the claim          → use our candidate id and write the body.
  //   2. We lost; winner has a body → return their receipt unchanged.
  //   3. We lost; winner orphaned   → adopt their id, write the body. The
  //      next read succeeds and the orphan window closes. (Falls through
  //      to the body write below using `receiptId = winnerId`.)
  //
  // If input.txHash is empty (relay never reached chain), skip the claim —
  // there's nothing to make idempotent on. This path is reachable from
  // backfill but is effectively dead in production.
  let receiptId = newReceiptId();

  if (input.txHash) {
    const claimed = await kv.set(
      receiptByTxKey(input.txHash),
      receiptId,
      { nx: true, ex: RECEIPT_TTL_SECONDS },
    );

    if (claimed !== "OK") {
      // Lost the race. Return the winner's receipt if their body is in
      // place; otherwise adopt their id (the orphan recovery path).
      const winnerId = await getReceiptIdByTx(input.txHash);
      if (winnerId) {
        const existing = await getReceipt(winnerId);
        if (existing) return existing;
        receiptId = winnerId;
      }
      // winnerId being null is implausible (we just lost a SET NX so
      // *something* claimed the key) but defensible: fall through with
      // our candidate id and a re-write of the mapping below.
    }
  }

  const createdAt = new Date().toISOString();

  const signedFields: ReceiptSignedFields = {
    receiptId,
    createdAt,
    txHash:         input.txHash,
    chain:          input.chain,
    payer:          input.payer,
    recipient:      input.recipient,
    token:          input.token,
    tokenAmount:    input.tokenAmount,
    tokenAmountRaw: input.tokenAmountRaw,
    method:         input.method,
    sandbox:        input.sandbox,
    ...(input.ruleCheckVersion ? { ruleCheckVersion: input.ruleCheckVersion } : {}),
    ...(input.ruleCheckedAt    ? { ruleCheckedAt:    input.ruleCheckedAt    } : {}),
    ...(input.ruleCheckResult  ? { ruleCheckResult:  input.ruleCheckResult  } : {}),
  };

  const proof = await signReceiptFields(signedFields);

  const receipt: Receipt = {
    ...input,
    receiptId,
    createdAt,
    ...proof,
  };

  // Body write. The receipt-by-tx mapping was already set atomically by the
  // SET NX claim above (or by the winner whose id we adopted), so no second
  // mapping write is needed in the happy path. If we fell through with our
  // own candidate (the unreachable winnerId-null branch above), we re-write
  // the mapping defensively to keep the index pointing at the body that
  // actually exists.
  await kv.set(receiptKey(receiptId), receipt, { ex: RECEIPT_TTL_SECONDS });
  if (input.txHash) {
    // Fixed-cost extra write on the "won the claim" path; ensures the
    // mapping survives the rare TTL/orphan edge case without a second
    // round-trip on every relay.
    await kv.set(receiptByTxKey(input.txHash), receiptId, { ex: RECEIPT_TTL_SECONDS });
  }

  return receipt;
}

export async function getReceipt(receiptId: string): Promise<Receipt | null> {
  if (!receiptId.startsWith(RECEIPT_PREFIX)) return null;
  return await kv.get<Receipt>(receiptKey(receiptId));
}

export async function getReceiptIdByTx(txHash: string): Promise<string | null> {
  return await kv.get<string>(receiptByTxKey(txHash));
}

export async function updateReceiptWebhookStatus(
  receiptId: string,
  patch:     Partial<ReceiptWebhook>,
): Promise<Receipt | null> {
  const current = await getReceipt(receiptId);
  if (!current) return null;
  const next: Receipt = {
    ...current,
    webhook: { ...current.webhook, ...patch },
  };
  await kv.set(receiptKey(receiptId), next, { ex: RECEIPT_TTL_SECONDS });
  return next;
}

/**
 * Public-shaped receipt view. Strips both apiKeyId (always — it's a stable
 * identifier that lets external readers correlate activity across receipts
 * for the same project) and apiKeyTier (unless the customer explicitly
 * toggled showTier on; default false).
 *
 * Neither field is in the signed canonical hash, so stripping them here
 * doesn't break the Verify button on the receipt page.
 */
export function publicView(receipt: Receipt): Receipt {
  const view: Receipt = { ...receipt };
  delete view.apiKeyId;
  if (!receipt.showTier) delete view.apiKeyTier;
  return view;
}
