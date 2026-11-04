"use client";

import { Suspense } from "react";
import { useSearchParams } from "next/navigation";
import Link from "next/link";
import Navbar from "@/app/components/Navbar";
import Footer from "@/app/components/Footer";

// ─────────────────────────────────────────────────────────────────────────────
// Types
// ─────────────────────────────────────────────────────────────────────────────

type OnbState = "locked" | "processing" | "success" | "error" | "retry" | "timeout";

const VALID_STATES = new Set<string>(["locked", "processing", "success", "error", "retry", "timeout"]);

// ─────────────────────────────────────────────────────────────────────────────
// Stepper config
// ─────────────────────────────────────────────────────────────────────────────

type StepState = "active" | "done" | "err" | "";

interface StepMap {
  signin: StepState;
  workspace: StepState;
  keys: StepState;
  live: StepState;
  joins: [boolean, boolean, boolean];
}

const STEPPER_MAP: Record<OnbState, StepMap> = {
  locked:     { signin: "active", workspace: "",      keys: "",     live: "",     joins: [false, false, false] },
  processing: { signin: "done",   workspace: "active", keys: "",    live: "",     joins: [true,  false, false] },
  success:    { signin: "done",   workspace: "done",  keys: "done", live: "done", joins: [true,  true,  true]  },
  error:      { signin: "done",   workspace: "err",   keys: "",     live: "",     joins: [true,  false, false] },
  retry:      { signin: "done",   workspace: "active", keys: "",    live: "",     joins: [true,  false, false] },
  timeout:    { signin: "done",   workspace: "err",   keys: "",     live: "",     joins: [true,  false, false] },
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

const InfoIcon = () => (
  <svg viewBox="0 0 24 24" fill="none" aria-hidden="true" style={{ width: 16, height: 16, flexShrink: 0, marginTop: 1 }}>
    <circle cx="12" cy="12" r="9" stroke="currentColor" strokeWidth="2" />
    <path d="M12 7.5v5" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
    <circle cx="12" cy="16" r="1.1" fill="currentColor" />
  </svg>
);

const GoogleIcon = () => (
  <svg viewBox="0 0 24 24" fill="none" aria-hidden="true" style={{ width: 18, height: 18, flexShrink: 0 }}>
    <path d="M21 12.2c0-.6 0-1.2-.2-1.8H12v3.5h5.1a4.4 4.4 0 0 1-1.9 2.9v2.4h3.1c1.8-1.7 2.7-4.1 2.7-7Z" fill="currentColor" />
    <path d="M12 21c2.4 0 4.5-.8 6-2.2l-3.1-2.4c-.8.6-1.9.9-2.9.9-2.3 0-4.2-1.5-4.9-3.6H3.9v2.5A9 9 0 0 0 12 21Z" fill="currentColor" opacity=".7" />
    <path d="M7.1 13.7a5.4 5.4 0 0 1 0-3.4V7.8H3.9a9 9 0 0 0 0 8.1l3.2-2.2Z" fill="currentColor" opacity=".5" />
    <path d="M12 6.6c1.3 0 2.5.5 3.4 1.3l2.6-2.6A9 9 0 0 0 3.9 7.8l3.2 2.5C7.8 8.1 9.7 6.6 12 6.6Z" fill="currentColor" opacity=".85" />
  </svg>
);

const EmailIcon = () => (
  <svg viewBox="0 0 24 24" fill="none" aria-hidden="true" style={{ width: 18, height: 18, flexShrink: 0 }}>
    <rect x="3" y="5" width="18" height="14" rx="2" stroke="currentColor" strokeWidth="2" />
    <path d="m4 7 8 6 8-6" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
  </svg>
);

const WalletIcon = () => (
  <svg viewBox="0 0 24 24" fill="none" aria-hidden="true" style={{ width: 18, height: 18, flexShrink: 0 }}>
    <rect x="3" y="6" width="18" height="12" rx="2.5" stroke="currentColor" strokeWidth="2" />
    <path d="M16 12h2" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
    <path d="M3 9h13" stroke="currentColor" strokeWidth="2" />
  </svg>
);

const CopyIcon = () => (
  <svg viewBox="0 0 24 24" fill="none" aria-hidden="true" style={{ width: 13, height: 13 }}>
    <rect x="9" y="9" width="11" height="11" rx="2" stroke="currentColor" strokeWidth="2" />
    <path d="M5 15V5a2 2 0 0 1 2-2h8" stroke="currentColor" strokeWidth="2" />
  </svg>
);

const ArrowIcon = () => (
  <span aria-hidden="true">&rarr;</span>
);

// ─────────────────────────────────────────────────────────────────────────────
// Stepper component
// ─────────────────────────────────────────────────────────────────────────────

function OnbStepper({ state }: { state: OnbState }) {
  const m = STEPPER_MAP[state];
  const steps = [
    { key: "signin" as const,    label: "Sign in" },
    { key: "workspace" as const, label: "Workspace" },
    { key: "keys" as const,      label: "API keys" },
    { key: "live" as const,      label: "Live" },
  ];

  function numClass(st: StepState) {
    if (st === "done") return "onb-step-num onb-step-done";
    if (st === "active") return "onb-step-num onb-step-active";
    if (st === "err") return "onb-step-num onb-step-err";
    return "onb-step-num";
  }

  return (
    <div className="onb-stepper" aria-hidden="true">
      {steps.map((s, i) => (
        <div key={s.key} style={{ display: "contents" }}>
          <div className="onb-step">
            <span className={numClass(m[s.key])}>
              {m[s.key] === "done" ? <CheckIcon /> : i + 1}
            </span>
            <span className={`onb-step-nm${m[s.key] === "active" ? " onb-step-nm-active" : m[s.key] === "err" ? " onb-step-nm-err" : ""}`}>
              {s.label}
            </span>
          </div>
          {i < 3 && (
            <div className={`onb-step-join${m.joins[i] ? " onb-step-join-done" : ""}`} />
          )}
        </div>
      ))}
    </div>
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// State panels
// ─────────────────────────────────────────────────────────────────────────────

function LockedPanel() {
  return (
    <div data-panel="onb-locked">
      <div className="onb-ohead">
        <span className="q-eyebrow"><span className="q-dot" />&thinsp;Get started</span>
        <h2 style={{ marginTop: 10 }}>Create your Q402 account</h2>
        <p>Sign in to spin up a workspace and get your sandbox and live API keys. Free to start. No card, no gas tank.</p>
      </div>
      <div className="onb-signin">
        <button className="onb-sso onb-sso-primary">
          <GoogleIcon />
          Continue with Google
        </button>
        <button className="onb-sso">
          <EmailIcon />
          Continue with email
        </button>
        <div className="onb-or">or</div>
        <button className="onb-sso">
          <WalletIcon />
          Connect a wallet
        </button>
      </div>
      <ul className="onb-perks">
        <li>
          <svg viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="M20 6 9 17l-5-5" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round" /></svg>
          Live in 30 seconds
        </li>
        <li>
          <svg viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="M20 6 9 17l-5-5" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round" /></svg>
          Sandbox + live keys
        </li>
        <li>
          <svg viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="M20 6 9 17l-5-5" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round" /></svg>
          Gas on us
        </li>
      </ul>
      <p className="onb-foot-hint">
        By continuing you agree to our <Link href="/terms">Terms</Link> and <Link href="/privacy">Privacy Policy</Link>.
      </p>
    </div>
  );
}

function ProcessingPanel() {
  return (
    <div data-panel="onb-processing">
      <div className="onb-shead">
        <div className="onb-glyph onb-glyph-navy" aria-hidden="true">
          <div className="onb-spin" />
        </div>
        <h2>Setting up your workspace</h2>
        <p>This takes a few seconds. We are provisioning your environment and minting your API keys.</p>
      </div>
      <ul className="onb-progress-list">
        <li className="onb-item-ok">
          <span className="onb-pi"><CheckIcon /></span>
          Account created
        </li>
        <li className="onb-item-now">
          <span className="onb-pi"><span className="onb-mini-spin" /></span>
          Provisioning your workspace
        </li>
        <li className="onb-item-wait">
          <span className="onb-pi"><span className="onb-dot-idle" /></span>
          Generating sandbox and live API keys
        </li>
        <li className="onb-item-wait">
          <span className="onb-pi"><span className="onb-dot-idle" /></span>
          Enabling gas sponsorship
        </li>
      </ul>
      <div className="onb-actions">
        <button className="q-btn q-btn-primary q-btn-block q-btn-lg" disabled>Setting up…</button>
      </div>
    </div>
  );
}

function SuccessPanel({ sandboxKey }: { sandboxKey: string }) {
  return (
    <div data-panel="onb-success">
      <div className="onb-shead">
        <div className="onb-glyph onb-glyph-ok" aria-hidden="true">
          <svg viewBox="0 0 24 24" fill="none" style={{ width: 32, height: 32 }}>
            <path d="M20 6 9 17l-5-5" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
        </div>
        <h2>You&apos;re <span className="q-swipe">live.</span></h2>
        <p>Your workspace is ready and gas sponsorship is on. Use the sandbox key to test, then switch to live.</p>
      </div>
      <div className="onb-keywrap">
        <div className="onb-keyrow">
          <div className="onb-kh">
            <span className="onb-kt">Sandbox key</span>
            <span className="q-spill ok"><span className="q-spill-d" /> Test mode</span>
          </div>
          <div className="onb-kval">
            <code className="onb-kcode">{sandboxKey}</code>
            <button className="onb-copybtn"><CopyIcon /> Copy</button>
          </div>
        </div>
        <div className="onb-keyrow">
          <div className="onb-kh">
            <span className="onb-kt">Live key</span>
            <span className="q-spill warn"><span className="q-spill-d" /> Handle with care</span>
          </div>
          <div className="onb-kval">
            <code className="onb-kcode">••••••••••••</code>
            <button className="onb-copybtn">
              <svg viewBox="0 0 24 24" fill="none" aria-hidden="true" style={{ width: 13, height: 13 }}>
                <path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12Z" stroke="currentColor" strokeWidth="2" />
                <circle cx="12" cy="12" r="3" stroke="currentColor" strokeWidth="2" />
              </svg>
              Reveal
            </button>
          </div>
        </div>
        <div className="onb-keynote">
          <svg viewBox="0 0 24 24" fill="none" aria-hidden="true" style={{ width: 15, height: 15, flexShrink: 0, marginTop: 1 }}>
            <path d="M12 8v5" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" />
            <circle cx="12" cy="16.5" r="1.2" fill="currentColor" />
            <path d="M10.3 3.9 2.7 17.4A2 2 0 0 0 4.4 20.4h15.2a2 2 0 0 0 1.7-3l-7.6-13.5a2 2 0 0 0-3.4 0Z" stroke="currentColor" strokeWidth="2" strokeLinejoin="round" />
          </svg>
          Your live key is shown once. Store it in a secret manager. You can rotate it anytime from the dashboard.
        </div>
      </div>
      <nav className="onb-nextsteps" aria-label="Next steps">
        <Link href="/docs">Read the quickstart <span className="onb-arw"><ArrowIcon /></span></Link>
        <Link href="/claude">Install the MCP server <span className="onb-arw"><ArrowIcon /></span></Link>
        <Link href="/payment">Make a test payment <span className="onb-arw"><ArrowIcon /></span></Link>
        <Link href="/dashboard">Open dashboard <span className="onb-arw"><ArrowIcon /></span></Link>
      </nav>
    </div>
  );
}

function ErrorPanel({ errorRef }: { errorRef: string }) {
  return (
    <div data-panel="onb-error">
      <div className="onb-shead">
        <div className="onb-glyph onb-glyph-err" aria-hidden="true">
          <AlertIcon />
        </div>
        <h2>We couldn&apos;t finish setup</h2>
        <p>Your account was created, but we could not provision the workspace. No keys were issued yet.</p>
      </div>
      <div className="onb-reason">
        <InfoIcon />
        <span>
          <strong>Provisioning error.</strong> A service on our side did not respond. This is not a problem with your account and you were not charged.
        </span>
      </div>
      <div className="onb-actions">
        <button className="q-btn q-btn-primary q-btn-block q-btn-lg">Try again <ArrowIcon /></button>
        <a className="q-btn q-btn-secondary q-btn-block" href="#">Contact support</a>
      </div>
      <p className="onb-foot-hint">Reference <span style={{ fontFamily: "var(--q-font-mono)", fontSize: 12 }}>{errorRef}</span></p>
    </div>
  );
}

function RetryPanel() {
  return (
    <div data-panel="onb-retry">
      <div className="onb-shead">
        <div className="onb-glyph onb-glyph-warn" aria-hidden="true">
          <RetryIcon />
        </div>
        <h2>Retrying setup</h2>
        <p>We are trying to provision your workspace again. Your account and progress are safe.</p>
      </div>
      <div className="onb-reason onb-reason-warn">
        <InfoIcon />
        <span>
          <strong>Previous attempt timed out.</strong> Retrying does not create a duplicate workspace. Your keys are issued only once, at the end.
        </span>
      </div>
      <ul className="onb-progress-list">
        <li className="onb-item-ok">
          <span className="onb-pi"><CheckIcon /></span>
          Account created
        </li>
        <li className="onb-item-now">
          <span className="onb-pi"><span className="onb-mini-spin" /></span>
          Provisioning your workspace (retrying)
        </li>
        <li className="onb-item-wait">
          <span className="onb-pi"><span className="onb-dot-idle" /></span>
          Generating sandbox and live API keys
        </li>
      </ul>
      <div className="onb-actions">
        <button className="q-btn q-btn-secondary q-btn-block">Cancel and start over</button>
      </div>
      <p className="onb-attempt">Attempt 2 of 5 &middot; we will keep you posted here</p>
    </div>
  );
}

function TimeoutPanel({ errorRef }: { errorRef: string }) {
  return (
    <div data-panel="onb-timeout">
      <div className="onb-shead">
        <div className="onb-glyph onb-glyph-warn" aria-hidden="true">
          <svg viewBox="0 0 24 24" fill="none" aria-hidden="true" style={{ width: 32, height: 32 }}>
            <circle cx="12" cy="12" r="9" stroke="currentColor" strokeWidth="2" />
            <path d="M12 7v5l3 3" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
        </div>
        <h2>Setup is taking longer than expected</h2>
        <p>Your account was created, but the provisioning step has not completed. Your progress is saved.</p>
      </div>
      <div className="onb-reason onb-reason-warn">
        <InfoIcon />
        <span>
          <strong>12-second timeout reached.</strong> The server did not respond in time. You can retry — this will not create a duplicate workspace or duplicate charges.
        </span>
      </div>
      <div className="onb-actions">
        <button className="q-btn q-btn-primary q-btn-block q-btn-lg">Retry <ArrowIcon /></button>
        <a className="q-btn q-btn-secondary q-btn-block" href="#">Contact support</a>
      </div>
      <p className="onb-foot-hint">Reference <span style={{ fontFamily: "var(--q-font-mono)", fontSize: 12 }}>{errorRef}</span></p>
    </div>
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// Page CSS
// ─────────────────────────────────────────────────────────────────────────────

const ONB_CSS = `
  .onb-shell { padding: 34px 0 20px; min-height: calc(100vh - 200px); }
  .onb-wrap { max-width: 560px; margin: 0 auto; }

  /* Stepper */
  .onb-stepper { display: flex; align-items: center; margin-bottom: 18px; }
  .onb-step { display: flex; align-items: center; gap: 9px; flex: none; }
  .onb-step-num {
    width: 26px; height: 26px; border-radius: 50%; display: grid; place-items: center;
    font-size: 12.5px; font-weight: 700; background: var(--q-surface);
    border: 1.5px solid var(--q-line); color: var(--q-ink-62); flex: none;
  }
  .onb-step-nm { font-size: 12.5px; font-weight: 600; color: var(--q-ink-62); white-space: nowrap; }
  .onb-step-nm-active { color: var(--q-ink); font-weight: 700; }
  .onb-step-nm-err { color: var(--q-err); font-weight: 700; }
  .onb-step-done { background: var(--q-ok); border-color: var(--q-ok); color: #fff; }
  .onb-step-active { background: var(--q-navy); border-color: var(--q-navy); color: #fff; }
  .onb-step-err { background: var(--q-err); border-color: var(--q-err); color: #fff; }
  .onb-step-join { flex: 1 1 auto; height: 1.5px; background: var(--q-line); margin: 0 10px; min-width: 10px; }
  .onb-step-join-done { background: var(--q-ok); }

  /* Card */
  .onb-card {
    background: var(--q-surface); border: 1px solid var(--q-line);
    border-radius: var(--q-radius-lg); box-shadow: var(--q-shadow-md);
  }
  .onb-card-body { padding: 30px 28px 28px; }

  /* Opening head (locked state) */
  .onb-ohead h2 { font-size: 23px; letter-spacing: -0.022em; margin: 0; }
  .onb-ohead p { font-size: 14.5px; color: var(--q-ink-70); margin: 8px 0 0; line-height: 1.55; max-width: 46ch; }

  /* Status head (center-aligned, used in processing/success/error/retry/timeout) */
  .onb-shead { display: flex; flex-direction: column; align-items: center; text-align: center; gap: 4px; }
  .onb-shead h2 { font-size: 22px; letter-spacing: -0.02em; margin: 0; }
  .onb-shead p { font-size: 14px; color: var(--q-ink-70); margin: 2px 0 0; max-width: 42ch; line-height: 1.5; }

  /* Glyph icon */
  .onb-glyph {
    width: 64px; height: 64px; border-radius: 18px; display: grid; place-items: center; margin-bottom: 8px;
  }
  .onb-glyph-navy { background: var(--q-navy); color: #fff; }
  .onb-glyph-ok   { background: var(--q-ok-bg); color: var(--q-ok); }
  .onb-glyph-err  { background: var(--q-err-bg); color: var(--q-err); }
  .onb-glyph-warn { background: var(--q-warn-bg); color: var(--q-warn); }

  /* Spinner */
  .onb-spin {
    width: 32px; height: 32px; border-radius: 50%;
    border: 3px solid rgba(255,255,255,0.28); border-top-color: #fff;
    animation: onb-sp 0.8s linear infinite;
  }
  @keyframes onb-sp { to { transform: rotate(360deg); } }
  @media (prefers-reduced-motion: reduce) {
    .onb-spin, .onb-mini-spin { animation: none !important; }
  }

  /* Sign-in options */
  .onb-signin { display: grid; gap: 10px; margin-top: 22px; }
  .onb-sso {
    display: flex; align-items: center; justify-content: center; gap: 10px;
    font-family: var(--q-font-sans); font-size: 15px; font-weight: 600; color: var(--q-ink);
    background: var(--q-surface); border: 1.5px solid var(--q-line); border-radius: var(--q-radius-pill);
    padding: 13px 20px; cursor: pointer; transition: border-color 0.15s ease, background 0.15s ease;
  }
  .onb-sso:hover { border-color: var(--q-line-strong); background: rgba(15,29,53,0.03); }
  .onb-sso-primary { background: var(--q-navy); color: #fff; border-color: var(--q-navy); }
  .onb-sso-primary:hover { background: #16294a; }
  .onb-or {
    display: flex; align-items: center; gap: 12px; color: var(--q-ink-62); font-size: 12px; margin: 4px 0;
  }
  .onb-or::before, .onb-or::after { content: ""; height: 1px; background: var(--q-line); flex: 1 1 auto; }

  /* Perks list */
  .onb-perks {
    list-style: none; padding: 0; margin: 20px 0 0;
    display: flex; flex-wrap: wrap; gap: 8px 18px; justify-content: center;
  }
  .onb-perks li {
    display: inline-flex; align-items: center; gap: 7px;
    font-size: 12.5px; color: var(--q-ink-70);
  }
  .onb-perks li svg { width: 14px; height: 14px; color: var(--q-ok); flex: none; }

  /* Progress list */
  .onb-progress-list { list-style: none; padding: 0; margin: 22px 0 0; display: grid; gap: 0; }
  .onb-progress-list li {
    display: flex; align-items: center; gap: 11px; font-size: 13.5px;
    color: var(--q-ink-70); padding: 10px 0; border-bottom: 1px solid var(--q-line-soft);
  }
  .onb-progress-list li:last-child { border-bottom: none; }
  .onb-pi { width: 20px; height: 20px; flex: none; display: grid; place-items: center; }
  .onb-item-ok  { color: var(--q-ink); }
  .onb-item-ok .onb-pi { color: var(--q-ok); }
  .onb-item-now { color: var(--q-ink); font-weight: 600; }
  .onb-item-wait { color: var(--q-ink-62); }
  .onb-mini-spin {
    width: 16px; height: 16px; border-radius: 50%;
    border: 2px solid var(--q-line); border-top-color: var(--q-navy);
    animation: onb-sp 0.8s linear infinite; display: block;
  }
  .onb-dot-idle { width: 8px; height: 8px; border-radius: 50%; background: var(--q-line-strong); display: block; }

  /* API key rows */
  .onb-keywrap { margin-top: 22px; display: grid; gap: 14px; }
  .onb-keyrow { border: 1px solid var(--q-line); border-radius: var(--q-radius-md); padding: 14px 16px; min-width: 0; }
  .onb-kh { display: flex; align-items: center; justify-content: space-between; gap: 10px; }
  .onb-kt { font-size: 12px; font-weight: 700; letter-spacing: 0.06em; text-transform: uppercase; color: var(--q-ink-62); }
  .onb-kval { margin-top: 8px; display: flex; align-items: center; gap: 10px; }
  .onb-kcode {
    flex: 1 1 auto; min-width: 0; font-family: var(--q-font-mono); font-size: 13px; color: var(--q-ink);
    background: var(--q-surface-alt); border: 1px solid var(--q-line-soft);
    border-radius: var(--q-radius-sm); padding: 9px 12px;
    overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
  }
  .onb-copybtn {
    flex: none; display: inline-flex; align-items: center; gap: 6px;
    font-family: var(--q-font-sans); font-size: 12.5px; font-weight: 600; color: var(--q-ink);
    background: var(--q-surface); border: 1.5px solid var(--q-line);
    border-radius: var(--q-radius-pill); padding: 8px 13px; cursor: pointer;
    transition: border-color 0.15s ease;
  }
  .onb-copybtn:hover { border-color: var(--q-line-strong); }
  .onb-keynote {
    margin-top: 14px; display: flex; gap: 9px; align-items: flex-start; font-size: 12.5px;
    color: var(--q-warn); background: var(--q-warn-bg);
    border-radius: var(--q-radius-sm); padding: 10px 13px; line-height: 1.45;
  }

  /* Next steps */
  .onb-nextsteps { margin-top: 20px; display: grid; grid-template-columns: 1fr 1fr; gap: 10px; }
  .onb-nextsteps a {
    display: flex; align-items: center; gap: 10px; border: 1px solid var(--q-line);
    border-radius: var(--q-radius-md); padding: 12px 14px; font-size: 13.5px; font-weight: 600;
    color: var(--q-ink); transition: border-color 0.15s ease;
  }
  .onb-nextsteps a:hover { border-color: var(--q-line-strong); }
  .onb-arw { margin-left: auto; color: var(--q-ink-62); transition: transform 0.15s ease; }
  .onb-nextsteps a:hover .onb-arw { transform: translateX(2px); }

  /* Error/warn reason band */
  .onb-reason {
    margin: 18px 0 0; display: flex; gap: 10px; align-items: flex-start; font-size: 13px;
    color: var(--q-err); background: var(--q-err-bg);
    border-radius: var(--q-radius-sm); padding: 11px 14px; line-height: 1.45;
  }
  .onb-reason-warn { color: var(--q-warn); background: var(--q-warn-bg); }
  .onb-reason strong { font-weight: 700; }

  /* Actions */
  .onb-actions { display: grid; gap: 10px; margin-top: 22px; }
  .q-btn[disabled] { opacity: var(--q-disabled-opacity); pointer-events: none; }

  /* Misc */
  .onb-foot-hint { text-align: center; font-size: 12px; color: var(--q-ink-62); margin-top: 16px; }
  .onb-foot-hint a { color: var(--q-ink); font-weight: 600; }
  .onb-attempt { text-align: center; font-size: 12px; color: var(--q-ink-62); margin-top: 12px; }

  @media (max-width: 560px) {
    .onb-shell { padding: 20px 0 8px; }
    .onb-card-body { padding: 24px 18px 22px; }
    .onb-step-nm { display: none; }
    .onb-step-join { margin: 0 6px; }
    .onb-stepper { justify-content: space-between; }
    .onb-nextsteps { grid-template-columns: 1fr; }
  }
`;

// ─────────────────────────────────────────────────────────────────────────────
// Inner component (reads searchParams client-side)
// ─────────────────────────────────────────────────────────────────────────────

function OnboardingContent() {
  const params = useSearchParams();
  const raw = params.get("state");
  const state: OnbState = VALID_STATES.has(raw ?? "") ? (raw as OnbState) : "locked";

  // Design preview: never echo URL params into the key box or error text,
  // or a link could show "your key" / instructions of someone's choosing.
  const sandboxKey = "q402_test_•••••••••••••••";
  const errorRef   = "N/A";

  return (
    <main className="q-wrap onb-shell">
      <div className="onb-wrap">
        <OnbStepper state={state} />
        <section className="onb-card" aria-live="polite">
          <div className="onb-card-body">
            {state === "locked"     && <LockedPanel />}
            {state === "processing" && <ProcessingPanel />}
            {state === "success"    && <SuccessPanel sandboxKey={sandboxKey} />}
            {state === "error"      && <ErrorPanel errorRef={errorRef} />}
            {state === "retry"      && <RetryPanel />}
            {state === "timeout"    && <TimeoutPanel errorRef={errorRef} />}
          </div>
        </section>
        <p className="onb-foot-hint" style={{ marginTop: 22 }}>
          Powered by Q402 &middot; gasless stablecoin settlement
        </p>
      </div>
    </main>
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// Page
// ─────────────────────────────────────────────────────────────────────────────

export default function OnboardingPage() {
  return (
    <>
      <style>{ONB_CSS}</style>
      <Navbar />
      <Suspense fallback={<div style={{ minHeight: "60vh" }} />}>
        <OnboardingContent />
      </Suspense>
      <Footer />
    </>
  );
}
