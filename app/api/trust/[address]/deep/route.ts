/**
 * GET /api/trust/{address}/deep
 *
 * x402 paid endpoint — $0.49 USDC on Base — returns the full deep trust report.
 * Includes all SCA-401 G6 fields: erc8004, reputation, onChainActivity,
 * q402Wallet, riskFlags, changeIndicators.
 *
 * AC-B2: deep content absent without payment; present after payment.
 * AC-B3: only SCA-401 G6 fields — no synthetic scores.
 * AC-B5: per-IP rate limit shared with the free tier.
 * AC-B6: invalid address → 400.
 * AC-PRICE: price is $0.49 (X402_DEEP_PRICE_USDC).
 */

import { NextRequest, NextResponse } from "next/server";
import { kv } from "@vercel/kv";
import { ethers } from "ethers";
import { rateLimit, getClientIP } from "@/app/lib/ratelimit";
import {
  hasX402Payment,
  buildX402Challenge,
  settleViaFacilitator,
  gatherDeepReportData,
  logDeepReportCall,
  newAgentTrustReceiptId,
  AGENT_TRUST_NETWORK,
  USDC_BASE_ADDRESS,
  X402_DEEP_PRICE_USDC,
  X402_DEEP_PRICE_ATOMIC,
} from "@/app/lib/x402-agent-trust";

export const dynamic = "force-dynamic";

export async function GET(
  req: NextRequest,
  { params }: { params: Promise<{ address: string }> },
): Promise<NextResponse> {
  const { address: rawAddress } = await params;

  // AC-B6: invalid address → 400
  if (!ethers.isAddress(rawAddress)) {
    return NextResponse.json({ error: "invalid EVM address" }, { status: 400 });
  }
  const address = rawAddress.toLowerCase();

  // AC-B5: per-IP rate limit — own bucket keeps this endpoint independent of x402-agent-trust
  const ip = getClientIP(req);
  const rateLimitOk = await rateLimit(ip, "trust-deep", 20, 60);
  if (!rateLimitOk) {
    return NextResponse.json({ error: "Too many requests" }, { status: 429 });
  }

  // AC-B2: no payment header → 402 challenge
  if (!hasX402Payment(req)) {
    return buildX402Challenge(address, req, {
      amount: X402_DEEP_PRICE_ATOMIC,
      priceUsdc: X402_DEEP_PRICE_USDC,
      description: `Deep Trust Report for ${address} — ERC-8004 identity, reputation, on-chain activity, Q402 history, risk flags, change indicators`,
      discoverable: true,
    });
  }

  // AC-B2: verify + settle via CDP facilitator
  const settle = await settleViaFacilitator(req, address, X402_DEEP_PRICE_ATOMIC, X402_DEEP_PRICE_USDC);
  if (!settle.ok) {
    return buildX402Challenge(address, req, {
      amount: X402_DEEP_PRICE_ATOMIC,
      priceUsdc: X402_DEEP_PRICE_USDC,
      description: `Deep Trust Report for ${address} — ERC-8004 identity, reputation, on-chain activity, Q402 history, risk flags, change indicators`,
      discoverable: true,
    });
  }

  void logDeepReportCall(settle.payer, settle.txHash);

  // AC-B2: deep content appears after successful payment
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
          endpoint: "/api/trust/{address}/deep",
        },
        { ex: 365 * 24 * 60 * 60 },
      );
    } catch { }
  })();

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
        "PAYMENT-RESPONSE": Buffer.from(
          JSON.stringify({
            success: true,
            network: AGENT_TRUST_NETWORK,
            asset: USDC_BASE_ADDRESS,
            txHash: settle.txHash,
            payer: settle.payer,
          }),
        ).toString("base64"),
      },
    },
  );
}
