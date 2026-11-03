"use client";

/**
 * /agents — Q402 Agent Wallet product page.
 *
 * Direction A "Ledger" redesign: white base, navy ink, yellow (#FFDA00)
 * as ONE scarce focal per screen (the .q-swipe headline underline).
 * Zero cyan, zero old yellow, zero purple/violet.
 *
 * Color system:
 *   Background: var(--q-white) / #FFFFFF
 *   Text:       var(--q-ink) / #0F1D35 and opacity variants
 *   Accent:     var(--q-yellow) / #FFDA00 — ONLY the .q-swipe underline
 */

import { useEffect, useState } from "react";
import Link from "next/link";
import Navbar from "@/app/components/Navbar";
import Footer from "@/app/components/Footer";
import { MCP_CLIENTS as CLIENTS } from "@/app/lib/mcp-clients";

const INSTALL_CMD = "npx -y @quackai/q402-mcp";

// Hero key facts
const HERO_FACTS = [
  { v: "12",  label: "EVM chains" },
  { v: "$0",  label: "gas per send" },
  { v: "10",  label: "wallets / owner" },
] as const;

// Section 01 — Control
const SAFETY = [
  {
    idx: "01",
    term: "Intent-bound signatures",
    body: "Every spend carries a fresh owner signature over the exact chain, token, recipient and amount. A signature for one action can not be replayed as another, or against another wallet.",
  },
  {
    idx: "02",
    term: "Per-transaction and daily caps",
    body: "Defaults of $200 per transaction and $500 per day, set per wallet, enforced server-side on every send and on every row of a batch. A runaway agent stays bounded.",
  },
  {
    idx: "03",
    term: "Keys you actually hold",
    body: "Wallet keys are AES-GCM encrypted and bound to your account, exportable anytime with an audit log. Delete a wallet and it stays recoverable for 7 days.",
  },
  {
    idx: "04",
    term: "Funds the server can not touch",
    body: "Gas deposits, revenue and the relayer hot wallet are three separate addresses. A server compromise can drain the operational gas float, never your deposits.",
  },
  {
    idx: "05",
    term: "Idempotent settlement",
    body: "Single sends and batch payouts settle behind a per-wallet, per-chain lock against a one-time challenge, so a retried or duplicated call never moves funds twice.",
  },
  {
    idx: "06",
    term: "Receipts you verify offline",
    body: "Every transfer returns a Trust Receipt. Recover the relayer signature from on-chain state to verify it yourself, with no Q402 API call in the loop.",
  },
];

// Section 02 — Proof
const RUN_LOG: { text: string; kind?: "cmd" | "ok" | "out" }[] = [
  { text: 'agent: pay data provider 3.24 USDC', kind: "out" },
  { text: 'q402_pay(chain:"bnb", token:"USDC",', kind: "cmd" },
  { text: '         to:"0x9c..2f4a", amount:"3.24")', kind: "cmd" },
  { text: "signing intent ......... ok", kind: "ok" },
  { text: "relayer sponsors gas ... ok", kind: "ok" },
  { text: "settled in one transaction", kind: "ok" },
  { text: "receipt rct_aB12cd34", kind: "ok" },
];

const RECEIPT_FIELDS = [
  { k: "chain",     v: "bnb" },
  { k: "token",     v: "USDC" },
  { k: "amount",    v: "3.24" },
  { k: "method",    v: "eip7702" },
  { k: "recipient", v: "0x9c..2f4a" },
];

// Section 03 — Capabilities
const CAPS = [
  {
    title: "Single and batch pay",
    body: "One recipient, or up to 20 in a single signed call (5 on the free trial). Same chain and token across the batch, with per-row results returned.",
    tools: ["q402_pay", "q402_batch_pay"],
  },
  {
    title: "Recurring spend",
    body: "Hourly, daily, weekly or monthly rules with a cancel window of up to 14 days. Pause, resume, skip one fire, or cancel. Each rule tracks its own running total.",
    tools: ["q402_recurring_*"],
  },
  {
    title: "Stablecoin yield",
    body: "Park idle USDC or USDT into curated lending vaults straight from a prompt, then withdraw on demand. Live on BNB Chain and Base.",
    tools: ["q402_yield_*"],
  },
  {
    title: "CCIP cross-chain bridge",
    body: "Move USDC across the Ethereum, Avalanche and Arbitrum triangle at Chainlink's price, with zero Q402 markup. Fee in LINK or native.",
    tools: ["q402_bridge_*"],
  },
  {
    title: "Gas Tank",
    body: "Fund gas once. Q402 sponsors settlement across all 12 chains and auto-funds bridge fees per chain. The server never receives your deposit.",
    tools: ["q402_bridge_gas_tank"],
  },
  {
    title: "ERC-8004 graduation",
    body: "Register an Agent Wallet on-chain as an ERC-8004 agent and earn a weekly reputation write that summarizes its settlement activity. On BNB Chain today.",
    tools: ["q402_agentic_info"],
  },
];

