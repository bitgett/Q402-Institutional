/**
 * POST /api/trial/activate
 *
 * Free 30-day / 500 TX trial entry point (Free Trial program).
 *
 * Differences from /api/payment/activate:
 *   - No on-chain TX scan (it's free)
 *   - No payment intent (there's no quote)
 *   - amountUSD: 0, plan: "trial", trialExpiresAt: now + 30d (authoritative
 *     expiry, NOT paidAt + 30d, so the dashboard can show the date directly)
 *   - One-shot per wallet — `trial_used:{addr}` is set permanently on success
 *
 * Shared with paid path:
 *   - Same wallet challenge auth (requireFreshAuth) so spam costs at least
 *     a wallet signature
 *   - Same atomic `decrementCredit` quota counter (reuses the live relay
 *     route's ordering tests for free) — trial credits == 500 INCRBY
 *   - Same generateApiKey/generateSandboxKey flow — the user gets both keys
 *     so they can start in sandbox immediately
 *
 * Body: { address, challenge, signature, email? }
 *   - challenge from GET /api/auth/challenge?address={addr}
 *   - `email` in the body is treated as a CLAIM — the trial is activated
 *     immediately, but the email field on the subscription record is only
 *     persisted when the session cookie also resolves to that same verified
 *     email (i.e. the magic-link flow has already completed). Otherwise the
 *     email is silently dropped from the subscription record so an attacker
 *     can't pre-poison `subscription.email` (which gates reminder emails)
 *     by sending an unverified `body.email` together with their own wallet
 *     signature. The verified email also gates trial_used_by_email Sybil
 *     accounting — only verified emails consume the per-email trial slot.
 */
import { NextRequest, NextResponse } from "next/server";
import {
  getSubscription,
  setSubscription,
  generateApiKey,
  generateSandboxKey,
  getScopedCredits,
  addScopedCredits,
  addTrialSubscriptionToIndex,
  hasMultichainScope,
} from "@/app/lib/db";
import { requireFreshAuth } from "@/app/lib/auth";
import { rateLimit, getClientIP } from "@/app/lib/ratelimit";
import {
  ANTI_ABUSE_ENABLED,
  TRIAL_CREDITS,
  TRIAL_DURATION_DAYS,
  TRIAL_GLOBAL_HARD_THRESHOLD,
  TRIAL_GLOBAL_SOFT_THRESHOLD,
  TRIAL_IP_SUCCESS_LIMIT,
  TRIAL_PLAN_NAME,
} from "@/app/lib/feature-flags";
import {
  classifyWalletFreshness,
  isDisposableEmailDomain,
  isFreshVelocityBlocked,
} from "@/app/lib/trial-guards";
import { sendOpsAlert } from "@/app/lib/ops-alerts";
import { getSession, pairSessionWithWallet, SESSION_COOKIE } from "@/app/lib/session";
import { kv } from "@vercel/kv";
import { writeWalletEmailBridge } from "@/app/lib/wallet-email-bridge";
import { normalizeSource, SIGNUP_SOURCE_COOKIE } from "@/app/lib/signup-source";

const TRIAL_USED_TTL = 10 * 365 * 24 * 60 * 60; // 10y — same horizon as used_txhash
const trialUsedKey = (addr: string) => `trial_used:${addr.toLowerCase()}`;
const trialClaimKey = (addr: string) => `trial_claim:${addr.toLowerCase()}`;

