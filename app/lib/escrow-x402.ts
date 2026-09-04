/**
 * escrow-x402.ts — x402 v2 challenge builder and payment decoder for the
 * escrow lock route (AC-8 Path 1a DIRECT).
 *
 * Flow: POST /api/escrow/[id]/lock with no payment header
 *   → HTTP 402 with x402 v2 challenge (scheme=exact, payTo=vault, asset=token)
 *   → client creates EIP-3009 transferWithAuthorization signed to vault
 *   → client retries with PAYMENT-SIGNATURE header (base64 JSON payload)
 *   → server decodes, validates off-chain, submits lockFromAuthorization
 *
 * The challenge `extra` field carries the token's EIP-712 domain (name+version)
 * so a standard x402 client (e.g. mcp.base.org) can sign EIP-3009 without any
 * Q402-proprietary extension.
 */

import { NextRequest, NextResponse } from "next/server";
import { ethers } from "ethers";
import type { EscrowChainCfg } from "./escrow-contracts";
import type { EscrowRecord } from "./escrow";

const X402_MAX_TIMEOUT_SECONDS = 300;
const X402_ORIGIN = process.env.X402_ORIGIN ?? "https://q402.quackai.ai";

/** The decoded + validated EIP-3009 authorization from a PAYMENT-SIGNATURE header. */
export interface EscrowX402Payment {
  /** EIP-712 signature (65-byte hex) over the TransferWithAuthorization typehash. */
  signature: string;
  from: string;
  to: string;
  value: string;
  validAfter: string;
  validBefore: string;
  /** 32-byte hex nonce. */
  nonce: string;
  /** Decomposed signature components (for lockFromAuthorization call). */
  v: number;
  r: string;
  s: string;
}

/** Wire shape of the PAYMENT-SIGNATURE header payload (base64 → JSON). */
interface X402PaymentPayload {
  scheme?: string;
  network?: string;
  payload?: {
    signature?: string;
    authorization?: {
      from?: string;
      to?: string;
      value?: string;
      validAfter?: string;
      validBefore?: string;
      nonce?: string;
    };
  };
}

/**
 * Build the HTTP 402 challenge for the escrow lock endpoint.
 *
 * The challenge advertises a single `exact` payment to the vault contract for
 * the escrow token amount. The `extra` field carries the token's EIP-712 domain
 * so a standard x402 client can build the EIP-3009 authorization without any
 * Q402-specific logic.
 *
 * `settleError` is included when the buyer retried with an invalid payment so the
 * client knows why its previous attempt was rejected.
 */
export function buildEscrowX402Challenge(
  req: NextRequest,
  rec: EscrowRecord,
  cfg: EscrowChainCfg,
  token: string,
  settleError?: string,
): NextResponse {
  const tokenAddr = cfg.tokens[token];
  const tokenDomain = cfg.tokenEip712[token];
  const amountAtomic = ethers.parseUnits(rec.amount, cfg.decimals).toString();
  const pathname = new URL(req.url).pathname;
  const resourceUrl = `${X402_ORIGIN}${pathname}`;

  const acceptsEntry: Record<string, unknown> = {
    scheme: "exact",
    network: cfg.caip2,
    asset: tokenAddr,
    amount: amountAtomic,
    payTo: cfg.vault,
    maxTimeoutSeconds: X402_MAX_TIMEOUT_SECONDS,
    extra: tokenDomain ? { name: tokenDomain.name, version: tokenDomain.version } : undefined,
  };

  const body: Record<string, unknown> = {
    x402Version: 2,
    error: `payment required: pay ${rec.amount} ${token} to escrow vault on ${cfg.caip2} via x402, then resend with a PAYMENT-SIGNATURE header`,
    resource: {
      url: resourceUrl,
      description: `Escrow lock: ${rec.amount} ${token} held until seller delivers or deadline expires`,
      mimeType: "application/json",
    },
    accepts: [acceptsEntry],
  };
  if (settleError) {
    body.settleError = settleError;
  }
  const bodyStr = JSON.stringify(body);
  return new NextResponse(bodyStr, {
    status: 402,
    headers: {
      "Content-Type": "application/json",
      "PAYMENT-REQUIRED": Buffer.from(bodyStr).toString("base64"),
    },
  });
}

/**
 * Decode and validate the PAYMENT-SIGNATURE header for an escrow lock.
 *
 * Validates off-chain:
 *   - scheme == "exact" and network == cfg.caip2 (outer envelope)
 *   - to == cfg.vault (payment is directed to the vault, not the server wallet)
 *   - from == rec.buyer (only the recorded buyer may lock)
 *   - value == expected atomic amount (exact, no over/under pay)
 *   - validAfter <= now (authorization is already active, not in the future)
 *   - validBefore > now + 60s (≥60s clock margin so the tx can land before expiry)
 *   - nonce is 32 bytes
 *
 * The contract also verifies the EIP-3009 signature on-chain, so this is a
 * fast-fail pre-check before broadcasting.
 *
 * Returns the parsed payment or a string error message.
 */
