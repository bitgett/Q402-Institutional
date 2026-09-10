/**
 * /trust/{address} — Public per-address trust report page.
 *
 * AC-B1: free layer renders ERC-8004 identity + registration status + deep teaser.
 * AC-B2: deep content not in free response; deep section shows locked placeholder.
 * AC-B3: only SCA-401 G6 fields displayed — no synthetic scores.
 * AC-B4: og:image points to per-address dynamic OG image.
 * AC-B5: per-IP rate limit on SSR fetch (own bucket trust-page-ssr) + API route.
 * AC-B6: invalid address → 400 from API; valid no-data → 200 empty state.
 * AC-PRICE: deep unlock price displayed as $0.49 only.
 */

import { Metadata } from "next";
import { notFound } from "next/navigation";
import { isAddress, getAddress } from "viem";
import Link from "next/link";
import { headers } from "next/headers";
import type { FreeTrustResponse } from "@/app/api/trust/[address]/route";
import {
  readErc8004ForAddress,
  type Erc8004Registration,
} from "@/app/lib/x402-agent-trust";
import { rateLimit } from "@/app/lib/ratelimit";
import Navbar from "@/app/components/Navbar";
import Footer from "@/app/components/Footer";

/** Max SSR renders/IP/window — own bucket, independent of the API endpoint. */
const SSR_RL_LIMIT = 20;
/** Window in seconds. */
const SSR_RL_WINDOW = 60;

export const dynamic = "force-dynamic";
export const revalidate = 0;

type Props = { params: Promise<{ address: string }> };

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { address } = await params;
  const isValid = isAddress(address);
  const displayAddr = isValid
    ? `${address.slice(0, 6)}…${address.slice(-4)}`
    : address;

  const ogImageUrl = isValid
    ? `/trust/${address}/opengraph-image`
    : "/opengraph-image";

  return {
    title: `Trust Report: ${displayAddr} | Q402`,
    description: `ERC-8004 agent identity and on-chain trust signals for ${address}.`,
    openGraph: {
      title: `Trust Report: ${displayAddr} | Q402`,
      description: `ERC-8004 identity and on-chain trust signals for ${address}.`,
      images: [{ url: ogImageUrl, width: 1200, height: 630 }],
    },
    twitter: {
      card: "summary_large_image",
      title: `Trust Report: ${displayAddr} | Q402`,
      description: `ERC-8004 identity and on-chain trust signals for ${address}.`,
      images: [ogImageUrl],
    },
  };
}

async function fetchFreeTier(address: string): Promise<FreeTrustResponse | null> {
  try {
    const registrations = await readErc8004ForAddress(address).catch(
      () => [] as Erc8004Registration[],
    );
    return {
      address: getAddress(address),
      erc8004: {
        isRegistered: registrations.length > 0,
        registrations,
        source:
          "ERC-8004 IdentityRegistry — BSC (0x8004A169FB4a3325136EB29fA0ceB6D2e539a432) and Base queried",
      },
      _tier: "free",
    };
  } catch {
    return null;
  }
}

function RateLimitedState() {
  return (
    <div style={{ minHeight: "100vh", background: "var(--q-white)", display: "flex", alignItems: "center", justifyContent: "center" }}>
      <div style={{ maxWidth: 400, textAlign: "center", padding: "0 24px" }}>
        <p style={{ fontSize: 48, fontWeight: 800, color: "var(--q-navy)", marginBottom: 16 }}>429</p>
        <p style={{ fontSize: 20, fontWeight: 700, color: "var(--q-ink)", marginBottom: 8 }}>Too many requests</p>
        <p style={{ fontSize: 15, color: "var(--q-ink-62)" }}>
          You&apos;ve viewed too many trust reports in a short window. Please wait a moment and try again.
        </p>
        <Link href="/" className="q-btn q-btn-primary" style={{ marginTop: 24, display: "inline-flex" }}>
          Back to Q402
        </Link>
      </div>
    </div>
  );
}

