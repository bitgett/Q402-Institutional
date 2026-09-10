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
 *   - Synthetic identity cannot be bound to a real wallet (session.address is
 *     pre-set to SYNTHETIC_MARKER_WALLET; wallet-bind returns 409 for any other
 *     address, and signing with the marker wallet is impossible — no private key).
 *   - No durable state: the synthetic sandbox key KV record TTL = SESSION_TTL_SEC,
 *     so it expires with the session (AC-11).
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
  // address pre-set to SYNTHETIC_MARKER_WALLET so wallet-bind returns
  // 409 WALLET_ALREADY_BOUND for any real wallet (AC-11: no bind).
  const sid = await createSession(
    SYNTHETIC_EMAIL,
    SYNTHETIC_MARKER_WALLET.toLowerCase(),
  );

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

  // ── 5. Attach session cookie and respond ─────────────────────────────────
  const resp = NextResponse.json({ ok: true, email: SYNTHETIC_EMAIL });
  attachSessionCookie(resp, sid);
  return resp;
}
