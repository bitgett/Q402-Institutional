/**
 * POST /api/wallet/agentic/yield/cancel
 *
 * Cancel a pending Zircuit Finance withdraw request; the queued shares return to
 * the Agent Wallet, gasless. Never subscription-gated (fund recovery). Auth:
 * intent-bound owner-sig (action "agentic.yield_cancel", intent { walletId, chain,
 * protocol: "zircuit", requestId }) OR live apiKey. Body: { walletId, chain: "base",
 * requestId, protocol?: "zircuit", (ownerAddress/nonce/signature | apiKey) }.
 */

import { NextRequest, NextResponse } from "next/server";
import { handleZircuitCancel } from "@/app/lib/yield/execute";

export const runtime = "nodejs";

export function POST(req: NextRequest): Promise<NextResponse> {
  return handleZircuitCancel(req);
}
