/**
 * GET /api/watchlist/history/{address}
 *
 * Returns the check-result history for a single address belonging to the caller.
 * Newest-first. Returns [] with HTTP 200 when no records exist (AC-A5).
 *
 * Auth: nonce-based wallet signature via query params.
 */
import { NextRequest, NextResponse } from "next/server";
import { requireAuth } from "@/app/lib/auth";
import { getAddressHistory } from "@/app/lib/watchlist-db";

export const dynamic = "force-dynamic";

export async function GET(
  req: NextRequest,
  { params }: { params: Promise<{ address: string }> },
): Promise<NextResponse> {
  const { address } = await params;
  const url = new URL(req.url);
  const auth = await requireAuth(
    url.searchParams.get("address"),
    url.searchParams.get("nonce"),
    url.searchParams.get("signature"),
  );
  if (typeof auth !== "string") {
    return NextResponse.json({ error: auth.error }, { status: auth.status });
  }

  const history = await getAddressHistory(auth, address);
  return NextResponse.json({ address, history });
}
