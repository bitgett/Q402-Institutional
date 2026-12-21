/**
 * POST /api/auth/wallet-bind
 *
 * Permanently binds a wallet to the caller's email session — this is the
 * "first wallet claim" gate in the identity model. Once a session has
 * session.address set, it never changes silently: a different wallet
 * posting here returns 409 WALLET_ALREADY_BOUND. Re-binding the SAME
 * wallet is idempotent (200 OK).
 *
 * Why fresh signed challenge (not the old nonce-cached path):
 *   Wallet binding is now an irreversible-from-the-UI action (Phase 2 will
 *   add a support-only recovery flow). Treating it as a high-risk operation
 *   means we require a single-use, server-issued challenge — same gate as
 *   /api/payment/activate and /api/keys/rotate. This stops a hijacked
 *   sessionStorage signature from being replayed to bind a wallet the user
 *   never intended to claim.
 *
 * Body: { address, challenge, signature }
 *   challenge from GET /api/auth/challenge?address={addr}
 *   signature = personal_sign("Q402 Institutional\n...\nChallenge: {c}")
 *
 * Strictly 1:1 — enforced by THREE checks:
 *   - session.address (per-session bind-once)
 *   - wallet_email_link:{wallet}  (wallet-global: one wallet per email)
 *   - email_to_wallet:{email}     (email-global: one email per wallet)
 *
 * Responses:
 *   200 { ok: true, bound: true, address, idempotent?: true }
 *   401 { error: "Not signed in" }                    — no session cookie
 *   400 { error }                                     — bad payload / auth failed
 *   409 { ok: false, code: "WALLET_ALREADY_BOUND",
 *         boundAddress }                              — this session is already bound to a different wallet
 *   409 { ok: false, code: "WALLET_TAKEN" }           — this wallet is claimed by a different email
 *   409 { ok: false, code: "EMAIL_ALREADY_BOUND",
 *         boundAddress }                              — this email is already bound to a different wallet
 *   429 { error: "Too many requests" }
 */
import { NextRequest, NextResponse } from "next/server";
import { getSession, pairSessionWithWallet, SESSION_COOKIE } from "@/app/lib/session";
import { requireFreshAuth } from "@/app/lib/auth";
import { rateLimit, getClientIP } from "@/app/lib/ratelimit";
import { kv } from "@vercel/kv";
import { writeWalletEmailBridge } from "@/app/lib/wallet-email-bridge";
import { migrateCustodialWalletsToEoa, listAgenticWallets } from "@/app/lib/agentic-wallet";
import { custodialMigrationEnabled } from "@/app/lib/custodial-flags";

// Reverse indexes — together enforce strict 1:1 binding between an email
// session and a wallet address. Without these the per-session bind-once
// gate could still let:
//   (a) two different emails bind the same wallet (overwriting each
//       other in the wallet→email pointer that /api/keys/provision
//       uses to bridge trial data), or
//   (b) one email re-bind to a different wallet across logout/login
//       (session.address starts null on a fresh session, so the
//       session-scoped check doesn't catch it).
//
//   wallet_email_link:{wallet} → email     (read-side bridge + wallet-side claim)
//   email_to_wallet:{email}    → wallet   (email-side claim, enforces 1:1)
//
// 10-year TTL mirrors the trial_used / trial_used_by_email sentinels.
const walletEmailLinkKey = (addr: string) => `wallet_email_link:${addr.toLowerCase()}`;
const emailToWalletKey   = (email: string) => `email_to_wallet:${email.toLowerCase()}`;
const WALLET_EMAIL_LINK_TTL = 10 * 365 * 24 * 60 * 60;

