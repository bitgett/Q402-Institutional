/**
 * GET /api/test-session
 *
 * Preview/local-only escape hatch: mints a real q402_sid session cookie for a
 * fixed synthetic identity so QA/scroll-harness can exercise authenticated pages
 * without going through the magic-link or wallet-signing login flows.
 *
 * Supports two identity modes via the `?identity=` query parameter:
 *   - custodial (default, no param or ?identity=custodial): pure email-only
 *     session, no address bound. Routes the synthetic user to DashboardV2 via
 *     the custodial path (custodialActive=true). WalletsView tile buttons for
 *     EOA-only actions (Batch/Stake/Withdraw) remain !custodialActive-gated.
 *   - eoa (?identity=eoa): session with SYNTHETIC_MARKER_WALLET bound as the
 *     canonical address + synthetic:true. Routes the synthetic user to
 *     DashboardV2 as a simulated "connected EOA owner", making custodialActive=false
 *     and unlocking all !custodialActive-gated modals and tile buttons. Wallet
 *     list read endpoint returns the seeded agentic wallet via the double-gated
 *     synthetic bypass (previewGuard + synthetic:true). Multichain scope enabled.
 *     Signals that this is a non-real session (no signing material exists for
 *     SYNTHETIC_MARKER_WALLET).
 *
 * HARD production guard (AC-5): the previewGuard() check in preview-guard.ts
 * returns "disabled" whenever VERCEL_ENV=production, regardless of whether
 * E2E_TEST_SESSION_SECRET is set. This endpoint returns 404 in that case.
 * Source: app/lib/preview-guard.ts → previewGuard() and its unit test at
 * __tests__/preview-guard.test.ts.
 *
 * Security properties:
 *   - Constant-time secret comparison via crypto.timingSafeEqual (AC-5).
 *   - Secret is NEVER logged on any code path (success, failure, guard-disabled).
 *   - Wrong/missing secret → 401, no cookie set.
 *   - Guard disabled → 404, no cookie set (both identity values).
 *   - EOA synthetic session marked synthetic:true; /api/wallet/agentic GET
 *     recognises this flag and returns the seeded wallet data without a
 *     nonce+sig — only under the same previewGuard condition (AC-6 hard
 *     constraints 1 and 2). No fund-moving endpoints gain a bypass.
 *   - No durable state: ALL synthetic KV records use TTL = SESSION_TTL_SEC,
 *     so they expire with the session (AC-11).
 *
 * Usage:
 *   Local:  GET http://localhost:3000/api/test-session?secret=<secret>
 *           GET http://localhost:3000/api/test-session?secret=<secret>&identity=eoa
 *           (or header x-e2e-secret: <secret>)
 *   Vercel: same, with VERCEL_ENV=preview and the secret in the preview env.
 */

import { NextRequest, NextResponse } from "next/server";
import { timingSafeEqual } from "node:crypto";
import { kv } from "@vercel/kv";
import {
  createSession,
  attachSessionCookie,
  SESSION_TTL_SEC,
} from "@/app/lib/session";
import {
  previewGuard,
  SYNTHETIC_EMAIL,
  SYNTHETIC_MARKER_WALLET,
  SYNTHETIC_SANDBOX_KEY,
} from "@/app/lib/preview-guard";
import { TRIAL_PLAN_NAME } from "@/app/lib/feature-flags";

export async function GET(req: NextRequest) {
  // ── 1. Environment gate (AC-5) ────────────────────────────────────────────
  // previewGuard() returns "disabled" for VERCEL_ENV=production and for all
  // unknown/unset environments that lack an explicit local-dev signal.
  // Route.ts:58 — this is the line AC-5 requires callers to reference.
  if (previewGuard() !== "enabled") {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }

  // ── 2. Secret validation — constant-time compare (AC-5) ──────────────────
  // Accept the secret from either the x-e2e-secret header or a query param.
  // timingSafeEqual is used to prevent timing-oracle attacks; the secret is
  // never echoed, logged, or included in any error response.
  const provided =
    req.headers.get("x-e2e-secret") ??
    req.nextUrl.searchParams.get("secret") ??
    "";

  const expected = process.env.E2E_TEST_SESSION_SECRET!;

  let secretMatch = false;
  try {
    const a = Buffer.from(expected, "utf8");
    const b = Buffer.from(provided, "utf8");
    // timingSafeEqual requires equal-length buffers; we ALWAYS compare even when
    // lengths differ to avoid short-circuiting on empty input. When lengths
    // differ, the comparison is done against a dummy equal-length buffer so
    // the function completes in constant time, then we reject based on length.
    if (a.length === b.length) {
      secretMatch = timingSafeEqual(a, b);
    } else {
      // Length mismatch — still run a dummy compare to avoid short-circuit timing.
      timingSafeEqual(a, Buffer.alloc(a.length));
    }
  } catch {
    // timingSafeEqual can throw for zero-length buffers; treat as mismatch.
  }

  if (!secretMatch) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  // ── 3. Identity dispatch ──────────────────────────────────────────────────
  // Default (no param or ?identity=custodial): pure email-custodial session.
  // ?identity=eoa: simulated connected-EOA session with synthetic:true flag.
  const identity = req.nextUrl.searchParams.get("identity") ?? "custodial";

  if (identity === "eoa") {
    return mintEoaSession(req);
  }
  // Default: custodial
  return mintCustodialSession();
}

