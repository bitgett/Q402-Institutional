/**
 * GET /api/keys/email-sandbox
 *
 * Returns the trial account state bound to the caller's email session:
 * live + sandbox API keys, remaining sponsored TX credits, trial expiry.
 * Used by the dashboard's email-only view to surface everything the user
 * needs in one read after Google / magic-link signup.
 *
 * Auth: session cookie only. The email is read from the KV-backed
 * session; no client-supplied email is trusted.
 */
import { NextRequest, NextResponse } from "next/server";
import { kv } from "@vercel/kv";
import { getSession } from "@/app/lib/session";
import {
  getSubscription,
  getScopedCredits,
} from "@/app/lib/db";
import { rateLimit, getClientIP } from "@/app/lib/ratelimit";
import { TRIAL_CREDITS, TRIAL_PLAN_NAME } from "@/app/lib/feature-flags";
import {
  isSyntheticEmail,
  SYNTHETIC_EMAIL,
  SYNTHETIC_SANDBOX_KEY,
} from "@/app/lib/preview-guard";

const emailToAddrKey = (email: string) => `email_to_addr:${email.toLowerCase()}`;

export async function GET(req: NextRequest) {
  const ip = getClientIP(req);
  if (!(await rateLimit(ip, "email-sandbox", 30, 60))) {
    return NextResponse.json({ error: "Too many requests" }, { status: 429 });
  }

  const session = await getSession(req);
  if (!session) {
    return NextResponse.json({ error: "Not signed in" }, { status: 401 });
  }

  // Synthetic identity fast path (AC-7): return a trial/sandbox-only
  // response without a full KV subscription lookup. Zero credits, no live key.
  // The trial API key is read from the session_trial_key KV entry written by
  // test-session/route.ts at mint time. When a test session is active this
  // key is SYNTHETIC_SANDBOX_KEY (isSandbox=true, no credits, no chain access).
  // When no test session exists the key is null — same as the prior behavior.
  // Real-email paths are unaffected; this branch is never reached for them.
  if (isSyntheticEmail(session.email)) {
    const apiKey = await kv.get<string>(`session_trial_key:${SYNTHETIC_EMAIL}`);
    return NextResponse.json({
      email: SYNTHETIC_EMAIL,
      plan: TRIAL_PLAN_NAME,
      apiKey,
      sandboxApiKey: SYNTHETIC_SANDBOX_KEY,
      trialApiKey: apiKey,
      trialSandboxApiKey: SYNTHETIC_SANDBOX_KEY,
      credits: 0,
      totalCredits: TRIAL_CREDITS,
      trialExpiresAt: null,
      hasWallet: !!session.address,
    });
  }

  const pseudoAddr = await kv.get<string>(emailToAddrKey(session.email));
  if (!pseudoAddr) {
    // Signup flow always writes this index — missing key means a partial
    // failure or KV eviction. Surface 404 rather than fabricate state.
    return NextResponse.json({ error: "Account not provisioned. Please sign in again." }, { status: 404 });
  }

  // Email pseudo accounts are trial-only by construction — they accrue
  // credits via the trial pool only and never have a paid pool.
  const [subscription, credits] = await Promise.all([
    getSubscription(pseudoAddr),
    getScopedCredits(pseudoAddr, "trial"),
  ]);

  if (!subscription) {
    return NextResponse.json({ error: "Account not provisioned. Please sign in again." }, { status: 404 });
  }

  // Surface trial keys explicitly. Legacy callers reading `apiKey` keep
  // working because we fall back to the paid-side apiKey when trialApiKey
  // is missing — covers pre-migration email accounts that minted before
  // the trialApiKey slot existed.
  const trialApiKey = subscription.trialApiKey || subscription.apiKey || null;
  const trialSandboxApiKey =
    subscription.trialSandboxApiKey || subscription.sandboxApiKey || null;

  return NextResponse.json({
    email: session.email,
    plan: subscription.plan,
    apiKey: trialApiKey,
    sandboxApiKey: trialSandboxApiKey,
    trialApiKey,
    trialSandboxApiKey,
    credits,
    totalCredits: TRIAL_CREDITS,
    trialExpiresAt: subscription.trialExpiresAt ?? null,
    hasWallet: !!session.address,
  });
}
