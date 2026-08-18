/**
 * DELETE /api/watchlist/{address} — remove an address from the watchlist.
 *
 * Auth: nonce-based wallet signature in JSON body.
 * Body: { owner: string, nonce: string, signature: string }
 *
 * Returns 200 when removed, 404 if not in list. AC-A1.
 */
import { NextRequest, NextResponse } from "next/server";
import { requireAuth } from "@/app/lib/auth";
import { removeFromWatchlist } from "@/app/lib/watchlist-db";

export const dynamic = "force-dynamic";

export async function DELETE(
  req: NextRequest,
  { params }: { params: Promise<{ address: string }> },
): Promise<NextResponse> {
  const { address: rawAddress } = await params;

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

  const removed = await removeFromWatchlist(auth, rawAddress);
  if (!removed) {
    return NextResponse.json(
      { error: "address not found in watchlist or invalid" },
      { status: 404 },
    );
  }

  return NextResponse.json({ ok: true });
}
