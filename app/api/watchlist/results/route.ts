/**
 * GET /api/watchlist/results — all check results for the caller (newest-first).
 *
 * Auth: nonce-based wallet signature (x-q402-nonce / x-q402-signature headers,
 * ?address= in the URL; see app/lib/auth-proof.ts).
 * Returns: { results: CheckResult[] }
 *
 * Each result includes riskFlags + hasRisk for AC-A3 table rendering.
 * AC-A2: unauthenticated returns 401.
 */
import { NextRequest, NextResponse } from "next/server";
import { requireAuth } from "@/app/lib/auth";
import { readAuthProof } from "@/app/lib/auth-proof";
import { listOwnerResults } from "@/app/lib/watchlist-db";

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

  const results = await listOwnerResults(auth);
  return NextResponse.json({ results });
}