// Section 04 — Tools  (5+3+2+1+7+5+3+3+4+1+3+6+4 = total)
const TOOL_GROUPS = [
  { label: "Setup & read",     count: 5,  tools: ["q402_doctor", "q402_quote", "q402_balance", "q402_agentic_info", "q402_wallet_status"] },
  { label: "Memory",           count: 3,  tools: ["q402_memory_summary", "q402_vendor_history", "q402_agent_spend_report"] },
  { label: "Pay",              count: 2,  tools: ["q402_pay", "q402_batch_pay"] },
  { label: "Receipts",         count: 1,  tools: ["q402_receipt"] },
  { label: "Recurring",        count: 7,  tools: ["q402_recurring_list", "q402_recurring_create", "q402_recurring_fires", "q402_recurring_pause", "q402_recurring_resume", "q402_recurring_skip_next", "q402_recurring_cancel"] },
  { label: "Yield",            count: 5,  tools: ["q402_yield_reserves", "q402_yield_positions", "q402_yield_deposit", "q402_yield_withdraw", "q402_yield_cancel"] },
  { label: "Token launches",   count: 3,  tools: ["q402_token_launch", "q402_token_quote", "q402_token_trade"] },
  { label: "Staking",          count: 3,  tools: ["q402_stake", "q402_unstake", "q402_stake_positions"] },
  { label: "Bridge",           count: 4,  tools: ["q402_bridge_quote", "q402_bridge_send", "q402_bridge_history", "q402_bridge_gas_tank"] },
  { label: "Delegation",       count: 1,  tools: ["q402_clear_delegation"] },
  { label: "Requests",         count: 3,  tools: ["q402_request_create", "q402_request_status", "q402_request_pay"] },
  { label: "Escrow",           count: 6,  tools: ["q402_escrow_create", "q402_escrow_status", "q402_escrow_lock", "q402_escrow_release", "q402_escrow_refund", "q402_escrow_dispute"] },
  { label: "RedStone triggers", count: 4, tools: ["q402_redstone_feeds", "q402_redstone_trigger_create", "q402_redstone_trigger_list", "q402_redstone_trigger_cancel"] },
];

const CHAINS = ["BNB", "Ethereum", "Arbitrum", "Avalanche", "Mantle", "X Layer", "Monad", "Scroll", "Injective", "Stable", "Base", "Robinhood"];

// ── page ────────────────────────────────────────────────────────────────────

export default function AgentsPage() {
  return (
    <>
      <Navbar />
      <main style={{ background: "var(--q-white)", color: "var(--q-ink)" }}>
        <Hero />
        <SectionControl />
        <SectionProof />
        <SectionCapabilities />
        <SectionTools />
        <CtaBand />
      </main>
      <Footer />
    </>
  );
}

// ── Hero ────────────────────────────────────────────────────────────────────