export async function POST(req: NextRequest) {
  const ip = getClientIP(req);
  if (!(await rateLimit(ip, "wallet-bind", 10, 60))) {
    return NextResponse.json({ error: "Too many requests" }, { status: 429 });
  }

  let body: { address?: string; challenge?: string; signature?: string };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
  }

  // SECURITY: verify ownership via fresh single-use challenge BEFORE looking
  // at the session. requireFreshAuth normalises addr to lowercase on success.
  const authResult = await requireFreshAuth(body.address, body.challenge, body.signature);
  if (typeof authResult !== "string") {
    return NextResponse.json(
      { error: authResult.error, code: authResult.code },
      { status: authResult.status },
    );
  }
  const verifiedAddr = authResult;

  const session = await getSession(req);
  if (!session) {
    return NextResponse.json({ error: "Not signed in" }, { status: 401 });
  }

  const sid = req.cookies.get(SESSION_COOKIE)?.value;
  if (!sid) {
    return NextResponse.json({ error: "Session cookie missing" }, { status: 401 });
  }

  // Read both global indexes up front. A truly 1:1 wallet ↔ email contract
  // can't rely on session.address alone — that only catches "same session
  // tries to switch wallet". Cross-session attacks/mistakes (a second email
  // claiming the same wallet; an email logging out and re-binding a
  // different wallet) need explicit global checks.
  const emailLc = session.email.toLowerCase();

  // SAFETY GATE — never bind an email that still holds CUSTODIAL Agent Wallets
  // while the re-key migration is disabled. Binding flips the dashboard to the
  // EOA namespace, and without the migration the custodial wallet (and any
  // funds in it) becomes unreachable from the UI — with no way to undo the
  // bind. Fail BEFORE any claim/pairing so the account is left untouched.
  // Flipping CUSTODIAL_MIGRATION_ENABLED=1 re-enables the upgrade path.
  if (!custodialMigrationEnabled()) {
    try {
      const pseudoOwner = await kv.get<string>(`email_to_addr:${emailLc}`);
      if (pseudoOwner) {
        const custodialWallets = await listAgenticWallets(pseudoOwner);
        const liveCustodial = custodialWallets.filter((w) => !w.deletedAt);
        if (liveCustodial.length > 0) {
          return NextResponse.json(
            {
              error: "CUSTODIAL_MIGRATION_UNAVAILABLE",
              message:
                "This account already has a managed Agent Wallet. Self-custody " +
                "upgrade isn't enabled yet, and binding now would leave that " +
                "wallet (and its balance) unreachable. Keep using the managed " +
                "wallet for now — we'll migrate it for you when the upgrade ships.",
            },
            { status: 409 },
          );
        }
      }
    } catch {
      // KV read failed — don't block a legitimate bind on a transient error.
      // The migration path is best-effort by design.
    }
  }

  const [existingEmailForWallet, existingWalletForEmail] = await Promise.all([
    kv.get<string>(walletEmailLinkKey(verifiedAddr)),
    kv.get<string>(emailToWalletKey(emailLc)),
  ]);
  const existingEmailLc = existingEmailForWallet?.toLowerCase() ?? null;
  const existingWalletLc = existingWalletForEmail?.toLowerCase() ?? null;

  // Idempotent re-bind — same wallet reconnecting after a refresh shouldn't
  // need to re-prove. Returns 200 so the client doesn't show an error toast.
  // Accept either signal: the session already names this wallet, OR both
  // global indexes already point at this exact (email, wallet) pair.
  if (
    session.address === verifiedAddr ||
    (existingEmailLc === emailLc && existingWalletLc === verifiedAddr)
  ) {
    // A new sign-in starts without the wallet (or carries one that was never
    // linked). The signature above and both indexes prove this pair, so put
    // it on this session too.
    if (session.address !== verifiedAddr) await pairSessionWithWallet(sid, verifiedAddr);
    return NextResponse.json({
      ok: true,
      bound: true,
      address: verifiedAddr,
      idempotent: true,
    });
  }

  // Session-scoped bind-once — same session, different wallet. Surfaces the
  // bound address for the dashboard's WrongWalletHardBlock to render.
  if (session.address && session.address !== verifiedAddr) {
    return NextResponse.json(
      {
        ok: false,
        code: "WALLET_ALREADY_BOUND",
        boundAddress: session.address,
      },
      { status: 409 },
    );
  }

  // Wallet-global uniqueness — this wallet is already claimed by a
  // different email account. Without this check, two emails could both
  // bind 0xabc, and the wallet_email_link reverse pointer would silently
  // overwrite to whoever bound last. /api/keys/provision would then
  // bridge wallet-only logins to whichever email won the race — the
  // other email's trial state becomes invisible from the wallet view.
  if (existingEmailLc && existingEmailLc !== emailLc) {
    return NextResponse.json(
      {
        ok: false,
        code: "WALLET_TAKEN",
        // Don't leak the full bound email to a random caller — the wallet
        // owner can recover via that email but we don't echo it here.
        // The hint is enough: someone else has this wallet, not you.
      },
      { status: 409 },
    );
  }

  // Email-global uniqueness — this email already bound a different wallet
  // (in a prior session that's since logged out). Fresh sessions start
  // with session.address = null, so the per-session bind-once doesn't
  // catch this case. Surface the previously-bound wallet so the UI can
  // tell the user to reconnect that one instead.
  if (existingWalletLc && existingWalletLc !== verifiedAddr) {
    return NextResponse.json(
      {
        ok: false,
        code: "EMAIL_ALREADY_BOUND",
        boundAddress: existingWalletLc,
      },
      { status: 409 },
    );
  }

  // Atomic bridge claim FIRST (SET NX on both directions), then commit the
  // session. Order matters: the pre-check above is a friendly fast-reject,
  // but the race-safe guarantee lives in the bridge helper. If a concurrent
  // bind landed between our pre-check and here, the helper returns conflict
  // and we surface 409 to the caller — we MUST NOT call
  // pairSessionWithWallet in that case, or the session ends up pointing at
  // a wallet the global index doesn't actually claim for this email.
  const bridge = await writeWalletEmailBridge(
    verifiedAddr,
    emailLc,
    WALLET_EMAIL_LINK_TTL,
    "wallet-bind",
  );
  if (!bridge.ok) {
    if (bridge.conflict === "email_already_bound") {
      return NextResponse.json(
        {
          ok: false,
          code: "EMAIL_ALREADY_BOUND",
          boundAddress: bridge.existingAddr ?? null,
        },
        { status: 409 },
      );
    }
    if (bridge.conflict === "wallet_already_bound") {
      return NextResponse.json(
        { ok: false, code: "WALLET_TAKEN" },
        { status: 409 },
      );
    }
    // kv_write — transient KV failure after retries. Ops alert already
    // fired from inside the helper; surface a 503 so the caller can retry.
    return NextResponse.json(
      { error: "Temporary storage error. Please retry." },
      { status: 503 },
    );
  }

  // Bridge is claimed — now promote the session from "unbound" to "bound".
  await pairSessionWithWallet(sid, verifiedAddr);

  // Phase 2 (flag-gated, off by default): if this email had a CUSTODIAL Agent
  // Wallet under its pseudo-owner namespace, re-key it into the newly-bound EOA
  // namespace so an EOA-signed (Mode A/B) send can reach it. Best-effort +
  // idempotent — the bind is already committed above, so a migration failure
  // never fails the request; the wallet stays reachable as custodial and the
  // next bind/load reconcile retries.
  if (custodialMigrationEnabled()) {
    try {
      const pseudoOwner = await kv.get<string>(`email_to_addr:${emailLc}`);
      if (pseudoOwner) {
        const result = await migrateCustodialWalletsToEoa(pseudoOwner, verifiedAddr);
        if (!result.ok) {
          console.error("[wallet-bind] custodial migration incomplete", emailLc, verifiedAddr);
        }
      }
    } catch (e) {
      console.error("[wallet-bind] custodial migration threw (bind still committed)", e);
    }
  }

  // Best-effort operator alert. Same fail-soft pattern as payment-activate.
  // Phase 2's migration job triggers off this event downstream.
  const botToken = process.env.TELEGRAM_BOT_TOKEN;
  const chatId = process.env.TELEGRAM_CHAT_ID;
  if (botToken && chatId) {
    const lines = [
      "🔗 *Wallet bound to email account*",
      "",
      `*Email:* ${session.email}`,
      `*Wallet:* \`${verifiedAddr}\``,
    ].join("\n");
    try {
      await fetch(`https://api.telegram.org/bot${botToken}/sendMessage`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ chat_id: chatId, text: lines, parse_mode: "Markdown" }),
      });
    } catch {
      /* non-critical — bind is already committed */
    }
  }

  return NextResponse.json({
    ok: true,
    bound: true,
    address: verifiedAddr,
  });
}
