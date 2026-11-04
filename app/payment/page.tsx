"use client";

import { Suspense } from "react";
import { useSearchParams } from "next/navigation";
import Link from "next/link";
import Navbar from "@/app/components/Navbar";
import Footer from "@/app/components/Footer";

// ─────────────────────────────────────────────────────────────────────────────
// Types
// ─────────────────────────────────────────────────────────────────────────────

type PmtState = "locked" | "processing" | "settled" | "failed" | "retry";

const VALID_PMT_STATES = new Set<string>(["locked", "processing", "settled", "failed", "retry"]);

// ─────────────────────────────────────────────────────────────────────────────
// Stepper config
// ─────────────────────────────────────────────────────────────────────────────

type StepState = "active" | "done" | "err" | "";

interface PmtStepMap {
  connect: StepState;
  review: StepState;
  sign: StepState;
  done: StepState;
  joins: [boolean, boolean, boolean];
}

const PMT_STEPPER_MAP: Record<PmtState, PmtStepMap> = {
  locked:     { connect: "active", review: "",      sign: "",       done: "",     joins: [false, false, false] },
  processing: { connect: "done",   review: "done",  sign: "active", done: "",     joins: [true,  true,  false] },
  settled:    { connect: "done",   review: "done",  sign: "done",   done: "done", joins: [true,  true,  true]  },
  failed:     { connect: "done",   review: "done",  sign: "err",    done: "",     joins: [true,  true,  false] },
  retry:      { connect: "done",   review: "done",  sign: "active", done: "",     joins: [true,  true,  false] },
};

// ─────────────────────────────────────────────────────────────────────────────
// SVG icons
// ─────────────────────────────────────────────────────────────────────────────

const CheckIcon = () => (
  <svg viewBox="0 0 24 24" fill="none" aria-hidden="true" style={{ width: 20, height: 20 }}>
    <path d="M20 6 9 17l-5-5" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round" />
  </svg>
);

const AlertIcon = () => (
  <svg viewBox="0 0 24 24" fill="none" aria-hidden="true" style={{ width: 32, height: 32 }}>
    <path d="M12 8v5" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" />
    <circle cx="12" cy="16.5" r="1.3" fill="currentColor" />
    <path d="M10.3 3.9 2.7 17.4A2 2 0 0 0 4.4 20.4h15.2a2 2 0 0 0 1.7-3l-7.6-13.5a2 2 0 0 0-3.4 0Z" stroke="currentColor" strokeWidth="2" strokeLinejoin="round" />
  </svg>
);

const RetryIcon = () => (
  <svg viewBox="0 0 24 24" fill="none" aria-hidden="true" style={{ width: 32, height: 32 }}>
    <path d="M20 11a8 8 0 1 0-1.6 4.8" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
    <path d="M20 5v5h-5" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
  </svg>
);

const InfoCircleIcon = () => (
  <svg viewBox="0 0 24 24" fill="none" aria-hidden="true" style={{ width: 16, height: 16, flexShrink: 0, marginTop: 1 }}>
    <circle cx="12" cy="12" r="9" stroke="currentColor" strokeWidth="2" />
    <path d="M12 7.5v5" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
    <circle cx="12" cy="16" r="1.1" fill="currentColor" />
  </svg>
);

const ShieldIcon = () => (
  <svg viewBox="0 0 24 24" fill="none" aria-hidden="true" style={{ width: 13, height: 13, flexShrink: 0 }}>
    <path d="M12 2 4 5v6c0 5 3.4 8.3 8 11 4.6-2.7 8-6 8-11V5l-8-3Z" stroke="currentColor" strokeWidth="2" strokeLinejoin="round" />
  </svg>
);

const LockIcon = () => (
  <svg viewBox="0 0 24 24" fill="none" aria-hidden="true" style={{ width: 16, height: 16, flexShrink: 0, color: "var(--q-ink-62)" }}>
    <rect x="5" y="11" width="14" height="9" rx="2" stroke="currentColor" strokeWidth="2" />
    <path d="M8 11V8a4 4 0 0 1 8 0v3" stroke="currentColor" strokeWidth="2" />
  </svg>
);