function Hero() {
  return (
    <section className="q-page-hero hero-rise" style={{ paddingTop: 96, paddingBottom: 0 }}>
      <div className="q-wrap">
        {/* Eyebrow bracket label */}
        <span
          className="font-mono"
          style={{
            display: "block",
            marginBottom: 20,
            fontSize: 12,
            fontWeight: 600,
            letterSpacing: "0.06em",
            color: "var(--q-ink-55)",
          }}
        >
          [ Q402 / <b style={{ color: "var(--q-ink)", fontWeight: 700 }}>Agent Wallet</b> ]
        </span>

        {/* H1 — ONE q-swipe focal */}
        <h1
          style={{
            fontSize: "clamp(34px, 4.8vw, 62px)",
            lineHeight: 1.05,
            letterSpacing: "-0.032em",
            fontWeight: 800,
            margin: 0,
            maxWidth: "15ch",
            color: "var(--q-ink)",
          }}
        >
          Let your agent hold a wallet,{" "}
          <span className="q-swipe">not&nbsp;your&nbsp;keys.</span>
        </h1>

        {/* Sub paragraph */}
        <p
          style={{
            marginTop: 22,
            fontSize: 18.5,
            color: "var(--q-ink-70)",
            lineHeight: 1.6,
            maxWidth: "40em",
          }}
        >
          Q402 Agent Wallets sign and settle on their own across 12 EVM chains, gasless, inside the
          per-transaction and daily caps you set. Export the keys or delete the wallet anytime.
        </p>

        {/* CTAs */}
        <div style={{ display: "flex", gap: 12, marginTop: 30, flexWrap: "wrap" }}>
          <Link
            href="/dashboard"
            style={{
              display: "inline-flex",
              alignItems: "center",
              gap: 8,
              fontSize: 15,
              fontWeight: 600,
              padding: "13px 22px",
              borderRadius: "var(--q-radius-pill)",
              background: "var(--q-navy)",
              color: "#fff",
              border: "1.5px solid transparent",
              cursor: "pointer",
              whiteSpace: "nowrap",
              textDecoration: "none",
            }}
          >
            Open dashboard <span aria-hidden>&rarr;</span>
          </Link>
          <Link
            href="/claude"
            style={{
              display: "inline-flex",
              alignItems: "center",
              gap: 8,
              fontSize: 15,
              fontWeight: 600,
              padding: "13px 22px",
              borderRadius: "var(--q-radius-pill)",
              background: "transparent",
              color: "var(--q-ink)",
              border: "1.5px solid var(--q-line)",
              cursor: "pointer",
              whiteSpace: "nowrap",
              textDecoration: "none",
            }}
          >
            Install the MCP
          </Link>
        </div>

        {/* Facts grid */}
        <div
          style={{
            display: "grid",
            gridTemplateColumns: "repeat(4, minmax(0, 1fr))",
            gap: 0,
            marginTop: 46,
            border: "1px solid var(--q-line)",
            borderRadius: "var(--q-radius-md)",
            overflow: "hidden",
            boxShadow: "var(--q-shadow-sm)",
            background: "var(--q-white)",
          }}
        >
          {HERO_FACTS.map((f, i) => (
            <div
              key={f.label}
              style={{
                padding: "22px 24px",
                borderRight: i < HERO_FACTS.length - 1 ? "1px solid var(--q-line-soft)" : "none",
              }}
            >
              <div
                style={{
                  fontSize: 26,
                  fontWeight: 800,
                  letterSpacing: "-0.03em",
                  color: "var(--q-ink)",
                  fontVariantNumeric: "tabular-nums",
                }}
              >
                {f.v}
              </div>
              <div style={{ fontSize: 13, color: "var(--q-ink-55)", marginTop: 3 }}>
                {f.label}
              </div>
            </div>
          ))}
        </div>

        {/* Works-with strip */}
        <div
          style={{
            marginTop: 28,
            paddingBottom: 40,
            display: "flex",
            alignItems: "center",
            gap: 14,
            flexWrap: "wrap",
          }}
        >
          <span
            className="font-mono"
            style={{ fontSize: 11, textTransform: "uppercase", letterSpacing: "0.22em", color: "var(--q-ink-40)" }}
          >
            Works with
          </span>
          <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
            {CLIENTS.map((c) => (
              <span
                key={c.name}
                style={{
                  width: 30,
                  height: 30,
                  borderRadius: 7,
                  border: "1px solid var(--q-line-soft)",
                  background: "var(--q-white)",
                  padding: 4,
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "center",
                }}
                title={c.name}
              >
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img
                  src={c.src}
                  alt={c.name}
                  style={{
                    width: "100%",
                    height: "100%",
                    objectFit: "contain",
                    filter: c.invert ? "invert(1)" : undefined,
                  }}
                />
              </span>
            ))}
          </div>
        </div>
      </div>
    </section>
  );
}

// ── Section frame ────────────────────────────────────────────────────────────

