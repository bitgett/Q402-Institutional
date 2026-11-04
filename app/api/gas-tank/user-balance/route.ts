import { NextRequest, NextResponse } from "next/server";
import { getGasBalance, getGasDeposits, getLinkBalance, getLinkDeposits } from "@/app/lib/db";
import { requireAuth } from "@/app/lib/auth";
import { readAuthProof } from "@/app/lib/auth-proof";
import { rateLimit, getClientIP } from "@/app/lib/ratelimit";

/**
 * GET /api/gas-tank/user-balance?address=0x...
 *     headers: x-q402-nonce, x-q402-signature (see app/lib/auth-proof.ts)
 *
 * Returns the caller's gas-tank balances and deposit history.
 *
 * Q402-SEC-003: requires nonce-based EIP-191 proof-of-ownership so an
 * anonymous caller cannot enumerate any wallet's Q402 posture (balances,
 * deposit txHashes, per-chain activity). The underlying data is partially
 * derivable from on-chain GASTANK_ADDRESS logs, but requiring auth here
 * matches /api/transactions and /api/webhook, removes the trivial address
 * → Q402 customer mapping, and stops low-cost account scraping.
 * Nonce obtained from GET /api/auth/nonce?address={addr}.
 */
export async function GET(req: NextRequest) {
  const ip = getClientIP(req);
  if (!(await rateLimit(ip, "user-balance", 30, 60))) {
    return NextResponse.json({ error: "Too many requests" }, { status: 429 });
  }

  const address = req.nextUrl.searchParams.get("address");
  const { nonce, signature: sig } = readAuthProof(req);

  const authResult = await requireAuth(address, nonce, sig);
  if (typeof authResult !== "string") {
    return NextResponse.json(
      { error: authResult.error, code: authResult.code },
      { status: authResult.status },
    );
  }
  const addr = authResult;

  const [balances, deposits, linkBalances, linkDeposits] = await Promise.all([
    getGasBalance(addr),
    getGasDeposits(addr),
    // LINK Gas Tank — strictly eth/avax/arbitrum (the 3-chain CCIP
    // triangle). Returned as a separate top-level field so the dashboard
    // can render the bridge-Gas-Tank section without polluting the
    // native-gas tile grid.
    getLinkBalance(addr),
    getLinkDeposits(addr),
  ]);

  return NextResponse.json({ balances, deposits, linkBalances, linkDeposits });
}
