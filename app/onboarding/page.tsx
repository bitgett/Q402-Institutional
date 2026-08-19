"use client";

/**
 * /onboarding — Agentic-wallet onboarding wizard (SCA-406 Work Flow C).
 *
 * Four-step flow triggered for new Google-authenticated users:
 *   Step 1 — Wallet Provision   : auto-provisions a custodial Agent Wallet
 *                                  via POST /api/wallet/agentic/ensure
 *   Step 2 — Funding Instructions: self-funding copy (AC-C3) + fee-reserve
 *                                  prompt (AC-C6); no platform transfers
 *   Step 3 — Monitoring Preview  : education step; addresses are added from dashboard
 *   Step 4 — Done               : redirect to /dashboard
 *
 * Hard constraints carried through the entire page:
 *   AC-C4 — NO outbound transfer logic anywhere in this file.
 *            Gas sponsorship is handled server-side by the relay; this
 *            page never initiates any transfer TO the user's wallet.
 *   AC-PRICE — only approved price values may appear; this page only
 *              references $0.02 (the per-trust-check fee) for fee-reserve
 *              calculation. No other price values are present in this file.
 */

import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";

// ── Constants (AC-PRICE: only $0.02 is the trust-check fee) ─────────────────

/** Per-trust-check fee used in the fee-reserve calculation. AC-PRICE: $0.02. */
const TRUST_CHECK_FEE_USD = "$0.02";

/** Recommended fee reserve — ~$1 covers ~50 checks at $0.02. AC-C6. */
const FEE_RESERVE_USD = "$1";

/** Number of checks the ~$1 reserve covers at $0.02 each. AC-C6. */
const FEE_RESERVE_CHECKS = "~50";

// ── Types ────────────────────────────────────────────────────────────────────

interface ProvisionedWallet {
  walletId: string;
  address: string;
}

type Step = 1 | 2 | 3 | 4;

// ── Step indicators ───────────────────────────────────────────────────────────

function StepDots({ current }: { current: Step }) {
  return (
    <div className="flex items-center gap-2 mb-8">
      {([1, 2, 3] as const).map((s) => (
        <div
          key={s}
          className="h-1 rounded-full transition-all duration-300"
          style={{
            width: current > s ? 24 : current === s ? 24 : 12,
            background:
              current > s
                ? "rgba(245,197,24,0.5)"
                : current === s
                  ? "#F5C518"
                  : "rgba(255,255,255,0.15)",
          }}
        />
      ))}
    </div>
  );
}

// ── Step 1: Wallet Provision ──────────────────────────────────────────────────