function SectionFrame({
  index,
  label,
  title,
  sub,
  alt,
  children,
}: {
  index: string;
  label: string;
  title: React.ReactNode;
  sub?: string;
  alt?: boolean;
  children: React.ReactNode;
}) {
  return (
    <section
      style={{
        padding: "var(--q-space-9) 0",
        background: alt ? "var(--q-surface-alt)" : "var(--q-white)",
      }}
    >
      <div className="q-wrap">
        <div style={{ maxWidth: 760, marginBottom: 44 }}>
          <span
            className="font-mono"
            style={{
              display: "block",
              marginBottom: 14,
              fontSize: 12,
              fontWeight: 600,
              letterSpacing: "0.06em",
              color: "var(--q-ink-55)",
            }}
          >
            [ {index} &middot; <b style={{ color: "var(--q-ink)", fontWeight: 700 }}>{label}</b> ]
          </span>
          <h2
            style={{
              fontSize: "clamp(30px, 3.4vw, 44px)",
              lineHeight: 1.06,
              letterSpacing: "-0.028em",
              fontWeight: 700,
              marginBottom: sub ? 14 : 0,
              color: "var(--q-ink)",
            }}
          >
            {title}
          </h2>
          {sub && (
            <p style={{ fontSize: 18, color: "var(--q-ink-70)", margin: 0, lineHeight: 1.6 }}>
              {sub}
            </p>
          )}
        </div>
        {children}
      </div>
    </section>
  );
}

// ── 01 Control ───────────────────────────────────────────────────────────────

function SectionControl() {
  return (
    <SectionFrame
      index="01"
      label="Control"
      title="Autonomy with a leash you hold."
      sub="An Agent Wallet your AI signs through, not your MetaMask. Six guarantees keep a self-driving agent bounded."
    >
      <style>{`
        .q-control-grid { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 18px; }
        @media (max-width: 480px) { .q-control-grid { grid-template-columns: repeat(2, minmax(0, 1fr)); } }
      `}</style>
      <div className="q-control-grid">
        {SAFETY.map((s) => (
          <div
            key={s.idx}
            className="q-card"
          >
            <div
              className="font-mono"
              style={{ fontSize: 12, fontWeight: 700, color: "var(--q-ink-40)" }}
            >
              {s.idx}
            </div>
            <h3
              style={{
                margin: "12px 0 8px",
                fontSize: 16.5,
                letterSpacing: "-0.02em",
                lineHeight: 1.3,
                color: "var(--q-ink)",
                overflowWrap: "break-word",
              }}
            >
              {s.term}
            </h3>
            <p style={{ margin: 0, fontSize: 13.5, color: "var(--q-ink-70)", lineHeight: 1.55 }}>
              {s.body}
            </p>
          </div>
        ))}
      </div>
    </SectionFrame>
  );
}

// ── 02 Proof ─────────────────────────────────────────────────────────────────

