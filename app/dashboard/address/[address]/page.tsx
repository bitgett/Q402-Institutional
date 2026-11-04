"use client";

import { useEffect, useState } from "react";
import { useRouter, useParams } from "next/navigation";
import Link from "next/link";
import { useWallet } from "@/app/context/WalletContext";
import { getAuthCreds } from "@/app/lib/auth-client";
import { authHeaders } from "@/app/lib/auth-headers";
import { ConsoleSidebar } from "../../ConsoleSidebar";

interface CheckResult {
  address: string;
  checkDate: string;
  erc8004Registered: boolean;
  reputationValue: string | null;
  txCountBucket: string;
  riskFlags: Array<{ flag: string; severity: string; evidence: string }>;
  hasRisk: boolean;
  billingStatus: "pending_settlement" | "check_failed" | "insufficient_balance" | "no_wallet";
  amountUsdc: number;
  checkedAt: string;
}

function shortAddr(a: string) { return `${a.slice(0, 6)}…${a.slice(-4)}`; }

function resultBadge(r: CheckResult) {
  if (r.billingStatus === "insufficient_balance") return <span className="badge err"><span className="d" />Insufficient balance</span>;
  if (r.billingStatus === "check_failed" || r.billingStatus === "no_wallet") return <span className="badge neutral"><span className="d" />Check failed</span>;
  if (r.hasRisk) return <span className="badge warn"><span className="d" />Low balance</span>;
  return <span className="badge ok"><span className="d" />Healthy</span>;
}

