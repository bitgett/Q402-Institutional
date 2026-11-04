/**
 * GET /api/watchlist/history/{address}
 *
 * Returns the check-result history for a single address belonging to the caller.
 * Newest-first. Returns [] with HTTP 200 when no records exist (AC-A5).
 *
 * Auth: nonce-based wallet signature (x-q402-nonce / x-q402-signature headers,
 * ?address= in the URL; see app/lib/auth-proof.ts).
 */
import { NextRequest, NextResponse } from "next/server";
import { requireAuth } from "@/app/lib/auth";
import { readAuthProof } from "@/app/lib/auth-proof";
import { getAddressHistory } from "@/app/lib/watchlist-db";

export const dynamic = "force-dynamic";

export async function GET(
  req: NextRequest,
  { params }: { params: Promise<{ address: string }> },
): Promise<NextResponse> {
  const { address } = await params;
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

  const history = await getAddressHistory(auth, address);
  return NextResponse.json({ address, history });
}
