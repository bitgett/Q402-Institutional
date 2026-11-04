"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { useWallet } from "@/app/context/WalletContext";
import { getAuthCreds } from "@/app/lib/auth-client";
import { authHeaders } from "@/app/lib/auth-headers";
import { ConsoleSidebar } from "../ConsoleSidebar";

interface CheckResult {
  owner: string;
  address: string;
  checkDate: string;
  erc8004Registered: boolean;
  reputationValue: string | null;
  txCountBucket: string;
  riskFlags: Array<{ flag: string; severity: string; evidence: string }>;
  hasRisk: boolean;
  receiptId: string;
  agentWalletAddress: string;
  billingStatus: "pending_settlement" | "check_failed" | "insufficient_balance" | "no_wallet";
  amountUsdc: number;
  checkedAt: string;
}

function shortAddr(a: string) { return `${a.slice(0, 6)}…${a.slice(-4)}`; }

function resultBadge(r: CheckResult) {
  if (r.billingStatus === "insufficient_balance") {
    return <span className="badge err"><span className="d" />Insufficient balance</span>;
  }
  if (r.billingStatus === "check_failed" || r.billingStatus === "no_wallet") {
    return <span className="badge neutral"><span className="d" />Check failed</span>;
  }
  if (r.hasRisk) {
    return <span className="badge warn"><span className="d" />Low balance</span>;
  }
  return <span className="badge ok"><span className="d" />Healthy</span>;
}

