/**
 * GET /api/watchlist   — list the caller's watched addresses.
 * POST /api/watchlist  — add an EVM address to the watchlist.
 *
 * Auth: nonce-based wallet signature (requireAuth from app/lib/auth.ts).
 *
 * POST body: { address: string, nonce: string, signature: string }
 *   Validates EVM address format (0x + 40 hex) before storing.
 *   Returns 400 for non-EVM addresses (AC-A1).
 *
 * AC-A2: unauthenticated requests return 401.
 */
import { NextRequest, NextResponse } from "next/server";
import { requireAuth } from "@/app/lib/auth";
import { readAuthProof } from "@/app/lib/auth-proof";
import { listWatchlist, addToWatchlist } from "@/app/lib/watchlist-db";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest): Promise<NextResponse> {
  const url = new URL(req.url);
  const rawAddress = url.searchParams.get("address");
  const { nonce: rawNonce, signature: rawSig } = readAuthProof(req);

  const auth = await requireAuth(rawAddress, rawNonce, rawSig);
  if (typeof auth !== "string") {
    return NextResponse.json({ error: auth.error }, { status: auth.status });
  }

  const entries = await listWatchlist(auth);
  return NextResponse.json({ addresses: entries });
}

export async function POST(req: NextRequest): Promise<NextResponse> {
  let body: Record<string, unknown>;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "invalid JSON body" }, { status: 400 });
  }

  const auth = await requireAuth(
    body.owner as string,
    body.nonce as string,
    body.signature as string,
  );
  if (typeof auth !== "string") {
    return NextResponse.json({ error: auth.error }, { status: auth.status });
  }

  const address = typeof body.address === "string" ? body.address : "";
  const added = await addToWatchlist(auth, address);
  if (!added) {
    return NextResponse.json(
      { error: "invalid EVM address — must be 0x + 40 hex characters" },
      { status: 400 },
    );
  }

  return NextResponse.json({ ok: true, address: address.toLowerCase() }, { status: 201 });
}
