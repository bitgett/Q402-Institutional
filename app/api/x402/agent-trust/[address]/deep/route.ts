/**
 * GET /api/x402/agent-trust/{address}/deep
 *
 * Deep Report: $0.49 USDC via x402 — full trust + risk flags + change indicators.
 * AC-B1–B6.
 */
import { NextRequest, NextResponse } from "next/server";
import { kv } from "@vercel/kv";
import { ethers } from "ethers";
import {
  checkRateLimit,
  hasX402Payment,
  buildX402Challenge,
  settleViaFacilitator,
  gatherDeepReportData,
  logDeepReportCall,
  newAgentTrustReceiptId,
  AGENT_TRUST_NETWORK,
  X402_DEEP_PRICE_USDC,
  X402_DEEP_PRICE_ATOMIC,
  BAZAAR_INFO_DEEP,
} from "@/app/lib/x402-agent-trust";

export const dynamic = "force-dynamic";

export async function GET(
  req: NextRequest,
  { params }: { params: Promise<{ address: string }> },
): Promise<NextResponse> {
  const { address: rawAddress } = await params;

  // Discovery probes hit the literal "{address}" template — the paywall must
  // answer 402 BEFORE address validation (x402scan probing contract). A paid
  // request with an invalid address is still rejected below before any settle.
  const address = rawAddress.toLowerCase();

  const rateLimitResponse = await checkRateLimit(req);
  if (rateLimitResponse) return rateLimitResponse;

  if (!hasX402Payment(req)) {
    return buildX402Challenge(address, req, {
      amount: X402_DEEP_PRICE_ATOMIC,
      priceUsdc: X402_DEEP_PRICE_USDC,
      description: `Deep Report for ${address} — ERC-8004 identity, reputation, risk flags, change indicators`,
      discoverable: true,
      bazaar: BAZAAR_INFO_DEEP,
    });
  }

  if (!ethers.isAddress(rawAddress)) {
    return NextResponse.json({ error: "invalid EVM address" }, { status: 400 });
  }

  const settle = await settleViaFacilitator(req, address, X402_DEEP_PRICE_ATOMIC, X402_DEEP_PRICE_USDC);
  if (!settle.ok) {
    return buildX402Challenge(address, req, {
      amount: X402_DEEP_PRICE_ATOMIC,
      priceUsdc: X402_DEEP_PRICE_USDC,
      description: `Deep Report for ${address} — ERC-8004 identity, reputation, risk flags, change indicators`,
      discoverable: true,
      settleError: settle.error,
      bazaar: BAZAAR_INFO_DEEP,
    });
  }

  void logDeepReportCall(settle.payer, settle.txHash);

  const deepData = await gatherDeepReportData(address);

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
          amountUsdc: X402_DEEP_PRICE_USDC,
        },
        { ex: 365 * 24 * 60 * 60 },
      );
    } catch { }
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
      ...deepData,
      receipt: receiptId,
      paidAt: new Date().toISOString(),
      priceUsdc: X402_DEEP_PRICE_USDC,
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
