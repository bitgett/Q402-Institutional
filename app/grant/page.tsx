"use client";

/**
 * /grant - Q402 grant program application.
 *
 * Direction A Ledger design: white base (#FFFFFF), navy ink (--q-ink / #0F1D35),
 * ONE yellow q-swipe focal in H1, zero cyan, zero violet, zero old-yellow.
 * Form POSTs to /api/grant.
 */

import Link from "next/link";
import { useState } from "react";
import { motion, AnimatePresence } from "framer-motion";
import Navbar from "@/app/components/Navbar";
import Footer from "@/app/components/Footer";

const TIERS = [
  {
    name: "Seed",
    credit: "$500",
    txs: "Up to 10,000 txs",
    desc: "Early-stage projects exploring gasless and agentic UX.",
    perks: ["$500 relay credit", "Priority support", "Q402 partner badge"],
    featured: false,
  },
  {
    name: "Builder",
    credit: "$2,000",
    txs: "Up to 50,000 txs",
    desc: "Live products scaling gasless and agent payments.",
    perks: ["$2,000 relay credit", "Co-marketing opportunity", "Direct Telegram line", "Custom chain config"],
    featured: true,
  },
  {
    name: "Ecosystem",
    credit: "Custom",
    txs: "Unlimited",
    desc: "Strategic partners and infrastructure builders.",
    perks: ["Custom credit pool", "Revenue share model", "Joint press release", "Board advisory access"],
    featured: false,
  },
];

const WHY = [
  {
    title: "12 chains. One integration. No migration.",
    body: "Native operations on BNB Chain, Ethereum, Mantle, Avalanche, Injective, X Layer, Stable, Monad, Scroll, Arbitrum, Base and Robinhood Chain through a single unified API. Not wrapped, not bridged. The multichain coverage that used to take months now takes an afternoon.",
  },
  {
    title: "Gasless for your users. And for their agents.",
    body: `EIP-712 and EIP-7702 mean no native-token prompts, no gas screens, no rejected transactions from empty wallets. The same rails run through an MCP server, so an AI agent can pay on its own, inside the per-transaction and daily caps you set.`,
  },
  {
    title: "We grow with what you ship.",
    body: "Recipients get co-marketing, joint launch announcements, a direct line to the core team and early access to every new chain we ship. Your transaction volume is the metric we track.",
  },
];

const CATEGORIES = ["DeFi", "GameFi", "NFT / Creator", "AI Agent", "DAO / Governance", "Infrastructure", "Social / Community", "Other"];
const CHAINS = ["BNB Chain", "Ethereum", "Avalanche", "Mantle", "Injective", "X Layer", "Stable", "Monad", "Scroll", "Arbitrum", "Multi-chain"];
const CREDITS = ["$500 (Seed)", "$2,000 (Builder)", "$5,000+", "Custom / discuss"];
const TX_RANGES = ["< 1,000 / mo", "1,000 - 10,000 / mo", "10,000 - 100,000 / mo", "100,000+ / mo"];

const rise = {
  whileInView: { opacity: 1, y: 0 },
  viewport: { amount: 0.2, once: true } as const,
  transition: { duration: 0.45, ease: [0.22, 1, 0.36, 1] as const },
};

// Section frame: sticky left index gutter + hairline top rule + content.
function Section({
  index,
  label,
  title,
  sub,
  id,
  children,
}: {
  index: string;
  label: string;
  title: React.ReactNode;
  sub?: React.ReactNode;
  id?: string;
  children: React.ReactNode;
}) {
  return (
    <section
      id={id}
      className="border-t py-14 lg:py-20 scroll-mt-20"
      style={{ borderColor: "var(--q-line)" }}
    >
      <div className="grid lg:grid-cols-[92px_1fr] gap-7 lg:gap-12">
        {/* Sticky index number in left gutter */}
        <div className="hidden lg:block">
          <div
            className="sticky top-24 font-grotesk font-semibold text-2xl"
            style={{ color: "rgba(15,29,53,0.18)" }}
          >
            {index}
          </div>
        </div>
        <div>
          <motion.div {...rise} className="mb-8">
            {/* Section kicker label */}
            <div
              className="font-mono text-[11px] uppercase tracking-[0.3em] mb-5"
              style={{ color: "var(--q-ink-62)" }}
            >
              [ {label} ]
            </div>
            <h2
              className="font-grotesk font-semibold tracking-[-0.03em] leading-[1.05] text-[clamp(1.85rem,3.8vw,2.8rem)] max-w-[34ch]"
              style={{ color: "var(--q-ink)" }}
            >
              {title}
            </h2>
            {sub && (
              <p
                className="text-[15px] mt-4 max-w-[46rem] leading-relaxed"
                style={{ color: "var(--q-ink-70)" }}
              >
                {sub}
              </p>
            )}
          </motion.div>
          {children}
        </div>
      </div>
    </section>
  );
}