// ── Custodial session (AC-1 default) ─────────────────────────────────────────
// Pure email-only session — no address bound. custodialReady gate
// (requires !emailSession.address) is satisfiable, routing the synthetic
// user to DashboardV2 like any custodial email user. Behaviour identical to
// the pre-SCA-921 implementation; AC-1 mandates byte-for-byte equivalence.
async function mintCustodialSession(): Promise<NextResponse> {
  // createSession() reuses the standard KV-backed session store with the
  // existing SESSION_COOKIE ("q402_sid") and SESSION_TTL_SEC (30d).
  // No address argument: pure email-custodial session so custodialReady
  // (requires !emailSession.address) is satisfiable and the synthetic user
  // routes into DashboardV2 like any custodial email user (AC-11: no bind).
  const sid = await createSession(SYNTHETIC_EMAIL);

  // Register synthetic sandbox key (AC-9).
  // The relay route reads keyRecord.isSandbox from KV (app/api/relay/route.ts:470).
  // Writing the record here ensures sandbox routing without creating a real
  // subscription. TTL matches SESSION_TTL_SEC so no state outlives the session.
  // isSandbox=true: relay skips credit decrement and on-chain execution (AC-9).
  // plan=TRIAL_PLAN_NAME: trial-scope feature gates apply.
  await kv.set(
    `apikey:${SYNTHETIC_SANDBOX_KEY}`,
    {
      address: SYNTHETIC_MARKER_WALLET.toLowerCase(),
      createdAt: new Date().toISOString(),
      active: true,
      plan: TRIAL_PLAN_NAME,
      isSandbox: true,
    },
    { ex: SESSION_TTL_SEC },
  );

  // Provision trial key pointer for the custodial ensure gate.
  // The dashboard ensure effect (page.tsx:307) fires only when
  // sessionTrial.apiKey is non-null. sessionTrial is populated from
  // /api/keys/email-sandbox, whose synthetic fast path reads this KV entry.
  // Writing it here (at mint time, under previewGuard) ensures the key
  // is present exactly when a test session is active — and expires with it.
  // isSandbox=true on the apikey: record guarantees no on-chain execution.
  await kv.set(
    `session_trial_key:${SYNTHETIC_EMAIL}`,
    SYNTHETIC_SANDBOX_KEY,
    { ex: SESSION_TTL_SEC },
  );

  // Seed synthetic provisioning state so agentic/ensure returns 200.
  // POST /api/wallet/agentic/ensure reads email_to_addr:{email} from KV; null →
  // 404 "Account not provisioned". Seeding this + the matching aw:default and
  // aw:{owner}:{walletId} indices lets ensure find the synthetic identity and
  // return 200 with created:false — no CDP call, no signing key, no new spend
  // capability. The marker address has no known private key (SCA-711); seeding
  // it here creates display-state only. Writes are inside the previewGuard path
  // so production sees the same 404 as today (constraint d). TTL = SESSION_TTL_SEC
  // so all state expires with the session (AC-11, constraint b). Only address +
  // createdAt are seeded — the minimal fields project() inside ensure actually
  // reads; no encryptedPK or ownerAddr (constraint a: no CDP, no signing material).
  const markerOwner = SYNTHETIC_MARKER_WALLET.toLowerCase();
  await kv.set(
    `email_to_addr:${SYNTHETIC_EMAIL}`,
    markerOwner,
    { ex: SESSION_TTL_SEC },
  );
  await kv.set(`aw:default:${markerOwner}`, markerOwner, { ex: SESSION_TTL_SEC });
  await kv.set(
    `aw:${markerOwner}:${markerOwner}`,
    { address: SYNTHETIC_MARKER_WALLET, createdAt: Date.now() },
    { ex: SESSION_TTL_SEC },
  );

  const resp = NextResponse.json({ ok: true, email: SYNTHETIC_EMAIL });
  attachSessionCookie(resp, sid);
  return resp;
}

