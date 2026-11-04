/**
 * GET /api/watchlist/usage
 *
 * Returns the caller's daily usage summary (last 30 days) + recent receipts (AC-A8).
 *
 * Auth: nonce-based wallet signature (x-q402-nonce / x-q402-signature headers,
 * ?address= in the URL; see app/lib/auth-proof.ts).
 * Returns: { summary: DailyUsage[], receipts: WatchlistReceipt[] }
 */
import { NextRequest, NextResponse } from "next/server";
import { requireAuth } from "@/app/lib/auth";
import { readAuthProof } from "@/app/lib/auth-proof";
import { getUsageSummary, listReceipts } from "@/app/lib/watchlist-db";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest): Promise<NextResponse> {
  const url = new URL(req.url);
  const proof = readAuthProof(req);
  const auth = await requireAuth(
    url.searchParams.get("address"),
    proof.nonce,
    proof.signature,
  );
  if (typeof auth !== "string") {
    return NextResponse.json({ error: auth.error }, { status: auth.status });
  }

  const [summary, receipts] = await Promise.all([
    getUsageSummary(auth, 30),
    listReceipts(auth, 50),
  ]);

  return NextResponse.json({ summary, receipts });
}