// This page is a design preview of the payment states. It never shows a
// "Verified" mark, and it never renders names, addresses or amounts taken from
// the URL: a link like ?recipient=Binance&addr=0xATTACKER would otherwise put
// a fake verified payee on q402.quackai.ai.
const PreviewBadge = () => (
  <span className="pmt-vbadge">Preview</span>
);

const PREVIEW_VALUES = {
  recipient: "Example merchant",
  addr: "0x0000…0000",
  amount: "10.00",
  chain: "BNB Chain",
  txid: "0x0000…0000",
  receiptId: "example",
} as const;

const ArrowIcon = () => <span aria-hidden="true">&rarr;</span>;

// ─────────────────────────────────────────────────────────────────────────────
// Stepper
// ─────────────────────────────────────────────────────────────────────────────

function PmtStepper({ state }: { state: PmtState }) {
  const m = PMT_STEPPER_MAP[state];
  const steps: { key: keyof Omit<PmtStepMap, "joins">; label: string }[] = [
    { key: "connect", label: "Connect" },
    { key: "review",  label: "Review"  },
    { key: "sign",    label: "Sign"    },
    { key: "done",    label: "Done"    },
  ];

  function numClass(st: StepState) {
    if (st === "done")   return "pmt-step-num pmt-step-done";
    if (st === "active") return "pmt-step-num pmt-step-active";
    if (st === "err")    return "pmt-step-num pmt-step-err";
    return "pmt-step-num";
  }

  return (
    <div className="pmt-stepper" aria-hidden="true">
      {steps.map((s, i) => (
        <div key={s.key} style={{ display: "contents" }}>
          <div className="pmt-step">
            <span className={numClass(m[s.key])}>
              {m[s.key] === "done" ? <CheckIcon /> : i + 1}
            </span>
            <span className={`pmt-step-nm${m[s.key] === "active" ? " pmt-step-nm-active" : m[s.key] === "err" ? " pmt-step-nm-err" : ""}`}>
              {s.label}
            </span>
          </div>
          {i < 3 && (
            <div className={`pmt-step-join${m.joins[i] ? " pmt-step-join-done" : ""}`} />
          )}
        </div>
      ))}
    </div>
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// Payment summary header (shown on all bound states)
// ─────────────────────────────────────────────────────────────────────────────

interface PmtBindings {
  recipient: string;
  addr: string;
  amount: string;
  chain: string;
}

function PaymentSummary({ recipient, addr, amount, chain }: PmtBindings) {
  const initial = recipient !== "—" ? recipient.charAt(0).toUpperCase() : "Q";
  return (
    <div className="pmt-summary">
      <div className="pmt-to">
        <div className="pmt-av" aria-hidden="true">{initial}</div>
        <div className="pmt-who">
          <span className="pmt-who-n">
            {recipient}
            <PreviewBadge />
          </span>
          <span className="pmt-who-s" style={{ fontFamily: "var(--q-font-mono)" }}>{addr}</span>
        </div>
      </div>
      <div className="pmt-amt-mini">
        <div className="pmt-amt-a">{amount} USDC</div>
        <div className="pmt-amt-c">on {chain}</div>
      </div>
    </div>
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// Amount focal (used on locked + settled)
// ─────────────────────────────────────────────────────────────────────────────

function AmountFocal({ amount }: { amount: string }) {
  return (
    <div className="pmt-amount-focal">
      <span className="pmt-amount-fig">
        <span className="pmt-amount-cur">$</span>
        <span className="q-swipe pmt-amount-swipe">{amount}</span>
      </span>
      <div className="pmt-amount-cap">≈ {amount} USD &middot; locked at request time</div>
    </div>
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// No-session honest empty state (unbound: no ?state= param)
// ─────────────────────────────────────────────────────────────────────────────

function NoSessionPanel() {
  return (
    <div data-panel="pmt-no-session">
      <div className="pmt-shead">
        <div className="pmt-glyph pmt-glyph-navy" aria-hidden="true">
          <svg viewBox="0 0 24 24" fill="none" style={{ width: 32, height: 32 }}>
            <rect x="3" y="6" width="18" height="12" rx="2.5" stroke="currentColor" strokeWidth="2" />
            <path d="M3 9h18" stroke="currentColor" strokeWidth="2" />
            <path d="M7 14h4" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
          </svg>
        </div>
        <h2>No payment in progress</h2>
        <p>There is no active payment session linked to this URL. Payments are initiated by a payment link shared with you by a Q402-enabled service.</p>
      </div>
      <nav className="pmt-actions" aria-label="Navigation">
        <Link className="q-btn q-btn-primary q-btn-block q-btn-lg" href="/docs">
          Read the docs <ArrowIcon />
        </Link>
        <Link className="q-btn q-btn-secondary q-btn-block" href="/">
          Back to home
        </Link>
      </nav>
      <p className="pmt-footer-line" style={{ marginTop: 20 }}>
        Expected a payment link? Check that you opened the full URL provided to you.
      </p>
    </div>
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// State panels
// ─────────────────────────────────────────────────────────────────────────────

function LockedPanel({ amount }: { amount: string }) {
  return (
    <div data-panel="pmt-locked">
      <AmountFocal amount={amount} />
      <div className="pmt-dlist">
        <div className="pmt-drow">
          <span className="pmt-dk">Network fee (gas)</span>
          <span className="pmt-dv pmt-free" style={{ color: "var(--q-ok)", fontWeight: 700 }}>
            $0.00 &middot; covered by Q402
          </span>
        </div>
        <div className="pmt-drow">
          <span className="pmt-dk">You pay</span>
          <span className="pmt-dv">{amount} USDC</span>
        </div>
      </div>
      <div className="pmt-lockbar">
        <LockIcon />
        Connect a wallet to review and sign. Nothing is charged yet.
      </div>
      <div className="pmt-actions">
        <button className="q-btn q-btn-primary q-btn-block q-btn-lg">Connect wallet <ArrowIcon /></button>
        <button className="q-btn q-btn-secondary q-btn-block" disabled>Pay {amount} USDC</button>
      </div>
      <div className="pmt-secure-line">
        <ShieldIcon />
        Signed with EIP-712 &middot; non-custodial &middot; funds move directly to the recipient
      </div>
    </div>
  );
}

function ProcessingPanel() {
  return (
    <div data-panel="pmt-processing">
      <div className="pmt-shead">
        <div className="pmt-glyph pmt-glyph-navy" aria-hidden="true">
          <div className="pmt-spin" />
        </div>
        <h2>Submitting your payment</h2>
        <p>Keep this window open. This usually takes a few seconds. No funds move until the transaction confirms on-chain.</p>
      </div>
      <ul className="pmt-progress-list">
        <li className="pmt-item-ok">
          <span className="pmt-pi"><CheckIcon /></span>
          Wallet connected
        </li>
        <li className="pmt-item-ok">
          <span className="pmt-pi"><CheckIcon /></span>
          Signature approved (EIP-712)
        </li>
        <li className="pmt-item-now">
          <span className="pmt-pi"><span className="pmt-mini-spin" /></span>
          Broadcasting, Q402 sponsoring gas
        </li>
        <li className="pmt-item-wait">
          <span className="pmt-pi"><span className="pmt-dot-idle" /></span>
          Awaiting on-chain confirmation
        </li>
      </ul>
      <div className="pmt-actions">
        <button className="q-btn q-btn-primary q-btn-block q-btn-lg" disabled>Processing…</button>
      </div>
      <div className="pmt-secure-line">
        <ShieldIcon />
        Do not close or refresh while the transaction is in flight
      </div>
    </div>
  );
}

function SettledPanel({
  amount,
  chain,
  txid,
  receiptId,
}: {
  amount: string;
  chain: string;
  txid: string;
  receiptId: string;
}) {
  return (
    <div data-panel="pmt-settled">
      <div className="pmt-shead">
        <div className="pmt-glyph pmt-glyph-ok" aria-hidden="true">
          <svg viewBox="0 0 24 24" fill="none" style={{ width: 32, height: 32 }}>
            <path d="M20 6 9 17l-5-5" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
        </div>
        <h2>Payment settled</h2>
        <p>Your payment confirmed on-chain. A Trust Receipt has been generated.</p>
      </div>
      <div className="pmt-amount-focal">
        <span className="pmt-amount-fig">
          <span className="pmt-amount-cur">$</span>
          {amount}
        </span>
        <div className="pmt-amount-cap">{amount} USDC on {chain} &middot; settled UTC</div>
      </div>
      <div className="pmt-dlist">
        <div className="pmt-drow">
          <span className="pmt-dk">Network fee (gas)</span>
          <span className="pmt-dv pmt-free" style={{ color: "var(--q-ok)", fontWeight: 700 }}>
            $0.00 &middot; sponsored (EIP-7702)
          </span>
        </div>
        <div className="pmt-drow">
          <span className="pmt-dk">Transaction</span>
          <span className="pmt-dv" style={{ fontFamily: "var(--q-font-mono)" }}>{txid}</span>
        </div>
        <div className="pmt-drow">
          <span className="pmt-dk">Receipt ID</span>
          <span className="pmt-dv" style={{ fontFamily: "var(--q-font-mono)" }}>{receiptId}</span>
        </div>
      </div>
      <div className="pmt-actions">
        <Link className="q-btn q-btn-primary q-btn-block q-btn-lg" href={receiptId !== "—" ? `/receipt/${receiptId}` : "/receipt"}>
          View Trust Receipt <ArrowIcon />
        </Link>
        <button className="q-btn q-btn-secondary q-btn-block">Copy receipt link</button>
      </div>
    </div>
  );
}

function FailedPanel() {
  return (
    <div data-panel="pmt-failed">
      <div className="pmt-shead">
        <div className="pmt-glyph pmt-glyph-err" aria-hidden="true">
          <AlertIcon />
        </div>
        <h2>Payment failed</h2>
        <p>The transaction did not go through. No funds were moved and nothing was charged.</p>
      </div>
      <div className="pmt-reason">
        <InfoCircleIcon />
        <span>
          <strong>Signature rejected in wallet.</strong> The request was cancelled before it was signed. Your balance is unchanged.
        </span>
      </div>
      <div className="pmt-actions">
        <button className="q-btn q-btn-primary q-btn-block q-btn-lg">Try again <ArrowIcon /></button>
        <button className="q-btn q-btn-secondary q-btn-block">Connect a different wallet</button>
      </div>
      <div className="pmt-reassure">
        <ShieldIcon />
        Non-custodial: Q402 never holds your funds
      </div>
    </div>
  );
}

function RetryPanel({ amount }: { amount: string }) {
  return (
    <div data-panel="pmt-retry">
      <div className="pmt-shead">
        <div className="pmt-glyph pmt-glyph-warn" aria-hidden="true">
          <RetryIcon />
        </div>
        <h2>Retrying your payment</h2>
        <p>The last attempt could not be confirmed on-chain. You can safely try again. The amount and recipient are unchanged.</p>
      </div>
      <div className="pmt-reason pmt-reason-warn">
        <InfoCircleIcon />
        <span>
          <strong>Network timed out.</strong> The transaction was not broadcast. Retrying creates a fresh signature. No duplicate charge is possible.
        </span>
      </div>
      <div className="pmt-dlist">
        <div className="pmt-drow">
          <span className="pmt-dk">Amount</span>
          <span className="pmt-dv">{amount} USDC</span>
        </div>
        <div className="pmt-drow">
          <span className="pmt-dk">Network fee (gas)</span>
          <span className="pmt-dv pmt-free" style={{ color: "var(--q-ok)", fontWeight: 700 }}>
            $0.00 &middot; covered by Q402
          </span>
        </div>
      </div>
      <div className="pmt-actions">
        <button className="q-btn q-btn-primary q-btn-block q-btn-lg">Retry payment <ArrowIcon /></button>
        <button className="q-btn q-btn-secondary q-btn-block">Cancel</button>
      </div>
      <p className="pmt-attempt">Attempt 2 of 5 &middot; you will always sign each attempt yourself</p>
    </div>
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// Page CSS
// ─────────────────────────────────────────────────────────────────────────────

const PMT_CSS = `
  .pmt-shell { padding: 34px 0 20px; min-height: calc(100vh - 200px); }
  .pmt-wrap { max-width: 540px; margin: 0 auto; }

  /* Stepper */
  .pmt-stepper { display: flex; align-items: center; margin-bottom: 18px; }
  .pmt-step { display: flex; align-items: center; gap: 9px; flex: none; }
  .pmt-step-num {
    width: 26px; height: 26px; border-radius: 50%; display: grid; place-items: center;
    font-size: 12.5px; font-weight: 700; background: var(--q-surface);
    border: 1.5px solid var(--q-line); color: var(--q-ink-62); flex: none;
  }
  .pmt-step-nm { font-size: 12.5px; font-weight: 600; color: var(--q-ink-62); white-space: nowrap; }
  .pmt-step-nm-active { color: var(--q-ink); font-weight: 700; }
  .pmt-step-nm-err { color: var(--q-err); font-weight: 700; }
  .pmt-step-done   { background: var(--q-ok);   border-color: var(--q-ok);   color: #fff; }
  .pmt-step-active { background: var(--q-navy); border-color: var(--q-navy); color: #fff; }
  .pmt-step-err    { background: var(--q-err);  border-color: var(--q-err);  color: #fff; }
  .pmt-step-join { flex: 1 1 auto; height: 1.5px; background: var(--q-line); margin: 0 10px; min-width: 12px; }
  .pmt-step-join-done { background: var(--q-ok); }

  /* Card */
  .pmt-card {
    background: var(--q-surface); border: 1px solid var(--q-line);
    border-radius: var(--q-radius-lg); box-shadow: var(--q-shadow-md); overflow: hidden;
  }

  /* Summary header */
  .pmt-summary {
    display: flex; align-items: center; justify-content: space-between; gap: 12px;
    padding: 18px 24px; border-bottom: 1px solid var(--q-line-soft);
    background: var(--q-surface-alt);
  }
  .pmt-to { display: flex; align-items: center; gap: 11px; }
  .pmt-av {
    width: 36px; height: 36px; border-radius: 10px; background: var(--q-navy); color: #fff;
    display: grid; place-items: center; font-weight: 800; font-size: 15px; flex: none;
    font-family: var(--q-font-mono);
  }
  .pmt-who-n {
    font-weight: 700; font-size: 14px; display: inline-flex; align-items: center; gap: 6px; white-space: nowrap;
  }
  .pmt-who-s { font-size: 12px; color: var(--q-ink-62); display: block; }
  .pmt-amt-mini { text-align: right; }
  .pmt-amt-a { font-weight: 800; font-size: 17px; letter-spacing: -0.02em; }
  .pmt-amt-c { font-size: 11.5px; color: var(--q-ink-62); }
  .pmt-vbadge {
    display: inline-flex; align-items: center; gap: 4px;
    font-size: 10.5px; font-weight: 700; color: var(--q-ok); background: var(--q-ok-bg);
    padding: 2px 7px; border-radius: var(--q-radius-pill);
  }
  .pmt-vbadge svg { width: 10px; height: 10px; }

  /* Body */
  .pmt-card-body { padding: 26px 24px 24px; }

  /* Status head */
  .pmt-shead { display: flex; flex-direction: column; align-items: center; text-align: center; gap: 4px; }
  .pmt-shead h2 { font-size: 21px; letter-spacing: -0.02em; margin: 0; }
  .pmt-shead p { font-size: 14px; color: var(--q-ink-70); margin: 2px 0 0; max-width: 40ch; line-height: 1.5; }

  /* Glyphs */
  .pmt-glyph {
    width: 64px; height: 64px; border-radius: 18px; display: grid; place-items: center; margin-bottom: 8px;
  }
  .pmt-glyph-navy { background: var(--q-navy); color: #fff; }
  .pmt-glyph-ok   { background: var(--q-ok-bg); color: var(--q-ok); }
  .pmt-glyph-err  { background: var(--q-err-bg); color: var(--q-err); }
  .pmt-glyph-warn { background: var(--q-warn-bg); color: var(--q-warn); }

  /* Spinner */
  .pmt-spin {
    width: 32px; height: 32px; border-radius: 50%;
    border: 3px solid rgba(255,255,255,0.28); border-top-color: #fff;
    animation: pmt-sp 0.8s linear infinite;
  }
  @keyframes pmt-sp { to { transform: rotate(360deg); } }
  @media (prefers-reduced-motion: reduce) {
    .pmt-spin, .pmt-mini-spin { animation: none !important; }
  }

  /* Amount focal — yellow swipe is the single focal accent on locked/settled */
  .pmt-amount-focal { text-align: center; margin: 18px 0 6px; }
  .pmt-amount-fig {
    font-size: clamp(42px, 6vw, 54px); font-weight: 800; letter-spacing: -0.03em; line-height: 1;
    position: relative; display: inline-block;
  }
  .pmt-amount-swipe {
    background-image: linear-gradient(180deg, transparent 78%, var(--q-yellow) 78%, var(--q-yellow) 95%, transparent 95%);
    padding: 0 .04em; -webkit-box-decoration-break: clone; box-decoration-break: clone;
  }
  .pmt-amount-cur { font-size: 17px; font-weight: 700; color: var(--q-ink-70); vertical-align: baseline; }
  .pmt-amount-cap { font-size: 12.5px; color: var(--q-ink-62); margin-top: 8px; }

  /* Detail rows */
  .pmt-drow {
    display: flex; align-items: center; justify-content: space-between;
    padding: 11px 0; border-bottom: 1px solid var(--q-line-soft); font-size: 13.5px;
  }
  .pmt-drow:last-child { border-bottom: none; }
  .pmt-dk { color: var(--q-ink-70); }
  .pmt-dv { font-weight: 600; }
  .pmt-dlist { margin: 18px 0 0; }

  /* Progress list */
  .pmt-progress-list { list-style: none; padding: 0; margin: 20px 0 0; display: grid; gap: 0; }
  .pmt-progress-list li {
    display: flex; align-items: center; gap: 11px; font-size: 13.5px;
    color: var(--q-ink-70); padding: 9px 0; border-bottom: 1px solid var(--q-line-soft);
  }
  .pmt-progress-list li:last-child { border-bottom: none; }
  .pmt-pi { width: 20px; height: 20px; flex: none; display: grid; place-items: center; }
  .pmt-item-ok  { color: var(--q-ink); }
  .pmt-item-ok .pmt-pi { color: var(--q-ok); }
  .pmt-item-now { color: var(--q-ink); font-weight: 600; }
  .pmt-item-wait { color: var(--q-ink-62); }
  .pmt-mini-spin {
    width: 16px; height: 16px; border-radius: 50%;
    border: 2px solid var(--q-line); border-top-color: var(--q-navy);
    animation: pmt-sp 0.8s linear infinite; display: block;
  }
  .pmt-dot-idle { width: 8px; height: 8px; border-radius: 50%; background: var(--q-line-strong); display: block; }

  /* Lock bar */
  .pmt-lockbar {
    margin: 18px 0 0; display: flex; gap: 10px; align-items: center; font-size: 13px;
    color: var(--q-ink-70); background: var(--q-surface-alt);
    border: 1px solid var(--q-line-soft); border-radius: var(--q-radius-sm); padding: 11px 14px;
  }

  /* Reason band */
  .pmt-reason {
    margin: 18px 0 0; display: flex; gap: 10px; align-items: flex-start; font-size: 13px;
    color: var(--q-err); background: var(--q-err-bg);
    border-radius: var(--q-radius-sm); padding: 11px 14px; line-height: 1.45;
  }
  .pmt-reason-warn { color: var(--q-warn); background: var(--q-warn-bg); }
  .pmt-reason strong { font-weight: 700; }

  /* Reassure line */
  .pmt-reassure {
    margin: 16px 0 0; display: flex; gap: 9px; align-items: center; justify-content: center;
    font-size: 12.5px; color: var(--q-ink-62); text-align: center;
  }

  /* Secure / trust line */
  .pmt-secure-line {
    margin-top: 16px; display: flex; align-items: center; justify-content: center;
    gap: 8px; font-size: 12px; color: var(--q-ink-62); text-align: center;
  }

  /* Actions */
  .pmt-actions { display: grid; gap: 10px; margin-top: 22px; }
  .q-btn[disabled] { opacity: var(--q-disabled-opacity); pointer-events: none; }

  /* Misc */
  .pmt-attempt { text-align: center; font-size: 12px; color: var(--q-ink-62); margin-top: 12px; }
  .pmt-footer-line { text-align: center; font-size: 12px; color: var(--q-ink-62); margin-top: 18px; }

  @media (max-width: 560px) {
    .pmt-shell { padding: 20px 0 8px; }
    .pmt-summary, .pmt-card-body { padding-left: 18px; padding-right: 18px; }
    .pmt-step-nm { display: none; }
    .pmt-step-join { margin: 0 6px; }
    .pmt-stepper { justify-content: space-between; }
  }
`;

// ─────────────────────────────────────────────────────────────────────────────
// Inner component (reads searchParams client-side)
// ─────────────────────────────────────────────────────────────────────────────

function PaymentContent() {
  const params = useSearchParams();
  const rawState = params.get("state");

  // Unbound: no ?state= param → honest empty state, no stepper, no payment summary
  if (rawState === null) {
    return (
      <main className="q-wrap pmt-shell">
        <div className="pmt-wrap">
          <section className="pmt-card">
            <div className="pmt-card-body">
              <NoSessionPanel />
            </div>
          </section>
        </div>
      </main>
    );
  }

  const state: PmtState = VALID_PMT_STATES.has(rawState) ? (rawState as PmtState) : "locked";

  // Fixed example values only; never echo URL params (see PreviewBadge).
  const { recipient, addr, amount, chain, txid, receiptId } = PREVIEW_VALUES;

  return (
    <main className="q-wrap pmt-shell">
      <div className="pmt-wrap">
        <PmtStepper state={state} />
        <section className="pmt-card" aria-live="polite">
          <PaymentSummary recipient={recipient} addr={addr} amount={amount} chain={chain} />
          <div className="pmt-card-body">
            {state === "locked"     && <LockedPanel amount={amount} />}
            {state === "processing" && <ProcessingPanel />}
            {state === "settled"    && <SettledPanel amount={amount} chain={chain} txid={txid} receiptId={receiptId} />}
            {state === "failed"     && <FailedPanel />}
            {state === "retry"      && <RetryPanel amount={amount} />}
          </div>
        </section>
        <p className="pmt-footer-line">Design preview with example values. This is not a payment request.</p>
        <p className="pmt-footer-line">Powered by Q402 &middot; gasless stablecoin settlement</p>
      </div>
    </main>
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// Page
// ─────────────────────────────────────────────────────────────────────────────

export default function PaymentPage() {
  return (
    <>
      <style>{PMT_CSS}</style>
      <Navbar />
      <Suspense fallback={<div style={{ minHeight: "60vh" }} />}>
        <PaymentContent />
      </Suspense>
      <Footer />
    </>
  );
}
