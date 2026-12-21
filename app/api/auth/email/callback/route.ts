/**
 * GET /api/auth/email/callback?token=...
 *
 * Completes the magic-link flow:
 *   1. Atomically claim the token (SET NX on a consumed marker) — first
 *      concurrent request wins; later attempts on the same link get 410.
 *   2. Read the {address, email} payload that /api/auth/email/start stored.
 *   3. Write the verified email onto the subscription record. If no
 *      subscription exists yet (e.g. user verified email before activating
 *      trial), we create a minimal stub so the email is preserved across
 *      the eventual activation — the trial route's setSubscription spread
 *      will keep it.
 *   4. Redirect to /dashboard?email=verified so the UI can surface a toast.
 *
 * No state-changing side effects beyond writing the email. The link expires
 * after 15 minutes regardless of click — the TTL is enforced by KV, no
 * additional logic needed here.
 */
import { NextRequest, NextResponse } from "next/server";
import { REBIND_COOKIE, RETURN_COOKIE } from "@/app/lib/oauth/config";
import { takeProvenWallet } from "@/app/lib/oauth/rebind";
import { endWalletSession } from "@/app/lib/oauth/wallet-session";
import { safeOAuthReturnPath } from "@/app/lib/oauth/validate";
import { kv } from "@vercel/kv";
import {
  getSubscription,
  setSubscription,
  generateApiKey,
  generateSandboxKey,
  addScopedCredits,
  getScopedCredits,
  addTrialSubscriptionToIndex,
} from "@/app/lib/db";
import { createSession, attachSessionCookie } from "@/app/lib/session";
import { getAppOrigin } from "@/app/lib/app-origin";
import {
  TRIAL_CREDITS,
  TRIAL_DURATION_DAYS,
  TRIAL_PLAN_NAME,
} from "@/app/lib/feature-flags";
import { normalizeSource, SIGNUP_SOURCE_COOKIE } from "@/app/lib/signup-source";

const TOKEN_TTL_SEC = 15 * 60;
const TRIAL_USED_TTL = 10 * 365 * 24 * 60 * 60;
const tokenKvKey = (token: string) => `email_magic:${token}`;
const consumedKey = (token: string) => `email_magic_consumed:${token}`;
const emailToAddrKey = (email: string) => `email_to_addr:${email.toLowerCase()}`;
const trialUsedByEmailKey = (email: string) => `trial_used_by_email:${email.toLowerCase()}`;

function htmlResponse(status: number, message: string): NextResponse {
  // Minimal, framework-free HTML so this endpoint works even if /dashboard
  // is down. Inline style only — no external assets touch the response.
  const body = `<!doctype html>
<meta charset="utf-8" />
<title>Q402 — Email confirmation</title>
<body style="font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;background:#080E1C;color:#fff;display:flex;align-items:center;justify-content:center;min-height:100vh;margin:0;">
  <div style="max-width:480px;padding:32px;border:1px solid rgba(255,255,255,0.08);border-radius:16px;background:rgba(255,255,255,0.02);">
    <h1 style="font-size:18px;margin:0 0 12px;color:#FFDA00;">Email confirmation</h1>
    <p style="font-size:14px;color:rgba(255,255,255,0.7);margin:0 0 24px;">${message}</p>
    <a href="/dashboard" style="display:inline-block;background:#FFDA00;color:#0d1422;padding:10px 20px;border-radius:8px;text-decoration:none;font-weight:600;font-size:14px;">Go to dashboard →</a>
  </div>
</body>`;
  return new NextResponse(body, {
    status,
    headers: { "Content-Type": "text/html; charset=utf-8" },
  });
}

