/**
 * POST /api/wallet/agentic/ensure
 *
 * Session-authenticated, idempotent provisioning of a CUSTODIAL Agent
 * Wallet for the logged-in email identity (Google / magic-link).
 *
 * Unlike POST /api/wallet/agentic — which requires an EOA EIP-191 signature
 * (requireAuth) and therefore locks out users who never connected an
 * external wallet — this route derives the owner SERVER-SIDE from the
 * session cookie. That is the entire "bypass": we never read
 * address/nonce/signature; a Google-only user can call this and get a
 * ready-to-use wallet. Send authorization for these wallets then goes
 * through the existing apiKey Mode C path in /send (no owner signature).
 *
 * Owner = the email pseudo-owner `email:{sub}` (email_to_addr:{email}) —
 * the same KV namespace the trial subscription, credits, and apiKeys
 * already live under, so the trial live key resolves to this wallet.
 *
 * Gated behind NEXT_PUBLIC_CUSTODIAL_ONBOARDING_ENABLED. When off the
 * route 404s so the feature is fully dormant and the dashboard falls back
 * to the legacy email-only trial view.
 *
 * Idempotent: returns the existing default wallet if one exists, so the
 * dashboard can safely call it on every load (and it backfills wallets for
 * users who signed up before this feature — no migration cron needed).
 */

import { NextRequest, NextResponse } from "next/server";
import { kv } from "@vercel/kv";

import { getSession } from "@/app/lib/session";
import { rateLimit, getClientIP } from "@/app/lib/ratelimit";
import { getSubscription, hasMultichainScope } from "@/app/lib/db";
import {
  createAgenticWallet,
  getDefaultAgenticWallet,
  isKeystoreReady,
  effectiveWalletCap,
  type AgenticWalletRecord,
} from "@/app/lib/agentic-wallet";
import { custodialOnboardingEnabled } from "@/app/lib/custodial-flags";

export const runtime = "nodejs";

interface CustodialWalletPublic {
  walletId: string;
  address: string;
  createdAt: number;
  deletedAt: number | null;
  dailyLimitUsd: number | null;
  perTxMaxUsd: number | null;
  label: string | null;
}

/** Project only fields safe to surface to the client. No key material,
 *  and no owner string (a custodial wallet has no real owner EOA — the
 *  dashboard labels it "Managed by Q402"). */
function project(record: AgenticWalletRecord): CustodialWalletPublic {
  return {
    walletId: record.address.toLowerCase(),
    address: record.address,
    createdAt: record.createdAt,
    deletedAt: record.deletedAt ?? null,
    dailyLimitUsd: record.dailyLimitUsd ?? null,
    perTxMaxUsd: record.perTxMaxUsd ?? null,
    label: record.label ?? null,
  };
}

export async function POST(req: NextRequest): Promise<NextResponse> {
  // Fully dormant when the flag is off — legacy behaviour preserved.
  if (!custodialOnboardingEnabled()) {
    return NextResponse.json({ error: "not_found" }, { status: 404 });
  }

  const ip = getClientIP(req);
  if (!(await rateLimit(ip, "agentic-wallet-crud", 30, 60))) {
    return NextResponse.json({ error: "Too many requests" }, { status: 429 });
  }

  // Auth = session cookie only. No EOA signature — the owner is derived
  // server-side, never trusted from the client.
  const session = await getSession(req);
  if (!session) {
    return NextResponse.json({ error: "Not signed in" }, { status: 401 });
  }

  // Resolve the email pseudo-owner (the trial account namespace).
  const pseudoOwner = await kv.get<string>(
    `email_to_addr:${session.email.toLowerCase()}`,
  );
  if (!pseudoOwner) {
    return NextResponse.json(
      { error: "Account not provisioned. Please sign in again." },
      { status: 404 },
    );
  }

  const ready = isKeystoreReady();
  if (!ready.ok) {
    console.error("[agentic-wallet ensure] keystore unavailable:", ready.reason);
    return NextResponse.json({ error: "keystore_unavailable" }, { status: 503 });
  }

  // Idempotency: return the existing default wallet untouched if present.
  const existing = await getDefaultAgenticWallet(pseudoOwner);
  if (existing) {
    return NextResponse.json({ wallet: project(existing), created: false });
  }

  const sub = await getSubscription(pseudoOwner);
  const cap = effectiveWalletCap(hasMultichainScope(sub));

  try {
    const record = await createAgenticWallet(pseudoOwner, {
      cap,
      label: "Agent Wallet",
    });
    return NextResponse.json(
      { wallet: project(record), created: true },
      { status: 201 },
    );
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    // Concurrent double-call OR the trial cap is already met by an existing
    // wallet — re-read and return it. The internal SET-NX create-lock
    // guarantees a single creator, so the loser just reads the winner's.
    if (
      msg === "AGENTIC_WALLET_CREATE_LOCKED" ||
      msg === "AGENTIC_WALLET_CAP_REACHED"
    ) {
      const w = await getDefaultAgenticWallet(pseudoOwner);
      if (w) {
        return NextResponse.json({ wallet: project(w), created: false });
      }
      // Locked but the winner hasn't indexed its wallet yet — retry shortly.
      return NextResponse.json(
        { error: "provisioning", message: "Wallet is being created. Retry shortly." },
        { status: 409, headers: { "Retry-After": "2" } },
      );
    }
    console.error("[api/wallet/agentic/ensure] failed:", e);
    return NextResponse.json({ error: "ensure_failed" }, { status: 500 });
  }
}
