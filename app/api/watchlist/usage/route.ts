/**
 * GET /api/watchlist/usage
 *
 * Returns the caller's daily usage summary (last 30 days) + recent receipts (AC-A8).
 *
 * Auth: nonce-based wallet signature via query params.
 * Returns: { summary: DailyUsage[], receipts: WatchlistReceipt[] }
 */
import { NextRequest, NextResponse } from "next/server";
import { requireAuth } from "@/app/lib/auth";
import { getUsageSummary, listReceipts } from "@/app/lib/watchlist-db";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest): Promise<NextResponse> {
  const url = new URL(req.url);
  const auth = await requireAuth(
    url.searchParams.get("address"),
    url.searchParams.get("nonce"),
    url.searchParams.get("signature"),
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