function ProvisionStep({
  email,
  onProvisioned,
}: {
  email: string;
  onProvisioned: (wallet: ProvisionedWallet) => void;
}) {
  const [state, setState] = useState<"loading" | "ready" | "error">("loading");
  const [wallet, setWallet] = useState<ProvisionedWallet | null>(null);
  const [copied, setCopied] = useState(false);
  const ensuredRef = useRef(false);

  useEffect(() => {
    if (ensuredRef.current) return;
    ensuredRef.current = true;

    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 12_000);

    (async () => {
      try {
        const res = await fetch("/api/wallet/agentic/ensure", {
          method: "POST",
          credentials: "include",
          signal: controller.signal,
        });
        clearTimeout(timeout);
        if (!res.ok) {
          setState("error");
          return;
        }
        const data = await res.json().catch(() => ({}));
        if (data?.wallet?.walletId && data?.wallet?.address) {
          const w = { walletId: data.wallet.walletId, address: data.wallet.address };
          setWallet(w);
          setState("ready");
        } else {
          setState("error");
        }
      } catch {
        clearTimeout(timeout);
        setState("error");
      }
    })();

    return () => controller.abort();
  }, []);

  function copyAddress() {
    if (!wallet) return;
    navigator.clipboard.writeText(wallet.address).catch(() => {});
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  }

  return (
    <div>
      <div
        data-testid="onboarding-step-provision"
        className="text-[10px] uppercase tracking-widest text-yellow font-bold mb-2"
      >
        Step 1 of 3 — Agent Wallet
      </div>
      <h1 className="text-2xl font-bold mb-2">Your Agent Wallet</h1>
      <p className="text-white/55 text-sm mb-6">
        We&apos;ve provisioned a secure, platform-managed wallet for your account.
        It pays the small per-check fee each time the system monitors an address.
      </p>

      {state === "loading" && (
        <div className="rounded-2xl border border-white/8 p-6 flex items-center gap-3"
             style={{ background: "rgba(255,255,255,0.03)" }}>
          <div className="w-4 h-4 rounded-full border-2 border-yellow/40 border-t-yellow animate-spin" />
          <span className="text-white/50 text-sm">Provisioning wallet…</span>
        </div>
      )}

      {state === "error" && (
        <div className="rounded-2xl border border-red-400/20 p-6"
             style={{ background: "rgba(248,113,113,0.05)" }}>
          <p className="text-red-400 text-sm">
            Could not provision your wallet. Please{" "}
            <button
              onClick={() => {
                ensuredRef.current = false;
                setState("loading");
              }}
              className="underline hover:no-underline"
            >
              try again
            </button>{" "}
            or contact support.
          </p>
        </div>
      )}

      {state === "ready" && wallet && (
        <div>
          <div className="rounded-2xl border border-yellow/25 p-5 mb-6"
               style={{ background: "linear-gradient(135deg, rgba(245,197,24,0.05) 0%, rgba(255,255,255,0.02) 100%)" }}>
            <div className="text-[10px] uppercase tracking-widest text-yellow/70 font-bold mb-2">
              Your Agent Wallet Address
            </div>
            <div className="flex items-center gap-3 min-w-0">
              <code
                className="flex-1 font-mono text-sm text-yellow break-all leading-relaxed"
                data-testid="onboarding-wallet-address"
              >
                {wallet.address}
              </code>
              <button
                onClick={copyAddress}
                className="shrink-0 text-xs px-3 py-1.5 rounded-md bg-white/5 hover:bg-yellow/15 hover:text-yellow text-white/60 transition-colors"
              >
                {copied ? "Copied!" : "Copy"}
              </button>
            </div>
            <p className="text-white/30 text-xs mt-3 leading-relaxed">
              Managed by Q402 on your behalf. You can transfer control to a
              self-custody wallet at any time from the dashboard.
            </p>
          </div>

          <div className="text-white/40 text-xs mb-6">
            <strong className="text-white/60">Signed in as:</strong>{" "}
            {email}
          </div>

          <button
            onClick={() => onProvisioned(wallet)}
            className="w-full bg-yellow text-navy font-bold text-sm py-3 rounded-full hover:bg-yellow/90 transition-colors"
          >
            Continue — Fund wallet →
          </button>
        </div>
      )}
    </div>
  );
}

// ── Step 2: Funding Instructions ──────────────────────────────────────────────
//
// AC-C3: copy must clearly state:
//   (a) "Fund from your own wallet or exchange to this address"
//   (b) "The platform will not transfer funds to your wallet"
//
// AC-C6: copy must include:
//   (a) recommend ~$1 fee reserve
//   (b) ~50 checks (at $0.02 each)
//   (c) "prevents checks from being skipped"

