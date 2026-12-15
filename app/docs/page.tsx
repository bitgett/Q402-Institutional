"use client";

import Link from "next/link";
import { useState } from "react";
import { SDK_VERSION, MCP_VERSION } from "@/app/lib/version";
import { TRIAL_CREDITS } from "@/app/lib/feature-flags";
import { getTrialChainLabel, getTrialChainSentence } from "@/app/lib/trial-chain-label";
import Navbar from "@/app/components/Navbar";
import Footer from "@/app/components/Footer";

const INK  = "#0F1D35";
const MUT  = "rgba(15,29,53,0.65)";
const MUT2 = "rgba(15,29,53,0.40)";
const LINE = "rgba(15,29,53,0.12)";
const HAIR = "rgba(15,29,53,0.07)";
const SURF = "#F5F6F8";
const GREEN = "#1C7C54";

const NAV = [
  { id: "overview",            label: "Overview",           n: "01" },
  { id: "agentic-wallet",      label: "Agentic Wallet",     n: "02" },
  { id: "yield",               label: "Yield",              n: "03" },
  { id: "bridge",              label: "Bridge · CCIP",      n: "04" },
  { id: "payment-requests",    label: "Payment Requests",   n: "05" },
  { id: "how-it-works",        label: "How It Works",       n: "06" },
  { id: "quickstart",          label: "Quick Start",        n: "07" },
  { id: "claude-mcp",          label: "MCP for AI Clients", n: "08" },
  { id: "trust-receipt",       label: "Trust Receipt",      n: "09" },
  { id: "gaspool",             label: "Gas Pool",           n: "10" },
  { id: "eip-7702-delegation", label: "EIP-7702 Delegation",n: "11" },
  { id: "auth",                label: "Authentication",     n: "12" },
  { id: "agent-trust",         label: "Agent Trust Check",  n: "13" },
  { id: "api-ref",             label: "API Reference",      n: "14" },
  { id: "chains",              label: "Chain Support",      n: "15" },
  { id: "eip712",              label: "EIP-712 Signing",    n: "16" },
  { id: "errors",              label: "Error Codes",        n: "17" },
  { id: "governance-analysis",  label: "Governance Analysis", n: "18" },
  { id: "faq",                 label: "FAQ",                n: "19" },
];

function CodeBlock({ code, lang = "typescript" }: { code: string; lang?: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="relative rounded-xl overflow-hidden mb-5" style={{ border: `1px solid ${LINE}` }}>
      <div
        className="flex items-center justify-between px-4 py-2 border-b"
        style={{ background: SURF, borderColor: LINE }}
      >
        <span className="text-xs font-mono" style={{ color: MUT2 }}>{lang}</span>
        <button
          onClick={() => {
            navigator.clipboard.writeText(code);
            setCopied(true);
            setTimeout(() => setCopied(false), 2000);
          }}
          className="text-xs transition-colors"
          style={{ color: MUT2 }}
        >
          {copied ? "Copied!" : "Copy"}
        </button>
      </div>
      <pre className="p-4 overflow-x-auto" style={{ background: "rgba(15,29,53,0.03)" }}>
        <code className="text-xs font-mono leading-relaxed whitespace-pre" style={{ color: MUT }}>{code}</code>
      </pre>
    </div>
  );
}

function Section({ id, title, children }: { id: string; title: string; children: React.ReactNode }) {
  return (
    <section id={id} className="mb-16 scroll-mt-24">
      <h2
        className="text-2xl font-bold mb-6 pb-3 border-b"
        style={{ borderColor: LINE, color: INK }}
      >
        {title}
      </h2>
      {children}
    </section>
  );
}

function VerbBadge({ method }: { method: string }) {
  const bg = method === "GET" ? MUT : INK;
  return (
    <span
      className="inline-flex items-center px-2 py-0.5 rounded text-xs font-mono font-semibold"
      style={{ background: bg, color: "#fff" }}
    >
      {method}
    </span>
  );
}

function Callout({ type, children }: { type: "info" | "warn" | "tip"; children: React.ReactNode }) {
  const styles = {
    info: { border: LINE,                      bg: SURF,                        dot: MUT2,      label: "Note"      },
    warn: { border: "rgba(138,82,0,0.22)",     bg: "rgba(138,82,0,0.06)",       dot: "#8A5200", label: "Important" },
    tip:  { border: LINE,                      bg: SURF,                        dot: MUT2,      label: "Tip"       },
  }[type];
  return (
    <div
      className="rounded-xl p-4 mb-5 text-sm leading-relaxed"
      style={{ border: `1px solid ${styles.border}`, background: styles.bg }}
    >
      <span
        className="font-semibold text-xs uppercase tracking-widest block mb-1"
        style={{ color: styles.dot }}
      >
        {styles.label}
      </span>
      <div style={{ color: MUT }}>{children}</div>
    </div>
  );
}

