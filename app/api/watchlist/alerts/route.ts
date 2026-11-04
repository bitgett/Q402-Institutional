/**
 * GET  /api/watchlist/alerts — fetch the caller's alert config.
 * POST /api/watchlist/alerts — save alert config (email + webhook).
 *
 * v1 supports email and webhook channels only (AC-A6).
 * Auth: nonce-based wallet signature.
 *
 * GET  query: ?address=  (nonce/signature in x-q402-nonce / x-q402-signature headers)
 * POST body:  { owner, nonce, signature, email, webhookUrl, enabled }
 */
import { NextRequest, NextResponse } from "next/server";
import { requireAuth } from "@/app/lib/auth";
import { readAuthProof } from "@/app/lib/auth-proof";
import { getAlertConfig, saveAlertConfig } from "@/app/lib/watchlist-db";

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

  const config = await getAlertConfig(auth);
  return NextResponse.json({ config: config ?? null });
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

  const email      = typeof body.email === "string" ? body.email.trim() : "";
  const webhookUrl = typeof body.webhookUrl === "string" ? body.webhookUrl.trim() : "";
  const enabled    = body.enabled !== false;

  if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    return NextResponse.json({ error: "invalid email address" }, { status: 400 });
  }
  if (webhookUrl && !/^https?:\/\/.+/.test(webhookUrl)) {
    return NextResponse.json({ error: "webhookUrl must be http(s) URL" }, { status: 400 });
  }

  const saved = await saveAlertConfig(auth, { email, webhookUrl, enabled });
  return NextResponse.json({ config: saved });
}