function FundingStep({
  wallet,
  onContinue,
}: {
  wallet: ProvisionedWallet;
  onContinue: () => void;
}) {
  const [copied, setCopied] = useState(false);

  function copyAddress() {
    navigator.clipboard.writeText(wallet.address).catch(() => {});
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  }

  return (
    <div>
      <div
        data-testid="onboarding-step-funding"
        className="text-[10px] uppercase tracking-widest text-yellow font-bold mb-2"
      >
        Step 2 of 3 — Fund Your Wallet
      </div>
      <h1 className="text-2xl font-bold mb-2">Add funds to start monitoring</h1>
      <p className="text-white/55 text-sm mb-6">
        Each trust check costs {TRUST_CHECK_FEE_USD}. Fund your wallet to keep
        monitoring running without interruption.
      </p>

      {/* AC-C3: Self-funding instruction + no-platform-transfer disclaimer */}
      <div
        className="rounded-2xl border border-white/10 p-5 mb-4"
        style={{ background: "rgba(255,255,255,0.03)" }}
        data-testid="onboarding-funding-instructions"
      >
        <div className="text-[10px] uppercase tracking-widest text-white/40 font-bold mb-3">
          How to fund
        </div>

        {/*
         * AC-C3(a): Instructs user to fund from their OWN wallet/exchange.
         * QA assertion: DOM contains "Fund from your own wallet or exchange
         * to this address"
         */}
        <p className="text-white/80 text-sm mb-3 leading-relaxed">
          Fund from your own wallet or exchange to this address:
        </p>

        <div className="flex items-center gap-3 mb-4 p-3 rounded-xl bg-white/4 border border-white/8 min-w-0">
          <code className="flex-1 font-mono text-xs text-yellow break-all">
            {wallet.address}
          </code>
          <button
            onClick={copyAddress}
            className="shrink-0 text-xs px-2.5 py-1 rounded-md bg-white/5 hover:bg-yellow/15 hover:text-yellow text-white/60 transition-colors"
          >
            {copied ? "Copied!" : "Copy"}
          </button>
        </div>

        {/*
         * AC-C3(b): Explicit "platform will not transfer funds" disclaimer.
         * QA assertion: DOM contains "The platform will not transfer funds
         * to your wallet"
         */}
        <div className="flex items-start gap-2.5 p-3 rounded-xl border border-white/6 bg-white/2">
          <span className="text-white/40 text-base leading-none mt-0.5" aria-hidden="true">ℹ</span>
          <p className="text-white/55 text-xs leading-relaxed">
            The platform will not transfer funds to your wallet. All deposits
            must come from your own wallet or exchange — Q402 never initiates
            transfers into customer wallets (gas sponsorship is handled
            separately server-side and does not appear as an inbound transfer).
          </p>
        </div>
      </div>

      {/*
       * AC-C6: Fee-reserve prompt.
       * QA must assert DOM contains:
       *   (a) recommend ~$1 fee reserve
       *   (b) ~50 checks
       *   (c) "prevents checks from being skipped"
       */}
      <div
        className="rounded-2xl border border-yellow/20 p-5 mb-6"
        style={{ background: "linear-gradient(135deg, rgba(245,197,24,0.05) 0%, rgba(255,255,255,0.02) 100%)" }}
        data-testid="onboarding-fee-reserve"
      >
        <div className="text-[10px] uppercase tracking-widest text-yellow font-bold mb-2">
          💡 Tip — Fee Reserve
        </div>
        {/*
         * AC-C6(a)(b): ~$1 extra / ~50 checks at $0.02 each.
         * AC-C6(c): prevents checks from being skipped.
         */}
        <p className="text-white/75 text-sm leading-relaxed">
          We recommend topping up an extra <strong className="text-yellow">{FEE_RESERVE_USD}</strong> as
          a fee reserve when funding from your exchange or wallet. At{" "}
          {TRUST_CHECK_FEE_USD} per trust check, {FEE_RESERVE_USD} covers{" "}
          <strong className="text-white/90">{FEE_RESERVE_CHECKS} checks</strong> — and
          having a reserve prevents checks from being skipped when your balance
          runs low between top-ups.
        </p>
        <p className="text-white/40 text-xs mt-2">
          This reserve is funded by you — the platform does not top up your wallet.
        </p>
      </div>

      <button
        onClick={onContinue}
        className="w-full bg-yellow text-navy font-bold text-sm py-3 rounded-full hover:bg-yellow/90 transition-colors"
      >
        Continue — Set up monitoring →
      </button>

      <button
        onClick={onContinue}
        className="w-full mt-3 text-white/40 text-xs hover:text-white/60 transition-colors py-2"
      >
        Skip for now, fund later
      </button>
    </div>
  );
}

// ── Step 3: Monitoring preview ────────────────────────────────────────────────
//
// Education-only step: explains how monitoring works and directs the user to
// the dashboard to add addresses. No address input here — adding an address
// in this step without persisting it would be dishonest (it would be silently
// discarded). Addresses are added from the dashboard where the action completes.

function WatchlistStep({ onContinue }: { onContinue: () => void }) {
  return (
    <div>
      <div
        data-testid="onboarding-step-watchlist"
        className="text-[10px] uppercase tracking-widest text-yellow font-bold mb-2"
      >
        Step 3 of 3 — Start Monitoring
      </div>
      <h1 className="text-2xl font-bold mb-2">Monitor addresses from the dashboard</h1>
      <p className="text-white/55 text-sm mb-6">
        Your Agent Wallet is ready. Head to the dashboard to add any EVM address
        you want to track for trust risk — monitoring starts automatically once
        your first address is saved.
      </p>

      <div
        className="rounded-2xl border border-white/10 p-5 mb-6"
        style={{ background: "rgba(255,255,255,0.03)" }}
      >
        <div className="text-[10px] uppercase tracking-widest text-white/40 font-bold mb-3">
          How it works
        </div>
        <p className="text-white/70 text-sm leading-relaxed">
          Each daily trust check costs {TRUST_CHECK_FEE_USD} and is paid
          automatically from your Agent Wallet. Add addresses, set alert
          thresholds, and view results — all from the dashboard.
        </p>
      </div>

      <button
        onClick={onContinue}
        className="w-full bg-yellow text-navy font-bold text-sm py-3 rounded-full hover:bg-yellow/90 transition-colors"
      >
        Go to Dashboard →
      </button>
    </div>
  );
}

