/**
 * GET /api/x402/agent-trust/{address}
 *
 * x402 paid seller endpoint (Base mainnet USDC, eip155:8453, x402 v2 exact).
 * Implementation lives in app/lib/x402-agent-trust.ts.
 *
 * Payment flow:
 *   1. No X-PAYMENT header → HTTP 402 with payment requirements (AC-1).
 *   2. X-PAYMENT header present → CDP facilitator verify + settle (AC-2, AC-3).
 *   3. Settle failure → re-issue 402; NEVER return 200 on failure (AC-2).
 *   4. Settle success → gather trust data from cache/chain (AC-4, AC-5).
 *   5. Return 200 with PAYMENT-RESPONSE header.
 */

import { NextRequest, NextResponse } from "next/server";
import { kv } from "@vercel/kv";
import { ethers } from "ethers";
import {
  checkRateLimit,
  hasX402Payment,
  buildAgentTrustChallenge,
  settleViaFacilitator,
  gatherTrustData,
  computeRiskFlags,
  logPaidCall,
  newAgentTrustReceiptId,
  AGENT_TRUST_NETWORK,
  X402_PRICE_USDC,
} from "@/app/lib/x402-agent-trust";

export const dynamic = "force-dynamic";

export async function GET(
  req: NextRequest,
  { params }: { params: Promise<{ address: string }> },
): Promise<NextResponse> {
  const { address: rawAddress } = await params;

  // Validate EVM address
  // Discovery probes hit the literal "{address}" template — the paywall must
  // answer 402 BEFORE address validation (x402scan probing contract). A paid
  // request with an invalid address is still rejected below before any settle.
  const address = rawAddress.toLowerCase();

  // AC-6: per-IP rate limit (20 req/min)
  const rateLimitResponse = await checkRateLimit(req);
  if (rateLimitResponse) return rateLimitResponse;

  // AC-1: no payment header → issue 402 challenge
  if (!hasX402Payment(req)) {
    return buildAgentTrustChallenge(address, req);
  }

  if (!ethers.isAddress(rawAddress)) {
    return NextResponse.json({ error: "invalid EVM address" }, { status: 400 });
  }

  // AC-2 + AC-3: verify + settle via CDP facilitator
  const settle = await settleViaFacilitator(req, address);
  if (!settle.ok) {
    // Re-issue challenge with raw facilitator error so callers can debug. AC-5.
    return buildAgentTrustChallenge(address, req, settle.error);
  }

  // AC-7: structured stats log (non-blocking)
  void logPaidCall(settle.payer, settle.txHash);

  // AC-5: gather trust data (cached 60 s per address)
  const trustData = await gatherTrustData(address);

  // Compute risk flags from the same trust data so clients get actionable signal.
  // computeRiskFlags never throws — individual flag errors are swallowed internally.
  const riskFlags = await computeRiskFlags(address, trustData);

  // AC-3: receipt for this verification
  const receiptId = newAgentTrustReceiptId();
  void (async () => {
    try {
      await kv.set(
        `x402:receipt:${receiptId}`,
        {
          receiptId,
          queriedAddress: address,
          payer: settle.payer,
          settleTxHash: settle.txHash,
          timestamp: new Date().toISOString(),
          network: AGENT_TRUST_NETWORK,
          amountUsdc: X402_PRICE_USDC,
        },
        { ex: 365 * 24 * 60 * 60 },
      );
    } catch {
      // non-fatal
    }
  })();

  const paymentResponseB64 = Buffer.from(
    JSON.stringify({
      success: true,
      transaction: settle.txHash,
      network: AGENT_TRUST_NETWORK,
      payer: settle.payer,
    }),
  ).toString("base64");
  return NextResponse.json(
    {
      ...trustData,
      riskFlags,
      receipt: receiptId,
      paidAt: new Date().toISOString(),
      priceUsdc: X402_PRICE_USDC,
    },
    {
      status: 200,
      headers: {
        "PAYMENT-RESPONSE": paymentResponseB64,
        "X-PAYMENT-RESPONSE": paymentResponseB64,
      },
    },
  );
}