export async function GET(req: NextRequest) {
  const token = req.nextUrl.searchParams.get("token") ?? "";
  if (!/^[0-9a-f]{64}$/.test(token)) {
    return htmlResponse(400, "This confirmation link is malformed. Please request a new one from the dashboard.");
  }

  // Step 1 — atomic claim. SET NX returns falsy if the marker already exists,
  // meaning the link has been used (or another concurrent click is mid-flight).
  const claimed = await kv.set(consumedKey(token), "1", { nx: true, ex: TOKEN_TTL_SEC });
  if (!claimed) {
    return htmlResponse(410, "This confirmation link has already been used or has expired. Request a new one from the dashboard.");
  }

  // Two payload shapes are stored:
  //   - { address, email }  ← wallet-paired flow (/api/auth/email/start)
  //   - { email, mode: "signup" }  ← email-only signup (/api/auth/email/signup)
  // We branch on `mode` so each path writes the right subscription record and
  // both end up with a session cookie set.
  const payload = await kv.get<{ address?: string; email: string; mode?: string }>(tokenKvKey(token));
  if (!payload || typeof payload.email !== "string") {
    return htmlResponse(410, "This confirmation link has expired. Request a new one from the dashboard.");
  }

  // Best-effort token cleanup — the consumed marker is the canonical block.
  kv.del(tokenKvKey(token)).catch(() => {});

  const email = payload.email.toLowerCase();
  // Redirects pin to APP_ORIGIN env when set, else the inbound origin.
  // Passing `req` here keeps preview-deploy magic links landing back
  // on the preview's /dashboard (same deploy that issued the link).
  const appOrigin = getAppOrigin(req);
  const isEmailOnly = payload.mode === "signup" || typeof payload.address !== "string";

  if (isEmailOnly) {
    // Email-only signup — full parity with /api/auth/google: pseudo-account
    // gets BOTH live + sandbox keys, 500 sponsored TX credits, plan="trial",
    // 30-day expiry. Server enforces BNB-only at relay time for plan==="trial".
    const signupSource = normalizeSource(req.cookies.get(SIGNUP_SOURCE_COOKIE)?.value ?? "");

    let pseudoAddr = await kv.get<string>(emailToAddrKey(email));
    if (!pseudoAddr) {
      pseudoAddr = `email:${email}`;
      await kv.set(emailToAddrKey(email), pseudoAddr);
    }
    const existing = await getSubscription(pseudoAddr);
    const trialAlreadyClaimed = await kv.get(trialUsedByEmailKey(email));

    // Trial keys live in their own slot — see note in /api/auth/google.
    // Fall back to legacy apiKey/sandboxApiKey for pre-migration accounts so
    // existing email signups don't get re-minted on second sign-in.
    let trialApiKey = existing?.trialApiKey ?? existing?.apiKey ?? "";
    let trialSandboxApiKey =
      existing?.trialSandboxApiKey ?? existing?.sandboxApiKey ?? "";

    const eligibleForFirstGrant =
      !trialAlreadyClaimed &&
      (!existing || existing.plan !== TRIAL_PLAN_NAME || !trialApiKey);

    if (eligibleForFirstGrant) {
      if (!trialApiKey) trialApiKey = await generateApiKey(pseudoAddr, TRIAL_PLAN_NAME);
      if (!trialSandboxApiKey) trialSandboxApiKey = await generateSandboxKey(pseudoAddr, TRIAL_PLAN_NAME);

      const grantKey = `credit_grant:trial:${pseudoAddr}`;
      const canGrant = await kv.set(grantKey, TRIAL_CREDITS, { nx: true, ex: TRIAL_USED_TTL });
      if (canGrant) {
        try {
          await addScopedCredits(pseudoAddr, "trial", TRIAL_CREDITS);
        } catch (e) {
          kv.del(grantKey).catch(() => {});
          throw e;
        }
      }
      const credits = await getScopedCredits(pseudoAddr, "trial");

      const now = new Date();
      const expiry = new Date(now.getTime() + TRIAL_DURATION_DAYS * 24 * 60 * 60 * 1000);
      await setSubscription(pseudoAddr, {
        ...(existing ?? { apiKey: "" }),
        paidAt: now.toISOString(),
        trialApiKey,
        trialSandboxApiKey,
        plan: TRIAL_PLAN_NAME,
        txHash: "email-signup",
        amountUSD: 0,
        trialQuotaBonus: credits,
        paidQuotaBonus:  0, // email pseudo never has a paid pool
        quotaBonus:      credits, // legacy sum mirror
        trialExpiresAt: expiry.toISOString(),
        email,
        signupSource,
      });

      await kv.set(trialUsedByEmailKey(email), pseudoAddr, { ex: TRIAL_USED_TTL });
      addTrialSubscriptionToIndex(pseudoAddr).catch(() => {});
    } else if (existing && (!existing.email || existing.email !== email)) {
      // Returning user — just refresh the email field if missing.
      await setSubscription(pseudoAddr, { ...existing, email });
    }

    // "Confirm it's you" from the connector flow keeps the wallet this browser had proven.
    const sid = await createSession(email, await takeProvenWallet(req, email));
    const oauthReturn = safeOAuthReturnPath(req.cookies.get(RETURN_COOKIE)?.value);
    const resp = NextResponse.redirect(oauthReturn ? `${appOrigin}${oauthReturn}` : `${appOrigin}/dashboard?signin=email`, 302);
    if (req.cookies.get(RETURN_COOKIE)) resp.cookies.delete(RETURN_COOKIE);
    if (req.cookies.get(REBIND_COOKIE)) resp.cookies.delete(REBIND_COOKIE);
    attachSessionCookie(resp, sid);
  await endWalletSession(req, resp);
    return resp;
  }

  // Wallet-paired flow (existing behaviour) — write the verified email onto
  // the wallet's subscription record AND set a session cookie so the user is
  // logged in by email going forward.
  const addr = (payload.address as string).toLowerCase();
  const existing = await getSubscription(addr);
  await setSubscription(addr, {
    ...(existing ?? {
      paidAt: new Date().toISOString(),
      apiKey: "",
      plan: "",
      txHash: "",
      amountUSD: 0,
    }),
    email,
  });

  const sid = await createSession(email, addr);
  const oauthReturn = safeOAuthReturnPath(req.cookies.get(RETURN_COOKIE)?.value);
    const resp = NextResponse.redirect(oauthReturn ? `${appOrigin}${oauthReturn}` : `${appOrigin}/dashboard?email=verified`, 302);
    if (req.cookies.get(RETURN_COOKIE)) resp.cookies.delete(RETURN_COOKIE);
  attachSessionCookie(resp, sid);
  await endWalletSession(req, resp);
  return resp;
}
