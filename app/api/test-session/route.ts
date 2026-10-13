/**
 * GET /api/test-session
 *
 * Preview/local-only escape hatch: mints a real q402_sid session cookie for a
 * fixed synthetic identity so QA/scroll-harness can exercise authenticated pages
 * without going through the magic-link or wallet-signing login flows.
 *
 * HARD production guard (AC-3): the previewGuard() check in preview-guard.ts
 * returns "disabled" whenever VERCEL_ENV=production, regardless of whether
 * E2E_TEST_SESSION_SECRET is set. This endpoint returns 404 in that case.
 * Source: app/lib/preview-guard.ts → previewGuard() and its unit test at
 * __tests__/preview-guard.test.ts.
 *
 * Security properties:
 *   - Constant-time secret comparison via crypto.timingSafeEqual (AC-5).
 *   - Secret is NEVER logged on any code path (success, failure, guard-disabled).
 *   - Wrong/missing secret → 401, no cookie set.
 *   - Guard disabled → 404, no cookie set.
 *   - Session minted for a zero-fund, sandbox-only, Trial-tier synthetic identity.
 *   - Pure email-custodial session: no address bound. custodialReady gate
 *     (requires !emailSession.address) is satisfiable, routing the synthetic
 *     user to DashboardV2. SYNTHETIC_MARKER_WALLET is still exported and
 *     referenced in the sandbox API-key KV record but is NOT bound to the
 *     session itself — strictly fewer capabilities than a wallet-bound session.
 *   - Sandbox trial key provisioned at mint time: kv.set("session_trial_key:...")
 *     registers SYNTHETIC_SANDBOX_KEY as the trial API key for the synthetic
 *     email. email-sandbox reads this key in its synthetic fast path and returns
 *     it as apiKey, unblocking the custodial ensure effect (page.tsx:307).
 *   - No durable state: ALL synthetic KV records (apikey:, session_trial_key:)
 *     use TTL = SESSION_TTL_SEC, so they expire with the session (AC-11).
 *
 * Usage:
 *   Local:  GET http://localhost:3000/api/test-session?secret=<secret>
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
  // ── 1. Environment gate (AC-3, AC-4) ─────────────────────────────────────
  // previewGuard() returns "disabled" for VERCEL_ENV=production and for all
  // unknown/unset environments that lack an explicit local-dev signal.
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

  // ── 3. Mint synthetic session (AC-6) ─────────────────────────────────────
  // createSession() reuses the standard KV-backed session store with the
  // existing SESSION_COOKIE ("q402_sid") and SESSION_TTL_SEC (30d).
  // No address argument: pure email-custodial session so custodialReady
  // (requires !emailSession.address) is satisfiable and the synthetic user
  // routes into DashboardV2 like any custodial email user (AC-11: no bind).
  const sid = await createSession(SYNTHETIC_EMAIL);

  // ── 4. Register synthetic sandbox key (AC-7, AC-9) ───────────────────────
  // The relay route reads keyRecord.isSandbox from KV (app/api/relay/route.ts:470).
  // Writing the record here ensures sandbox routing without creating a real
  // subscription. TTL matches SESSION_TTL_SEC so no state outlives the session.
  // isSandbox=true: relay skips credit decrement and on-chain execution (AC-9).
  // plan=TRIAL_PLAN_NAME: trial-scope feature gates apply (AC-7).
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

  // ── 4b. Provision trial key pointer for the custodial ensure gate ─────────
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

  // ── 4c. Seed synthetic provisioning state so agentic/ensure returns 200 ─────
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

  // ── 4d. Seed multichain subscription so hasMultichainScope() returns true ───
  // plan="starter" + txHash="admin_grant:e2e-test" satisfies hasMultichainScope()
  // (see db.ts: plan !== "trial" && apiKey non-null && txHash.startsWith("admin_grant:")).
  // This unlocks the Batch/Stake/Withdraw tiles and modal guards in WalletsView
  // that check hasMultichainScope. Seeded inside previewGuard only; no real plan
  // or apiKey capability is granted — isSandbox=true on the apikey: record above
  // ensures the relay route never executes real transactions.
  await kv.set(
    `sub:${markerOwner}`,
    {
      paidAt: new Date().toISOString(),
      apiKey: SYNTHETIC_SANDBOX_KEY,
      plan: "starter",
      txHash: "admin_grant:e2e-test",
      amountUSD: 0,
    },
    { ex: SESSION_TTL_SEC },
  );

  // ── 4e. Seed non-exhausted trial quota ────────────────────────────────────
  // email-sandbox returns credits=0 hardcoded for the synthetic identity (no
  // subscription lookup). The scoped quota:trial:{addr} KV key is read by the
  // relay route's credit check and by getScopedCredits(). Seeding 500 here
  // prevents the "used all 500 credits" display and unblocks modal tiles that
  // gate on custodialSendBlocked. Expires with the session (AC-11).
  await kv.set(`quota:trial:${markerOwner}`, 500, { ex: SESSION_TTL_SEC });

  // ── 5. Attach session cookie and respond ─────────────────────────────────
  const resp = NextResponse.json({ ok: true, email: SYNTHETIC_EMAIL });
  attachSessionCookie(resp, sid);
  return resp;
}
