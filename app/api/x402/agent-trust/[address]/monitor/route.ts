/**
 * GET /api/x402/agent-trust/{address}/monitor
 *
 * Monitoring list route: $0.15 USDC via x402. Per-address-check settlement.
 * AC-C1, AC-C5.
 */
import { NextRequest, NextResponse } from "next/server";
import { kv } from "@vercel/kv";
import { ethers } from "ethers";
import {
  checkRateLimit,
  hasX402Payment,
  buildX402Challenge,
  settleViaFacilitator,
  gatherTrustData,
  logMonitorCall,
  newAgentTrustReceiptId,
  AGENT_TRUST_NETWORK,
  X402_MONITOR_PRICE_USDC,
  X402_MONITOR_PRICE_ATOMIC,
  BAZAAR_INFO_MONITOR,
} from "@/app/lib/x402-agent-trust";

export const dynamic = "force-dynamic";

export async function GET(
  req: NextRequest,
  { params }: { params: Promise<{ address: string }> },
): Promise<NextResponse> {
  const { address: rawAddress } = await params;

  // AC-C5: reject bundled requests (only one address per call — the [address] param)
  const url = new URL(req.url);
  const extraAddresses = url.searchParams.get("addresses");
  if (extraAddresses) {
    return NextResponse.json(
      { error: "bundled address requests are not supported; call once per address" },
      { status: 400 },
    );
  }

  // Discovery probes hit the literal "{address}" template — the paywall must
  // answer 402 BEFORE address validation (x402scan probing contract). A paid
  // request with an invalid address is still rejected below before any settle.
  const address = rawAddress.toLowerCase();

  const rateLimitResponse = await checkRateLimit(req);
  if (rateLimitResponse) return rateLimitResponse;

  if (!hasX402Payment(req)) {
    return buildX402Challenge(address, req, {
      amount: X402_MONITOR_PRICE_ATOMIC,
      priceUsdc: X402_MONITOR_PRICE_USDC,
      description: `Monitoring check for ${address} — ERC-8004 identity, reputation, on-chain activity`,
      discoverable: true,
      bazaar: BAZAAR_INFO_MONITOR,
    });
  }

  if (!ethers.isAddress(rawAddress)) {
    return NextResponse.json({ error: "invalid EVM address" }, { status: 400 });
  }

  const settle = await settleViaFacilitator(req, address, X402_MONITOR_PRICE_ATOMIC, X402_MONITOR_PRICE_USDC);
  if (!settle.ok) {
    return buildX402Challenge(address, req, {
      amount: X402_MONITOR_PRICE_ATOMIC,
      priceUsdc: X402_MONITOR_PRICE_USDC,
      description: `Monitoring check for ${address} — ERC-8004 identity, reputation, on-chain activity`,
      discoverable: true,
      settleError: settle.error,
      bazaar: BAZAAR_INFO_MONITOR,
    });
  }

  void logMonitorCall(settle.payer, settle.txHash, "/api/x402/agent-trust/{address}/monitor", X402_MONITOR_PRICE_USDC);

  const trustData = await gatherTrustData(address);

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
          amountUsdc: X402_MONITOR_PRICE_USDC,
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
      ...trustData,
      receipt: receiptId,
      paidAt: new Date().toISOString(),
      priceUsdc: X402_MONITOR_PRICE_USDC,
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