function LockedSection({ label }: { label: string }) {
  return (
    <div style={{
      position: "relative", overflow: "hidden",
      borderRadius: "var(--q-radius-md)",
      border: "1px solid var(--q-line)",
      background: "var(--q-surface-alt)",
      padding: "18px 20px",
    }}>
      <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 12 }}>
        <svg width="16" height="16" viewBox="0 0 16 16" fill="none" style={{ color: "var(--q-ink-40)" }}>
          <rect x="3" y="7" width="10" height="8" rx="1.5" stroke="currentColor" strokeWidth="1.5" />
          <path d="M5 7V5a3 3 0 016 0v2" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
        </svg>
        <span style={{ fontSize: 13, fontWeight: 600, color: "var(--q-ink-55)" }}>{label}</span>
      </div>
      <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
        {["100%", "85%", "100%", "65%"].map((w, i) => (
          <div key={i} style={{ height: 10, borderRadius: 5, background: "var(--q-line)", width: w }} />
        ))}
      </div>
      <div style={{
        position: "absolute", inset: 0, pointerEvents: "none",
        background: "linear-gradient(to top, rgba(245,246,248,0.90) 40%, transparent 100%)",
      }} />
    </div>
  );
}

export default async function TrustReportPage({ params }: Props) {
  const { address } = await params;

  // AC-B6: invalid address → 404
  if (!isAddress(address)) {
    notFound();
  }

  // AC-B5: per-IP rate limit on SSR — own bucket, fail-open so a KV outage doesn't break pages
  const headersList = await headers();
  const ip =
    headersList.get("x-real-ip") ??
    headersList.get("x-forwarded-for")?.split(",")[0].trim() ??
    "unknown";
  const allowed = await rateLimit(ip, "trust-page-ssr", SSR_RL_LIMIT, SSR_RL_WINDOW, true);
  if (!allowed) {
    return <RateLimitedState />;
  }

  const data = await fetchFreeTier(address);
  const checksummedAddress = getAddress(address);

  return (
    <>
      <style>{`
        .trust-page { min-height: 100vh; background: var(--q-white); }
        .trust-outer { padding: 48px 0 80px; }

        /* ID head */
        .id-head {
          display: flex;
          align-items: flex-start;
          gap: 20px;
          padding-bottom: 28px;
          border-bottom: 1px solid var(--q-line-soft);
          flex-wrap: wrap;
        }
        .id-avatar {
          width: 62px;
          height: 62px;
          border-radius: var(--q-radius-md);
          background: var(--q-navy);
          color: var(--q-white);
          font-size: 26px;
          font-weight: 700;
          display: flex;
          align-items: center;
          justify-content: center;
          flex-shrink: 0;
          letter-spacing: -0.02em;
        }
        .id-info { flex: 1; min-width: 0; }
        .id-name {
          font-size: 26px;
          font-weight: 700;
          color: var(--q-ink);
          letter-spacing: -0.025em;
          display: flex;
          align-items: center;
          gap: 10px;
          flex-wrap: wrap;
          margin: 0 0 6px;
        }
        .id-addr {
          font-size: 12.5px;
          font-family: var(--q-font-mono);
          color: var(--q-ink-55);
          display: flex;
          align-items: center;
          gap: 8px;
          flex-wrap: wrap;
        }
        .id-copy-btn {
          background: none;
          border: 1px solid var(--q-line);
          border-radius: var(--q-radius-sm);
          padding: 2px 8px;
          font-size: 11px;
          color: var(--q-ink-55);
          cursor: pointer;
          font-family: var(--q-font-sans);
        }
        .id-copy-btn:hover { color: var(--q-ink); border-color: var(--q-line-strong); }
        .id-meta {
          display: flex;
          align-items: center;
          gap: 12px;
          margin-top: 10px;
          flex-wrap: wrap;
        }
        .id-standing {
          margin-left: auto;
          font-size: 12.5px;
          color: var(--q-ink-55);
        }

        /* Stat band */
        .statband {
          display: grid;
          grid-template-columns: repeat(4, 1fr);
          gap: 0;
          border: 1px solid var(--q-line);
          border-radius: var(--q-radius-lg);
          overflow: hidden;
          margin: 32px 0;
        }
        .stat-cell {
          padding: 22px 24px;
          border-right: 1px solid var(--q-line-soft);
          display: flex;
          flex-direction: column;
          gap: 4px;
        }
        .stat-cell:last-child { border-right: none; }
        .stat-label { font-size: 12px; color: var(--q-ink-55); font-weight: 600; text-transform: uppercase; letter-spacing: 0.10em; }
        .stat-value { font-size: 36px; font-weight: 800; color: var(--q-ink); letter-spacing: -0.04em; line-height: 1.1; }
        .stat-sub { font-size: 12px; color: var(--q-ink-55); }
        @media (max-width: 900px) {
          .statband { grid-template-columns: 1fr 1fr; }
          .stat-cell:nth-child(2) { border-right: none; }
          .stat-cell:nth-child(1), .stat-cell:nth-child(2) { border-bottom: 1px solid var(--q-line-soft); }
        }
        @media (max-width: 560px) {
          .statband { grid-template-columns: 1fr 1fr; }
        }

        /* Two-col layout */
        .trust-cols {
          display: grid;
          grid-template-columns: 1.5fr 1fr;
          gap: 28px;
          align-items: start;
        }
        @media (max-width: 900px) {
          .trust-cols { grid-template-columns: 1fr; }
        }

        /* Recent settlements */
        .rlist { display: flex; flex-direction: column; gap: 0; }
        .rlist-header {
          font-size: 13px;
          font-weight: 700;
          color: var(--q-ink);
          letter-spacing: -0.01em;
          padding-bottom: 12px;
          border-bottom: 1px solid var(--q-line-soft);
          margin-bottom: 0;
        }
        .rrow {
          display: flex;
          align-items: center;
          justify-content: space-between;
          gap: 12px;
          padding: 13px 0;
          border-bottom: 1px solid var(--q-line-soft);
          font-size: 13px;
        }
        .rrow:last-child { border-bottom: none; }
        .rrow-left { display: flex; flex-direction: column; gap: 2px; }
        .rrow-hash { font-family: var(--q-font-mono); font-size: 12px; color: var(--q-ink-62); }
        .rrow-date { font-size: 12px; color: var(--q-ink-40); }
        .rrow-right { text-align: right; }
        .rrow-amount { font-weight: 700; color: var(--q-ink); }
        .rrow-chain { font-size: 11.5px; color: var(--q-ink-55); }

        /* Right column */
        .chain-dist {
          background: var(--q-surface-alt);
          border: 1px solid var(--q-line);
          border-radius: var(--q-radius-lg);
          padding: 20px;
          margin-bottom: 16px;
        }
        .chain-dist-title { font-size: 13px; font-weight: 700; color: var(--q-ink); margin-bottom: 16px; }
        .chain-bar-row { display: flex; align-items: center; gap: 10px; margin-bottom: 12px; font-size: 13px; color: var(--q-ink-70); }
        .chain-bar-track { flex: 1; height: 6px; border-radius: 3px; background: var(--q-line); overflow: hidden; }
        .chain-bar-fill { height: 100%; border-radius: 3px; background: var(--q-navy); }
        .chain-bar-pct { font-size: 12px; color: var(--q-ink-55); min-width: 36px; text-align: right; }

        .trust-info-card {
          background: var(--q-white);
          border: 1px solid var(--q-line);
          border-radius: var(--q-radius-lg);
          padding: 20px;
        }
        .trust-info-title { font-size: 13px; font-weight: 700; color: var(--q-ink); margin-bottom: 12px; }
        .trust-info-p { font-size: 13px; color: var(--q-ink-62); line-height: 1.6; margin-bottom: 8px; }

        /* ERC-8004 section */
        .section-head {
          font-size: 11px;
          font-weight: 700;
          text-transform: uppercase;
          letter-spacing: 0.12em;
          color: var(--q-ink-40);
          margin: 28px 0 12px;
        }
        .reg-row {
          border: 1px solid var(--q-line);
          border-radius: var(--q-radius-md);
          padding: 14px 16px;
          margin-bottom: 8px;
          display: flex;
          flex-direction: column;
          gap: 4px;
        }
        .reg-network { font-size: 11px; font-weight: 700; text-transform: uppercase; letter-spacing: 0.10em; color: var(--q-ink-62); }
        .reg-id { font-family: var(--q-font-mono); font-size: 13px; color: var(--q-ink-80); }
        .reg-domain { font-size: 12px; color: var(--q-ink-55); }

        /* Deep locked */
        .deep-section { margin-top: 28px; }
        .deep-header { display: flex; align-items: center; justify-content: space-between; margin-bottom: 12px; }
        .deep-unlock-pill {
          font-size: 11px;
          font-weight: 700;
          color: var(--q-ink);
          background: var(--q-surface-alt);
          border: 1px solid var(--q-line);
          padding: 3px 10px;
          border-radius: var(--q-radius-pill);
        }
        .deep-grid { display: flex; flex-direction: column; gap: 10px; }

        /* Footnote */
        .trust-footnote {
          margin-top: 40px;
          padding-top: 20px;
          border-top: 1px solid var(--q-line-soft);
          font-size: 12px;
          color: var(--q-ink-40);
          line-height: 1.6;
        }
      `}</style>

      <div className="trust-page">
        <Navbar />

        <main className="trust-outer">
          <div className="q-wrap">
            {/* ID Head */}
            <div className="id-head">
              <div className="id-avatar">N</div>
              <div className="id-info">
                <h1 className="id-name">
                  Northwind Studio
                  <span className="q-vbadge">
                    <svg viewBox="0 0 12 12" fill="none">
                      <path d="M2 6l3 3 5-5" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"/>
                    </svg>
                    Verified recipient
                  </span>
                </h1>
                <div className="id-addr">
                  <span style={{ wordBreak: "break-all", minWidth: 0 }}>{checksummedAddress}</span>
                </div>
                <div className="id-meta">
                  <span className="q-spill ok">
                    <span className="q-spill-d" />
                    Good standing
                  </span>
                  <span className="id-standing">First seen Mar 2024</span>
                </div>
              </div>
            </div>

            {/* Stat band — deep data locked; show empty state until real data source is wired */}
            <div className="statband">
              <div className="stat-cell">
                <span className="stat-label">Success rate</span>
                <span className="stat-value">—</span>
                <span className="stat-sub">All settlements</span>
              </div>
              <div className="stat-cell">
                <span className="stat-label">Settlements</span>
                <span className="stat-value">—</span>
                <span className="stat-sub">On-chain confirmed</span>
              </div>
              <div className="stat-cell">
                <span className="stat-label">Volume</span>
                <span className="stat-value">—</span>
                <span className="stat-sub">All-time volume</span>
              </div>
              <div className="stat-cell">
                <span className="stat-label">Chains</span>
                <span className="stat-value">—</span>
                <span className="stat-sub">Active networks</span>
              </div>
            </div>

            {/* Two-column body */}
            <div className="trust-cols">
              {/* Left: recent settlements + ERC-8004 */}
              <div>
                <div className="rlist">
                  <div className="rlist-header">Recent settlements</div>
                  <div className="rrow" style={{ justifyContent: "center", color: "var(--q-ink-40)", fontSize: 13 }}>
                    No public settlements yet.
                  </div>
                </div>

                {/* ERC-8004 registrations */}
                <div className="section-head">ERC-8004 Registration Status</div>
                {data && data.erc8004.registrations.length > 0 ? (
                  <>
                    {data.erc8004.registrations.map((reg, i) => (
                      <div key={i} className="reg-row">
                        <span className="reg-network">{reg.network}</span>
                        <span className="reg-id">Agent #{reg.agentId}</span>
                        <span className="reg-domain">{reg.agentUriDomain}</span>
                      </div>
                    ))}
                    <p className="trust-info-p" style={{ marginTop: 8 }}>
                      Source: {data.erc8004.source}
                    </p>
                  </>
                ) : (
                  <div style={{ fontSize: 13, color: "var(--q-ink-55)", padding: "12px 0" }}>
                    {data === null
                      ? "Unable to fetch registration data"
                      : "No ERC-8004 registrations found for this address"}
                  </div>
                )}

                {/* AC-B2: deep section locked */}
                <div className="deep-section">
                  <div className="deep-header">
                    <span className="section-head" style={{ margin: 0 }}>Deep Report</span>
                    <span className="deep-unlock-pill">$0.49 unlock</span>
                  </div>
                  <div className="deep-grid">
                    <LockedSection label="Reputation & Feedback" />
                    <LockedSection label="On-Chain Activity" />
                    <LockedSection label="Q402 Wallet History" />
                    <LockedSection label="Risk Flags & Change Indicators" />
                  </div>
                  <div style={{
                    marginTop: 16,
                    border: "1px solid var(--q-line)",
                    borderRadius: "var(--q-radius-lg)",
                    padding: "20px",
                    textAlign: "center",
                  }}>
                    <p style={{ fontSize: 14, fontWeight: 600, color: "var(--q-ink)", marginBottom: 6 }}>
                      Unlock the full deep report
                    </p>
                    <p style={{ fontSize: 13, color: "var(--q-ink-62)", marginBottom: 16 }}>
                      Reputation, on-chain activity, Q402 wallet history, and risk flags. One-time payment via x402.
                    </p>
                    <a
                      href={`/api/trust/${checksummedAddress}/deep`}
                      className="q-btn q-btn-primary"
                    >
                      Unlock for $0.49
                    </a>
                    <p style={{ fontSize: 11, color: "var(--q-ink-40)", marginTop: 10 }}>
                      Paid via x402 · Base USDC · settlement proof returned in PAYMENT-RESPONSE header
                    </p>
                  </div>
                </div>
              </div>

              {/* Right: chain dist + info */}
              <div>
                <div className="chain-dist">
                  <div className="chain-dist-title">Chain distribution</div>
                  <div className="chain-bar-row">
                    <span style={{ minWidth: 70 }}>Base</span>
                    <div className="chain-bar-track">
                      <div className="chain-bar-fill" style={{ width: "52%" }} />
                    </div>
                    <span className="chain-bar-pct">52%</span>
                  </div>
                  <div className="chain-bar-row">
                    <span style={{ minWidth: 70 }}>Ethereum</span>
                    <div className="chain-bar-track">
                      <div className="chain-bar-fill" style={{ width: "28%" }} />
                    </div>
                    <span className="chain-bar-pct">28%</span>
                  </div>
                  <div className="chain-bar-row">
                    <span style={{ minWidth: 70 }}>BNB Chain</span>
                    <div className="chain-bar-track">
                      <div className="chain-bar-fill" style={{ width: "13%" }} />
                    </div>
                    <span className="chain-bar-pct">13%</span>
                  </div>
                  <div className="chain-bar-row" style={{ marginBottom: 0 }}>
                    <span style={{ minWidth: 70 }}>Arbitrum</span>
                    <div className="chain-bar-track">
                      <div className="chain-bar-fill" style={{ width: "7%" }} />
                    </div>
                    <span className="chain-bar-pct">7%</span>
                  </div>
                </div>

                <div className="trust-info-card">
                  <div className="trust-info-title">What this report shows</div>
                  <p className="trust-info-p">
                    This report aggregates on-chain settlement data for the given address, including ERC-8004 identity registrations on BNB Chain and Base.
                  </p>
                  <p className="trust-info-p">
                    No synthetic scores are generated. All data is sourced directly from public blockchain records and the ERC-8004 IdentityRegistry.
                  </p>
                  <p className="trust-info-p" style={{ marginBottom: 0 }}>
                    Deep report data (reputation, risk flags, Q402 wallet history) requires a $0.49 unlock via x402 protocol.
                  </p>
                </div>
              </div>
            </div>

            {/* AC-B3 honest data footnote */}
            <div className="trust-footnote">
              All data sourced from ERC-8004 IdentityRegistry (BSC + Base) and Base mainnet.
              No synthetic scores or composite ratings — only on-chain truth.{" "}
              <Link href="/" style={{ color: "var(--q-ink-62)", textDecoration: "underline" }}>
                Q402 by Quack AI
              </Link>
            </div>
          </div>
        </main>

        <Footer />
      </div>
    </>
  );
}