function SectionProof() {
  const [visible, setVisible] = useState(0);

  useEffect(() => {
    if (visible >= RUN_LOG.length) {
      const hold = setTimeout(() => setVisible(0), 2800);
      return () => clearTimeout(hold);
    }
    const t = setTimeout(() => setVisible((v) => v + 1), 560);
    return () => clearTimeout(t);
  }, [visible]);

  const lineColor = (kind?: "cmd" | "ok" | "out") => {
    if (kind === "cmd") return "var(--q-ink)";
    if (kind === "ok")  return "var(--q-ok)";
    return "var(--q-ink-62)";
  };

  return (
    <SectionFrame
      index="02"
      label="Proof"
      title="One tool call. Settled, gas sponsored."
      sub="A real pay flow and the Trust Receipt it returns. The receipt verifies offline against on-chain state."
      alt
    >
      <style>{`
        .q-proof-grid { display: grid; grid-template-columns: minmax(0, 1.15fr) minmax(0, 0.85fr); gap: 28px; align-items: stretch; }
        @media (max-width: 500px) { .q-proof-grid { grid-template-columns: minmax(0, 1fr); } }
      `}</style>
      <div className="q-proof-grid">
        {/* Run log — navy panel */}
        <div
          style={{
            background: "var(--q-navy)",
            borderRadius: "var(--q-radius-md)",
            boxShadow: "var(--q-shadow-md)",
            overflow: "hidden",
            border: "1px solid rgba(15,29,53,0.6)",
          }}
        >
          <div
            style={{
              display: "flex",
              alignItems: "center",
              gap: 8,
              padding: "11px 15px",
              borderBottom: "1px solid var(--q-on-navy-line)",
            }}
          >
            <span style={{ width: 10, height: 10, borderRadius: "50%", background: "rgba(255,255,255,0.16)", display: "inline-block" }} />
            <span style={{ width: 10, height: 10, borderRadius: "50%", background: "rgba(255,255,255,0.16)", display: "inline-block" }} />
            <span style={{ width: 10, height: 10, borderRadius: "50%", background: "rgba(255,255,255,0.16)", display: "inline-block" }} />
            <span
              className="font-mono"
              style={{ marginLeft: 6, fontSize: 12, color: "var(--q-on-navy-55)" }}
            >
              agent run log
            </span>
          </div>
          <div
            className="font-mono"
            style={{
              padding: "18px 20px",
              fontSize: 13,
              lineHeight: 1.8,
              color: "var(--q-on-navy-70)",
              minHeight: 180,
            }}
          >
            {RUN_LOG.slice(0, visible).map((l, i) => (
              <div key={i} style={{ color: lineColor(l.kind) }}>
                {l.kind === "cmd" && (
                  <span style={{ color: "rgba(255,255,255,0.35)" }}>&gt; </span>
                )}
                {l.text}
              </div>
            ))}
            {visible < RUN_LOG.length && (
              <span
                style={{
                  display: "inline-block",
                  width: 8,
                  height: 16,
                  background: "var(--q-on-navy-55)",
                  verticalAlign: "middle",
                }}
              />
            )}
          </div>
        </div>

        {/* Trust Receipt — navy panel */}
        <div
          style={{
            background: "var(--q-navy)",
            borderRadius: "var(--q-radius-lg)",
            boxShadow: "var(--q-shadow-lg)",
            color: "var(--q-on-navy)",
            padding: "24px 24px 22px",
          }}
          className="font-mono"
        >
          <div
            style={{
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              paddingBottom: 14,
              borderBottom: "1px dashed var(--q-on-navy-line)",
            }}
          >
            <span style={{ fontFamily: "var(--q-font-sans)", fontSize: 13, fontWeight: 700, color: "#fff" }}>
              Trust Receipt
            </span>
            <span style={{ fontSize: 12, color: "var(--q-on-navy-55)" }}>rct_aB12cd34</span>
          </div>
          <div style={{ padding: "14px 0", display: "grid", gap: 10 }}>
            {RECEIPT_FIELDS.map((f) => (
              <div
                key={f.k}
                style={{ display: "flex", justifyContent: "space-between", fontSize: 12.5 }}
              >
                <span style={{ color: "var(--q-on-navy-55)" }}>{f.k}</span>
                <span style={{ color: "#fff" }}>{f.v}</span>
              </div>
            ))}
          </div>
          <div
            style={{
              borderTop: "1px dashed var(--q-on-navy-line)",
              paddingTop: 14,
              display: "flex",
              gap: 11,
              alignItems: "center",
            }}
          >
            <span
              style={{
                width: 30,
                height: 30,
                borderRadius: 8,
                background: "rgba(255,218,0,0.16)",
                color: "var(--q-yellow)",
                display: "grid",
                placeItems: "center",
                fontWeight: 800,
                flexShrink: 0,
                fontFamily: "var(--q-font-sans)",
              }}
            >
              ✓
            </span>
            <span style={{ fontSize: 12.5, color: "var(--q-on-navy-55)" }}>
              <b style={{ color: "#fff", display: "block", fontSize: 13 }}>Signature verified offline</b>
              Recovered from on-chain state
            </span>
          </div>
        </div>
      </div>
    </SectionFrame>
  );
}

// ── 03 Capabilities ──────────────────────────────────────────────────────────

function SectionCapabilities() {
  return (
    <SectionFrame
      index="03"
      label="Capabilities"
      title="Well past a single payment."
    >
      <div
        style={{
          display: "grid",
          gridTemplateColumns: "minmax(0, 1fr) minmax(0, 1fr)",
          gap: 16,
        }}
      >
        {CAPS.map((c) => (
          <div key={c.title} className="q-card">
            <h3 style={{ margin: "0 0 8px", fontSize: 17, letterSpacing: "-0.02em", color: "var(--q-ink)" }}>
              {c.title}
            </h3>
            <p style={{ margin: "0 0 14px", fontSize: 14, color: "var(--q-ink-70)", lineHeight: 1.55 }}>
              {c.body}
            </p>
            <div style={{ display: "flex", gap: 7, flexWrap: "wrap" }}>
              {c.tools.map((t) => (
                <span
                  key={t}
                  className="font-mono"
                  style={{
                    fontSize: 11.5,
                    color: "var(--q-ink-62)",
                    background: "var(--q-surface-alt)",
                    border: "1px solid var(--q-line-soft)",
                    borderRadius: 6,
                    padding: "2px 8px",
                    wordBreak: "break-all",
                  }}
                >
                  {t}
                </span>
              ))}
            </div>
          </div>
        ))}
      </div>
    </SectionFrame>
  );
}