export async function POST(req: NextRequest) {
  // Rate limit: 5 trial attempts / 60 s per IP. The actual one-per-wallet
  // ceiling is the trial_used sentinel below; the IP cap protects KV from
  // a script spinning through wallets faster than the verifier can reject.
  const ip = getClientIP(req);
  if (!(await rateLimit(ip, "trial-activate", 5, 60))) {
    return NextResponse.json({ error: "Too many requests" }, { status: 429 });
  }

  // AC-6 (HARD): global velocity circuit breaker. Read before activation so
  // the check is before the expensive auth + KV work. Counter is incremented
  // AFTER a successful activation (see bottom of the success path).
  const globalBucket = Math.floor(Date.now() / 1000 / 3600); // 60-min bucket
  const globalKey    = `rl:trial-global:${globalBucket}`;
  if (ANTI_ABUSE_ENABLED) {
    const globalCount = Number(await kv.get(globalKey)) || 0;
    if (globalCount >= TRIAL_GLOBAL_HARD_THRESHOLD) {
      return NextResponse.json(
        { error: "Trial activation temporarily paused. Please try again shortly.", code: "TRIAL_GLOBAL_VELOCITY" },
        { status: 429 },
      );
    }
  }

  // AC-5: per-IP successful activation cap (3 / 24h). The counter only
  // increments on SUCCESS (see bottom of the success path); we read here
  // to fail fast before expensive auth + KV work.
  const dayBucket    = Math.floor(Date.now() / 1000 / 86400); // 24h bucket
  const ipSuccessKey = `rl:trial-ip-success:${ip}:${dayBucket}`;
  const ipSuccessCount = ANTI_ABUSE_ENABLED
    ? (Number(await kv.get(ipSuccessKey)) || 0)
    : 0;
  if (ANTI_ABUSE_ENABLED && ipSuccessCount >= TRIAL_IP_SUCCESS_LIMIT) {
    return NextResponse.json(
      { error: "Too many successful trial activations from this IP today.", code: "TRIAL_IP_VELOCITY" },
      { status: 429 },
    );
  }

  let body: {
    address?: string;
    challenge?: string;
    signature?: string;
    email?: string;
  };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
  }

  const authResult = await requireFreshAuth(body.address, body.challenge, body.signature);
  if (typeof authResult !== "string") {
    return NextResponse.json(
      { error: authResult.error, code: authResult.code },
      { status: authResult.status },
    );
  }
  const addr = authResult;

  // Adopt the email session up front. Read here (not later) so the
  // trial_used_by_email block can be enforced at the same gate as the
  // wallet sentinel — a single Google account can't claim multiple trials
  // by rotating wallets.
  //
  // SECURITY: `body.email` is a hint, not a credential. We accept it ONLY
  // when it matches the session cookie's verified email (case-insensitive).
  // Any other value is dropped — never written to subscription.email and
  // never used as a Sybil sentinel key. This stops a wallet-signed request
  // with a forged email from quietly attaching that email to the wallet's
  // subscription (which the reminder cron would then mail).
  let adoptedEmail: string | null = null;
  if (req.cookies.get(SESSION_COOKIE)) {
    const session = await getSession(req);
    if (session?.email) {
      adoptedEmail = session.email.toLowerCase();
    }
  }
  const claimedEmail =
    body.email && /.+@.+\..+/.test(body.email)
      ? body.email.toLowerCase()
      : null;
  // finalEmail is whichever email we trust to write to subscription.email.
  // Only the session email is verified; a claimed body.email is honored only
  // when it equals the session email (UI fills it from the session for
  // display, so a match is the expected happy path).
  const finalEmail =
    adoptedEmail && (!claimedEmail || claimedEmail === adoptedEmail)
      ? adoptedEmail
      : null;

  // AC-8: reject disposable/burner email domains before consuming a trial
  // slot. Only verified session emails trigger this — unverified body.email
  // values are already dropped above (finalEmail is null for those).
  if (ANTI_ABUSE_ENABLED && adoptedEmail && isDisposableEmailDomain(adoptedEmail)) {
    return NextResponse.json(
      { error: "Disposable email addresses cannot claim a free trial.", code: "TRIAL_DISPOSABLE_EMAIL" },
      { status: 422 },
    );
  }

  // One-shot per wallet — permanent sentinel survives expiry, so an
  // already-used wallet can't claim a second free trial after the first one
  // ended. The intended upgrade path is /api/payment/activate.
  const alreadyUsed = await kv.get(trialUsedKey(addr));
  if (alreadyUsed) {
    return NextResponse.json(
      {
        error: "This wallet has already used the free trial. Upgrade at /payment.",
        code: "TRIAL_ALREADY_USED",
      },
      { status: 409 },
    );
  }

  // If the wallet already has Multichain access (real cash payment OR
  // operational grant), free trial is moot. hasMultichainScope catches
  // admin-granted accounts too — gating on amountUSD > 0 alone let those
  // accounts through and the activate path below clobbered their paid
  // sub fields.
  const existing = await getSubscription(addr);
  if (hasMultichainScope(existing, addr)) {
    return NextResponse.json(
      {
        error: "This wallet already has Multichain access — trial activation is for new wallets only.",
        code: "ALREADY_PAID",
      },
      { status: 409 },
    );
  }

  // AC-7: fresh-wallet + IP velocity combined heuristic. A fresh wallet alone
  // always passes (legitimate new developers must be able to start). The signal
  // only blocks when the same IP has already succeeded ≥ TRIAL_IP_FRESH_COMBINED_THRESHOLD
  // times in the 24h window — a pattern consistent with wallet-factory abuse.
  const walletFreshness = classifyWalletFreshness(existing);
  if (isFreshVelocityBlocked(walletFreshness, ipSuccessCount)) {
    return NextResponse.json(
      { error: "Too many trial activations from this IP today.", code: "TRIAL_IP_VELOCITY" },
      { status: 429 },
    );
  }

  // Distributed lock — block concurrent activation from two tabs at the
  // same wallet. 30s is well over the inner critical section.
  const claimed = await kv.set(trialClaimKey(addr), "1", { nx: true, ex: 30 });
  if (!claimed) {
    return NextResponse.json(
      {
        error: "Trial activation already in progress. Try again in a moment.",
        code: "TRIAL_IN_PROGRESS",
      },
      { status: 409 },
    );
  }

  // Atomic Sybil cap by email — SET NX on the per-email sentinel BEFORE
  // crediting. The previous check-then-write at separate gates left a window
  // where two wallets with the same verified email could both pass the
  // pre-check (no sentinel exists yet), both grant credits, and only then
  // race to write the sentinel. NX closes that window: one wallet claims,
  // the other gets back the existing claim and is rejected.
  //
  // Idempotency: same wallet retrying after a partial failure re-runs this
  // and finds its own addr — proceed without re-granting (the credit_grant
  // SET NX inside the try block handles the credit dedup separately).
  let emailClaimedByUs = false;
  if (adoptedEmail) {
    const emailSentinelKey = `trial_used_by_email:${adoptedEmail}`;
    const claimedEmail = await kv.set(emailSentinelKey, addr, {
      nx: true,
      ex: TRIAL_USED_TTL,
    });
    if (claimedEmail) {
      emailClaimedByUs = true;
    } else {
      const existing = await kv.get<string>(emailSentinelKey);
      if (existing && existing.toLowerCase() !== addr.toLowerCase()) {
        // Different wallet already claimed this email's trial — release the
        // wallet lock and reject. Don't touch the existing sentinel.
        kv.del(trialClaimKey(addr)).catch(() => {});
        return NextResponse.json(
          {
            error: "This email has already claimed a free trial. Upgrade at /payment.",
            code: "TRIAL_ALREADY_USED_EMAIL",
          },
          { status: 409 },
        );
      }
      // existing === addr → idempotent retry by the same wallet. Proceed.
    }
  }

  // Tracks whether ANY durable credit side effect exists for this wallet —
  // either we addCredits'd in this call, or a prior call already did (and
  // left credit_grant:trial:{addr} behind). Gates the catch-block rollback
  // of trial_used_by_email: rolling back the email sentinel AFTER credits
  // are in the ledger would reopen the Sybil window — a different wallet
  // with the same email could claim trial again and ALSO get credited.
  let creditsPersisted = false;

  try {
    const now = new Date();
    const trialExpiresAt = new Date(
      now.getTime() + TRIAL_DURATION_DAYS * 24 * 60 * 60 * 1000,
    );

    // Idempotency: same wallet retrying after a partial failure should not
    // double-grant credits. Guard with credit_grant:trial:{addr} SET NX —
    // same pattern as the paid activate route's credit_grant key.
    const grantKey = `credit_grant:trial:${addr}`;
    const canGrant = await kv.set(grantKey, TRIAL_CREDITS, {
      nx: true,
      ex: TRIAL_USED_TTL,
    });
    if (canGrant) {
      try {
        await addScopedCredits(addr, "trial", TRIAL_CREDITS);
        creditsPersisted = true;
      } catch (e) {
        kv.del(grantKey).catch(() => {});
        throw e;
      }
    } else {
      // grantKey already existed — a prior activation call (likely this
      // same wallet retrying after a partial failure) already persisted
      // the credits in the ledger. From the rollback-safety perspective,
      // durable side effects exist.
      creditsPersisted = true;
    }

    // Read both pools so the subscription record's mirror fields reflect
    // the post-grant state. Trial activation never touches paid pool, but
    // a wallet that paid earlier may already have paid credits sitting in
    // that pool — preserve them in the mirror.
    const trialTxs = await getScopedCredits(addr, "trial");
    const paidTxs  = await getScopedCredits(addr, "paid");
    const totalTxs = trialTxs + paidTxs;

    // Trial keys live in their own slot (trialApiKey / trialSandboxApiKey) so
    // a later paid activation can mint fresh paid keys into apiKey without
    // touching anything trial-scoped. Reuse if the user already activated
    // (idempotent retry); otherwise mint with plan=trial so the relay
    // route's per-plan gates see the right scope. The paid apiKey slot is
    // left alone — we only set it to "" on brand-new accounts where there's
    // no prior provision stub to preserve.
    let trialApiKey = existing?.trialApiKey ?? null;
    if (!trialApiKey) trialApiKey = await generateApiKey(addr, TRIAL_PLAN_NAME);
    let trialSandboxApiKey = existing?.trialSandboxApiKey ?? null;
    if (!trialSandboxApiKey) trialSandboxApiKey = await generateSandboxKey(addr, TRIAL_PLAN_NAME);

    // Defense-in-depth: if the ALREADY_PAID guard above is ever bypassed
    // (race, refactor regression), do not let trial activation degrade
    // paid-side fields. Preserve apiKey/plan/paidAt/amountUSD/txHash
    // verbatim when the existing sub already has Multichain access.
    const preserveScope = hasMultichainScope(existing, addr);

    const signupSource = normalizeSource(req.cookies.get(SIGNUP_SOURCE_COOKIE)?.value ?? "");

    await setSubscription(addr, {
      ...(existing ?? {
        apiKey: "",
        sandboxApiKey: undefined,
      }),
      // Trial-side slots — always set on activation:
      trialApiKey,
      trialSandboxApiKey,
      trialQuotaBonus: trialTxs,
      paidQuotaBonus:  paidTxs,
      quotaBonus:      totalTxs, // legacy sum mirror
      trialExpiresAt: trialExpiresAt.toISOString(),
      ...(finalEmail ? { email: finalEmail } : {}),
      signupSource,
      // Paid-side fields — preserve if Multichain scope exists, otherwise
      // initialize to the trial defaults. The ALREADY_PAID guard normally
      // prevents this branch from running on paid subs, but the conditional
      // shields against future refactors that move the guard.
      ...(preserveScope
        ? {
            apiKey:        existing!.apiKey,
            sandboxApiKey: existing!.sandboxApiKey,
            plan:          existing!.plan,
            paidAt:        existing!.paidAt,
            amountUSD:     existing!.amountUSD ?? 0,
            txHash:        existing!.txHash || "admin_grant:unknown",
          }
        : {
            plan:      TRIAL_PLAN_NAME,
            paidAt:    now.toISOString(),
            amountUSD: 0,
            txHash:    "trial", // sentinel — no on-chain TX backs a trial activation
          }),
    });

    // Permanent used marker — released only by the next paid activation
    // (which still works because activate doesn't check this key).
    await kv.set(trialUsedKey(addr), addr, { ex: TRIAL_USED_TTL });

    // If we adopted an email session, pair the session to the wallet and
    // write the read-side bridge. The trial_used_by_email sentinel was
    // already atomically claimed above (SET NX) — no need to re-write it.
    if (adoptedEmail) {
      // Pair the session to the wallet so /api/auth/me reflects the binding
      // on the next dashboard load (the email-only view will swap out for
      // the full wallet view without requiring a session refresh).
      const sid = req.cookies.get(SESSION_COOKIE)?.value;
      if (sid) {
        await pairSessionWithWallet(sid, addr).catch(() => {});
      }
      // Read-side bridge + 1:1 enforcement indexes — same pair the
      // /api/auth/wallet-bind route writes. Awaited, with per-key retry +
      // ops alert on persistent failure. See wallet-email-bridge.ts.
      // A conflict here is rare (would mean wallet-bind ran for a different
      // wallet before trial activate — pre-existing edge case, not P1-4
      // scope) — log and move on; the trial is already committed and the
      // session pairing above keeps the dashboard usable.
      const bridge = await writeWalletEmailBridge(addr, adoptedEmail, TRIAL_USED_TTL, "trial-activate");
      if (!bridge.ok) {
        console.warn(
          `[trial/activate] bridge write non-fatal conflict addr=${addr} ` +
          `email=${adoptedEmail} conflict=${bridge.conflict}`,
        );
      }
    }

    // Register this wallet for the trial-expiry cron (best-effort; missing
    // index entry just means no reminder email — trial still works fine).
    // Only register when an email is actually available, since the cron's
    // only output is email; an emailless trial doesn't need indexing.
    if (finalEmail) {
      addTrialSubscriptionToIndex(addr).catch(e =>
        console.error("[trial/activate] trial-index add failed (non-fatal):", e),
      );
    }

    // AC-5/6: increment per-IP and global success counters after a confirmed
    // activation. Best-effort — a counter failure must never block activation.
    // We only count AFTER the full write succeeds so retries that fail before
    // this point don't inflate the counters.
    try {
      const newIpCount = await kv.incr(ipSuccessKey);
      if (newIpCount === 1) kv.expire(ipSuccessKey, 86400 * 2).catch(() => {});
      const newGlobalCount = await kv.incr(globalKey);
      if (newGlobalCount === 1) kv.expire(globalKey, 3600 * 2).catch(() => {});
      if (ANTI_ABUSE_ENABLED && newGlobalCount > TRIAL_GLOBAL_SOFT_THRESHOLD) {
        sendOpsAlert(
          `<b>Trial velocity SOFT alert</b>\nGlobal activations in last 60 min: ${newGlobalCount}\nThreshold: ${TRIAL_GLOBAL_SOFT_THRESHOLD}`,
          "warn",
        ).catch(() => {});
      }
    } catch {
      /* non-critical — trial already committed */
    }

    // Best-effort operator alert. Same fail-soft pattern as /api/payment/activate.
    const botToken = process.env.TELEGRAM_BOT_TOKEN;
    const chatId = process.env.TELEGRAM_CHAT_ID;
    if (botToken && chatId) {
      const lines = [
        "🎟️ *New Free Trial*",
        "",
        `*Address:* \`${addr}\``,
        `*Credits:* ${TRIAL_CREDITS.toLocaleString()} TX over ${TRIAL_DURATION_DAYS} days`,
        `*Email:* ${finalEmail ?? (claimedEmail ? `${claimedEmail} (unverified — dropped)` : "(not provided)")}`,
        `*Expires:* ${trialExpiresAt.toISOString().slice(0, 10)}`,
      ].join("\n");
      try {
        await fetch(`https://api.telegram.org/bot${botToken}/sendMessage`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ chat_id: chatId, text: lines, parse_mode: "Markdown" }),
        });
      } catch {
        /* non-critical — trial is already committed */
      }
    }

    return NextResponse.json({
      status: "activated",
      plan: TRIAL_PLAN_NAME,
      credits: TRIAL_CREDITS,
      totalTxs,
      trialCredits: trialTxs,
      paidCredits:  paidTxs,
      trialExpiresAt: trialExpiresAt.toISOString(),
      // Surface under both legacy + new names: callers that have not yet
      // adopted the trialApiKey field (older dashboard build, scripts) keep
      // working; new callers should prefer the trial* fields.
      apiKey: trialApiKey,
      sandboxApiKey: trialSandboxApiKey,
      trialApiKey,
      trialSandboxApiKey,
    });
  } catch (e) {
    console.error(`[trial/activate] write failure addr=${addr}:`, e);
    // Roll back the email-side sentinel ONLY if all three hold:
    //   1. we ourselves claimed it in THIS call (emailClaimedByUs)
    //   2. there's an adopted email at all (defensive)
    //   3. NO durable credit side effect exists yet (!creditsPersisted)
    //
    // Why the third gate matters: if addCredits already succeeded (in
    // this call OR a prior retry whose credit_grant key is still alive),
    // deleting the sentinel would reopen the Sybil race the P1-4 fix
    // closed. A different wallet with the same email could SET NX the
    // sentinel and get credited a second time — same email, two trials.
    //
    // The retry story:
    //   - rollback case: credits never persisted → sentinel released →
    //     same wallet (or any wallet at this email) can re-claim. Correct.
    //   - no-rollback case: credits persisted but a later write failed →
    //     sentinel stays → same wallet retries, NX matches own addr, sets
    //     emailClaimedByUs=false on retry (rollback guard is moot), and
    //     credit_grant!canGrant path skips addCredits. Final state heals.
    if (emailClaimedByUs && adoptedEmail && !creditsPersisted) {
      kv.del(`trial_used_by_email:${adoptedEmail}`).catch(() => {});
    }
    return NextResponse.json(
      { error: "Trial activation failed. Please try again.", code: "TRIAL_RETRY" },
      { status: 500 },
    );
  } finally {
    kv.del(trialClaimKey(addr)).catch(() => {});
  }
}