export default function DocsPage() {
  const [activeSection, setActiveSection] = useState("overview");

  return (
    <>
      <Navbar />
      <div style={{ background: "#FFFFFF", color: INK }}>
        <div className="max-w-[96rem] mx-auto flex">

          {/* ── Sidebar ── */}
          <aside
            className="hidden lg:flex w-64 flex-shrink-0 flex-col sticky top-[88px] h-[calc(100vh-88px)] overflow-y-auto border-r"
            style={{ borderColor: LINE, background: "#fff" }}
          >
            <div className="px-5 pt-8 pb-4">
              <div
                className="text-[10px] uppercase tracking-[0.2em] font-semibold mb-1"
                style={{ color: MUT2 }}
              >
                Documentation
              </div>
            </div>

            <nav className="flex-1 px-3 space-y-0.5 pb-6" style={{ borderLeft: `1px solid ${LINE}`, marginLeft: "1.25rem" }}>
              {NAV.map((item) => {
                const active = activeSection === item.id;
                return (
                  <a
                    key={item.id}
                    href={`#${item.id}`}
                    onClick={() => setActiveSection(item.id)}
                    className="flex items-center gap-3 text-sm py-2 px-3 rounded-lg transition-all"
                    style={
                      active
                        ? { color: INK, fontWeight: 600, borderLeft: `2px solid #FFDA00`, marginLeft: "-1px", background: "rgba(255,218,0,0.07)" }
                        : { color: MUT, borderLeft: "2px solid transparent", marginLeft: "-1px" }
                    }
                  >
                    <span
                      className="text-[10.5px] font-mono min-w-[20px]"
                      style={{ color: active ? MUT2 : "rgba(15,29,53,0.28)" }}
                    >
                      {item.n}
                    </span>
                    {item.label}
                  </a>
                );
              })}
            </nav>

            <div
              className="px-5 py-5 border-t"
              style={{ borderColor: LINE }}
            >
              <div
                className="text-[10px] uppercase tracking-widest mb-3 font-semibold"
                style={{ color: MUT2 }}
              >
                Support
              </div>
              <a
                href="mailto:business@quackai.ai"
                className="flex items-center gap-2 text-xs transition-colors font-mono"
                style={{ color: MUT }}
              >
                business@quackai.ai
              </a>
            </div>
          </aside>

          {/* ── Main content ── */}
          <main className="flex-1 min-w-0 max-w-6xl">

            {/* Hero banner */}
            <div
              className="px-8 pt-12 pb-10 border-b"
              style={{ borderColor: LINE }}
            >
              <div className="flex items-center gap-2 mb-4">
                <span
                  className="inline-flex items-center gap-1.5 text-[11.5px] font-bold font-mono px-3 py-1 rounded-full border"
                  style={{ borderColor: LINE, color: INK }}
                >
                  <span className="w-1.5 h-1.5 rounded-full" style={{ background: GREEN }} />
                  v{SDK_VERSION}
                </span>
                <span className="text-xs" style={{ color: MUT2 }}>·</span>
                <span className="text-xs" style={{ color: MUT2 }}>EIP-712 + EIP-7702</span>
              </div>
              <h1
                className="font-bold mb-3"
                style={{
                  fontSize: "clamp(38px, 4.6vw, 58px)",
                  lineHeight: 1.04,
                  letterSpacing: "-0.034em",
                  color: INK,
                  maxWidth: "15ch",
                }}
              >
                Gasless payments,{" "}
                <span className="q-swipe">one&nbsp;signed&nbsp;request.</span>
              </h1>
              <p className="text-base leading-relaxed max-w-xl mt-5" style={{ color: MUT }}>
                Q402 developer docs. Stablecoin payments across 12 EVM chains — USDC, USDT, RLUSD, USDG.
                One API key, one signature. Q402 submits the transaction and pays the gas.
              </p>
              <div className="flex items-center gap-4 mt-7 flex-wrap">
                <a
                  href="#quickstart"
                  className="inline-flex items-center gap-2 text-xs font-bold px-5 py-2.5 rounded-full transition-colors hover:bg-[#16294A]"
                  style={{ background: "var(--q-navy)", color: "var(--q-white)" }}
                >
                  Quick Start →
                </a>
                <a
                  href="#api-ref"
                  className="text-xs transition-colors flex items-center gap-1"
                  style={{ color: MUT }}
                >
                  <span className="font-mono">{"{ }"}</span> API Reference
                </a>
              </div>
            </div>

            <div className="px-8 py-10">

            {/* ── OVERVIEW ── */}
            <Section id="overview" title="Overview">
              <p className="text-base leading-relaxed mb-6" style={{ color: MUT }}>
                A managed relay for USDC / USDT / RLUSD / USDG across 12 EVM chains.
                Users hold no native token; Q402 submits the TX and pays the gas.
              </p>

              {/* Architecture panel */}
              <div
                className="rounded-xl border mb-6 overflow-hidden"
                style={{ background: SURF, border: `1px solid ${LINE}` }}
              >
                <div
                  className="px-4 py-2 border-b flex items-center justify-between"
                  style={{ background: SURF, borderColor: LINE }}
                >
                  <span className="text-[10px] uppercase tracking-[0.18em] font-semibold" style={{ color: MUT2 }}>Architecture</span>
                  <span className="text-[10px] font-mono" style={{ color: MUT2 }}>end-to-end flow</span>
                </div>
                <div className="p-5 sm:p-6">
                  <ol className="flex flex-col gap-4">
                    <li className="flex gap-3.5">
                      <span
                        className="flex-shrink-0 w-6 h-6 rounded-md flex items-center justify-center text-xs font-bold font-mono"
                        style={{ background: "rgba(15,29,53,0.08)", color: INK, border: `1px solid ${LINE}` }}
                      >1</span>
                      <div className="flex-1 min-w-0">
                        <div className="text-sm font-semibold" style={{ color: INK }}>
                          Sign EIP-712 <span className="font-normal" style={{ color: MUT2 }}>in your wallet</span>
                        </div>
                        <div className="mt-2 flex flex-col gap-1.5">
                          <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1">
                            <code
                              className="text-[11px] font-mono px-2 py-0.5 rounded"
                              style={{ background: "rgba(15,29,53,0.06)", border: `1px solid ${LINE}`, color: INK }}
                            >POST /api/payment/intent</code>
                            <span className="text-xs" style={{ color: MUT2 }}>lock the quote, plan the chain</span>
                          </div>
                          <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1">
                            <code
                              className="text-[11px] font-mono px-2 py-0.5 rounded"
                              style={{ background: "rgba(15,29,53,0.06)", border: `1px solid ${LINE}`, color: INK }}
                            >POST /api/payment/activate</code>
                            <span className="text-xs" style={{ color: MUT2 }}>scan the TX, grant credits</span>
                          </div>
                        </div>
                      </div>
                    </li>

                    <li className="flex gap-3.5">
                      <span
                        className="flex-shrink-0 w-6 h-6 rounded-md flex items-center justify-center text-xs font-bold font-mono"
                        style={{ background: "rgba(15,29,53,0.08)", color: INK, border: `1px solid ${LINE}` }}
                      >2</span>
                      <div className="flex-1">
                        <div className="text-sm font-semibold" style={{ color: INK }}>
                          Get your API key <span className="font-normal" style={{ color: MUT2 }}>from the dashboard</span>
                        </div>
                        <div className="mt-2 flex items-center gap-2.5">
                          <span
                            className="text-[11px] font-mono px-2 py-0.5 rounded"
                            style={{ background: "rgba(15,29,53,0.06)", border: `1px solid ${LINE}`, color: INK }}
                          >sandbox</span>
                          <span className="text-xs" style={{ color: MUT2 }}>or</span>
                          <span
                            className="text-[11px] font-mono px-2 py-0.5 rounded font-semibold"
                            style={{ background: "rgba(15,29,53,0.08)", border: `1px solid ${LINE}`, color: INK }}
                          >live</span>
                        </div>
                      </div>
                    </li>

                    <li className="flex gap-3.5">
                      <span
                        className="flex-shrink-0 w-6 h-6 rounded-md flex items-center justify-center text-xs font-bold font-mono"
                        style={{ background: "rgba(15,29,53,0.08)", color: INK, border: `1px solid ${LINE}` }}
                      >3</span>
                      <div className="flex-1 min-w-0">
                        <div className="text-sm font-semibold" style={{ color: INK }}>
                          Call pay() <span className="font-normal" style={{ color: MUT2 }}>from the SDK or MCP</span>
                        </div>
                        <div className="mt-2 flex flex-wrap items-center gap-x-2.5 gap-y-1">
                          <code
                            className="text-[11px] font-mono px-2 py-0.5 rounded"
                            style={{ background: "rgba(15,29,53,0.06)", border: `1px solid ${LINE}`, color: INK }}
                          >POST /api/relay</code>
                          <span className="text-xs" style={{ color: MUT2 }}>verify · decrement credits · cap checks</span>
                        </div>

                        <div
                          className="mt-3 rounded-lg p-3.5"
                          style={{ background: "#fff", border: `1px solid ${LINE}`, borderLeft: `2px solid ${INK}` }}
                        >
                          <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
                            <span className="text-[12px] font-mono font-semibold" style={{ color: INK }}>EIP-7702 Type-4 TX</span>
                            <span className="text-xs" style={{ color: MUT2 }}>Q402 relayer pays the gas</span>
                          </div>
                          <div className="text-xs font-mono my-1.5 leading-none" style={{ color: MUT2 }}>↓</div>
                          <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
                            <span className="text-[12px] font-mono" style={{ color: INK }}>stablecoin transfer</span>
                            <span className="text-xs" style={{ color: MUT2 }}>your EOA → recipient</span>
                          </div>
                          <div className="text-xs font-mono my-1.5 leading-none" style={{ color: MUT2 }}>↓</div>
                          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                            <div
                              className="rounded-md px-2.5 py-1.5"
                              style={{ background: SURF, border: `1px solid ${LINE}` }}
                            >
                              <div className="text-[12px] font-mono font-semibold" style={{ color: INK }}>Trust Receipt</div>
                              <div className="text-[11px]" style={{ color: MUT2 }}>EIP-191 signed, verifiable</div>
                            </div>
                            <div
                              className="rounded-md px-2.5 py-1.5"
                              style={{ background: SURF, border: `1px solid ${LINE}` }}
                            >
                              <div className="text-[12px] font-mono" style={{ color: INK }}>webhook relay.success</div>
                              <div className="text-[11px]" style={{ color: MUT2 }}>HMAC-signed → your app</div>
                            </div>
                          </div>
                        </div>
                      </div>
                    </li>
                  </ol>

                  <div
                    className="mt-4 pt-3.5 border-t flex flex-wrap items-center gap-x-2 gap-y-1"
                    style={{ borderColor: LINE }}
                  >
                    <span className="text-xs font-mono" style={{ color: MUT }}>Dashboard</span>
                    <span className="text-xs" style={{ color: MUT2 }}>←</span>
                    <span className="text-xs" style={{ color: MUT2 }}>delivery log · key rotation · gas tank balance</span>
                  </div>
                </div>
              </div>

              <p className="text-sm leading-relaxed mb-6" style={{ color: MUT }}>
                <span style={{ color: INK, fontWeight: 600 }}>intent</span> locks the quote ·{" "}
                <span style={{ color: INK, fontWeight: 600 }}>activate</span> grants credits after the on-chain transfer ·{" "}
                <span style={{ color: INK, fontWeight: 600 }}>relay</span> submits each payment. Every relay can fire an HMAC-signed webhook.
              </p>

              <div className="grid sm:grid-cols-3 gap-4 mb-8">
                {[
                  { label: "Protocol",         value: "EIP-712 + EIP-7702" },
                  { label: "Settlement token", value: "USDC · USDT · RLUSD (eth) · USDG (robinhood)" },
                  { label: "Gas source",       value: "Your gas pool" },
                ].map((item) => (
                  <div key={item.label} className="rounded-xl p-4" style={{ border: `1px solid ${LINE}`, background: "#fff" }}>
                    <div className="text-xs mb-1 font-semibold uppercase tracking-[0.1em]" style={{ color: MUT2 }}>{item.label}</div>
                    <div className="text-sm font-semibold" style={{ color: INK }}>{item.value}</div>
                  </div>
                ))}
              </div>
            </Section>

            {/* ── AGENTIC WALLET ── */}
            <Section id="agentic-wallet" title="Agentic Wallet">
              <p className="text-base leading-relaxed mb-6" style={{ color: MUT }}>
                A dedicated signing wallet for each AI agent. Q402 checks spend limits, approved recipients and time windows before it signs each payment, so an agent
                can transact without holding your main keys. Each owner can provision up to 10 agent
                wallets; every payment settles gaslessly through the same EIP-712 + EIP-7702 relay.
              </p>
              <div className="grid sm:grid-cols-3 gap-4 mb-6">
                {[
                  { label: "Spend limits", value: "Per-transaction + daily caps" },
                  { label: "Multi-payee",  value: "Up to 20 recipients / batch" },
                  { label: "Trust gate",   value: "On-chain ERC-8004 reputation" },
                ].map((item) => (
                  <div key={item.label} className="rounded-xl p-4" style={{ border: `1px solid ${LINE}`, background: "#fff" }}>
                    <div className="text-xs mb-1 font-semibold uppercase tracking-[0.1em]" style={{ color: MUT2 }}>{item.label}</div>
                    <div className="text-sm font-semibold" style={{ color: INK }}>{item.value}</div>
                  </div>
                ))}
              </div>
              <p className="text-sm leading-relaxed" style={{ color: MUT }}>
                Manage wallets, caps, and reputation gates from{" "}
                <Link href="/dashboard" className="underline underline-offset-2" style={{ color: INK }}>/dashboard</Link>, or
                introspect them from an MCP client with{" "}
                <code className="text-xs font-mono px-1.5 py-0.5 rounded" style={{ background: SURF, border: `1px solid ${LINE}`, color: INK }}>q402_agentic_info</code>.
              </p>
            </Section>

            {/* ── YIELD ── */}
            <Section id="yield" title="Yield · Curated lending vaults">
              <p className="text-base leading-relaxed mb-6" style={{ color: MUT }}>
                Supply and withdraw stablecoins straight from an Agent Wallet across curated DeFi
                lending vaults on BNB Chain (USDC / USDT) and Base
                (a curated USDC vault). The
                EIP-7702 relay sponsors the gas, so idle balances compound while you pay $0 to move them.
              </p>
              <div className="grid sm:grid-cols-3 gap-4 mb-6">
                {[
                  { label: "Protocol", value: "Aave, Morpho, Lista" },
                  { label: "Chain",    value: "BNB Chain / Base" },
                  { label: "Actions",  value: "Gasless supply / withdraw" },
                ].map((item) => (
                  <div key={item.label} className="rounded-xl p-4" style={{ border: `1px solid ${LINE}`, background: "#fff" }}>
                    <div className="text-xs mb-1 font-semibold uppercase tracking-[0.1em]" style={{ color: MUT2 }}>{item.label}</div>
                    <div className="text-sm font-semibold" style={{ color: INK }}>{item.value}</div>
                  </div>
                ))}
              </div>
              <p className="text-sm leading-relaxed" style={{ color: MUT }}>
                From an MCP client:{" "}
                {["q402_yield_reserves","q402_yield_positions","q402_yield_deposit","q402_yield_withdraw","q402_yield_cancel"].map((t, i, a) => (
                  <span key={t}><code className="text-xs font-mono px-1.5 py-0.5 rounded" style={{ background: SURF, border: `1px solid ${LINE}`, color: INK }}>{t}</code>{i < a.length - 1 ? ", " : "."}</span>
                ))}
              </p>
            </Section>

            {/* ── BRIDGE ── */}
            <Section id="bridge" title="Bridge · Chainlink CCIP">
              <p className="text-base leading-relaxed mb-6" style={{ color: MUT }}>
                Move native USDC across chains in a single signed request over Chainlink CCIP. Quote,
                send, and track a transfer from the dashboard or an MCP client — no manual bridge hops.
              </p>
              <div className="grid sm:grid-cols-3 gap-4 mb-6">
                {[
                  { label: "Protocol", value: "Chainlink CCIP" },
                  { label: "Lanes",    value: "Ethereum · Avalanche · Arbitrum" },
                  { label: "Asset",    value: "Native USDC" },
                ].map((item) => (
                  <div key={item.label} className="rounded-xl p-4" style={{ border: `1px solid ${LINE}`, background: "#fff" }}>
                    <div className="text-xs mb-1 font-semibold uppercase tracking-[0.1em]" style={{ color: MUT2 }}>{item.label}</div>
                    <div className="text-sm font-semibold" style={{ color: INK }}>{item.value}</div>
                  </div>
                ))}
              </div>
              <p className="text-sm leading-relaxed" style={{ color: MUT }}>
                From an MCP client:{" "}
                {["q402_bridge_quote","q402_bridge_send","q402_bridge_history","q402_bridge_gas_tank"].map((t, i, a) => (
                  <span key={t}><code className="text-xs font-mono px-1.5 py-0.5 rounded" style={{ background: SURF, border: `1px solid ${LINE}`, color: INK }}>{t}</code>{i < a.length - 1 ? ", " : "."}</span>
                ))}
              </p>
            </Section>

            {/* ── PAYMENT REQUESTS ── */}
            <Section id="payment-requests" title="Payment Requests">
              <p className="text-base leading-relaxed mb-6" style={{ color: MUT }}>
                The receive side of Q402. Publish a payment request (a fixed amount on a chain, with an
                optional memo) and Q402 returns a shareable{" "}
                <code className="text-xs font-mono px-1.5 py-0.5 rounded" style={{ background: SURF, border: `1px solid ${LINE}`, color: INK }}>/pay/req_…</code>{" "}
                link plus a{" "}
                <code className="text-xs font-mono px-1.5 py-0.5 rounded" style={{ background: SURF, border: `1px solid ${LINE}`, color: INK }}>req_</code>{" "}
                id. Creating one moves no funds; anyone can fulfill it later.
              </p>
              <div className="grid sm:grid-cols-3 gap-4 mb-6">
                {[
                  { label: "Create", value: "API key or dashboard" },
                  { label: "Share",  value: "/pay/req_… link" },
                  { label: "Settle", value: "Gasless, Mode C" },
                ].map((item) => (
                  <div key={item.label} className="rounded-xl p-4" style={{ border: `1px solid ${LINE}`, background: "#fff" }}>
                    <div className="text-xs mb-1 font-semibold uppercase tracking-[0.1em]" style={{ color: MUT2 }}>{item.label}</div>
                    <div className="text-sm font-semibold" style={{ color: INK }}>{item.value}</div>
                  </div>
                ))}
              </div>
              <p className="text-sm leading-relaxed mb-4" style={{ color: MUT }}>
                Two ways to get paid. A Q402 agent settles a request gaslessly from its own Agent Wallet with{" "}
                <code className="text-xs font-mono px-1.5 py-0.5 rounded" style={{ background: SURF, border: `1px solid ${LINE}`, color: INK }}>q402_request_pay</code>:
                the agent-to-agent flow. Or open the{" "}
                <code className="text-xs font-mono px-1.5 py-0.5 rounded" style={{ background: SURF, border: `1px solid ${LINE}`, color: INK }}>/pay</code>{" "}
                link — terms are fixed, a payer can never redirect funds or change the sum.
              </p>
              <p className="text-sm leading-relaxed" style={{ color: MUT }}>
                From an MCP client:{" "}
                {["q402_request_create","q402_request_status","q402_request_pay"].map((t, i, a) => (
                  <span key={t}><code className="text-xs font-mono px-1.5 py-0.5 rounded" style={{ background: SURF, border: `1px solid ${LINE}`, color: INK }}>{t}</code>{i < a.length - 1 ? ", " : "."}</span>
                ))}
              </p>
            </Section>

            {/* ── HOW IT WORKS ── */}
            <Section id="how-it-works" title="How It Works">
              <p className="text-sm mb-6" style={{ color: MUT2 }}>Three actors. One transaction. Zero gas for your users.</p>

              <div className="space-y-3 mb-8">
                {[
                  {
                    step: "A",
                    title: "User signs an authorization (no gas, no blockchain)",
                    desc: "Using their wallet (e.g. MetaMask), the user signs a typed message saying \"I allow transferring X USDC to address Y\". This is purely a cryptographic signature — no transaction is sent, no gas is needed."
                  },
                  {
                    step: "B",
                    title: "Your server calls POST /api/relay",
                    desc: "You pass the user's signature to Q402's API. That's it — one HTTP call. Q402 verifies the signature, constructs the on-chain transaction, and submits it."
                  },
                  {
                    step: "C",
                    title: "Gas is deducted from your gas pool, USDC lands in recipient wallet",
                    desc: "Q402 uses your pre-funded gas pool to pay the network fee. The USDC moves on-chain, verifiable on BscScan / Snowtrace / Etherscan. User sees zero gas cost."
                  },
                ].map((item) => (
                  <div key={item.step} className="flex gap-4 p-4 rounded-xl border" style={{ borderColor: LINE, background: "#fff" }}>
                    <div
                      className="w-7 h-7 rounded-lg flex-shrink-0 flex items-center justify-center text-xs font-extrabold font-mono"
                      style={{ background: SURF, color: INK, border: `1px solid ${LINE}` }}
                    >
                      {item.step}
                    </div>
                    <div>
                      <div className="text-sm font-semibold mb-1" style={{ color: INK }}>{item.title}</div>
                      <div className="text-xs leading-relaxed" style={{ color: MUT2 }}>{item.desc}</div>
                    </div>
                  </div>
                ))}
              </div>

              <div
                className="rounded-xl p-5 font-mono text-xs leading-loose"
                style={{ background: SURF, border: `1px solid ${LINE}`, color: MUT }}
              >
                <div style={{ color: MUT2 }}>{"// "}Full flow</div>
                <div className="mt-2">
                  <span style={{ color: INK, fontWeight: 600 }}>User wallet</span>
                  <span style={{ color: MUT2 }}>{"  →  signs EIP-712  →  "}</span>
                  <span style={{ color: INK }}>your frontend</span>
                </div>
                <div>
                  <span style={{ color: INK }}>Your backend</span>
                  <span style={{ color: MUT2 }}>{"  →  POST /api/relay  →  "}</span>
                  <span style={{ color: INK, fontWeight: 600 }}>Q402 API</span>
                </div>
                <div>
                  <span style={{ color: INK, fontWeight: 600 }}>Q402</span>
                  <span style={{ color: MUT2 }}>{"       →  uses gas pool  →  "}</span>
                  <span style={{ color: MUT }}>on-chain TX</span>
                </div>
                <div>
                  <span style={{ color: MUT }}>Chain</span>
                  <span style={{ color: MUT2 }}>{"       →  confirms TX    →  "}</span>
                  <span style={{ color: INK, fontWeight: 600 }}>recipient gets USDC</span>
                </div>
              </div>
            </Section>

            {/* ── QUICK START ── */}
            <Section id="quickstart" title="Quick Start">
              <p className="text-sm mb-6" style={{ color: MUT }}>
                Pick a key, load the SDK, call <code className="text-xs font-mono px-1.5 py-0.5 rounded" style={{ background: SURF, border: `1px solid ${LINE}`, color: INK }}>pay()</code>. Under 5 minutes.
              </p>

              <h3 className="text-xs font-semibold uppercase tracking-widest mb-3" style={{ color: MUT2 }}>0 · Trial key vs Multichain key</h3>
              <div className="grid sm:grid-cols-2 gap-3 mb-6">
                <div className="rounded-xl px-4 py-3" style={{ border: `1px solid rgba(255,218,0,0.35)`, background: "rgba(255,218,0,0.06)" }}>
                  <p className="font-semibold text-sm mb-1" style={{ color: INK }}>Trial API Key</p>
                  <p className="text-xs leading-relaxed" style={{ color: MUT }}>
                    {getTrialChainLabel()} · {TRIAL_CREDITS.toLocaleString()} sponsored TX · Q402 pays gas.{" "}
                    <a className="underline underline-offset-2" href="/event" style={{ color: INK }}>/event</a>.
                  </p>
                </div>
                <div className="rounded-xl px-4 py-3" style={{ border: `1px solid ${LINE}`, background: SURF }}>
                  <p className="font-semibold text-sm mb-1" style={{ color: INK }}>Multichain API Key</p>
                  <p className="text-xs leading-relaxed" style={{ color: MUT }}>
                    12 chains · USDC / USDT / RLUSD (eth) · USDG (robinhood) · self-funded Gas Tank.{" "}
                    <a className="underline underline-offset-2" href="/payment" style={{ color: INK }}>/payment</a>.
                  </p>
                </div>
              </div>
              <Callout type="tip">
                Trial keys settle on {getTrialChainSentence()} (USDC + USDT on BNB + Base); other chains return <code className="text-xs font-mono px-1 py-0.5 rounded" style={{ background: "rgba(15,29,53,0.06)", color: INK }}>TRIAL_BNB_ONLY</code>. Use Multichain for those.
              </Callout>

              <h3 className="text-xs font-semibold uppercase tracking-widest mb-3 mt-6" style={{ color: MUT2 }}>1 · Load the SDK</h3>
              <CodeBlock lang="html" code={`<script src="https://q402.quackai.ai/q402-sdk.js"></script>`} />

              <h3 className="text-xs font-semibold uppercase tracking-widest mb-3" style={{ color: MUT2 }}>{`2a · Trial key — sponsored payment (${getTrialChainSentence()})`}</h3>
              <CodeBlock lang="javascript" code={`// Trial keys cover ${getTrialChainSentence()}. No Gas Tank needed — Q402 sponsors gas.
const q402 = new Q402Client({
  apiKey: "q402_live_YOUR_TRIAL_KEY",   // from /event (your Trial API Key)
  chain:  "bnb",
});

const result = await q402.pay({
  to:     recipientAddress,
  amount: "1.00",
  token:  "USDT",   // or "USDC"
});
// result → { success: true, txHash: "0x...", chain: "bnb", method: "eip7702" }`} />

              <h3 className="text-xs font-semibold uppercase tracking-widest mb-3" style={{ color: MUT2 }}>2b · Multichain key — full 12-chain payment</h3>
              <CodeBlock lang="javascript" code={`// Multichain keys work across all supported chains. Each chain needs
// a funded Gas Tank — deposit at /dashboard → Treasury.
const q402 = new Q402Client({
  apiKey: "q402_live_YOUR_KEY",
  chain:  "bnb",   // "bnb" | "avax" | "eth" | "xlayer" | "stable" | "mantle" | "injective" | "monad" | "scroll" | "arbitrum" | "base" | "robinhood"
});
// Note: Injective supports both USDC and USDT (native Circle USDC via CCTP).

// amount MUST be a human-readable decimal STRING (e.g. "50.00", "0.123456").
// Never pass a JS Number — IEEE-754 loses precision on 18-decimal tokens.
const result = await q402.pay({
  to:     recipientAddress,
  amount: "50.00",
  token:  "USDC",
});
// result → { success: true, txHash: "0xabc...", tokenAmount: "50", chain: "bnb" }
`} />

              <h3 className="text-xs font-semibold uppercase tracking-widest mb-3" style={{ color: MUT2 }}>3 · Injective EVM</h3>
              <p className="text-sm mb-3" style={{ color: MUT }}>
                Native Circle USDC (CCTP) and USDT are both supported on Injective EVM. Cosmos and EVM share one balance via the MultiVM Token Standard.
              </p>
              <CodeBlock lang="javascript" code={`const q402 = new Q402Client({
  apiKey: "q402_live_YOUR_KEY",
  chain:  "injective",
});

const result = await q402.pay({
  to:     recipientAddress,
  amount: "50.00",
  token:  "USDC",   // USDC and USDT both supported on Injective
});`} />

              <h3 className="text-xs font-semibold uppercase tracking-widest mb-3" style={{ color: MUT2 }}>4 · Ethereum RLUSD (NY DFS regulated)</h3>
              <p className="text-sm mb-3" style={{ color: MUT }}>
                Ripple USD, NY DFS regulated. <strong style={{ color: INK }}>Ethereum mainnet only</strong> — rejects on any other chain. Decimals = 18; the SDK handles conversion, pass amount as a decimal string.
              </p>
              <CodeBlock lang="javascript" code={`const q402 = new Q402Client({
  apiKey: "q402_live_YOUR_KEY",
  chain:  "eth",
});

const result = await q402.pay({
  to:     recipientAddress,
  amount: "10.00",
  token:  "RLUSD",   // Ethereum-only — throws on any other chain
});`} />

              <h3 className="text-xs font-semibold uppercase tracking-widest mb-3" style={{ color: MUT2 }}>5 · That&apos;s it</h3>
              <CodeBlock lang="typescript" code={`// Full result shape:
// {
//   success:       true,
//   txHash:        "0xdef456...",
//   chain:         "bnb",
//   blockNumber:   "38482910",
//   tokenAmount:   "50",
//   token:         "USDC",
//   gasCostNative: 0.000021,
//   method:        "eip7702",
// }
console.log("Paid! TX:", result.txHash);`} />
              <Callout type="tip">
                One call signs + relays. User holds no native token. Gas comes from your pool.
              </Callout>
            </Section>

            {/* ── MCP for AI Clients ── */}
            <Section id="claude-mcp" title="MCP for AI Clients">
              <p className="text-sm mb-6" style={{ color: MUT }}>
                An MCP server for Claude / Codex / Cursor / Cline / Copilot / Hermes.{" "}
                <a className="underline underline-offset-2" href="https://www.npmjs.com/package/@quackai/q402-mcp" style={{ color: INK }}>@quackai/q402-mcp</a>
                {" · "}
                <a className="underline underline-offset-2" href="https://github.com/quackai-org/q402-mcp" style={{ color: INK }}>quackai-org/q402-mcp</a>.
              </p>

              <h3 className="text-xs font-semibold uppercase tracking-widest mb-3" style={{ color: MUT2 }}>1 · Install</h3>
              <p className="text-sm mb-3" style={{ color: MUT }}>Same package, one snippet per client. No secrets here.</p>
              <CodeBlock lang="bash" code={`# Claude Code / Claude Desktop
claude mcp add q402 -- npx -y @quackai/q402-mcp

# OpenAI Codex CLI
codex mcp add q402 -- npx -y @quackai/q402-mcp

# Cursor — paste into ~/.cursor/mcp.json (or .cursor/mcp.json for per-project scope)
# Cline  — Cline → Settings → MCP Servers → Edit JSON. Same shape.
{
  "mcpServers": {
    "q402": {
      "command": "npx",
      "args": ["-y", "@quackai/q402-mcp"]
    }
  }
}

# GitHub Copilot (VS Code) — .vscode/mcp.json. Root key is "servers", NOT mcpServers.
{
  "servers": {
    "q402": {
      "command": "npx",
      "args": ["-y", "@quackai/q402-mcp"]
    }
  }
}

# Hermes Agent (Nous Research) — ~/.hermes/config.yaml (YAML). Reload with /reload-mcp.
mcp_servers:
  q402:
    command: "npx"
    args: ["-y", "@quackai/q402-mcp"]
    enabled: true`} />

              <h3 className="text-xs font-semibold uppercase tracking-widest mb-3" style={{ color: MUT2 }}>2 · First-time setup — ask your AI</h3>
              <p className="text-sm mb-3" style={{ color: MUT }}>
                Restart the client, then say <strong style={{ color: INK }}>&ldquo;Set up Q402&rdquo;</strong>. The agent runs{" "}
                <code className="text-xs font-mono px-1.5 py-0.5 rounded" style={{ background: SURF, border: `1px solid ${LINE}`, color: INK }}>q402_doctor</code>{" "}
                → creates +  opens{" "}
                <code className="text-xs font-mono px-1.5 py-0.5 rounded" style={{ background: SURF, border: `1px solid ${LINE}`, color: INK }}>~/.q402/mcp.env</code>{" "}
                → walks you through pasting keys <em>into the file</em>. Auto-loaded for every client.
              </p>
              <Callout type="tip">
                🔒 Keys never paste into chat. Signing is local; the key never leaves your machine.
              </Callout>

              <h3 id="wallet-modes" className="text-xs font-semibold uppercase tracking-widest mb-3 mt-6" style={{ color: MUT2 }}>3 · Wallet modes — which signing path?</h3>
              <p className="text-sm mb-3" style={{ color: MUT }}>
                Three paths. <code className="text-xs font-mono px-1.5 py-0.5 rounded" style={{ background: SURF, border: `1px solid ${LINE}`, color: INK }}>q402_doctor</code> asks once; change later in{" "}
                <code className="text-xs font-mono px-1.5 py-0.5 rounded" style={{ background: SURF, border: `1px solid ${LINE}`, color: INK }}>~/.q402/mcp.env</code>.
              </p>
              <div className="grid grid-cols-1 md:grid-cols-3 gap-5 mb-6">
                <div className="rounded-xl border p-6 relative" style={{ background: "rgba(255,218,0,0.05)", borderColor: "rgba(255,218,0,0.35)" }}>
                  <div
                    className="absolute -top-2.5 right-4 text-[10px] uppercase tracking-widest font-bold px-2.5 py-0.5 rounded"
                    style={{ background: "var(--q-navy)", color: "var(--q-white)" }}
                  >Recommended</div>
                  <div className="text-[11px] uppercase tracking-[0.18em] font-semibold mb-1.5" style={{ color: MUT2 }}>Mode C</div>
                  <div className="font-semibold text-base mb-3" style={{ color: INK }}>Server-managed</div>
                  <p className="text-[13px] leading-relaxed mb-4" style={{ color: MUT }}>
                    Q402 holds an encrypted Agent Wallet for you. <span style={{ color: INK, fontWeight: 600 }}>No private key in your env.</span> No MetaMask popup. Best for AI agents and most users.
                  </p>
                  <pre
                    className="text-[11.5px] font-mono rounded-md px-3 py-2 leading-relaxed overflow-x-auto"
                    style={{ background: SURF, border: `1px solid ${LINE}`, color: INK }}
                  >{`Q402_MULTICHAIN_API_KEY=q402_live_...`}</pre>
                </div>
                <div className="rounded-xl border p-6" style={{ background: "#fff", borderColor: LINE }}>
                  <div className="text-[11px] uppercase tracking-[0.18em] font-semibold mb-1.5" style={{ color: MUT2 }}>Mode B</div>
                  <div className="font-semibold text-base mb-3" style={{ color: INK }}>Local Agent Wallet PK</div>
                  <p className="text-[13px] leading-relaxed mb-4" style={{ color: MUT }}>
                    Same Agent Wallet as Mode C, but you hold the PK. Export from the dashboard once. Signs locally — key never leaves your machine. MetaMask never touched.
                  </p>
                  <pre
                    className="text-[11.5px] font-mono rounded-md px-3 py-2 leading-relaxed overflow-x-auto whitespace-pre"
                    style={{ background: SURF, border: `1px solid ${LINE}`, color: INK }}
                  >{`Q402_AGENTIC_PRIVATE_KEY=0x...
Q402_MULTICHAIN_API_KEY=q402_live_...`}</pre>
                </div>
                <div className="rounded-xl border p-6" style={{ background: "#fff", borderColor: LINE }}>
                  <div className="text-[11px] uppercase tracking-[0.18em] font-semibold mb-1.5" style={{ color: MUT2 }}>Mode A</div>
                  <div className="font-semibold text-base mb-3" style={{ color: INK }}>Your MetaMask EOA</div>
                  <p className="text-[13px] leading-relaxed mb-4" style={{ color: MUT }}>
                    Your existing EOA signs directly via EIP-7702. The &quot;Smart account&quot; marker after first use is normal + reversible with{" "}
                    <code className="text-[11px] font-mono px-1 py-0.5 rounded" style={{ background: SURF, border: `1px solid ${LINE}`, color: INK }}>q402_clear_delegation</code>. Use a fresh wallet.
                  </p>
                  <pre
                    className="text-[11.5px] font-mono rounded-md px-3 py-2 leading-relaxed overflow-x-auto whitespace-pre"
                    style={{ background: SURF, border: `1px solid ${LINE}`, color: INK }}
                  >{`Q402_PRIVATE_KEY=0x...
Q402_MULTICHAIN_API_KEY=q402_live_...`}</pre>
                </div>
              </div>

              <h3 className="text-xs font-semibold uppercase tracking-widest mb-3 mt-6" style={{ color: MUT2 }}>4 · Tools exposed</h3>
              <div className="rounded-xl border mb-6 overflow-hidden" style={{ border: `1px solid ${LINE}` }}>
                <div className="overflow-x-auto">
                  <table className="w-full min-w-[680px] text-sm">
                    <thead>
                      <tr
                        className="text-left text-[11px] uppercase tracking-widest"
                        style={{ borderBottom: `1px solid ${LINE}`, color: MUT2, background: SURF }}
                      >
                        <th className="px-4 py-3 font-semibold">Tool</th>
                        <th className="px-4 py-3 font-semibold">Auth</th>
                        <th className="px-4 py-3 font-semibold">Purpose</th>
                      </tr>
                    </thead>
                    <tbody style={{ color: MUT }}>
                      {([
                        { name: "q402_doctor",              auth: "none",        purpose: "First-install onboarding + ongoing health check (quota, EIP-7702 state, relay reachability)." },
                        { name: "q402_quote",               auth: "none",        purpose: "Compare gas + supported tokens across 12 chains." },
                        { name: "q402_balance",             auth: "api key",     purpose: "Verify key + remaining quota. Returns Trial + Multichain in one read when both keys set." },
                        { name: "q402_pay",                 auth: "live mode",   purpose: "Single-recipient gasless USDC / USDT / RLUSD / USDG send. Sandbox by default." },
                        { name: "q402_batch_pay",           auth: "live mode",   purpose: "Up to 20 recipients per call (trial: 5 with your own key; server-managed Agent Wallet batch is paid Multichain-only). 6+ BNB batches with Trial → status=\"ambiguous\" so the agent asks how to split." },
                        { name: "q402_receipt",             auth: "none",        purpose: "Fetch + locally verify a Trust Receipt by rct_… id (ECDSA recovery against the relayer EOA)." },
                        { name: "q402_wallet_status",       auth: "private key", purpose: "Per-chain EIP-7702 delegation state for the EOA derived from Q402_PRIVATE_KEY. Read-only." },
                        { name: "q402_clear_delegation",    auth: "private key / api key", purpose: "Clear EIP-7702 delegation on a single chain (Mode A/B local key OR Mode C api key, server-signed). Sponsored except Ethereum (billed to Gas Tank). Two-phase consentToken (preview then execute)." },
                        { name: "q402_agentic_info",        auth: "api key",     purpose: "Agent Wallet info (addresses, caps, daily-spend used, ERC-8004 id). Drives Mode C." },
                        { name: "q402_memory_summary",      auth: "api key",     purpose: "Treasury overview over a window: USD-stablecoin spend by chain/source, top vendors, scheduled payouts, open requests/escrow, failures. Read-only." },
                        { name: "q402_vendor_history",      auth: "api key",     purpose: "Total paid to one vendor (or a vendor leaderboard) with recurring cadence. Read-only." },
                        { name: "q402_agent_spend_report",  auth: "api key",     purpose: "Per-Agent-Wallet spend report with each wallet's caps. Read-only." },
                        { name: "q402_recurring_list",      auth: "api key",     purpose: "List scheduled rules." },
                        { name: "q402_recurring_create",    auth: "api key",     purpose: "Author a rule. Paid Multichain on EVERY chain (BNB included)." },
                        { name: "q402_recurring_fires",     auth: "api key",     purpose: "Last 50 fires per rule (timestamp + txHashes + amount)." },
                        { name: "q402_recurring_pause",     auth: "api key",     purpose: "Pause a rule. Reversible." },
                        { name: "q402_recurring_resume",    auth: "api key",     purpose: "Resume a paused / stopped rule." },
                        { name: "q402_recurring_skip_next", auth: "api key",     purpose: "Skip ONLY the next scheduled fire. Cadence preserved." },
                        { name: "q402_recurring_cancel",    auth: "api key",     purpose: "Permanently stop a rule." },
                        { name: "q402_bridge_quote",        auth: "none",        purpose: "Quote a Chainlink CCIP USDC bridge across the eth/avax/arbitrum triangle (LINK + native fee + ETA)." },
                        { name: "q402_bridge_send",         auth: "live mode",   purpose: "Execute a CCIP USDC bridge from the Agent Wallet (Mode C). Sandbox by default." },
                        { name: "q402_bridge_history",      auth: "api key",     purpose: "Recent CCIP bridge attempts for the Agent Wallet (src/dst/amount/CCIP msgId/status)." },
                        { name: "q402_bridge_gas_tank",     auth: "api key",     purpose: "Per-chain Gas Tank native balance + auto-fund window so the agent can top up before bridging." },
                        { name: "q402_yield_reserves",      auth: "none",        purpose: "List Q402 Yield lending markets + live supply APY across curated lending vaults on BNB and Base." },
                        { name: "q402_yield_positions",     auth: "api key",     purpose: "The Agent Wallet's current Q402 Yield positions — value + live supply APY. Read-only." },
                        { name: "q402_yield_deposit",       auth: "live mode",   purpose: "Supply the Agent Wallet's stablecoins into a curated lending vault (BNB USDC/USDT, Base USDC). Mode C, PAID feature — Trial cannot deposit. Confirm-gated + sandbox by default." },
                        { name: "q402_yield_withdraw",      auth: "live mode",   purpose: "Withdraw supplied stablecoin out of a lending vault (amount=\"max\" = the max currently redeemable, which vault caps or queues can leave below the full position). Always allowed, even after a plan downgrade. A Zircuit withdraw files a queued request." },
                        { name: "q402_yield_cancel",        auth: "live mode",   purpose: "Cancel a pending Zircuit withdraw request on Base; the queued shares return to the position. Always allowed." },
                        { name: "q402_token_launch",        auth: "giwa key",    purpose: "Launch a token on GIWA Sepolia (testnet) through the Ammora SDK, on a WETH bonding curve, with an optional first buy. Signed locally by Q402_GIWA_PRIVATE_KEY. Two-phase consent + sandbox by default." },
                        { name: "q402_token_quote",         auth: "none",        purpose: "Exact-input buy or sell quote on an Ammora-launched token's curve, graduation progress, and wallet ETH / WETH / token balances. Read-only." },
                        { name: "q402_token_trade",         auth: "giwa key",    purpose: "Buy (ETH, wrapped to WETH) or sell on the curve with exact approvals; the previewed minimum output is bound into consent and enforced on-chain. Two-phase consent + sandbox by default." },
                        { name: "q402_stake",               auth: "live mode",   purpose: "Gasless Q (QuackAI) staking on BNB Chain. Lock tiers 0-3 (30d/10%, 60d/15%, 120d/32%, 180d/40% APR). amount \"max\" supported. Confirm-gated + sandbox by default." },
                        { name: "q402_unstake",             auth: "live mode",   purpose: "Gasless unstake of matured Q on BNB by record index (ith), or all matured (per-record exit, not a withdraw)." },
                        { name: "q402_stake_positions",     auth: "live mode",   purpose: "Read-only: the Agent Wallet's Q stakes (indices, maturity, exitable) + liquid Q balance." },
                        { name: "q402_request_create",      auth: "api key",     purpose: "Publish a payment request (invoice). No funds move; returns a /pay link + req_ id. Recipient defaults to the Agent Wallet." },
                        { name: "q402_request_status",      auth: "none",        purpose: "Look up a request by req_ id (amount, token, chain, recipient, status). Read-only; notFound instead of throwing." },
                        { name: "q402_request_pay",         auth: "live mode",   purpose: "Pay a request gaslessly from your own Agent Wallet (Mode C). Two-phase consent, same as q402_pay." },
                        { name: "q402_escrow_create",       auth: "api key",     purpose: "Create a gasless non-custodial escrow (pending record, moves no funds); optional walletId funds it from an Agent Wallet." },
                        { name: "q402_escrow_status",       auth: "none",        purpose: "Read an escrow's state, parties, amount, and tx hashes." },
                        { name: "q402_escrow_lock",         auth: "live mode",   purpose: "Fund a pending escrow gaslessly (EIP-7702); the server signs for an Agent-Wallet buyer." },
                        { name: "q402_escrow_release",      auth: "live mode",   purpose: "Buyer releases a locked escrow to the seller (gasless)." },
                        { name: "q402_escrow_refund",       auth: "live mode",   purpose: "Permissionless refund to the buyer after the timeout / resolve window." },
                        { name: "q402_escrow_dispute",      auth: "live mode",   purpose: "A party disputes an open escrow (requires a named arbiter)." },
                        { name: "q402_redstone_feeds",          auth: "none",    purpose: "List RedStone NAV/price feeds a trigger can watch (allowlisted ids + sanity bands). Read-only." },
                        { name: "q402_redstone_trigger_create", auth: "api key", purpose: "Author a feed-crossing trigger that fires a gasless payout when a RedStone NAV/price crosses a threshold. Edge-latched, exactly-once." },
                        { name: "q402_redstone_trigger_list",   auth: "api key", purpose: "List the Agent Wallet's RedStone triggers + recent fires. Read-only." },
                        { name: "q402_redstone_trigger_cancel", auth: "api key", purpose: "Cancel a RedStone trigger (terminal)." },
                      ]).map((t, i, arr) => (
                        <tr key={t.name} style={{ borderBottom: i === arr.length - 1 ? undefined : `1px solid ${HAIR}` }}>
                          <td className="px-4 py-3">
                            <code
                              className="text-xs font-mono px-1.5 py-0.5 rounded"
                              style={{ background: SURF, border: `1px solid ${LINE}`, color: INK }}
                            >{t.name}</code>
                          </td>
                          <td className="px-4 py-3 text-xs whitespace-nowrap" style={{ color: MUT2 }}>{t.auth}</td>
                          <td className="px-4 py-3 text-xs">{t.purpose}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>

              <h3 className="text-xs font-semibold uppercase tracking-widest mb-3" style={{ color: MUT2 }}>5 · Sandbox vs live mode</h3>
              <p className="text-sm mb-3" style={{ color: MUT }}>
                Default is <strong style={{ color: INK }}>sandbox</strong> — fake txHash, <code className="text-xs font-mono px-1 py-0.5 rounded" style={{ background: SURF, border: `1px solid ${LINE}`, color: INK }}>sandbox: true</code>, no funds move.
                Live = API key + a signing path. Pick ONE mode:
              </p>
              <ul className="text-sm mb-3 space-y-1.5 list-disc pl-5" style={{ color: MUT }}>
                <li><strong style={{ color: INK }}>Mode A</strong> — <code className="text-xs font-mono px-1 py-0.5 rounded" style={{ background: SURF, border: `1px solid ${LINE}`, color: INK }}>Q402_PRIVATE_KEY</code> = your MetaMask EOA. Shows &ldquo;Smart account&rdquo; in MetaMask after first use (reversible via <code className="text-xs font-mono px-1 py-0.5 rounded" style={{ background: SURF, border: `1px solid ${LINE}`, color: INK }}>q402_clear_delegation</code>).</li>
                <li><strong style={{ color: INK }}>Mode B</strong> — <code className="text-xs font-mono px-1 py-0.5 rounded" style={{ background: SURF, border: `1px solid ${LINE}`, color: INK }}>Q402_AGENTIC_PRIVATE_KEY</code> = exported Agent Wallet PK. Local signing; MetaMask untouched.</li>
                <li><strong style={{ color: INK }}>Mode C</strong> — paid Multichain key only. Q402 holds the AES-GCM-encrypted Agent Wallet key server-side.</li>
              </ul>
              <CodeBlock lang="bash" code={`# ~/.q402/mcp.env — what q402_doctor creates on first install.
# Paste your values on the right of \`=\`. Q402_ENABLE_REAL_PAYMENTS
# already defaults to 1 — the gate refuses empty values, so partial
# setups stay in sandbox automatically.

# ── API key (pick one or both for auto-routing) ──
Q402_TRIAL_API_KEY=          # Free Trial, ${getTrialChainSentence()} (from /event)
Q402_MULTICHAIN_API_KEY=     # Paid Multichain, all 12 chains (from /payment)

# ── Signing path — pick ONE of Mode A / B / C ──
# Mode A: private key of a separate hot wallet you fund just for the agent.
#   Not your main wallet. It stays in this local file; never paste a key
#   into any website (Q402 will never ask for one).
Q402_PRIVATE_KEY=
# Mode B: exported Agent Wallet pk from dashboard (keeps MetaMask untouched)
Q402_AGENTIC_PRIVATE_KEY=
# Mode C: no PK needed. Paid Multichain key alone + server-managed Agent Wallet.
#   Optional picker when you have multiple wallets:
# Q402_AGENT_WALLET_ADDRESS=0x...

# Live mode switch:
#   0 = sandbox (test mode, no funds move)
#   1 = real on-chain payments
# Default 1 — safe because mode only flips to live when an API key AND
# at least one valid signing path (A/B/C) are populated above.
Q402_ENABLE_REAL_PAYMENTS=1

# Default Q402 deployment. Only change for self-hosted.
Q402_RELAY_BASE_URL=https://q402.quackai.ai/api`} />
              <Callout type="tip">
                <code className="text-xs font-mono px-1 py-0.5 rounded" style={{ background: "rgba(15,29,53,0.06)", color: INK }}>q402_pay</code> requires explicit in-chat confirmation. Four guards total: confirm + sandbox default + per-call cap + allowlist.
              </Callout>
            </Section>

            {/* ── TRUST RECEIPT ── */}
            <Section id="trust-receipt" title="Trust Receipt">
              <p className="text-sm mb-6" style={{ color: MUT }}>
                A verifiable proof page for every Q402 settlement — signed by the relayer EOA, recoverable in any browser.
              </p>

              <h3 className="text-lg font-semibold mb-3 mt-8" style={{ color: INK }}>What&apos;s on a receipt</h3>
              <ul className="text-sm space-y-2 mb-6 list-disc pl-5" style={{ color: MUT }}>
                <li><strong style={{ color: INK }}>Settlement facts</strong> — payer, recipient, amount, chain, EIP method.</li>
                <li><strong style={{ color: INK }}>On-chain proof</strong> — tx hash, block, sponsored gas, explorer link.</li>
                <li><strong style={{ color: INK }}>Signature</strong> — EIP-191 ECDSA over the canonical hash, recoverable locally in your browser.</li>
                <li><strong style={{ color: INK }}>Delivery trace</strong> — webhook state, retry count, last response code.</li>
              </ul>

              <h3 className="text-lg font-semibold mb-3 mt-8" style={{ color: INK }}>Receipt URL</h3>
              <p className="text-sm mb-3" style={{ color: MUT }}>
                <code className="text-xs font-mono px-1.5 py-0.5 rounded" style={{ background: SURF, border: `1px solid ${LINE}`, color: INK }}>/api/relay</code> responses include{" "}
                <code className="text-xs font-mono px-1.5 py-0.5 rounded" style={{ background: SURF, border: `1px solid ${LINE}`, color: INK }}>receiptId</code> +{" "}
                <code className="text-xs font-mono px-1.5 py-0.5 rounded" style={{ background: SURF, border: `1px solid ${LINE}`, color: INK }}>receiptUrl</code>:
              </p>
              <CodeBlock lang="json" code={`{
  "success":      true,
  "txHash":       "0x9afd...52a4",
  "tokenAmount":  "0.10",
  "token":        "USDT",
  "chain":        "bnb",
  "receiptId":    "rct_afa5f50bc49a65ebba3b28ab",
  "receiptUrl":   "https://q402.quackai.ai/receipt/rct_afa5f50bc49a65ebba3b28ab"
}`} />
              <p className="text-sm mb-6" style={{ color: MUT }}>Mirrored in the webhook payload — no second lookup needed.</p>

              <h3 className="text-lg font-semibold mb-3 mt-8" style={{ color: INK }}>JSON endpoint</h3>
              <CodeBlock lang="bash" code={`curl https://q402.quackai.ai/api/receipt/rct_afa5f50bc49a65ebba3b28ab`} />
              <p className="text-sm mb-6" style={{ color: MUT2 }}>
                Rate limited 120/min per IP. The id is unguessable (12 random bytes) — the URL doubles as a shareable audit link.
              </p>

              <h3 className="text-lg font-semibold mb-3 mt-8" style={{ color: INK }}>Verify any receipt from Claude</h3>
              <p className="text-sm mb-3" style={{ color: MUT2 }}>
                The <code className="text-xs font-mono px-1 py-0.5 rounded" style={{ background: SURF, border: `1px solid ${LINE}`, color: INK }}>@quackai/q402-mcp</code> server (v{MCP_VERSION}) exposes a{" "}
                <code className="text-xs font-mono px-1 py-0.5 rounded" style={{ background: SURF, border: `1px solid ${LINE}`, color: INK }}>q402_receipt</code> tool:
              </p>
              <CodeBlock lang="text" code={`> Send 0.10 USDT to alice on BNB via Q402, then verify the receipt.

Claude → q402_pay   → settles + returns rct_afa5...
Claude → q402_receipt → verified: true · signed by 0xfc77...74ff466`} />

              <h3 className="text-lg font-semibold mb-3 mt-8" style={{ color: INK }}>Live demo</h3>
              <Callout type="info">
                First production Trust Receipt — 0.01 USDT settled on BNB Chain via EIP-7702:
                <br/>
                <a
                  href="https://q402.quackai.ai/receipt/rct_afa5f50bc49a65ebba3b28ab"
                  target="_blank"
                  rel="noopener noreferrer"
                  className="underline underline-offset-2 break-all font-mono text-xs mt-2 inline-block"
                  style={{ color: INK }}
                >
                  q402.quackai.ai/receipt/rct_afa5f50bc49a65ebba3b28ab ↗
                </a>
              </Callout>
            </Section>

            {/* ── GAS POOL ── */}
            <Section id="gaspool" title="Gas Pool">
              <p className="text-sm mb-6" style={{ color: MUT }}>
                Deposit native tokens into your per-wallet Gas Tank. Every relay deducts the actual gas cost.
              </p>

              <div className="grid sm:grid-cols-2 gap-4 mb-6">
                {[
                  { label: "Deposit",        color: INK,     body: "Send BNB / ETH / AVAX / OKB / MNT / INJ / MON (or USDT0 on Stable) to the Gas Tank address on the dashboard. The Tank is a cold wallet, NOT the relayer — never send to the relayer directly." },
                  { label: "Auto-deduction", color: MUT,     body: "Per-relay native-token deduction, real-time balance." },
                  { label: "Withdraw",       color: INK,     body: "Manual via business@quackai.ai. Funds remain yours." },
                ].map((item) => (
                  <div key={item.label} className="p-4 rounded-xl border" style={{ borderColor: LINE, background: "#fff" }}>
                    <div className="text-xs font-semibold mb-2" style={{ color: item.color }}>{item.label}</div>
                    <p className="text-xs leading-relaxed" style={{ color: MUT2 }}>{item.body}</p>
                  </div>
                ))}
              </div>

              <Callout type="warn">
                Empty Gas Tank → relays fail. Set 20% / 10% email alerts from the dashboard.
              </Callout>
            </Section>

            {/* ── EIP-7702 DELEGATION ── */}
            <Section id="eip-7702-delegation" title="EIP-7702 Delegation">
              <p className="text-sm mb-5 leading-relaxed" style={{ color: MUT }}>
                <strong style={{ color: INK }}>EIP-7702 set-code delegation</strong> (Pectra) lets your EOA settle gasless
                payments without a per-user smart-account deploy. Persists across payments, reversible anytime.
              </p>

              <h3 className="text-xs font-semibold uppercase tracking-widest mb-3 mt-6" style={{ color: MUT2 }}>Inspect or clear</h3>
              <p className="text-sm mb-3 leading-relaxed" style={{ color: MUT }}>
                <strong style={{ color: INK }}>From your AI client (MCP)</strong> — ask in plain English:
              </p>
              <CodeBlock lang="text" code={`"Show my Q402 wallet status."
"Clear my Q402 delegation on BNB Chain."`} />
              <p className="text-sm mb-3 mt-2 leading-relaxed" style={{ color: MUT }}>
                <code className="text-xs font-mono px-1 py-0.5 rounded" style={{ background: SURF, border: `1px solid ${LINE}`, color: INK }}>q402_wallet_status</code> reads state.{" "}
                <code className="text-xs font-mono px-1 py-0.5 rounded" style={{ background: SURF, border: `1px solid ${LINE}`, color: INK }}>q402_clear_delegation</code> signs locally (Mode A/B)
                or server-side (Mode C, api key); Q402 sponsors the clear TX on every chain except Ethereum,
                where it&apos;s billed to your Gas Tank. The next payment recreates the delegation automatically.
              </p>
              <p className="text-sm mb-3 mt-5 leading-relaxed" style={{ color: MUT }}>
                <strong style={{ color: INK }}>From the terminal (CLI):</strong>
              </p>
              <CodeBlock lang="bash" code={`PRIVATE_KEY=0x<yourKey> node scripts/undelegate-7702.mjs --chain bnb`} />
              <p className="text-xs mt-3 mb-6 leading-relaxed" style={{ color: MUT2 }}>All 12 chains, self-paid (~$0.001 native gas).</p>

              <h3 className="text-xs font-semibold uppercase tracking-widest mb-3 mt-6" style={{ color: MUT2 }}>Why we use it</h3>
              <p className="text-sm leading-relaxed" style={{ color: MUT }}>
                One primitive, 12 chains, no per-user contract deploy. Each chain&apos;s impl is source-verified on Sourcify.
                The delegation marker is the only on-chain trace.
              </p>

              <details className="mt-6 group">
                <summary
                  className="cursor-pointer text-xs font-semibold uppercase tracking-widest hover:opacity-70 transition-opacity select-none list-none flex items-center gap-2"
                  style={{ color: MUT2 }}
                >
                  <span className="group-open:rotate-90 transition-transform inline-block" style={{ color: MUT2 }}>▸</span>
                  Troubleshooting (things to know)
                </summary>
                <ul className="text-sm space-y-2 mt-4 leading-relaxed pl-5" style={{ color: MUT2 }}>
                  <li>• Your wallet&apos;s <span className="font-mono" style={{ color: MUT }}>eth_getCode</span> returns <span className="font-mono" style={{ color: MUT }}>0xef0100…&lt;impl&gt;</span> instead of <span className="font-mono" style={{ color: MUT }}>0x</span> while the delegation is active.</li>
                  <li>• MetaMask / OKX may display a <span className="font-mono" style={{ color: MUT }}>Smart account</span> indicator — the delegation is to Q402&apos;s vetted impl, not a third-party contract.</li>
                  <li>• Native gas tokens (BNB / ETH / etc.) sent directly to a delegated EOA will not land — the impl doesn&apos;t accept native receives. Clear the delegation first if you want to receive native to that EOA.</li>
                </ul>
              </details>
            </Section>

            {/* ── AUTHENTICATION ── */}
            <Section id="auth" title="Authentication">
              <p className="text-sm mb-5" style={{ color: MUT }}>
                API key goes in the request body&apos;s{" "}
                <code className="text-xs font-mono px-1.5 py-0.5 rounded" style={{ background: SURF, border: `1px solid ${LINE}`, color: INK }}>apiKey</code> field.
                Sandbox keys (<code className="text-xs font-mono px-1.5 py-0.5 rounded" style={{ background: SURF, border: `1px solid ${LINE}`, color: INK }}>q402_test_*</code>) on wallet connect.
                Live keys (<code className="text-xs font-mono px-1.5 py-0.5 rounded" style={{ background: SURF, border: `1px solid ${LINE}`, color: INK }}>q402_live_*</code>) from{" "}
                <a className="underline underline-offset-2" href="/event" style={{ color: INK }}>/event</a> (Trial, {getTrialChainLabel()})
                or <a className="underline underline-offset-2" href="/payment" style={{ color: INK }}>/payment</a> (Multichain, 12 chains).
              </p>
              <CodeBlock lang="json" code={`// POST /api/relay
{
  "apiKey": "q402_live_YOUR_API_KEY",
  "chain":  "avax",
  "token":  "USDC",
  ...
}`} />
              <div className="p-4 rounded-xl border" style={{ borderColor: LINE, background: SURF }}>
                <div className="text-xs font-mono mb-1 font-semibold" style={{ color: INK }}>q402_live_*</div>
                <div className="text-xs" style={{ color: MUT }}>Production. Mainnet TX. <strong style={{ color: INK }}>Keep private — tied to your Gas Tank.</strong></div>
              </div>
            </Section>

            {/* ── AGENT TRUST CHECK ── */}
            <Section id="agent-trust" title="Agent Trust Check">
              <p className="text-sm mb-6" style={{ color: MUT2 }}>
                A pay-per-query x402 endpoint that returns verifiable trust data for any EVM address or ERC-8004 agent.
                Pay <strong style={{ color: INK }}>$0.02 USDC</strong> on Base per call via the x402 standard (exact scheme, EIP-3009). No API key required.
              </p>

              <Callout type="info">
                Payment settles via the Coinbase CDP x402 facilitator on Base mainnet. USDC arrives at the configured{" "}
                <code className="text-xs font-mono px-1 py-0.5 rounded" style={{ background: "rgba(15,29,53,0.06)", color: INK }}>X402_PAYTO_ADDRESS</code>. Only buckets (never raw counts, amounts, or counterparty addresses) are returned. Zero PII.
              </Callout>

              <div className="mb-8">
                <div className="flex items-center gap-3 mb-2">
                  <VerbBadge method="GET" />
                  <span className="font-mono text-sm" style={{ color: MUT }}>/api/x402/agent-trust/{"{address}"}</span>
                </div>
                <p className="text-sm mb-1" style={{ color: MUT2 }}><strong style={{ color: INK }}>Price:</strong> 0.02 USDC</p>
                <p className="text-sm mb-1" style={{ color: MUT2 }}><strong style={{ color: INK }}>Network:</strong> <code className="text-xs font-mono px-1 py-0.5 rounded" style={{ background: SURF, border: `1px solid ${LINE}`, color: INK }}>eip155:8453</code> (Base mainnet)</p>
                <p className="text-sm mb-4" style={{ color: MUT2 }}><strong style={{ color: INK }}>Cache:</strong> 60 s per address</p>
              </div>

              <div className="mb-6">
                <h3 className="text-sm font-semibold mb-3" style={{ color: INK }}>Step 1 — Receive 402 Challenge</h3>
                <CodeBlock lang="json" code={`// GET /api/x402/agent-trust/0xYourAddress  (no payment header)
// Response: HTTP 402
{
  "x402Version": 1,
  "accepts": [{
    "scheme":             "exact",
    "network":            "eip155:8453",
    "asset":              "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913",
    "decimals":           6,
    "amount":             "20000",
    "maxAmountRequired":  "20000",
    "payTo":              "0x<X402_PAYTO_ADDRESS>",
    "maxTimeoutSeconds":  300
  }]
}`} />
              </div>

              <div className="mb-6">
                <h3 className="text-sm font-semibold mb-3" style={{ color: INK }}>Step 2 — Sign EIP-3009 &amp; Replay</h3>
                <CodeBlock lang="bash" code={`curl https://q402.quackai.ai/api/x402/agent-trust/0xAddress \\
  -H "X-PAYMENT: <base64-x402-payload>"`} />
              </div>

              <div className="mb-6">
                <h3 className="text-sm font-semibold mb-3" style={{ color: INK }}>Response 200</h3>
                <CodeBlock lang="json" code={`{
  "address": "0x...",
  "erc8004": {
    "isRegistered": true,
    "registrations": [{
      "network":       "bsc",
      "agentId":       "1234",
      "agentUriDomain": "q402.quackai.ai",
      "source":        "ERC-8004 IdentityRegistry on bsc (0x8004A1...)"
    }]
  },
  "reputation": {
    "feedbackCount":  5,
    "summaryValue":   "500",
    "source":         "ERC-8004 ReputationRegistry on BSC"
  },
  "onChainActivity": {
    "txCountBucket":              "10-49",
    "recentActivityDetected":     true,
    "source":                     "Base mainnet eth_getTransactionCount"
  },
  "q402Wallet": {
    "settlementCountBucket":      "5-9",
    "hasVerifiableTrustReceipts": true,
    "source":                     "Q402 relay history, past 12 months"
  },
  "receipt":   "atx_<hex>",
  "paidAt":    "2026-08-07T12:00:00.000Z",
  "priceUsdc": 0.02
}`} />
              </div>

              <Callout type="info">
                <strong style={{ color: INK }}>Zero PII guarantee.</strong> The endpoint never returns raw settlement counts, transaction amounts, counterparty addresses, or any personal data. All numeric fields are bucketed.
              </Callout>
            </Section>

            {/* ── AGENT TRUST ADDITIONAL ENDPOINTS ── */}
            <Section id="agent-trust-tiers" title="Agent Trust — Additional Tiers">
              <p className="text-sm mb-4" style={{ color: MUT2 }}>Higher-value tiers with richer data and access controls.</p>
              {[
                { method: "GET", path: "/api/x402/agent-trust/{address}/deep",    price: "$0.49 USDC", desc: "Deep Report: risk flags, change indicators (ERC-8004, reputation, on-chain activity)" },
                { method: "GET", path: "/api/x402/agent-trust/{address}/monitor", price: "$0.15 USDC", desc: "Monitoring: per-check ERC-8004, reputation, activity" },
              ].map((ep) => (
                <div key={ep.path} className="mb-4">
                  <div className="flex items-center gap-3 mb-1">
                    <VerbBadge method={ep.method} />
                    <span className="font-mono text-sm" style={{ color: MUT }}>{ep.path}</span>
                    <span className="text-xs" style={{ color: MUT2 }}>{ep.price}</span>
                  </div>
                  <p className="text-sm" style={{ color: MUT2 }}>{ep.desc}</p>
                </div>
              ))}
            </Section>

            {/* ── API REFERENCE ── */}
            <Section id="api-ref" title="API Reference">
              <p className="text-xs mb-8 font-mono" style={{ color: MUT2 }}>Base URL: https://q402.quackai.ai/api</p>

              <div className="mb-12">
                <div className="flex items-center gap-3 mb-2">
                  <VerbBadge method="POST" />
                  <span className="font-mono text-sm" style={{ color: MUT }}>/relay</span>
                </div>
                <p className="text-sm mb-4" style={{ color: MUT }}>Submit a signed EIP-712 + EIP-7702 payload. Q402 verifies and relays on-chain.</p>
                <CodeBlock lang="json" code={`// Request body
{
  "apiKey":      "q402_live_YOUR_API_KEY",
  "chain":       "avax",           // avax | bnb | eth | xlayer | stable | mantle | injective | monad | scroll | arbitrum | base | robinhood
  "token":       "USDC",           // USDC | USDT
  "from":        "0xUserWallet...",
  "to":          "0xRecipient...",
  "amount":      "50000000",       // atomic units (6 decimals = 50 USDC)
  "deadline":    1751289600,
  "witnessSig":  "0xabc123...",
  "authorization": { ... }         // EIP-7702 authorization object
}

// Response 200
{
  "success":        true,
  "txHash":         "0xdef456...",
  "chain":          "avax",
  "blockNumber":    "54540550",
  "tokenAmount":    "50",
  "gasCostNative":  "0.000021",
  "method":         "eip7702"
}`} />
              </div>

              <div className="mb-4">
                <div className="flex items-center gap-3 mb-2">
                  <VerbBadge method="GET" />
                  <span className="font-mono text-sm" style={{ color: MUT }}>/relay/info</span>
                </div>
                <p className="text-sm mb-4" style={{ color: MUT }}>Returns the relayer (facilitator) address. The <code className="text-xs font-mono px-1 py-0.5 rounded" style={{ background: SURF, border: `1px solid ${LINE}`, color: INK }}>facilitator</code> field in your EIP-712 payload must match.</p>
                <CodeBlock lang="json" code={`// GET /api/relay/info
{ "facilitator": "0xRelayerAddress..." }`} />
              </div>
            </Section>

            {/* ── CHAIN SUPPORT ── */}
            <Section id="chains" title="Chain Support">
              <p className="text-sm mb-6" style={{ color: MUT }}>Same API, same SDK. Switch with one parameter. All 12 chains are mainnet live.</p>
              <div className="overflow-x-auto mb-4 rounded-xl" style={{ border: `1px solid ${LINE}` }}>
                <table className="w-full text-sm border-collapse">
                  <thead>
                    <tr style={{ borderBottom: `1px solid ${LINE}`, background: SURF }}>
                      {["Chain", "chain param", "Chain ID", "Gas token", "Status", "Avg gas/tx"].map(h => (
                        <th
                          key={h}
                          className="text-left py-3 pr-6 pl-4 text-xs uppercase tracking-wider font-semibold"
                          style={{ color: MUT2 }}
                        >{h}</th>
                      ))}
                    </tr>
                  </thead>
                  <tbody style={{ color: MUT }}>
                    {[
                      { name: "BNB Chain",       color: "#F0B90B", param: "bnb",       id: "56",     gasToken: "BNB",     gas: "~$0.001", star: false },
                      { name: "Ethereum",         color: "#627EEA", param: "eth",       id: "1",      gasToken: "ETH",     gas: "~$0.19",  star: false },
                      { name: "Avalanche",        color: "#E84142", param: "avax",      id: "43114",  gasToken: "AVAX",    gas: "~$0.002", star: false },
                      { name: "X Layer",          color: "#CCCCCC", param: "xlayer",    id: "196",    gasToken: "OKB",     gas: "~$0.001", star: false },
                      { name: "Stable",           color: "#4AE54A", param: "stable",    id: "988",    gasToken: "USDT0 ★", gas: "~$0.001", star: true  },
                      { name: "Mantle",           color: "#000000", param: "mantle",    id: "5000",   gasToken: "MNT",     gas: "~$0.001", star: false },
                      { name: "Injective",        color: "#0082FA", param: "injective", id: "1776",   gasToken: "INJ",     gas: "~$0.10",  star: false },
                      { name: "Monad",            color: "#836EF9", param: "monad",     id: "143",    gasToken: "MON",     gas: "~$0.001", star: false },
                      { name: "Scroll",           color: "#EEB431", param: "scroll",    id: "534352", gasToken: "ETH",     gas: "~$0.001", star: false },
                      { name: "Arbitrum",         color: "#28A0F0", param: "arbitrum",  id: "42161",  gasToken: "ETH",     gas: "~$0.001", star: false },
                      { name: "Base",             color: "#0052FF", param: "base",      id: "8453",   gasToken: "ETH",     gas: "~$0.001", star: false },
                      { name: "Robinhood Chain",  color: "#00C805", param: "robinhood", id: "4663",   gasToken: "ETH",     gas: "~$0.001", star: false },
                    ].map((chain, i) => (
                      <tr key={chain.param} style={{ borderBottom: i < 11 ? `1px solid ${HAIR}` : undefined }}>
                        <td className="py-3 pl-4 pr-6">
                          <div className="flex items-center gap-2">
                            <span className="w-2 h-2 rounded-full flex-shrink-0" style={{ backgroundColor: chain.color }} />
                            <span className="font-medium text-sm" style={{ color: INK }}>{chain.name}</span>
                          </div>
                        </td>
                        <td className="py-3 pr-6 font-mono text-xs" style={{ color: MUT2 }}>{chain.param}</td>
                        <td className="py-3 pr-6 font-mono text-xs" style={{ color: MUT2 }}>{chain.id}</td>
                        <td className="py-3 pr-6">
                          <span className={`font-mono text-xs ${chain.star ? "font-bold" : ""}`} style={{ color: INK }}>{chain.gasToken}</span>
                        </td>
                        <td className="py-3 pr-6">
                          <span
                            className="text-xs font-semibold px-2 py-0.5 rounded-full"
                            style={{ background: `${GREEN}15`, color: GREEN }}
                          >Mainnet Live</span>
                        </td>
                        <td className="py-3 font-mono text-xs font-semibold" style={{ color: INK }}>{chain.gas}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <Callout type="info">
                Gas comes from <strong style={{ color: INK }}>your Gas Tank</strong>, not Q402, not your users. Ethereum costs ~$0.19/TX — size the pool accordingly.
              </Callout>
              <Callout type="warn">
                <strong style={{ color: INK }}>★ Stable:</strong> USDT0 is the gas token AND the payment token. Fund the Gas Tank with USDT0, not a native coin.
              </Callout>
            </Section>

            {/* ── EIP-712 SIGNING ── */}
            <Section id="eip712" title="EIP-712 Signing">
              <p className="text-sm mb-5" style={{ color: MUT }}>
                <strong style={{ color: INK }}>EIP-712 typed structured data</strong> (same standard as Uniswap, Compound). User signs a human-readable message — no gas, no on-chain TX.
              </p>
              <h3 className="text-xs font-semibold uppercase tracking-widest mb-3" style={{ color: MUT2 }}>Contract Addresses &amp; Domain Names</h3>
              <CodeBlock lang="typescript" code={`// Implementation contract per chain
const CONTRACTS = {
  avax:   "0x96a8C74d95A35D0c14Ec60364c78ba6De99E9A4c", // Q402 Avalanche (chainId: 43114)
  bnb:    "0x6cF4aD62C208b6494a55a1494D497713ba013dFa", // Q402 BNB Chain (chainId: 56)
  eth:    "0x8E67a64989CFcb0C40556b13ea302709CCFD6AaD", // Q402 Ethereum  (chainId: 1)
  xlayer: "0x8D854436ab0426F5BC6Cc70865C90576AD523E73", // Q402 X Layer   (chainId: 196)
  stable: "0x2fb2B2D110b6c5664e701666B3741240242bf350", // Q402 Stable    (chainId: 988)
  mantle: "0xE5b90D564650bdcE7C2Bb4344F777f6582e05699", // Q402 Mantle    (chainId: 5000)
  injective: "0xa9a7dcE76DEF2AC36057FeF0d8103dF10581d61e", // Q402 Injective (chainId: 1776)
  monad:  "0xc5d4dFA6D2e545409C1abf86f336Dd43bb87621f", // Q402 Monad     (chainId: 143)
  scroll: "0x7635F32D893B64b5944CB8cbF2AC4cd3dA41B2f1", // Q402 Scroll    (chainId: 534352)
  arbitrum: "0x8D854436ab0426F5BC6Cc70865C90576AD523E73", // Q402 Arbitrum  (chainId: 42161)
  base:   "0x2fb2B2D110b6c5664e701666B3741240242bf350", // Q402 Base      (chainId: 8453)
  robinhood: "0x2fb2B2D110b6c5664e701666B3741240242bf350", // Q402 Robinhood Chain (chainId: 4663)
};

// verifyingContract is ALWAYS the user's own EOA — same for all chains under EIP-7702.`} />

              <h3 className="text-xs font-semibold uppercase tracking-widest mb-3 mt-6" style={{ color: MUT2 }}>Witness Type (unified across all chains)</h3>
              <CodeBlock lang="typescript" code={`const types = {
  TransferAuthorization: [
    { name: "owner",       type: "address" }, // token sender (user's EOA)
    { name: "facilitator", type: "address" }, // gas sponsor (Q402 relayer)
    { name: "token",       type: "address" }, // ERC-20 contract (USDC / USDT / USDT0)
    { name: "recipient",   type: "address" }, // payment destination
    { name: "amount",      type: "uint256" }, // atomic units
    { name: "nonce",       type: "uint256" }, // random uint256, replay protection
    { name: "deadline",    type: "uint256" }, // unix timestamp
  ],
};`} />

              <h3 className="text-xs font-semibold uppercase tracking-widest mb-3 mt-6" style={{ color: MUT2 }}>Signing with ethers.js</h3>
              <CodeBlock lang="typescript" code={`const { facilitator } = await fetch("https://q402.quackai.ai/api/relay/info").then(r => r.json());

const domain = {
  name:              DOMAIN_NAMES[chain],
  version:           "1",
  chainId:           chainId,
  verifyingContract: userAddress,  // user's own EOA — same for all chains under EIP-7702
};

const nonce = ethers.toBigInt(ethers.randomBytes(32)); // random uint256

const signature = await signer.signTypedData(domain, types, {
  owner:       userAddress,
  facilitator,
  token:       tokenAddress,
  recipient:   recipientAddress,
  amount:      ethers.parseUnits("50", decimals),
  nonce,
  deadline:    BigInt(Math.floor(Date.now() / 1000) + 600),
});`} />
              <Callout type="info">
                <strong style={{ color: INK }}>EIP-7702:</strong> All 12 chains use Type-4 TX — atomic delegate + transfer. X Layer also supports EIP-3009 (pass <code>eip3009Nonce</code> instead of <code>authorization</code>).
              </Callout>
              <Callout type="warn">
                <strong style={{ color: INK }}>Stable:</strong> USDT0 here = 18 decimals. Use <code>ethers.parseUnits(amount, 18)</code>. Gas Tank also in USDT0. (Mantle USDT0 = 6 decimals.)
              </Callout>
            </Section>

            {/* ── ERRORS ── */}
            <Section id="errors" title="Error Responses">
              <p className="text-sm mb-3" style={{ color: MUT }}>
                JSON body: <code style={{ color: INK }}>{`{ "error": string, "code"?: string }`}</code>. <code>error</code> is human-readable; <code>code</code> is a stable machine-readable tag (when present).
              </p>
              <p className="text-xs mb-5" style={{ color: MUT2 }}>Codes below are the currently-emitted set; most failures return only <code>error</code>.</p>
              <div className="rounded-xl overflow-hidden mb-4" style={{ border: `1px solid ${LINE}` }}>
                {[
                  { code: "(no code)",              http: "400", desc: "Generic validation failure — malformed JSON, missing required field, or chain-specific shape error." },
                  { code: "(no code)",              http: "401", desc: "Missing or invalid API key, or API key has been rotated." },
                  { code: "NONCE_EXPIRED",          http: "401", desc: "Auth challenge has expired or already been consumed. Fetch a fresh nonce from /api/auth/nonce." },
                  { code: "SIG_MISMATCH",           http: "401", desc: "Auth signature does not match the expected challenge for the given address." },
                  { code: "(no code)",              http: "402", desc: "Insufficient gas tank balance for the selected chain. Top up via dashboard." },
                  { code: "NO_INTENT",              http: "402", desc: "Activate called without a prior /api/payment/intent — call intent first to lock the quote." },
                  { code: "INTENT_MISMATCH",        http: "402", desc: "Activate intentId does not match the stored latest intent for this address." },
                  { code: "SENDER_MISMATCH",        http: "402", desc: "On-chain TX sender does not match the calling wallet address." },
                  { code: "CHAIN_MISMATCH",         http: "402", desc: "On-chain payment was found but on a different chain than the intent specified." },
                  { code: "TOKEN_MISMATCH",         http: "402", desc: "On-chain payment used a different ERC-20 than the intent specified." },
                  { code: "AMOUNT_LOW",             http: "402", desc: "On-chain payment amount is below the intent's expectedUSD threshold." },
                  { code: "(no code)",              http: "403", desc: "Subscription expired. Renew on /payment to continue." },
                  { code: "ACTIVATION_IN_PROGRESS", http: "409", desc: "Another activation request is currently processing this txHash. Retry after a brief pause." },
                  { code: "(no code)",              http: "429", desc: "Rate limit exceeded for the IP or API key, OR no TX credits remaining (purchase additional credits)." },
                  { code: "ACTIVATION_RETRY",       http: "500", desc: "Activation failed during the KV write phase. Retry — the operation is idempotent." },
                ].map((err, i, arr) => (
                  <div
                    key={`${err.http}-${err.code}-${i}`}
                    className="grid gap-4 px-4 py-3"
                    style={{
                      gridTemplateColumns: "56px 168px 1fr",
                      borderBottom: i < arr.length - 1 ? `1px solid ${HAIR}` : undefined,
                    }}
                  >
                    <span className="font-mono text-xs font-bold" style={{ color: INK }}>{err.http}</span>
                    <span className="font-mono text-xs" style={{ color: err.code === "(no code)" ? MUT2 : MUT }}>{err.code}</span>
                    <span className="text-xs leading-relaxed" style={{ color: MUT }}>{err.desc}</span>
                  </div>
                ))}
              </div>
            </Section>

            {/* ── FAQ ── */}
            <Section id="governance-analysis" title="Governance Analysis">
              <p className="text-sm mb-6" style={{ color: MUT2 }}>
                Paid API that reads a full DAO proposal and returns a structured voting recommendation with reasons.
                Pay <strong style={{ color: INK }}>$0.05 USDC</strong> on Base per call via the x402 standard (exact scheme). No API key required.
              </p>

              <Callout type="info">
                Governance Proposal Analysis: Send any Snapshot proposal (or raw proposal text) and configurable priority weights; get back a voting recommendation (For / Against / Abstain), five dimension ratings, and the reasoning. Reads the full proposal body, not the title. Pay per call via x402, USDC on Base. Built by Quack AI, the team running AI delegates in production since 2025.
              </Callout>

              <div className="mb-8">
                <div className="flex items-center gap-3 mb-2">
                  <VerbBadge method="POST" />
                  <span className="font-mono text-sm" style={{ color: MUT }}>/api/x402/governance/analyze</span>
                </div>
                <p className="text-sm mb-1" style={{ color: MUT }}>
                  <strong style={{ color: INK }}>Price:</strong> 0.05 USDC per call (atomic 50000, 6 decimals) on Base mainnet (eip155:8453), settled via the CDP x402 facilitator.
                </p>
                <p className="text-sm mb-1" style={{ color: MUT }}>
                  <strong style={{ color: INK }}>Input:</strong> either dao + proposalId (any Snapshot proposal ID) or raw Proposal_Content text, plus four weight fields (0 to 100) or a customPrompt persona.
                </p>
                <p className="text-sm mb-4" style={{ color: MUT }}>
                  <strong style={{ color: INK }}>Cache:</strong> repeated calls for the same proposal and weights are served from cache (cached: true); the fee still applies on every call.
                </p>
              </div>

              <p className="text-sm mb-2" style={{ color: MUT }}>
                Works with any Snapshot space; DAOs without text proposals (e.g. gauge-vote-only systems like Aerodrome) are not supported.
              </p>
              <p className="text-sm mb-2" style={{ color: MUT }}>
                Output is an analysis, not financial or voting advice; the vote is always yours (or your agent&apos;s).
              </p>
              <p className="text-sm mb-6" style={{ color: MUT2 }}>
                Note: before sending native tokens to a wallet that has an active EIP-7702 delegation, clear the delegation first (see EIP-7702 Delegation section).
              </p>
            </Section>

            <Section id="faq" title="FAQ">
              <div style={{ borderTop: `1px solid ${LINE}` }}>
                {[
                  {
                    q: "Do users need BNB, ETH, or AVAX to use Q402?",
                    a: "No. Users only need USDC (or USDT) in their wallet. All gas is paid from your gas pool. The user signs a message — that's it."
                  },
                  {
                    q: "Who pays gas?",
                    a: "You — from your per-chain Gas Tank. Withdrawals are manual via business@quackai.ai."
                  },
                  {
                    q: "Does Q402 hold my keys?",
                    a: "Your personal wallet is non-custodial — you connect it (MetaMask / OKX) and Q402 never holds its key; the EIP-712 signature authorizes one transfer A→C, so Q402 only pays gas and relays and cannot redirect funds. Agent Wallets (Mode C) are managed: Q402 custodies an AES-256-GCM-encrypted key you can export or archive anytime."
                  },
                  {
                    q: "What if a transaction fails?",
                    a: "Failed relays discard the payload — no funds move. Common causes: empty Gas Tank or expired deadline."
                  },
                  {
                    q: "Which tokens are supported?",
                    a: "USDC + USDT on most chains (Injective added native Circle USDC via CCTP). RLUSD on Ethereum only (18 decimals, NY DFS regulated). USDG on Robinhood Chain only (Paxos Global Dollar, 6 decimals)."
                  },
                  {
                    q: "How do I get an API key?",
                    a: `Connect a wallet → sandbox key (q402_test_*). For a live key: /event (Trial, ${getTrialChainSentence()}, ${TRIAL_CREDITS.toLocaleString()} TX free) or /payment (Multichain, 12 chains).`
                  },
                  {
                    q: "How does billing work?",
                    a: "Each paid purchase = 30-day window + TX credits for the tier. Top up within the window to upgrade. Plans never downgrade mid-window; cumulative resets on lapse."
                  },
                ].map((item, i) => (
                  <details key={i} style={{ borderBottom: `1px solid ${LINE}` }}>
                    <summary
                      className="cursor-pointer py-5 text-base font-semibold flex items-center gap-4 select-none list-none"
                      style={{ color: INK }}
                    >
                      <span className="font-mono text-xs" style={{ color: MUT2 }}>Q{i + 1}</span>
                      {item.q}
                      <span className="ml-auto font-mono text-lg font-normal" style={{ color: MUT2 }}>+</span>
                    </summary>
                    <p className="text-sm leading-relaxed pb-5 pl-8" style={{ color: MUT }}>{item.a}</p>
                  </details>
                ))}
              </div>
            </Section>

            {/* Bottom CTA */}
            <div
              className="rounded-2xl p-8 text-center mb-8"
              style={{ border: `1px solid ${LINE}`, background: SURF }}
            >
              <h3 className="text-xl font-bold mb-2" style={{ color: INK }}>Ready to go gasless?</h3>
              <p className="text-sm mb-6" style={{ color: MUT }}>Get a live API key on payment. Sandbox key is free to test first.</p>
              <div className="flex flex-col sm:flex-row gap-3 justify-center">
                <a
                  href="/payment"
                  className="font-bold px-8 py-3 rounded-full transition-colors text-sm hover:bg-[#16294A]"
                  style={{ background: "var(--q-navy)", color: "var(--q-white)" }}
                >
                  Get API Key →
                </a>
                <a
                  href="mailto:business@quackai.ai"
                  className="font-semibold px-8 py-3 rounded-full transition-colors text-sm"
                  style={{ border: `1px solid ${LINE}`, color: MUT }}
                >
                  Talk to us
                </a>
              </div>
            </div>

            </div>
          </main>
        </div>
      </div>
      <Footer />
    </>
  );
}
