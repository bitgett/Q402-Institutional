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

function Badge({ ok, label }: { ok: boolean; label: string }) {
  return (
    <span
      className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-semibold ${
        ok
          ? "bg-emerald-500/15 text-emerald-400 border border-emerald-500/30"
          : "bg-white/5 text-white/40 border border-white/10"
      }`}
    >
      <span
        className={`w-1.5 h-1.5 rounded-full ${ok ? "bg-emerald-400" : "bg-white/30"}`}
      />
      {label}
    </span>
  );
}

function RegistrationRow({
  network,
  agentId,
  agentUriDomain,
  registryAddress,
}: {
  network: string;
  agentId: string;
  agentUriDomain: string;
  registryAddress: string;
}) {
  return (
    <div className="flex flex-col gap-0.5 rounded-lg border border-white/10 bg-white/[0.03] p-3.5">
      <div className="flex items-center justify-between gap-2">
        <span className="text-xs font-semibold text-yellow uppercase tracking-wide">{network}</span>
        <span className="font-mono text-[11px] text-white/30">{registryAddress.slice(0, 10)}…</span>
      </div>
      <span className="font-mono text-sm text-white/80">Agent #{agentId}</span>
      <span className="text-xs text-white/40">{agentUriDomain}</span>
    </div>
  );
}

function RateLimitedState() {
  return (
    <div className="min-h-screen bg-navy text-white flex items-center justify-center">
      <div className="max-w-md text-center px-5">
        <p className="text-4xl font-bold text-yellow mb-4">429</p>
        <p className="text-lg font-semibold text-white mb-2">Too many requests</p>
        <p className="text-sm text-white/40">
          You&apos;ve viewed too many trust reports in a short window. Please wait a moment and try again.
        </p>
        <Link
          href="/"
          className="inline-block mt-6 text-sm text-yellow/60 hover:text-yellow transition-colors"
        >
          ← Back to Q402
        </Link>
      </div>
    </div>
  );
}

function LockedSection({ label }: { label: string }) {
  return (
    <div className="relative overflow-hidden rounded-xl border border-white/10 bg-white/[0.02] p-5">
      <div className="flex items-center gap-2 mb-3">
        <svg width="16" height="16" viewBox="0 0 16 16" fill="none" className="text-white/30">
          <rect x="3" y="7" width="10" height="8" rx="1.5" stroke="currentColor" strokeWidth="1.5" />
          <path d="M5 7V5a3 3 0 016 0v2" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
        </svg>
        <span className="text-sm font-semibold text-white/30">{label}</span>
      </div>
      <div className="space-y-2">
        {["100%", "85%", "100%", "65%"].map((w, i) => (
          <div
            key={i}
            className="h-3 rounded bg-white/5"
            style={{ width: w }}
          />
        ))}
      </div>
      {/* Frosted overlay */}
      <div
        className="absolute inset-0 flex items-end justify-start pointer-events-none"
        style={{
          background: "linear-gradient(to top, rgba(6,12,23,0.85) 40%, transparent 100%)",
        }}
      />
    </div>
  );
}

export default async function TrustReportPage({ params }: Props) {
  const { address } = await params;

  // AC-B6: invalid address → 404 (4xx from API; UI maps to not-found)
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
  const shortAddress = `${checksummedAddress.slice(0, 6)}…${checksummedAddress.slice(-4)}`;

  return (
    <div className="min-h-screen bg-navy text-white">
      {/* Top bar */}
      <div className="border-b border-white/10 bg-black/20">
        <div className="max-w-3xl mx-auto px-5 h-14 flex items-center justify-between">
          <Link href="/" className="flex items-center gap-2 group">
            <span className="w-6 h-6 rounded bg-yellow flex items-center justify-center">
              <span className="w-2.5 h-2.5 rounded-sm bg-navy/90" />
            </span>
            <span className="text-yellow font-bold text-base leading-none">Q402</span>
          </Link>
          <span className="text-xs text-white/30 font-mono">Trust Report</span>
        </div>
      </div>

      <main className="max-w-3xl mx-auto px-5 py-10">
        {/* Header */}
        <div className="mb-8">
          <p className="text-xs font-semibold text-yellow uppercase tracking-widest mb-2">
            Agent Trust Report
          </p>
          <h1 className="font-mono text-2xl font-bold text-white break-all mb-1">
            {checksummedAddress}
          </h1>
          <p className="text-sm text-white/40">
            ERC-8004 identity · registration status · on-chain signals
          </p>
        </div>

        {/* AC-B1: Identity section — SCA-401 G6 field: erc8004.isRegistered */}
        <section className="mb-6">
          <h2 className="text-xs font-semibold text-white/40 uppercase tracking-widest mb-3">
            Identity
          </h2>
          <div className="rounded-xl border border-white/10 bg-white/[0.03] p-5 space-y-3">
            <div className="flex items-center justify-between gap-4 flex-wrap">
              <span className="text-sm text-white/70">Address</span>
              <span className="font-mono text-sm text-white/90">{shortAddress}</span>
            </div>
            <div className="h-px bg-white/5" />
            {/* SCA-401 G6 field: erc8004.isRegistered */}
            <div className="flex items-center justify-between gap-4 flex-wrap">
              <span className="text-sm text-white/70">ERC-8004 Identity</span>
              <Badge
                ok={data?.erc8004.isRegistered ?? false}
                label={
                  data === null
                    ? "Lookup failed"
                    : data.erc8004.isRegistered
                      ? "Registered"
                      : "Not registered"
                }
              />
            </div>
          </div>
        </section>

        {/* AC-B1: ERC-8004 registration status section — SCA-401 G6 fields */}
        <section className="mb-6">
          <h2 className="text-xs font-semibold text-white/40 uppercase tracking-widest mb-3">
            ERC-8004 Registration Status
          </h2>
          {data && data.erc8004.registrations.length > 0 ? (
            <div className="space-y-2">
              {/* SCA-401 G6 fields: erc8004.registrations[].network, .agentId, .agentUriDomain, .registryAddress */}
              {data.erc8004.registrations.map((reg, i) => (
                <RegistrationRow key={i} {...reg} />
              ))}
              <p className="text-[11px] text-white/25 mt-2">
                Source: {data.erc8004.source}
              </p>
            </div>
          ) : (
            <div className="rounded-xl border border-white/10 bg-white/[0.03] p-5 text-center">
              <p className="text-sm text-white/40">
                {data === null
                  ? "Unable to fetch registration data"
                  : "No ERC-8004 registrations found for this address"}
              </p>
              {data !== null && (
                <p className="text-[11px] text-white/20 mt-1">
                  Source: {data.erc8004.source}
                </p>
              )}
            </div>
          )}
        </section>

        {/* AC-B2: Deep section teaser — locked, no deep content exposed */}
        <section className="mb-6">
          <div className="flex items-center justify-between mb-3">
            <h2 className="text-xs font-semibold text-white/40 uppercase tracking-widest">
              Deep Report
            </h2>
            <span className="text-[10px] font-semibold text-yellow bg-yellow/10 border border-yellow/20 px-2 py-0.5 rounded-full">
              $0.49 unlock
            </span>
          </div>
          <div className="space-y-3">
            <LockedSection label="Reputation & Feedback" />
            <LockedSection label="On-Chain Activity" />
            <LockedSection label="Q402 Wallet History" />
            <LockedSection label="Risk Flags & Change Indicators" />
          </div>

          {/* AC-PRICE: deep unlock price is $0.49 only */}
          <div className="mt-4 rounded-xl border border-yellow/20 bg-yellow/5 p-5 text-center">
            <p className="text-sm font-semibold text-white mb-1">
              Unlock the full deep report
            </p>
            <p className="text-xs text-white/50 mb-4">
              Reputation, on-chain activity, Q402 wallet history, risk flags & change indicators.
              One-time payment via x402.
            </p>
            <a
              href={`/api/trust/${address}/deep`}
              className="inline-flex items-center gap-2 px-5 py-2.5 rounded-lg bg-yellow text-navy text-sm font-bold hover:bg-yellow/90 transition-colors"
            >
              Unlock for $0.49
            </a>
            <p className="text-[11px] text-white/25 mt-3">
              Paid via x402 · Base USDC · settlement proof returned in PAYMENT-RESPONSE header
            </p>
          </div>
        </section>

        {/* Honest data footer — AC-B3 */}
        <footer className="text-center border-t border-white/5 pt-6">
          <p className="text-[11px] text-white/20">
            All data sourced from ERC-8004 IdentityRegistry (BSC + Base) and Base mainnet.
            No synthetic scores or composite ratings — only on-chain truth.
          </p>
          <Link href="/" className="text-[11px] text-yellow/50 hover:text-yellow/80 mt-2 inline-block">
            Q402 by Quack AI
          </Link>
        </footer>
      </main>
    </div>
  );
}