// ── 04 Tools ─────────────────────────────────────────────────────────────────

function SectionTools() {
  const [copied, setCopied] = useState(false);

  const copy = () => {
    if (typeof navigator === "undefined" || !navigator.clipboard) return;
    navigator.clipboard.writeText(INSTALL_CMD).then(() => setCopied(true)).catch(() => {});
  };

  useEffect(() => {
    if (!copied) return;
    const t = setTimeout(() => setCopied(false), 1600);
    return () => clearTimeout(t);
  }, [copied]);

  return (
    <SectionFrame
      index="04"
      label="MCP toolkit"
      title="The whole surface, one package."
      alt
    >
      <style>{`
        .q-tools-grid { display: grid; grid-template-columns: minmax(0, 0.9fr) minmax(0, 1.1fr); gap: 40px; align-items: start; }
        @media (max-width: 540px) { .q-tools-grid { grid-template-columns: minmax(0, 1fr); } }
      `}</style>
      <div className="q-tools-grid">
        {/* Left: install command + chain strip */}
        <div>
          {/* Code block */}
          <div
            style={{
              background: "var(--q-navy)",
              borderRadius: "var(--q-radius-md)",
              boxShadow: "var(--q-shadow-md)",
              overflow: "hidden",
              border: "1px solid rgba(15,29,53,0.6)",
            }}
          >
            <div
              style={{
                display: "flex",
                alignItems: "center",
                gap: 8,
                padding: "11px 15px",
                borderBottom: "1px solid var(--q-on-navy-line)",
              }}
            >
              <span
                className="font-mono"
                style={{ fontSize: 12, color: "var(--q-on-navy-55)", flex: 1 }}
              >
                install
              </span>
              <button
                type="button"
                onClick={copy}
                style={{
                  fontSize: 11.5,
                  fontWeight: 600,
                  color: copied ? "var(--q-yellow)" : "var(--q-on-navy-70)",
                  border: "1px solid var(--q-on-navy-line)",
                  borderRadius: 7,
                  padding: "4px 10px",
                  background: "transparent",
                  cursor: "pointer",
                  fontFamily: "var(--q-font-sans)",
                }}
                aria-label="Copy install command"
              >
                {copied ? "Copied!" : "Copy"}
              </button>
            </div>
            <div
              className="font-mono"
              style={{ padding: "18px 20px", fontSize: 13, lineHeight: 1.8, color: "var(--q-on-navy-70)" }}
            >
              <span style={{ color: "#fff", fontWeight: 700 }}>npx -y @quackai/q402-mcp</span>
            </div>
          </div>

          {/* Chain strip */}
          <div
            style={{
              marginTop: 26,
              borderTop: "1px solid var(--q-line-soft)",
              borderBottom: "1px solid var(--q-line-soft)",
              padding: "22px 0",
            }}
          >
            <div
              style={{
                fontSize: 12,
                fontWeight: 700,
                letterSpacing: "0.14em",
                textTransform: "uppercase",
                color: "var(--q-ink-62)",
                marginBottom: 14,
              }}
            >
              12 chains &middot; settled in stablecoins
            </div>
            <div style={{ display: "flex", flexWrap: "wrap", gap: 10 }}>
              {CHAINS.map((c) => (
                <span
                  key={c}
                  className="font-mono"
                  style={{
                    fontSize: 13,
                    fontWeight: 600,
                    color: "var(--q-ink-70)",
                    padding: "6px 13px",
                    border: "1px solid var(--q-line)",
                    borderRadius: "var(--q-radius-pill)",
                    background: "var(--q-white)",
                  }}
                >
                  {c}
                </span>
              ))}
            </div>
          </div>
          <p
            style={{
              fontSize: 13,
              marginTop: 16,
              color: "var(--q-ink-55)",
              lineHeight: 1.6,
            }}
          >
            12 chains &middot; USDC / USDT &middot; USDG on Robinhood &middot; RLUSD on Ethereum
          </p>
        </div>

        {/* Right: tool groups */}
        <div style={{ columns: 2, columnGap: 34 }}>
          {TOOL_GROUPS.map((g) => (
            <div key={g.label} style={{ breakInside: "avoid", marginBottom: 20 }}>
              <div
                style={{
                  fontSize: 12.5,
                  fontWeight: 700,
                  color: "var(--q-ink)",
                  marginBottom: 7,
                  display: "flex",
                  justifyContent: "space-between",
                }}
              >
                <span>{g.label}</span>
                <span
                  className="font-mono"
                  style={{ color: "var(--q-ink-40)", fontWeight: 600 }}
                >
                  {g.count}
                </span>
              </div>
              <div style={{ display: "flex", flexWrap: "wrap", gap: 5 }}>
                {g.tools.map((t) => (
                  <code
                    key={t}
                    className="font-mono"
                    style={{
                      fontSize: 11,
                      color: "var(--q-ink-70)",
                      background: "var(--q-surface-alt)",
                      border: "1px solid var(--q-line-soft)",
                      borderRadius: 5,
                      padding: "2px 6px",
                      wordBreak: "break-all",
                    }}
                  >
                    {t}
                  </code>
                ))}
              </div>
            </div>
          ))}
        </div>
      </div>
    </SectionFrame>
  );
}

