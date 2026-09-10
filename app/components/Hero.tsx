"use client";

/**
 * Hero — Direction A "Ledger" white-base design.
 *
 * White background, navy ink (#0F1D35), single yellow accent via q-swipe on
 * "stablecoin rails." in the H1. Two-column layout at 900px+: copy on the
 * left, live stats card on the right. Stats fetched client-side from
 * /api/stats/public; placeholders shown while loading or on error.
 */

import { useEffect, useState } from "react";
import Link from "next/link";

interface StatsData {
  totalSettlements: number;
  payingWallets: number;
  volumeSettledUsd: number;
  asOf: string;
}

function formatUsd(value: number): string {
  if (value >= 1_000_000) {
    return `$${(value / 1_000_000).toFixed(1)}M`;
  }
  if (value >= 1_000) {
    return `$${(value / 1_000).toFixed(0)}K`;
  }
  return `$${value.toLocaleString()}`;
}

function formatDate(iso: string): string {
  try {
    const d = new Date(iso);
    return d.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });
  } catch {
    return iso;
  }
}

export default function Hero() {
  const [stats, setStats] = useState<StatsData | null>(null);
  const [statsError, setStatsError] = useState(false);

  useEffect(() => {
    fetch("/api/stats/public")
      .then((res) => {
        if (!res.ok) throw new Error("non-2xx");
        return res.json();
      })
      .then((data: StatsData) => setStats(data))
      .catch(() => setStatsError(true));
  }, []);

  const dash = "—";
  // Field names match the live /api/stats/public payload (uniquePayers,
  // totalVolumeUsd). Every read is guarded: a missing or non-numeric field
  // degrades to the dash — the stats card must never throw.
  const asNum = (v: unknown): number | null =>
    typeof v === "number" && Number.isFinite(v) ? v : null;
  const raw = stats as Record<string, unknown> | null;
  const settlementsNum = asNum(raw?.totalSettlements);
  const walletsNum = asNum(raw?.uniquePayers) ?? asNum(raw?.payingWallets);
  const volumeNum = asNum(raw?.totalVolumeUsd) ?? asNum(raw?.volumeSettledUsd);
  const settlementsDisplay = settlementsNum !== null ? settlementsNum.toLocaleString() : dash;
  const walletsDisplay = walletsNum !== null ? walletsNum.toLocaleString() : dash;
  const volumeDisplay = volumeNum !== null ? formatUsd(volumeNum) : dash;
  const asOfDisplay =
    typeof raw?.asOf === "string" ? formatDate(raw.asOf as string) : null;

  return (
    <section
      style={{
        paddingTop: "80px",
        background: "var(--q-white, #FFFFFF)",
        color: "var(--q-ink, #0F1D35)",
      }}
    >
      <div
        className="mx-auto px-6"
        style={{ maxWidth: "1200px" }}
      >
        {/* Eyebrow pill */}
        <div
          className="hero-rise"
          style={{ marginBottom: "32px" }}
        >
          <span
            style={{
              display: "inline-flex",
              alignItems: "center",
              gap: "8px",
              padding: "6px 14px",
              borderRadius: "999px",
              border: "1px solid rgba(15,29,53,0.15)",
              background: "rgba(15,29,53,0.04)",
              fontSize: "12px",
              fontWeight: 600,
              color: "var(--q-ink, #0F1D35)",
              letterSpacing: "0.04em",
            }}
          >
            <span
              aria-hidden
              style={{
                width: "7px",
                height: "7px",
                borderRadius: "50%",
                background: "var(--q-ink, #0F1D35)",
                flexShrink: 0,
              }}
            />
            Mainnet · 12 chains live
          </span>
        </div>

        {/* Two-column grid: left copy, right stats card */}
        <div
          style={{
            display: "grid",
            gridTemplateColumns: "minmax(0, 1fr)",
            gap: "48px",
            alignItems: "start",
          }}
          className="hero-grid"
        >
          {/* ── LEFT: copy block ── */}
          <div>
            {/* H1 */}
            <h1
              className="hero-rise"
              style={{
                fontWeight: 800,
                fontSize: "clamp(1.875rem, 8.5vw, 3.75rem)",
                lineHeight: 1.12,
                letterSpacing: "-0.03em",
                color: "var(--q-ink, #0F1D35)",
                textWrap: "balance",
                maxWidth: "16ch",
                marginBottom: "24px",
                animationDelay: "0.1s",
              }}
            >
              The&nbsp;final&nbsp;layer&nbsp;for
              <br />
              <span className="q-swipe">stablecoin&nbsp;rails.</span>
            </h1>

            {/* Sub */}
            <p
              className="hero-rise"
              style={{
                fontSize: "clamp(1rem, 1.5vw, 1.125rem)",
                lineHeight: 1.65,
                color: "rgba(15,29,53,0.65)",
                maxWidth: "52ch",
                marginBottom: "32px",
                animationDelay: "0.2s",
              }}
            >
              Zero gas. Twelve EVM chains. Your users pay in{" "}
              <strong style={{ fontWeight: 700, color: "var(--q-ink, #0F1D35)" }}>
                USDC, USDT, or RLUSD
              </strong>{" "}
              — Q402 covers the rest.
            </p>

            {/* CTAs */}
            <div
              className="hero-rise"
              style={{
                display: "flex",
                flexWrap: "wrap",
                gap: "12px",
                marginBottom: "28px",
                animationDelay: "0.3s",
              }}
            >
              {/* Primary */}
              <a
                href="#contact"
                style={{
                  display: "inline-flex",
                  alignItems: "center",
                  padding: "12px 28px",
                  borderRadius: "999px",
                  background: "var(--q-ink, #0F1D35)",
                  color: "#FFFFFF",
                  fontWeight: 700,
                  fontSize: "14px",
                  textDecoration: "none",
                  transition: "opacity 0.15s",
                }}
                onMouseEnter={(e) => (e.currentTarget.style.opacity = "0.85")}
                onMouseLeave={(e) => (e.currentTarget.style.opacity = "1")}
              >
                Talk to us
              </a>

              {/* Secondary */}
              <Link
                href="/docs"
                style={{
                  display: "inline-flex",
                  alignItems: "center",
                  padding: "12px 28px",
                  borderRadius: "999px",
                  border: "1.5px solid var(--q-ink, #0F1D35)",
                  color: "var(--q-ink, #0F1D35)",
                  fontWeight: 600,
                  fontSize: "14px",
                  textDecoration: "none",
                  background: "transparent",
                  transition: "background 0.15s",
                }}
                onMouseEnter={(e) =>
                  (e.currentTarget.style.background = "rgba(15,29,53,0.05)")
                }
                onMouseLeave={(e) =>
                  (e.currentTarget.style.background = "transparent")
                }
              >
                View docs
              </Link>
            </div>

            {/* Proof row */}
            <div
              className="hero-rise"
              style={{
                display: "flex",
                flexWrap: "wrap",
                alignItems: "center",
                gap: "6px",
                fontSize: "12px",
                color: "rgba(15,29,53,0.5)",
                fontWeight: 500,
                marginBottom: "40px",
                animationDelay: "0.38s",
              }}
            >
              {["Gasless settlement", "EIP-712 + EIP-7702", "MCP-native"].map(
                (label, i) => (
                  <span key={label} style={{ display: "inline-flex", alignItems: "center", gap: "6px" }}>
                    {i > 0 && (
                      <span
                        aria-hidden
                        style={{
                          width: "3px",
                          height: "3px",
                          borderRadius: "50%",
                          background: "rgba(15,29,53,0.3)",
                          flexShrink: 0,
                        }}
                      />
                    )}
                    {label}
                  </span>
                )
              )}
            </div>

            {/* Backed by marquee */}
            <div
              className="hero-rise"
              style={{ animationDelay: "0.46s" }}
            >
              <p
                style={{
                  fontSize: "11px",
                  fontWeight: 600,
                  color: "rgba(15,29,53,0.4)",
                  letterSpacing: "0.06em",
                  textTransform: "uppercase",
                  marginBottom: "10px",
                }}
              >
                Backed by
              </p>
              <div
                className="q-marquee-wrap q-marquee-fade"
                aria-label="Investors"
              >
                <div className="q-marquee-track">
                  {/* Repeated twice for seamless loop */}
                  {[0, 1].map((pass) => (
                    <span key={pass} style={{ display: "contents" }}>
                      <span className="q-inv-chip">
                        {/* eslint-disable-next-line @next/next/no-img-element */}
                        <img src="/marks/animoca.navy.png" alt="Animoca Brands" />
                      </span>
                      <span className="q-inv-chip">
                        {/* eslint-disable-next-line @next/next/no-img-element */}
                        <img src="/marks/kenetic.navy.png" alt="Kenetic Capital" />
                      </span>
                      <span className="q-inv-chip">
                        {/* eslint-disable-next-line @next/next/no-img-element */}
                        <img src="/marks/carv.navy.png" alt="CARV Labs" />
                      </span>
                      <span className="q-inv-chip">
                        {/* eslint-disable-next-line @next/next/no-img-element */}
                        <img src="/marks/skyland.navy.png" alt="Skyland Ventures" />
                      </span>
                      <span
                        className="q-inv-chip"
                        style={{
                          fontSize: "12px",
                          fontWeight: 600,
                          color: "rgba(15,29,53,0.45)",
                          padding: "6px 14px",
                        }}
                      >
                        and others
                      </span>
                    </span>
                  ))}
                </div>
              </div>
            </div>
          </div>

          {/* ── RIGHT: live stats card ── */}
          <div
            className="hero-rise q-stat-card"
            style={{ animationDelay: "0.25s" }}
          >
            {/* Card eyebrow */}
            <p
              style={{
                fontSize: "11px",
                fontWeight: 700,
                letterSpacing: "0.08em",
                textTransform: "uppercase",
                color: "rgba(15,29,53,0.45)",
                marginBottom: "12px",
              }}
            >
              Settlements to date
            </p>

            {/* Big number */}
            <div
              style={{
                fontSize: "clamp(2.8rem, 5vw, 3.6rem)",
                fontWeight: 800,
                letterSpacing: "-0.03em",
                lineHeight: 1,
                color: "var(--q-ink, #0F1D35)",
                marginBottom: "6px",
              }}
            >
              {settlementsDisplay}
            </div>

            {/* As of date */}
            {asOfDisplay && (
              <p
                style={{
                  fontSize: "12px",
                  color: "rgba(15,29,53,0.4)",
                  marginBottom: "28px",
                }}
              >
                As of {asOfDisplay}
              </p>
            )}
            {!asOfDisplay && (
              <div style={{ marginBottom: "28px" }} />
            )}

            {/* Stat rows */}
            <div
              style={{
                display: "flex",
                flexDirection: "column",
                gap: "0",
              }}
            >
              {[
                { label: "Paying wallets", value: walletsDisplay },
                { label: "Volume settled", value: volumeDisplay },
              ].map((row, i) => (
                <div
                  key={row.label}
                  style={{
                    display: "flex",
                    justifyContent: "space-between",
                    alignItems: "center",
                    padding: "14px 0",
                    borderTop: i === 0 ? "1px solid rgba(15,29,53,0.1)" : "1px solid rgba(15,29,53,0.1)",
                  }}
                >
                  <span
                    style={{
                      fontSize: "13px",
                      color: "rgba(15,29,53,0.55)",
                      fontWeight: 500,
                    }}
                  >
                    {row.label}
                  </span>
                  <span
                    style={{
                      fontSize: "15px",
                      fontWeight: 700,
                      color: "var(--q-ink, #0F1D35)",
                    }}
                  >
                    {row.value}
                  </span>
                </div>
              ))}

              {/* Chains live — badge */}
              <div
                style={{
                  display: "flex",
                  justifyContent: "space-between",
                  alignItems: "center",
                  padding: "14px 0",
                  borderTop: "1px solid rgba(15,29,53,0.1)",
                }}
              >
                <span
                  style={{
                    fontSize: "13px",
                    color: "rgba(15,29,53,0.55)",
                    fontWeight: 500,
                  }}
                >
                  Chains live
                </span>
                <span
                  style={{
                    display: "inline-flex",
                    alignItems: "center",
                    justifyContent: "center",
                    padding: "3px 10px",
                    borderRadius: "999px",
                    background: "var(--q-ink, #0F1D35)",
                    color: "#FFFFFF",
                    fontSize: "13px",
                    fontWeight: 700,
                  }}
                >
                  12
                </span>
              </div>
            </div>
          </div>
        </div>

        {/* Bottom padding */}
        <div style={{ paddingBottom: "80px" }} />
      </div>

      {/* Responsive grid breakpoint */}
      <style>{`
        @media (min-width: 900px) {
          .hero-grid {
            grid-template-columns: minmax(0, 1fr) minmax(0, 1fr) !important;
          }
          section {
            padding-top: 88px !important;
          }
        }
      `}</style>
    </section>
  );
}