export default function ResultsPage() {
  const { address, isConnected, signMessage } = useWallet();
  const router = useRouter();
  const [results, setResults] = useState<CheckResult[]>([]);
  const [status, setStatus] = useState<"loading" | "ok" | "empty" | "error">("loading");
  const [filter, setFilter] = useState<"all" | "flagged" | "healthy">("all");
  const [dateFilter, setDateFilter] = useState<"today" | "7d" | "30d">("30d");
  const [refetchCount, setRefetchCount] = useState(0);

  useEffect(() => {
    if (!isConnected) { router.replace("/"); return; }
    let active = true;
    async function load() {
      if (!address || !signMessage) return;
      const creds = await getAuthCreds(address, signMessage);
      if (!active) return;
      if (!creds.ok) { setStatus("error"); return; }
      try {
        const resp = await fetch(
          `/api/watchlist/results?address=${encodeURIComponent(address)}`,
          { headers: authHeaders(creds) },
        );
        if (!active) return;
        if (!resp.ok) { setStatus("error"); return; }
        const data = await resp.json();
        const list = (data.results ?? []) as CheckResult[];
        if (!active) return;
        setResults(list);
        setStatus(list.length === 0 ? "empty" : "ok");
      } catch { if (active) setStatus("error"); }
    }
    load();
    return () => { active = false; };
  }, [isConnected, address, signMessage, router, refetchCount]);

  if (!isConnected) return null;

  const flaggedCount = results.filter(r => r.hasRisk || r.billingStatus === "insufficient_balance").length;
  const visible = results.filter(r => {
    if (filter === "flagged") return r.hasRisk || r.billingStatus === "insufficient_balance";
    if (filter === "healthy") return !r.hasRisk && r.billingStatus !== "insufficient_balance";
    return true;
  });

  return (
    <div className="console">
      <ConsoleSidebar flagCount={flaggedCount} walletAddress={address} />

      <div className="console-main">
        <div className="topbar">
          <div className="crumbs">
            <Link className="root" href="/dashboard" style={{ color: "var(--ink-62)", fontWeight: 500 }}>Q402</Link>
            <span className="sep">/</span>
            <span className="cur">Results</span>
          </div>
          <div className="tb-right">
            <span className="wallet-chip"><span className="d" />{address ? shortAddr(address) : "—"}</span>
          </div>
        </div>

        <div className="content">
          <div className="page-head">
            <div>
              <h1>Daily check results</h1>
              <div className="sub">Automated balance and risk checks, run once daily at 06:00 UTC.</div>
            </div>
            <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
              <div className="seg" role="group" aria-label="Filter results">
                {(["all", "flagged", "healthy"] as const).map(f => (
                  <button key={f} aria-pressed={filter === f} onClick={() => setFilter(f)}>
                    {f === "all" ? "All" : f === "flagged" ? "Flagged" : "Healthy"}
                  </button>
                ))}
              </div>
              <select
                className="select"
                style={{ width: "auto" }}
                value={dateFilter}
                onChange={e => setDateFilter(e.target.value as "today" | "7d" | "30d")}
                aria-label="Date range"
              >
                <option value="today">Today</option>
                <option value="7d">Last 7 days</option>
                <option value="30d">Last 30 days</option>
              </select>
            </div>
          </div>

          {status === "loading" && (
            <div className="card">
              <div className="card-head"><h3>Loading results</h3></div>
              <div className="table-wrap">
                <table className="dt">
                  <thead><tr><th>Address</th><th>Label</th><th>Result</th><th className="num">Balance</th><th>Time</th></tr></thead>
                  <tbody>
                    {[0,1,2,3,4].map(i => (
                      <tr key={i}>
                        <td><div className="sk" style={{ width: 100 }} /></td>
                        <td><div className="sk" style={{ width: 110 }} /></td>
                        <td><div className="sk" style={{ width: 90 }} /></td>
                        <td className="num"><div className="sk" style={{ width: 80, marginLeft: "auto" }} /></td>
                        <td><div className="sk" style={{ width: 44 }} /></td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {status === "empty" && (
            <div className="card">
              <div className="state-block">
                <div className="glyph muted">
                  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true"><path d="M4 4h16v4H4z"/><path d="M4 12h16M4 18h16"/></svg>
                </div>
                <h3>No results yet</h3>
                <p>Your first daily check runs at the next 06:00 UTC window. Add addresses to your watchlist to see results here.</p>
                <div className="sb-actions">
                  <Link className="btn btn-primary btn-sm" href="/dashboard/watchlist">Go to watchlist</Link>
                </div>
              </div>
            </div>
          )}

          {status === "error" && (
            <div className="card">
              <div className="state-block">
                <div className="glyph errg">
                  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true"><path d="M10.3 3.9 1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0z"/><path d="M12 9v4M12 17h.01"/></svg>
                </div>
                <h3>Could not load results</h3>
                <p>A service did not respond. Your data is safe. Try again in a moment.</p>
                <div className="sb-actions">
                  <button className="btn btn-primary btn-sm" onClick={() => { setStatus("loading"); setRefetchCount(c => c + 1); }}>Retry</button>
                  <a className="btn btn-secondary btn-sm" href="mailto:business@quackai.ai">Contact support</a>
                </div>
              </div>
            </div>
          )}

          {status === "ok" && (
            <div className="card">
              <div className="card-head">
                {flaggedCount > 0 ? (
                  <span className="risk-note" style={{ display: "inline-flex", alignItems: "center", gap: 7, fontSize: "12.5px", color: "var(--err)", fontWeight: 600 }}>
                    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" style={{ width: 14, height: 14 }} aria-hidden="true"><path d="M10.3 3.9 1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0z"/><path d="M12 9v4M12 17h.01"/></svg>
                    {flaggedCount} {flaggedCount === 1 ? "address" : "addresses"} flagged for review
                  </span>
                ) : (
                  <h3>Check results</h3>
                )}
                <span className="meta">{results.length} checked</span>
              </div>
              <div className="table-wrap">
                <table className="dt">
                  <thead>
                    <tr>
                      <th>Address</th>
                      <th>Label</th>
                      <th>Result</th>
                      <th className="num">Balance</th>
                      <th>Time</th>
                      <th />
                    </tr>
                  </thead>
                  <tbody>
                    {visible.map(r => (
                      <tr key={`${r.address}-${r.checkDate}`} className={r.hasRisk || r.billingStatus === "insufficient_balance" ? "flagged" : ""}>
                        <td className="addr">{shortAddr(r.address)}</td>
                        <td>{r.reputationValue ?? "—"}</td>
                        <td>{resultBadge(r)}</td>
                        <td className="num">{r.amountUsdc > 0 ? `${r.amountUsdc.toFixed(2)} USDC` : "—"}</td>
                        <td>{r.checkedAt ? new Date(r.checkedAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }) : "—"}</td>
                        <td className="num">
                          <Link className="tbtn" href={`/dashboard/address/${r.address}`}>Details</Link>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