export default function AddressHistoryPage() {
  const { address: walletAddress, isConnected, signMessage } = useWallet();
  const router = useRouter();
  const params = useParams<{ address: string }>();
  const targetAddress = params.address ?? "";

  const [history, setHistory] = useState<CheckResult[]>([]);
  const [status, setStatus] = useState<"loading" | "ok" | "empty">("loading");
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (!isConnected) { router.replace("/"); return; }
    let active = true;
    async function load() {
      if (!walletAddress || !signMessage) return;
      const creds = await getAuthCreds(walletAddress, signMessage);
      if (!active) return;
      if (!creds.ok) { setStatus("empty"); return; }
      try {
        const resp = await fetch(
          `/api/watchlist/history/${encodeURIComponent(targetAddress)}?address=${encodeURIComponent(walletAddress)}`,
          { headers: authHeaders(creds) },
        );
        if (!active) return;
        if (resp.ok) {
          const data = await resp.json();
          const h = (data.history ?? []) as CheckResult[];
          if (active) { setHistory(h); setStatus(h.length === 0 ? "empty" : "ok"); }
        } else {
          if (active) setStatus("empty");
        }
      } catch { if (active) setStatus("empty"); }
    }
    load();
    return () => { active = false; };
  }, [isConnected, walletAddress, signMessage, targetAddress, router]);

  if (!isConnected) return null;

  const latest = history[0] ?? null;
  const initials = targetAddress ? targetAddress.slice(2, 4).toUpperCase() : "??";

  function copyAddress() {
    navigator.clipboard.writeText(targetAddress).then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    }).catch(() => {});
  }

  return (
    <div className="console">
      <ConsoleSidebar walletAddress={walletAddress} />

      <div className="console-main">
        <div className="topbar">
          <div className="crumbs">
            <Link href="/dashboard/results" style={{ color: "var(--ink-62)", fontWeight: 500, fontSize: 13 }}>Results</Link>
            <span className="sep">/</span>
            <span className="cur">Address</span>
          </div>
          <div className="tb-right">
            <span className="wallet-chip"><span className="d" />{walletAddress ? shortAddr(walletAddress) : "—"}</span>
          </div>
        </div>

        <div className="content">
          {/* Address hero */}
          <div className="addr-hero">
            <div className="addr-id">
              <div className="av">{initials}</div>
              <div>
                <div className="full">
                  {targetAddress}
                  <button
                    className="copy-ic"
                    onClick={copyAddress}
                    aria-label="Copy address"
                  >
                    {copied
                      ? <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true"><path d="M20 6L9 17l-5-5"/></svg>
                      : <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true"><rect x="9" y="9" width="12" height="12" rx="2"/><path d="M5 15V5a2 2 0 0 1 2-2h10"/></svg>
                    }
                  </button>
                </div>
                <div className="lab2">Base · monitored address</div>
              </div>
            </div>
            <div style={{ display: "flex", gap: 8, flexShrink: 0 }}>
              <Link className="btn btn-secondary btn-sm" href="/dashboard/results">Back to results</Link>
            </div>
          </div>

          {/* Hero stats */}
          {status === "ok" && latest && (
            <div className="hero-stats">
              <div className={`stat${latest.hasRisk || latest.billingStatus === "insufficient_balance" ? " flagged" : ""}`}>
                <div className="k">Latest result</div>
                <div className="v" style={{ fontSize: 20 }}>
                  {latest.billingStatus === "insufficient_balance" ? "Insufficient balance" : latest.hasRisk ? "Low balance" : "Healthy"}
                </div>
                <div className="foot">Checked {latest.checkedAt ? new Date(latest.checkedAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }) : "—"}</div>
              </div>
              <div className="stat">
                <div className="k">Amount USDC</div>
                <div className="v">{latest.amountUsdc > 0 ? `${latest.amountUsdc.toFixed(2)}` : "—"} <small>USDC</small></div>
                <div className="foot">Last check amount</div>
              </div>
              <div className="stat">
                <div className="k">30-day checks</div>
                <div className="v">{history.length}</div>
                <div className="foot">{history.filter(r => r.hasRisk || r.billingStatus === "insufficient_balance").length} flags in 30 days</div>
              </div>
            </div>
          )}

          {/* Content cards */}
          {status === "loading" && (
            <div className="card">
              <div className="card-head"><h3>Loading history</h3></div>
              <div className="table-wrap">
                <table className="dt">
                  <thead><tr><th>Date</th><th>Result</th><th className="num">Balance</th><th className="num">Change</th><th>Run</th></tr></thead>
                  <tbody>
                    {[0,1,2,3].map(i => (
                      <tr key={i}>
                        <td><div className="sk" style={{ width: 90 }} /></td>
                        <td><div className="sk" style={{ width: 90 }} /></td>
                        <td className="num"><div className="sk" style={{ width: 80, marginLeft: "auto" }} /></td>
                        <td className="num"><div className="sk" style={{ width: 60, marginLeft: "auto" }} /></td>
                        <td><div className="sk" style={{ width: 40 }} /></td>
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
                  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true"><path d="M12 21s-7-5.6-7-11a7 7 0 0114 0c0 5.4-7 11-7 11z"/><circle cx="12" cy="10" r="2.5"/></svg>
                </div>
                <h3>No checks yet</h3>
                <p>This address was just added. First check runs at the next 06:00 UTC window.</p>
              </div>
            </div>
          )}

          {status === "ok" && (
            <div className="card">
              <div className="card-head"><h3>Check history</h3><span className="meta">Last 30 days</span></div>
              <div className="table-wrap">
                <table className="dt">
                  <thead>
                    <tr>
                      <th>Date</th>
                      <th>Result</th>
                      <th className="num">Balance</th>
                      <th className="num">Change</th>
                      <th>Run</th>
                    </tr>
                  </thead>
                  <tbody>
                    {history.map((r, i) => {
                      const prev = history[i + 1];
                      const change = prev ? r.amountUsdc - prev.amountUsdc : null;
                      return (
                        <tr key={r.checkDate} className={r.hasRisk || r.billingStatus === "insufficient_balance" ? "flagged" : ""}>
                          <td className="tnum">{r.checkDate}</td>
                          <td>{resultBadge(r)}</td>
                          <td className="num">{r.amountUsdc > 0 ? `${r.amountUsdc.toFixed(2)} USDC` : "—"}</td>
                          <td className="num" style={{ color: change == null ? undefined : change > 0 ? "var(--ok)" : change < 0 ? "var(--err)" : undefined }}>
                            {change == null ? "—" : change > 0 ? `+${change.toFixed(2)}` : change.toFixed(2)}
                          </td>
                          <td>{r.checkedAt ? new Date(r.checkedAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }) : "06:00"}</td>
                        </tr>
                      );
                    })}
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