// ── CTA Band ─────────────────────────────────────────────────────────────────

function CtaBand() {
  return (
    <div
      style={{
        background: "var(--q-navy)",
        borderRadius: 28,
        margin: "0 24px 90px",
        padding: "62px 48px",
        textAlign: "center",
        boxShadow: "var(--q-shadow-lg)",
        position: "relative",
        overflow: "hidden",
        color: "var(--q-on-navy)",
      }}
    >
      {/* subtle yellow glow in corner — decorative, not a focal */}
      <div
        aria-hidden
        style={{
          position: "absolute",
          right: -60,
          top: -60,
          width: 220,
          height: 220,
          borderRadius: "50%",
          background: "radial-gradient(circle, rgba(255,218,0,0.10), transparent 70%)",
          pointerEvents: "none",
        }}
      />
      <span
        className="font-mono"
        style={{
          display: "block",
          marginBottom: 12,
          fontSize: 12,
          fontWeight: 600,
          letterSpacing: "0.06em",
          color: "var(--q-on-navy-55)",
        }}
      >
        [ Get started ]
      </span>
      <h2
        style={{
          color: "#fff",
          fontSize: "clamp(30px, 4vw, 44px)",
          letterSpacing: "-0.028em",
          fontWeight: 700,
          margin: "0 0 8px",
        }}
      >
        Give your agent a wallet.
      </h2>
      <p
        style={{
          color: "var(--q-on-navy-70)",
          fontSize: 16.5,
          margin: "0 auto 26px",
          maxWidth: "36em",
          lineHeight: 1.6,
        }}
      >
        Open the dashboard to provision an Agent Wallet, or install the MCP and ask your AI to set it up.
      </p>
      <div style={{ display: "flex", gap: 12, justifyContent: "center", flexWrap: "wrap" }}>
        <Link
          href="/dashboard"
          style={{
            display: "inline-flex",
            alignItems: "center",
            gap: 8,
            fontSize: 15,
            fontWeight: 600,
            padding: "13px 22px",
            borderRadius: "var(--q-radius-pill)",
            background: "#fff",
            color: "var(--q-navy)",
            border: "1.5px solid transparent",
            textDecoration: "none",
            whiteSpace: "nowrap",
          }}
        >
          Open dashboard <span aria-hidden>&rarr;</span>
        </Link>
        <Link
          href="/claude"
          style={{
            display: "inline-flex",
            alignItems: "center",
            gap: 8,
            fontSize: 15,
            fontWeight: 600,
            padding: "13px 22px",
            borderRadius: "var(--q-radius-pill)",
            background: "transparent",
            color: "#fff",
            border: "1.5px solid var(--q-on-navy-line)",
            textDecoration: "none",
            whiteSpace: "nowrap",
          }}
        >
          Install the MCP
        </Link>
      </div>
    </div>
  );
}