function CheckIcon() {
  return (
    <svg
      viewBox="0 0 24 24"
      className="w-7 h-7"
      fill="none"
      stroke="var(--q-yellow)"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden
    >
      <circle cx="12" cy="12" r="9.5" stroke="rgba(255,218,0,0.4)" />
      <path d="M7.5 12.3l3 3 6-6.4" />
    </svg>
  );
}

export default function GrantPage() {
  const [form, setForm] = useState({
    projectName: "", website: "", email: "", telegram: "", twitter: "",
    category: "", targetChain: "", requestedCredit: "", expectedMonthlyTx: "",
    useCase: "", description: "",
  });
  const [status, setStatus] = useState<"idle" | "submitting" | "success" | "error">("idle");
  const [errorMsg, setErrorMsg] = useState("");

  function set(k: string, v: string) { setForm((f) => ({ ...f, [k]: v })); }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setStatus("submitting");
    try {
      const res = await fetch("/api/grant", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(form),
      });
      const data = await res.json();
      if (res.ok && data.success) {
        setStatus("success");
      } else {
        setErrorMsg(data.error ?? "Submission failed");
        setStatus("error");
      }
    } catch {
      setErrorMsg("Network error. Please try again.");
      setStatus("error");
    }
  }

  // Light-mode form field styles: navy-tinted background on white page
  const inputCls =
    "w-full bg-[rgba(15,29,53,0.03)] border border-[rgba(15,29,53,0.12)] rounded-[var(--q-radius-sm)] px-4 py-3 text-sm outline-none transition-colors " +
    "focus:border-[rgba(15,29,53,0.35)] focus:shadow-[0_0_0_3px_rgba(15,29,53,0.08)] " +
    "placeholder:text-[rgba(15,29,53,0.35)]";
  const inputStyle = { color: "var(--q-ink)", background: "rgba(15,29,53,0.03)" };
  const selectCls = `${inputCls} cursor-pointer appearance-none`;
  const labelCls =
    "block font-mono text-[10px] uppercase tracking-[0.16em] mb-2";
  const labelStyle = { color: "var(--q-ink-62)" };

  return (
    <>
      <Navbar />
      <main
        style={{ background: "var(--q-white)", color: "var(--q-ink)" }}
      >
        <div className="max-w-[1240px] mx-auto px-6 sm:px-8">

          {/* ── HERO ─────────────────────────────────────────────────────── */}
          <section className="pt-24 lg:pt-28 pb-6 lg:pb-8">
            <div>
              {/* Hero kicker */}
              <div
                className="font-mono text-[11px] uppercase tracking-[0.34em] mb-7"
                style={{ color: "var(--q-ink-40)" }}
              >
                [ Grant program / <strong>2026</strong> ]
              </div>

              {/* H1 — ONE q-swipe focal, yellow only here */}
              <h1
                className="font-grotesk font-semibold tracking-[-0.035em] leading-[1.0] text-[clamp(2rem,5vw,3.7rem)]"
                style={{ color: "var(--q-ink)" }}
              >
                Build on Q402.{" "}
                <span className="q-swipe">the&nbsp;gas&nbsp;is&nbsp;on&nbsp;us.</span>
              </h1>

              <p
                className="text-lg leading-relaxed mt-7 max-w-[42rem]"
                style={{ color: "var(--q-ink-70)" }}
              >
                Relay credits, hands-on support and long-term partnership for teams shipping gasless
                and agentic stablecoin payments across 12 EVM chains.
              </p>

              <div className="flex flex-wrap gap-3 mt-9">
                <Link
                  href="#apply"
                  className="group inline-flex items-center gap-2 px-6 py-3 rounded-full text-sm font-semibold font-grotesk text-white transition-colors hover:bg-[var(--q-hover-navy)]"
                  style={{ background: "var(--q-navy)", color: "var(--q-white)" }}
                >
                  Apply for a grant
                  <span className="inline-block transition-transform group-hover:translate-y-0.5" aria-hidden>
                    &darr;
                  </span>
                </Link>
                <Link
                  href="/docs"
                  className="inline-flex items-center gap-2 px-6 py-3 rounded-full text-sm font-medium font-grotesk border transition-colors hover:border-[rgba(15,29,53,0.35)]"
                  style={{ borderColor: "var(--q-line)", color: "var(--q-ink-80)" }}
                >
                  Read the docs
                </Link>
              </div>
            </div>
          </section>

          {/* ── 01 TIERS ─────────────────────────────────────────────────── */}
          <Section index="01" label="Tiers" title="Three ways in. Pick yours.">
            <div className="grid md:grid-cols-3 gap-4">
              {TIERS.map((tier) => (
                <motion.div
                  key={tier.name}
                  {...rise}
                  className="relative border rounded-[var(--q-radius-md)] p-6 flex flex-col overflow-hidden"
                  style={
                    tier.featured
                      ? {
                          background: "rgba(255,218,0,0.06)",
                          borderColor: "var(--q-navy)",
                          boxShadow: "0 4px 16px rgba(15,29,53,0.10)",
                        }
                      : {
                          background: "var(--q-white)",
                          borderColor: "var(--q-line)",
                          boxShadow: "0 1px 3px rgba(15,29,53,0.06)",
                        }
                  }
                >
                  {/* "Most popular" ribbon for featured tier */}
                  {tier.featured && (
                    <div
                      className="absolute top-[-11px] left-6 font-mono text-[10.5px] uppercase tracking-[0.08em] font-bold px-2.5 py-1 rounded-[6px]"
                      style={{ background: "var(--q-yellow)", color: "var(--q-navy)" }}
                    >
                      Most popular
                    </div>
                  )}

                  <div className="mb-4 mt-2">
                    <div
                      className="font-mono text-[10px] font-bold uppercase tracking-[0.2em] mb-2"
                      style={{ color: "var(--q-ink-62)" }}
                    >
                      {tier.name}
                    </div>
                    <div
                      className="font-grotesk text-[40px] font-bold tracking-[-0.04em] leading-none"
                      style={{ color: "var(--q-ink)" }}
                    >
                      {tier.credit}
                    </div>
                    <div
                      className="font-mono text-[11px] mt-1"
                      style={{ color: "var(--q-ink-55)" }}
                    >
                      {tier.txs}
                    </div>
                  </div>

                  <p
                    className="text-sm mb-5 leading-relaxed min-h-[44px]"
                    style={{ color: "var(--q-ink-70)" }}
                  >
                    {tier.desc}
                  </p>

                  <ul
                    className="space-y-[11px] pb-5 border-t pt-4 mt-auto"
                    style={{ borderColor: "var(--q-line-soft)" }}
                  >
                    {tier.perks.map((p) => (
                      <li
                        key={p}
                        className="flex items-center gap-2.5 text-[14px] pl-[22px] relative"
                        style={{ color: "var(--q-ink-70)" }}
                      >
                        <span
                          className="absolute left-0 top-[7px] w-[7px] h-[7px] rounded-[2px] flex-shrink-0"
                          style={{ background: "var(--q-line-strong)" }}
                          aria-hidden
                        />
                        {p}
                      </li>
                    ))}
                  </ul>

                  <div className="mt-4">
                    <Link
                      href="#apply"
                      className="w-full flex justify-center items-center gap-2 px-5 py-2.5 rounded-full text-sm font-semibold font-grotesk border transition-colors"
                      style={
                        tier.featured
                          ? {
                              background: "var(--q-navy)",
                              borderColor: "var(--q-navy)",
                              color: "var(--q-white)",
                            }
                          : {
                              background: "transparent",
                              borderColor: "var(--q-line-strong)",
                              color: "var(--q-ink)",
                            }
                      }
                    >
                      {tier.name === "Seed" && "Apply for Seed"}
                      {tier.name === "Builder" && <>Apply for Builder <span aria-hidden>&rarr;</span></>}
                      {tier.name === "Ecosystem" && "Talk to us"}
                    </Link>
                  </div>
                </motion.div>
              ))}
            </div>
          </Section>

          {/* ── 02 WHY ───────────────────────────────────────────────────── */}
          <Section
            index="02"
            label="Why build on Q402"
            title="Gas abstraction, actually solved."
            sub="On paper it is a solved problem. In production, most solutions break under edge cases, force users to acquire obscure tokens, or crumble the moment you go multichain. Q402 does not abstract the problem, it removes it."
          >
            <div className="mt-2">
              {WHY.map((w, i) => (
                <motion.div
                  key={w.title}
                  {...rise}
                  className="grid md:grid-cols-[60px_minmax(0,22rem)_1fr] gap-4 md:gap-8 py-8 border-t items-start"
                  style={{ borderColor: "var(--q-line)" }}
                >
                  {/* Ordinal number */}
                  <div
                    className="font-grotesk font-semibold leading-none text-3xl md:text-4xl font-mono"
                    style={{ color: "var(--q-ink-40)" }}
                  >
                    {String(i + 1).padStart(2, "0")}
                  </div>
                  <div
                    className="font-grotesk text-lg md:text-xl font-semibold tracking-[-0.01em] leading-snug"
                    style={{ color: "var(--q-ink)" }}
                  >
                    {w.title}
                  </div>
                  <p
                    className="text-[14.5px] leading-relaxed md:pt-0.5"
                    style={{ color: "var(--q-ink-70)" }}
                  >
                    {w.body}
                  </p>
                </motion.div>
              ))}
            </div>
          </Section>

          {/* ── 03 APPLY ─────────────────────────────────────────────────── */}
          <Section
            id="apply"
            index="03"
            label="Apply"
            title="Tell us what you are building."
            sub="We review every application within 3 to 5 business days and reach out by email or Telegram."
          >
            <div
              className="border rounded-[var(--q-radius-md)] overflow-hidden"
              style={{
                background: "var(--q-white)",
                borderColor: "var(--q-line)",
                boxShadow: "0 4px 16px rgba(15,29,53,0.08)",
              }}
            >
              <AnimatePresence mode="wait">
                {status === "success" ? (
                  <motion.div
                    key="success"
                    initial={{ opacity: 0, y: 8 }}
                    animate={{ opacity: 1, y: 0 }}
                    className="px-8 py-16 flex flex-col items-center text-center gap-4"
                  >
                    <div
                      className="w-16 h-16 rounded-full flex items-center justify-center"
                      style={{
                        background: "rgba(255,218,0,0.10)",
                        border: "1px solid rgba(255,218,0,0.35)",
                      }}
                    >
                      <CheckIcon />
                    </div>
                    <h3
                      className="font-grotesk text-xl font-semibold"
                      style={{ color: "var(--q-ink)" }}
                    >
                      Application received
                    </h3>
                    <p
                      className="text-sm max-w-md leading-relaxed"
                      style={{ color: "var(--q-ink-70)" }}
                    >
                      Thanks. We will review your application and reach out within 3 to 5 business
                      days by email or Telegram.
                    </p>
                    <Link
                      href="/"
                      className="mt-2 font-mono text-xs transition-colors hover:opacity-70"
                      style={{ color: "var(--q-ink-62)" }}
                    >
                      &larr; Back to home
                    </Link>
                  </motion.div>
                ) : (
                  <motion.form
                    key="form"
                    onSubmit={handleSubmit}
                    className="px-6 md:px-8 py-8 space-y-6"
                  >
                    {/* Row 1: Project name + Website */}
                    <div className="grid sm:grid-cols-2 gap-4">
                      <div>
                        <label className={labelCls} style={labelStyle}>
                          Project name <span style={{ color: "var(--q-ink-40)" }}>*</span>
                        </label>
                        <input
                          className={inputCls}
                          style={inputStyle}
                          placeholder="Acme Pay"
                          value={form.projectName}
                          onChange={(e) => set("projectName", e.target.value)}
                          required
                        />
                      </div>
                      <div>
                        <label className={labelCls} style={labelStyle}>
                          Website / GitHub
                        </label>
                        <input
                          className={inputCls}
                          style={inputStyle}
                          placeholder="github.com/acme"
                          value={form.website}
                          onChange={(e) => set("website", e.target.value)}
                        />
                      </div>
                    </div>

                    {/* Row 2: Email + Telegram + Twitter */}
                    <div className="grid sm:grid-cols-3 gap-4">
                      <div>
                        <label className={labelCls} style={labelStyle}>
                          Email <span style={{ color: "var(--q-ink-40)" }}>*</span>
                        </label>
                        <input
                          type="email"
                          className={inputCls}
                          style={inputStyle}
                          placeholder="you@acme.xyz"
                          value={form.email}
                          onChange={(e) => set("email", e.target.value)}
                          required
                        />
                      </div>
                      <div>
                        <label className={labelCls} style={labelStyle}>
                          Telegram
                        </label>
                        <input
                          className={inputCls}
                          style={inputStyle}
                          placeholder="@handle"
                          value={form.telegram}
                          onChange={(e) => set("telegram", e.target.value)}
                        />
                      </div>
                      <div>
                        <label className={labelCls} style={labelStyle}>
                          Twitter / X
                        </label>
                        <input
                          className={inputCls}
                          style={inputStyle}
                          placeholder="@acme"
                          value={form.twitter}
                          onChange={(e) => set("twitter", e.target.value)}
                        />
                      </div>
                    </div>

                    {/* Row 3: Category + Target chain + Credit */}
                    <div className="grid sm:grid-cols-3 gap-4">
                      <div>
                        <label className={labelCls} style={labelStyle}>
                          Category <span style={{ color: "var(--q-ink-40)" }}>*</span>
                        </label>
                        <div className="relative">
                          <select
                            className={selectCls}
                            style={{ ...inputStyle }}
                            value={form.category}
                            onChange={(e) => set("category", e.target.value)}
                            required
                          >
                            <option value="">Select...</option>
                            {CATEGORIES.map((c) => (
                              <option key={c} value={c}>{c}</option>
                            ))}
                          </select>
                          <span
                            className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 text-xs"
                            style={{ color: "var(--q-ink-40)" }}
                            aria-hidden
                          >
                            &#9662;
                          </span>
                        </div>
                      </div>
                      <div>
                        <label className={labelCls} style={labelStyle}>
                          Target chain <span style={{ color: "var(--q-ink-40)" }}>*</span>
                        </label>
                        <div className="relative">
                          <select
                            className={selectCls}
                            style={{ ...inputStyle }}
                            value={form.targetChain}
                            onChange={(e) => set("targetChain", e.target.value)}
                            required
                          >
                            <option value="">Select...</option>
                            {CHAINS.map((c) => (
                              <option key={c} value={c}>{c}</option>
                            ))}
                          </select>
                          <span
                            className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 text-xs"
                            style={{ color: "var(--q-ink-40)" }}
                            aria-hidden
                          >
                            &#9662;
                          </span>
                        </div>
                      </div>
                      <div>
                        <label className={labelCls} style={labelStyle}>
                          Credit requested <span style={{ color: "var(--q-ink-40)" }}>*</span>
                        </label>
                        <div className="relative">
                          <select
                            className={selectCls}
                            style={{ ...inputStyle }}
                            value={form.requestedCredit}
                            onChange={(e) => set("requestedCredit", e.target.value)}
                            required
                          >
                            <option value="">Select...</option>
                            {CREDITS.map((c) => (
                              <option key={c} value={c}>{c}</option>
                            ))}
                          </select>
                          <span
                            className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 text-xs"
                            style={{ color: "var(--q-ink-40)" }}
                            aria-hidden
                          >
                            &#9662;
                          </span>
                        </div>
                      </div>
                    </div>

                    {/* Row 4: Expected monthly txs */}
                    <div>
                      <label className={labelCls} style={labelStyle}>
                        Expected monthly transactions <span style={{ color: "var(--q-ink-40)" }}>*</span>
                      </label>
                      <div className="relative">
                        <select
                          className={selectCls}
                          style={{ ...inputStyle }}
                          value={form.expectedMonthlyTx}
                          onChange={(e) => set("expectedMonthlyTx", e.target.value)}
                          required
                        >
                          <option value="">Select...</option>
                          {TX_RANGES.map((r) => (
                            <option key={r} value={r}>{r}</option>
                          ))}
                        </select>
                        <span
                          className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 text-xs"
                          style={{ color: "var(--q-ink-40)" }}
                          aria-hidden
                        >
                          &#9662;
                        </span>
                      </div>
                    </div>

                    {/* Row 5: Use case (one-liner) */}
                    <div>
                      <label className={labelCls} style={labelStyle}>
                        How will you use gasless payments?{" "}
                        <span style={{ color: "var(--q-ink-40)" }}>*</span>
                      </label>
                      <input
                        className={inputCls}
                        style={inputStyle}
                        placeholder="One line on the flow you want to make gasless"
                        value={form.useCase}
                        onChange={(e) => set("useCase", e.target.value)}
                        required
                      />
                    </div>

                    {/* Row 6: Project description */}
                    <div>
                      <label className={labelCls} style={labelStyle}>
                        Tell us about your project{" "}
                        <span style={{ color: "var(--q-ink-40)" }}>*</span>
                      </label>
                      <textarea
                        className={`${inputCls} resize-none`}
                        style={inputStyle}
                        rows={4}
                        placeholder="What are you building, and where are you today?"
                        value={form.description}
                        onChange={(e) => set("description", e.target.value)}
                        required
                      />
                    </div>

                    {/* Error state */}
                    {status === "error" && (
                      <div
                        className="rounded-[var(--q-radius-sm)] px-4 py-3 text-sm"
                        style={{
                          background: "rgba(180,35,24,0.06)",
                          border: "1px solid rgba(180,35,24,0.22)",
                          color: "var(--q-err)",
                        }}
                      >
                        {errorMsg}
                      </div>
                    )}

                    {/* Submit */}
                    <button
                      type="submit"
                      disabled={status === "submitting"}
                      className="w-full py-4 rounded-full font-semibold text-sm font-grotesk transition-colors disabled:opacity-60 flex items-center justify-center gap-2"
                      style={{ background: "var(--q-navy)", color: "var(--q-white)" }}
                    >
                      {status === "submitting" ? (
                        <>
                          <svg
                            className="animate-spin w-4 h-4"
                            viewBox="0 0 24 24"
                            fill="none"
                            aria-hidden
                          >
                            <circle
                              cx="12"
                              cy="12"
                              r="10"
                              stroke="currentColor"
                              strokeWidth="3"
                              strokeOpacity="0.2"
                            />
                            <path
                              d="M12 2a10 10 0 0 1 10 10"
                              stroke="currentColor"
                              strokeWidth="3"
                              strokeLinecap="round"
                            />
                          </svg>
                          Submitting...
                        </>
                      ) : (
                        <>
                          Submit application
                          <span aria-hidden>&rarr;</span>
                        </>
                      )}
                    </button>

                    <p
                      className="text-center text-xs"
                      style={{ color: "var(--q-ink-62)" }}
                    >
                      Questions? Reach out at{" "}
                      <a
                        href="mailto:business@quackai.ai"
                        className="transition-opacity hover:opacity-70"
                        style={{ color: "var(--q-ink-80)" }}
                      >
                        business@quackai.ai
                      </a>
                    </p>
                  </motion.form>
                )}
              </AnimatePresence>
            </div>
          </Section>

        </div>
      </main>
      <Footer />
    </>
  );
}
