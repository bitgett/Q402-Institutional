"use client";

/**
 * /event — dedicated free-trial signup page.
 *
 * Direction A "Ledger" white-base redesign.
 * Compliance: BNB Chain (permanent) + Base (permanent) ONLY.
 * Mantle and Avalanche trials have ended; all references removed (AC-9, AC-10).
 *
 * When `EVENT_MODE` is false, this page renders a small "event ended"
 * placeholder instead of returning a 404 — old links keep working.
 */

import { useEffect, useState } from "react";
import Link from "next/link";
import Navbar from "@/app/components/Navbar";
import Footer from "@/app/components/Footer";
import ConnectModal from "@/app/components/ConnectModal";
import { useWallet } from "@/app/context/WalletContext";
import {
  EVENT_MODE,
  TRIAL_CREDITS,
  TRIAL_DURATION_DAYS,
} from "@/app/lib/feature-flags";

export default function EventPage() {
  const { address, isConnected } = useWallet();
  const [showConnect, setShowConnect] = useState(false);
  // Tracks server-side email session via /api/auth/me so the page can swap
  // the Connect CTA for "Go to MY Page" once any auth (email OR wallet) lands.
  const [signedInEmail, setSignedInEmail] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    fetch("/api/auth/me", { credentials: "include" })
      .then(r => r.json())
      .then(d => {
        if (cancelled) return;
        if (d.authenticated && typeof d.email === "string") {
          setSignedInEmail(d.email);
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [showConnect]); // re-check after the modal closes (user may have just signed in)

  const isSignedIn = isConnected || !!signedInEmail;
  const identityLabel =
    signedInEmail ?? (address ? `${address.slice(0, 6)}…${address.slice(-4)}` : "");

  if (!EVENT_MODE) {
    return (
      <>
        <Navbar />
        <main
          className="min-h-screen flex items-center justify-center px-6 pt-20"
          style={{ background: "var(--q-white)" }}
        >
          <div className="max-w-md text-center">
            <h1
              className="text-3xl font-extrabold mb-3"
              style={{ color: "var(--q-ink)" }}
            >
              Event ended
            </h1>
            <p
              className="text-sm mb-6"
              style={{ color: "var(--q-ink-62)", lineHeight: "1.6" }}
            >
              The Free Trial event has wrapped. The full Q402 product is on the
              main landing — BNB Chain, Base, and more — USDC / USDT, gasless.
            </p>
            <Link
              href="/"
              className="inline-block font-bold text-sm px-6 py-3 rounded-full transition-colors"
              style={{
                background: "var(--q-navy)",
                color: "var(--q-on-navy)",
              }}
            >
              Back to Q402 →
            </Link>
          </div>
        </main>
        <Footer />
      </>
    );
  }

  return (
    <>
      <Navbar />

      <main
        style={{
          background: "var(--q-white)",
          color: "var(--q-ink)",
          paddingTop: "88px",
          paddingBottom: 0,
        }}
      >
        {/* ── Hero section ── */}
        <div className="ev-outer">
          <div style={{ paddingTop: "48px", paddingBottom: "72px" }}>

            {/* Eyebrow pill: green dot + FREE TRIAL + separator + chain logos */}
            <div className="ev-eyebrow">
              <span className="ev-live-dot" />
              <span className="ev-eyebrow-label">FREE TRIAL</span>
              <span className="ev-sep" />
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img
                src="/marks/bnb.navy.png"
                alt="BNB Chain"
                className="ev-chain-ico"
              />
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img
                src="/marks/base.navy.png"
                alt="Base"
                className="ev-chain-ico"
              />
              <span className="ev-eyebrow-chains">BNB Chain + Base</span>
            </div>

            {/* Hero grid: left text / right chain panel */}
            <div className="ev-hero-grid">

              {/* LEFT — headline + CTA */}
              <div className="ev-hero-left">
                <h1 className="ev-h1">
                  Free trial.{" "}
                  <span className="ev-highlight">No gas.&nbsp;No card.</span>
                </h1>

                <p className="ev-sub">
                  {TRIAL_CREDITS.toLocaleString()} gasless transactions on BNB Chain and Base
                  for {TRIAL_DURATION_DAYS} days. Q402 covers the gas — no card, no gas tank.
                  Sign up with Google, email, or wallet and get your API keys in 30 seconds.
                </p>

                <div className="ev-cta-row">
                  {!isSignedIn ? (
                    <button
                      onClick={() => setShowConnect(true)}
                      className="ev-cta-btn"
                    >
                      Connect to start →
                    </button>
                  ) : (
                    <div className="ev-signed-in">
                      <span className="ev-signed-dot" />
                      {identityLabel && (
                        <span className="ev-signed-label">{identityLabel}</span>
                      )}
                      <Link href="/dashboard" className="ev-dashboard-link">
                        Go to MY Page →
                      </Link>
                    </div>
                  )}
                  <Link href="/docs" className="ev-docs-link">
                    Read the docs
                  </Link>
                </div>

                <p className="ev-trust">
                  No credit card · Connect = a live API key · {TRIAL_DURATION_DAYS}-day window from activation
                </p>
              </div>

              {/* RIGHT — chain detail panel */}
              <div className="ev-chain-panel">
                <div className="ev-panel-header">TRIAL CHAINS · BOTH PERMANENT</div>

                {/* BNB Chain card */}
                <div className="ev-chain-card">
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img
                    src="/marks/bnb.navy.png"
                    alt="BNB Chain"
                    className="ev-chain-logo"
                  />
                  <div className="ev-chain-info">
                    <div className="ev-chain-name">BNB Chain</div>
                    <div className="ev-chain-tokens">USDC + USDT</div>
                  </div>
                  <span className="ev-perm-badge">
                    <span className="ev-perm-dot" />
                    PERMANENT
                  </span>
                </div>

                {/* Base card */}
                <div className="ev-chain-card">
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img
                    src="/marks/base.navy.png"
                    alt="Base"
                    className="ev-chain-logo"
                  />
                  <div className="ev-chain-info">
                    <div className="ev-chain-name">Base</div>
                    <div className="ev-chain-tokens">USDC</div>
                  </div>
                  <span className="ev-perm-badge">
                    <span className="ev-perm-dot" />
                    PERMANENT
                  </span>
                </div>

                <div className="ev-panel-summary">
                  {TRIAL_CREDITS.toLocaleString()} sponsored transactions across both chains.
                  {" "}{TRIAL_DURATION_DAYS}-day window from activation.
                </div>
              </div>
            </div>
          </div>
        </div>

        {/* ── Body: steps + what you get ── */}
        <div style={{ borderTop: "1px solid var(--q-line)" }}>
          <div className="q-wrap" style={{ paddingTop: "64px", paddingBottom: "64px" }}>
            <div className="ev-body-grid">

              {/* LEFT — Get your keys in 30 seconds */}
              <div>
                <div className="ev-body-kicker">STEP BY STEP</div>
                <h2 className="ev-body-h2">Get your keys in 30 seconds</h2>

                {[
                  {
                    n: "01",
                    t: "Connect your identity",
                    d: "No password; connect with Google, email, or wallet. No credit card required; trial activates with one signature on the dashboard.",
                  },
                  {
                    n: "02",
                    t: "Receive your API keys",
                    d: `The live key (q402_live_*) handles your production traffic; the sandbox key (q402_test_*) returns mock results. Both issued in one shot.`,
                  },
                  {
                    n: "03",
                    t: "Start sending",
                    d: "Call Q402 with Google, Cursor, Cline, or your own service via MCP. Q402's keeper pays the gas. The recipient gets 100% of the amount.",
                  },
                ].map(s => (
                  <div key={s.n} className="ev-step">
                    <span className="ev-step-n">{s.n}</span>
                    <div>
                      <div className="ev-step-t">{s.t}</div>
                      <p className="ev-step-d">{s.d}</p>
                    </div>
                  </div>
                ))}
              </div>

              {/* RIGHT — What you get */}
              <div>
                <div className="ev-body-kicker">WHAT YOU GET</div>
                <h2 className="ev-body-h2">Everything in the trial</h2>

                {[
                  {
                    num: "01",
                    title: `${TRIAL_CREDITS.toLocaleString()} gasless transactions`,
                    desc: `Stablecoin transfers — USDC on BNB Chain (permanent) + Base (permanent), USDT on BNB Chain. The payer signs once off-chain, Q402's relayer pays gas, the recipient gets the full amount.`,
                  },
                  {
                    num: "02",
                    title: `${TRIAL_DURATION_DAYS}-day window`,
                    desc: `Trial credits live for ${TRIAL_DURATION_DAYS} days from activation. Convert to a paid plan inside that window to keep credits flowing without interruption.`,
                  },
                  {
                    num: "03",
                    title: "Q402 covers all gas",
                    desc: "You never deposit native gas into a gas tank. Trial relays draw from the platform's gas budget. Sender pays $0, recipient gets 100%.",
                  },
                  {
                    num: "04",
                    title: "Both live + sandbox API keys",
                    desc: "Live key signs real on-chain TX. Sandbox key (q402_test_*) returns mock results — use it for integration tests without burning real credits.",
                  },
                ].map(b => (
                  <div key={b.num} className="ev-benefit">
                    <span className="ev-benefit-n">{b.num}</span>
                    <div>
                      <div className="ev-benefit-t">{b.title}</div>
                      <p className="ev-benefit-d">{b.desc}</p>
                    </div>
                  </div>
                ))}

                {/* After the trial */}
                <div className="ev-after">
                  <b className="ev-after-t">After the trial</b>
                  <p className="ev-after-d">
                    Trial credits don&apos;t roll over — top up at{" "}
                    <Link href="/payment" className="ev-after-link">
                      Pricing
                    </Link>{" "}
                    to keep gasless payments live. Live key auto-expires{" "}
                    {TRIAL_DURATION_DAYS} days after activation if not converted;
                    sandbox key stays active forever.
                  </p>
                </div>
              </div>

            </div>
          </div>
        </div>

      </main>

      <style>{`
/* ── /event page scoped styles ── */
.ev-outer {
  max-width: 1200px;
  margin: 0 auto;
  padding: 0 40px;
}
@media (max-width: 860px) {
  .ev-outer { padding: 0; }
}

/* Eyebrow */
.ev-eyebrow {
  display: inline-flex;
  align-items: center;
  gap: 10px;
  border: 1px solid var(--q-line);
  border-radius: var(--q-radius-pill);
  padding: 7px 14px 7px 10px;
  background: var(--q-white);
  box-shadow: var(--q-shadow-sm);
  margin-bottom: 28px;
  flex-wrap: wrap;
}
.ev-live-dot {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: rgba(34,197,94,0.75);
  flex-shrink: 0;
}
.ev-eyebrow-label {
  font-size: 11px;
  font-weight: 700;
  letter-spacing: 0.12em;
  text-transform: uppercase;
  color: var(--q-ink);
}
.ev-sep {
  width: 1px;
  height: 14px;
  background: var(--q-line);
  flex-shrink: 0;
}
.ev-chain-ico {
  width: 18px;
  height: 18px;
  border-radius: 50%;
  object-fit: contain;
  filter: grayscale(1);
  opacity: 0.6;
  flex-shrink: 0;
}
.ev-eyebrow-chains {
  font-size: 12.5px;
  font-weight: 600;
  color: var(--q-ink-62);
}

/* Hero grid */
.ev-hero-grid {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 64px;
  align-items: center;
}
@media (max-width: 860px) {
  .ev-hero-grid {
    grid-template-columns: 1fr;
    gap: 36px;
  }
  .ev-outer > div {
    padding-left: 24px;
    padding-right: 24px;
  }
}

/* Headline */
.ev-h1 {
  font-size: clamp(42px, 5vw, 62px);
  line-height: 1.12;
  letter-spacing: -0.034em;
  font-weight: 800;
  margin: 0 0 20px;
  color: var(--q-ink);
}
@media (max-width: 480px) {
  .ev-h1 { font-size: clamp(26px, 8vw, 38px); }
}
.ev-highlight {
  display: inline;
  background: var(--q-navy);
  color: #fff;
  padding: 2px 10px 4px;
  border-radius: 8px;
  white-space: nowrap;
}

/* Sub */
.ev-sub {
  font-size: 17px;
  color: var(--q-ink-70);
  line-height: 1.62;
  margin: 0 0 28px;
  max-width: 42ch;
}

/* CTA row */
.ev-cta-row {
  display: flex;
  align-items: center;
  gap: 20px;
  flex-wrap: wrap;
  margin-bottom: 16px;
}
.ev-cta-btn {
  display: inline-flex;
  align-items: center;
  padding: 14px 28px;
  font-size: 16px;
  font-weight: 700;
  background: var(--q-navy);
  color: var(--q-white);
  border: none;
  border-radius: var(--q-radius-pill);
  cursor: pointer;
  box-shadow: 0 4px 16px rgba(15,29,53,0.25);
  transition: box-shadow 0.15s, transform 0.15s, background 0.15s;
  white-space: nowrap;
  font-family: var(--q-font-sans);
}
.ev-cta-btn:hover {
  background: var(--q-hover-navy);
  box-shadow: 0 6px 22px rgba(15,29,53,0.35);
  transform: translateY(-1px);
}
.ev-docs-link {
  font-size: 14px;
  font-weight: 600;
  color: var(--q-ink-62);
  text-decoration: underline;
  text-underline-offset: 2px;
  transition: color 0.15s;
}
.ev-docs-link:hover { color: var(--q-ink); }
.ev-signed-in {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
}
.ev-signed-dot {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: var(--q-ok);
  flex-shrink: 0;
}
.ev-signed-label {
  font-size: 13px;
  color: var(--q-ink-62);
}
.ev-dashboard-link {
  display: inline-flex;
  align-items: center;
  padding: 12px 24px;
  font-size: 15px;
  font-weight: 700;
  background: var(--q-navy);
  color: var(--q-on-navy);
  border-radius: var(--q-radius-pill);
  transition: background 0.15s;
  font-family: var(--q-font-sans);
}
.ev-dashboard-link:hover { background: var(--q-hover-navy); }

/* Trust line */
.ev-trust {
  font-size: 12px;
  color: var(--q-ink-40);
  margin: 0;
  line-height: 1.5;
}

/* Chain panel */
.ev-chain-panel {
  background: #F5F6F8;
  border: 1px solid rgba(15,29,53,0.18);
  border-radius: 20px;
  padding: 28px;
  display: flex;
  flex-direction: column;
  gap: 16px;
}
.ev-panel-header {
  font-size: 10px;
  font-weight: 700;
  letter-spacing: 0.18em;
  text-transform: uppercase;
  color: var(--q-ink-62);
  margin-bottom: 4px;
}
.ev-chain-card {
  display: flex;
  align-items: center;
  gap: 14px;
  padding: 16px;
  background: var(--q-white);
  border: 1px solid var(--q-line);
  border-radius: 14px;
}
.ev-chain-logo {
  width: 44px;
  height: 44px;
  border-radius: 50%;
  object-fit: contain;
  flex-shrink: 0;
  filter: grayscale(1);
  opacity: 0.85;
}
.ev-chain-info { flex: 1; min-width: 0; }
.ev-chain-name {
  font-size: 15px;
  font-weight: 700;
  color: var(--q-ink);
  letter-spacing: -0.018em;
  margin-bottom: 3px;
}
.ev-chain-tokens {
  font-size: 12px;
  color: var(--q-ink-62);
  font-weight: 500;
}
.ev-perm-badge {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  font-size: 10px;
  font-weight: 700;
  letter-spacing: 0.1em;
  text-transform: uppercase;
  color: var(--q-ok);
  flex-shrink: 0;
}
.ev-perm-dot {
  width: 5px;
  height: 5px;
  border-radius: 50%;
  background: rgba(34,197,94,0.7);
  flex-shrink: 0;
}
.ev-panel-summary {
  font-size: 12.5px;
  color: var(--q-ink-62);
  line-height: 1.55;
  border-top: 1px solid var(--q-line);
  padding-top: 14px;
  margin-top: 4px;
}

/* Body grid */
.ev-body-grid {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 56px;
  align-items: start;
}
@media (max-width: 820px) {
  .ev-body-grid { grid-template-columns: 1fr; gap: 40px; }
}
.ev-body-kicker {
  font-size: 10px;
  font-weight: 700;
  letter-spacing: 0.18em;
  text-transform: uppercase;
  color: var(--q-ink-40);
  margin-bottom: 10px;
}
.ev-body-h2 {
  font-size: clamp(20px, 2.2vw, 26px);
  font-weight: 800;
  letter-spacing: -0.028em;
  line-height: 1.08;
  color: var(--q-ink);
  margin: 0 0 28px;
}

/* Steps */
.ev-step {
  display: grid;
  grid-template-columns: auto 1fr;
  gap: 16px;
  padding: 18px 0;
  border-top: 1px solid var(--q-line-soft);
}
.ev-step:first-of-type { border-top: none; padding-top: 0; }
.ev-step-n {
  font-family: var(--q-font-mono);
  font-size: 12px;
  font-weight: 700;
  color: var(--q-ink-40);
  padding-top: 2px;
}
.ev-step-t {
  font-size: 15px;
  font-weight: 700;
  color: var(--q-ink);
  letter-spacing: -0.018em;
  margin-bottom: 5px;
}
.ev-step-d {
  font-size: 13.5px;
  color: var(--q-ink-62);
  margin: 0;
  line-height: 1.55;
}

/* Benefits */
.ev-benefit {
  display: grid;
  grid-template-columns: auto 1fr;
  gap: 16px;
  padding: 18px 0;
  border-top: 1px solid var(--q-line-soft);
}
.ev-benefit:first-of-type { border-top: none; padding-top: 0; }
.ev-benefit-n {
  font-family: var(--q-font-mono);
  font-size: 12px;
  font-weight: 700;
  color: var(--q-ink-40);
  padding-top: 2px;
}
.ev-benefit-t {
  font-size: 15px;
  font-weight: 700;
  color: var(--q-ink);
  letter-spacing: -0.018em;
  margin-bottom: 5px;
}
.ev-benefit-d {
  font-size: 13.5px;
  color: var(--q-ink-62);
  margin: 0;
  line-height: 1.55;
}

/* After the trial */
.ev-after {
  margin-top: 20px;
  border: 1px solid var(--q-line);
  border-radius: var(--q-radius-md);
  padding: 16px 18px;
  background: var(--q-surface-alt);
}
.ev-after-t {
  display: block;
  font-size: 13.5px;
  font-weight: 700;
  color: var(--q-ink);
  margin-bottom: 5px;
}
.ev-after-d {
  font-size: 13.5px;
  color: var(--q-ink-70);
  margin: 0;
  line-height: 1.55;
}
.ev-after-link {
  color: var(--q-ink);
  font-weight: 600;
  text-decoration: underline;
  text-underline-offset: 2px;
}
      `}</style>

      <Footer />

      {showConnect && <ConnectModal onClose={() => setShowConnect(false)} />}
    </>
  );
}