// ── EOA session (AC-2) ────────────────────────────────────────────────────────
// Simulates a connected external-wallet owner (EOA). Mints a session with
// SYNTHETIC_MARKER_WALLET as the bound address + synthetic:true. This makes
// the dashboard render with custodialActive=false, ownerAddress=SYNTHETIC_MARKER_WALLET,
// unlocking all !custodialActive-gated modals and tile buttons (AC-3/AC-4).
//
// The double-gate on read endpoints (previewGuard + synthetic:true) is what
// makes the wallet list fetch work without a real wagmi connection / signature
// — it is applied ONLY to reads, never to any fund-moving endpoint (AC-6
// hard constraints 1 and 2). The marker address has no known private key
// (preview-guard.ts:58-68 derivation string — ECDLP-infeasible to reverse).
async function mintEoaSession(_req: NextRequest): Promise<NextResponse> {
  const markerOwner = SYNTHETIC_MARKER_WALLET.toLowerCase();

  // Session with bound address + synthetic flag. The synthetic:true flag is
  // read by /api/wallet/agentic GET to bypass the nonce+sig auth (read-only,
  // double-gated). No real user session ever has this flag set.
  // AC-6 hard constraint 2: bypass requires BOTH previewGuard + synthetic:true.
  const sid = await createSession(SYNTHETIC_EMAIL, SYNTHETIC_MARKER_WALLET, {
    synthetic: true,
  });

  // Sandbox API key — same as custodial path (isSandbox=true, plan=trial).
  // AC-6 hard constraint 1: only read endpoints get a bypass; send/withdraw/
  // batch/bridge/stake/escrow/key-export/archive endpoints have NO bypass.
  await kv.set(
    `apikey:${SYNTHETIC_SANDBOX_KEY}`,
    {
      address: SYNTHETIC_MARKER_WALLET.toLowerCase(),
      createdAt: new Date().toISOString(),
      active: true,
      plan: TRIAL_PLAN_NAME,
      isSandbox: true,
    },
    { ex: SESSION_TTL_SEC },
  );

  // Trial key pointer — same as custodial (not needed for EOA path but
  // harmless and ensures email-sandbox stays consistent).
  await kv.set(
    `session_trial_key:${SYNTHETIC_EMAIL}`,
    SYNTHETIC_SANDBOX_KEY,
    { ex: SESSION_TTL_SEC },
  );

  // EOA address mapping so agentic/ensure can find the synthetic identity.
  await kv.set(
    `email_to_addr:${SYNTHETIC_EMAIL}`,
    markerOwner,
    { ex: SESSION_TTL_SEC },
  );

  // Agentic wallet index: aw:list:{owner} → [walletId] is the v2 schema
  // that listAgenticWallets reads. Seeding it lets the /api/wallet/agentic
  // GET bypass return a non-empty wallet list.
  await kv.set(`aw:list:${markerOwner}`, [markerOwner], { ex: SESSION_TTL_SEC });
  await kv.set(`aw:default:${markerOwner}`, markerOwner, { ex: SESSION_TTL_SEC });
  // Only address + ownerAddr + createdAt + deletedAt are seeded — the minimal
  // fields projectPublic() in the route reads. No encryptedPK, no signing
  // material (AC-6 hard constraint 2: marker address has no known private key).
  await kv.set(
    `aw:${markerOwner}:${markerOwner}`,
    {
      ownerAddr: SYNTHETIC_MARKER_WALLET,
      address: SYNTHETIC_MARKER_WALLET,
      createdAt: Date.now(),
      deletedAt: null,
      dailyLimitUsd: 500,
      perTxMaxUsd: 200,
    },
    { ex: SESSION_TTL_SEC },
  );

  // Subscription record so hasMultichainScope returns true for this owner.
  // plan:"sponsored" + apiKey is the signal hasMultichainScope recognises
  // (db.ts:292) — no real payment, no real on-chain state.
  await kv.set(
    `sub:${markerOwner}`,
    {
      apiKey: SYNTHETIC_SANDBOX_KEY,
      plan: "sponsored",
      amountUSD: 0,
      paidAt: "",
      createdAt: new Date().toISOString(),
    },
    { ex: SESSION_TTL_SEC },
  );

  const resp = NextResponse.json({ ok: true, email: SYNTHETIC_EMAIL, identity: "eoa" });
  attachSessionCookie(resp, sid);
  return resp;
}