export function decodeEscrowX402Payment(
  paymentHeader: string,
  rec: EscrowRecord,
  cfg: EscrowChainCfg,
  token: string,
): EscrowX402Payment | string {
  let payload: X402PaymentPayload;
  try {
    const decoded = Buffer.from(paymentHeader, "base64").toString("utf-8");
    payload = JSON.parse(decoded) as X402PaymentPayload;
  } catch {
    return "invalid PAYMENT-SIGNATURE: could not decode base64 JSON";
  }

  // Validate outer envelope: scheme must be "exact" and network must match.
  if (payload?.scheme !== "exact") {
    return `invalid PAYMENT-SIGNATURE: scheme must be "exact", got: ${payload?.scheme}`;
  }
  if (payload?.network !== cfg.caip2) {
    return `invalid PAYMENT-SIGNATURE: network (${payload?.network}) does not match chain (${cfg.caip2})`;
  }

  const auth = payload?.payload?.authorization;
  const sig = payload?.payload?.signature;
  if (!auth || !sig) {
    return "invalid PAYMENT-SIGNATURE: missing payload.authorization or payload.signature";
  }

  const { from, to, value, validAfter, validBefore, nonce } = auth;
  if (!from || !to || value === undefined || !validAfter || !validBefore || !nonce) {
    return "invalid PAYMENT-SIGNATURE: authorization missing required fields (from/to/value/validAfter/validBefore/nonce)";
  }

  // Validate recipient is the vault (not any other address).
  if (to.toLowerCase() !== cfg.vault.toLowerCase()) {
    return `invalid PAYMENT-SIGNATURE: authorization.to (${to}) must be the vault (${cfg.vault})`;
  }

  // Validate payer is the recorded buyer.
  if (from.toLowerCase() !== rec.buyer.toLowerCase()) {
    return `invalid PAYMENT-SIGNATURE: authorization.from (${from}) must be the escrow buyer (${rec.buyer})`;
  }

  // Validate amount matches exactly. Wrap parseUnits to return a clean error
  // rather than an unhandled exception (e.g. non-numeric rec.amount or bad decimals).
  let expectedAtomic: string;
  try {
    expectedAtomic = ethers.parseUnits(rec.amount, cfg.decimals).toString();
  } catch {
    return `invalid PAYMENT-SIGNATURE: could not parse escrow amount "${rec.amount}" with ${cfg.decimals} decimals`;
  }
  if (value !== expectedAtomic) {
    return `invalid PAYMENT-SIGNATURE: authorization.value (${value}) must equal escrow amount (${expectedAtomic} atomic ${token})`;
  }

  const nowSec = Math.floor(Date.now() / 1000);

  // Validate the authorization is already active (validAfter <= now).
  // A future-dated authorization would revert on-chain with AuthorizationNotYetValid.
  const validAfterNum = Number(validAfter);
  if (isNaN(validAfterNum) || validAfterNum > nowSec) {
    return `invalid PAYMENT-SIGNATURE: authorization.validAfter (${validAfter}) is in the future`;
  }

  // Validate the authorization has at least 60 s of validity remaining.
  // A buffer guards against clock skew and tx propagation delay that would
  // cause a just-valid authorization to expire before the on-chain call lands.
  const CLOCK_MARGIN_SECONDS = 60;
  const validBeforeNum = Number(validBefore);
  if (isNaN(validBeforeNum) || validBeforeNum <= nowSec + CLOCK_MARGIN_SECONDS) {
    return `invalid PAYMENT-SIGNATURE: authorization.validBefore (${validBefore}) expires too soon (need ≥${CLOCK_MARGIN_SECONDS}s margin)`;
  }

  // Validate nonce is a 32-byte hex value.
  const nonce32 = nonce.startsWith("0x") ? nonce : `0x${nonce}`;
  if (!/^0x[0-9a-fA-F]{64}$/.test(nonce32)) {
    return `invalid PAYMENT-SIGNATURE: nonce must be a 32-byte hex value, got: ${nonce}`;
  }

  // Decompose signature into v, r, s for lockFromAuthorization call.
  let v: number;
  let r: string;
  let s: string;
  try {
    const decomposed = ethers.Signature.from(sig);
    v = decomposed.v;
    r = decomposed.r;
    s = decomposed.s;
  } catch {
    return "invalid PAYMENT-SIGNATURE: could not decompose EIP-712 signature into v/r/s";
  }

  return {
    signature: sig,
    from: from.toLowerCase(),
    to: to.toLowerCase(),
    value,
    validAfter,
    validBefore,
    nonce: nonce32,
    v,
    r,
    s,
  };
}
