/**
 * GET /api/watchlist/results — all check results for the caller (newest-first).
 *
 * Auth: nonce-based wallet signature via query params.
 * Returns: { results: CheckResult[] }
 *
 * Each result includes riskFlags + hasRisk for AC-A3 table rendering.
 * AC-A2: unauthenticated returns 401.
 */
import { NextRequest, NextResponse } from "next/server";
import { requireAuth } from "@/app/lib/auth";
import { listOwnerResults } from "@/app/lib/watchlist-db";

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

  const results = await listOwnerResults(auth);
  return NextResponse.json({ results });
}