// ── Main page ─────────────────────────────────────────────────────────────────

export default function OnboardingPage() {
  const router = useRouter();
  const [step, setStep] = useState<Step>(1);
  const [email, setEmail] = useState<string>("");
  const [authChecked, setAuthChecked] = useState(false);
  const [wallet, setWallet] = useState<ProvisionedWallet | null>(null);

  // Auth gate: require a valid email session. Redirect to "/" if none.
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const res = await fetch("/api/auth/me", { credentials: "include" });
        const data = await res.json();
        if (cancelled) return;
        if (data.authenticated && typeof data.email === "string") {
          setEmail(data.email);
        } else {
          router.replace("/");
        }
      } catch {
        if (!cancelled) router.replace("/");
      } finally {
        if (!cancelled) setAuthChecked(true);
      }
    })();
    return () => { cancelled = true; };
  }, [router]);

  function handleProvisioned(w: ProvisionedWallet) {
    setWallet(w);
    setStep(2);
  }

  function handleFundingContinue() {
    setStep(3);
  }

  function handleWatchlistContinue() {
    setStep(4);
  }

  // Step 4: auto-redirect to /dashboard
  useEffect(() => {
    if (step !== 4) return;
    const t = setTimeout(() => router.push("/dashboard"), 1_800);
    return () => clearTimeout(t);
  }, [step, router]);

  const authenticated = authChecked && Boolean(email);

  if (!authenticated) {
    return (
      <div
        className="min-h-screen flex items-center justify-center text-white/40 text-sm"
        style={{ background: "#0B1220" }}
      >
        Loading…
      </div>
    );
  }

  return (
    <div
      className="min-h-screen text-white px-6 py-12"
      style={{ background: "linear-gradient(160deg, #05070A 0%, #0B1220 100%)" }}
    >
      <div className="max-w-lg mx-auto">
        {/* Brand bar */}
        <div className="flex items-center justify-between mb-10">
          <Link href="/" className="flex items-center gap-2">
            <span
              className="w-6 h-6 rounded-md bg-yellow flex items-center justify-center"
              style={{ boxShadow: "0 0 12px rgba(245,197,24,0.35)" }}
            >
              <span className="w-2.5 h-2.5 rounded-sm bg-navy/90" />
            </span>
            <span className="text-yellow font-bold text-base tracking-tight leading-none">
              Q402
            </span>
          </Link>
          {email && (
            <span className="text-white/40 text-xs">{email}</span>
          )}
        </div>

        {step < 4 && <StepDots current={step as 1 | 2 | 3} />}

        {/* Step 1 — Provision */}
        {step === 1 && (
          <ProvisionStep email={email} onProvisioned={handleProvisioned} />
        )}

        {/* Step 2 — Funding */}
        {step === 2 && wallet && (
          <FundingStep wallet={wallet} onContinue={handleFundingContinue} />
        )}

        {/* Step 3 — Watchlist */}
        {step === 3 && (
          <WatchlistStep onContinue={handleWatchlistContinue} />
        )}

        {/* Step 4 — Done */}
        {step === 4 && (
          <div className="text-center py-12">
            <div
              className="w-14 h-14 rounded-full mx-auto mb-5 flex items-center justify-center"
              style={{ background: "rgba(245,197,24,0.12)", border: "2px solid rgba(245,197,24,0.35)" }}
            >
              <span className="text-yellow text-2xl" aria-hidden="true">✓</span>
            </div>
            <h1 className="text-2xl font-bold mb-2">You&apos;re all set!</h1>
            <p className="text-white/50 text-sm mb-6">Redirecting to your dashboard…</p>
            <Link
              href="/dashboard"
              className="inline-block bg-yellow text-navy font-bold text-sm px-8 py-3 rounded-full hover:bg-yellow/90 transition-colors"
            >
              Go to Dashboard →
            </Link>
          </div>
        )}
      </div>
    </div>
  );
}
