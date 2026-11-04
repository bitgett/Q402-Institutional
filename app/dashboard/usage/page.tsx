"use client";

import { useEffect, useState, useCallback } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { useWallet } from "@/app/context/WalletContext";
import { getAuthCreds } from "@/app/lib/auth-client";
import { authHeaders } from "@/app/lib/auth-headers";
import { ConsoleSidebar } from "../ConsoleSidebar";

interface DailyUsage { date: string; count: number; totalUsdc: number; }
interface Receipt {
  receiptId: string;
  owner: string;
  address: string;
  checkDate: string;
  agentWalletAddress: string;
  amountUsdc: number;
  billingStatus: "pending_settlement" | "check_failed" | "insufficient_balance" | "no_wallet";
  checkedAt: string;
}

function shortAddr(a: string) { return `${a.slice(0, 6)}…${a.slice(-4)}`; }

function billingLabel(status: Receipt["billingStatus"], amountUsdc: number) {
  if (status === "pending_settlement") return { text: `$${amountUsdc.toFixed(2)} USDC`, cls: "ok" };
  if (status === "check_failed") return { text: "Check failed", cls: "neutral" };
  if (status === "insufficient_balance") return { text: "Insufficient balance", cls: "err" };
  return { text: "No wallet", cls: "neutral" };
}

export default function UsagePage() {
  const { address, isConnected, signMessage } = useWallet();
  const router = useRouter();
  const [summary, setSummary] = useState<DailyUsage[]>([]);
  const [receipts, setReceipts] = useState<Receipt[]>([]);
  const [loading, setLoading] = useState(true);
  const [pastDue, setPastDue] = useState(false);
  const [expandedIds, setExpandedIds] = useState<Set<string>>(new Set());

  const fetchUsage = useCallback(async () => {
    if (!address || !signMessage) return;
    const creds = await getAuthCreds(address, signMessage);
    if (!creds.ok) { setLoading(false); return; }
    try {
      const resp = await fetch(
        `/api/watchlist/usage?address=${encodeURIComponent(address)}`,
        { headers: authHeaders(creds) },
      );
      if (resp.ok) {
        const data = await resp.json();
        const r = (data.receipts ?? []) as Receipt[];
        setSummary(data.summary ?? []);
        setReceipts(r);
        setPastDue(data.pastDue ?? false);
        if (r.length > 0) setExpandedIds(new Set([r[0].receiptId]));
      }
    } catch { /* ignore */ }
    finally { setLoading(false); }
  }, [address, signMessage]);

  useEffect(() => {
    if (!isConnected) { router.replace("/"); return; }
    fetchUsage();
  }, [isConnected, fetchUsage, router]);

  if (!isConnected) return null;

  const totalSpend = summary.reduce((s, d) => s + d.totalUsdc, 0);
  const totalChecks = summary.reduce((s, d) => s + d.count, 0);

  function toggleExpand(id: string) {
    setExpandedIds(prev => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id); else next.add(id);
      return next;
    });
  }

  return (
    <div className="console">
      <ConsoleSidebar walletAddress={address} />

      <div className="console-main">
        <div className="topbar">
          <div className="crumbs">
            <Link className="root" href="/dashboard" style={{ color: "var(--ink-62)", fontWeight: 500 }}>Q402</Link>
            <span className="sep">/</span>
            <span className="cur">Usage &amp; billing</span>
          </div>
          <div className="tb-right">
            <span className="wallet-chip"><span className="d" />{address ? shortAddr(address) : "—"}</span>
          </div>
        </div>

        <div className="content">
          <div className="page-head">
            <div>
              <h1>Usage &amp; billing</h1>
              <div className="sub">Network gas is sponsored by Q402.</div>
            </div>
          </div>

          {pastDue && (
            <div className="banner err">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true"><circle cx="12" cy="12" r="10"/><path d="M12 8v4M12 16h.01"/></svg>
              <div className="bb">
                <div className="t">Payment past due</div>
                <div className="d">Your last invoice could not be collected. Live checks are paused until it clears. Test mode still works.</div>
              </div>
              <div className="ba">
                <a className="btn btn-sm" style={{ background: "var(--err)", borderColor: "var(--err)", color: "#fff" }} href="mailto:business@quackai.ai">Settle now</a>
              </div>
            </div>
          )}

          {loading ? (
            <div className="card card-pad">
              <div className="sk" style={{ height: 18, width: 200, marginBottom: 12 }} />
              <div className="sk" style={{ height: 14, width: 300 }} />
            </div>
          ) : receipts.length === 0 && summary.length === 0 ? (
            <div className="card">
              <div className="state-block">
                <div className="glyph muted">
                  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true"><path d="M3 3v18h18"/><path d="M7 14l3-3 3 3 5-6"/></svg>
                </div>
                <h3>No usage yet</h3>
                <p>Usage and billing records appear here after your first daily check run.</p>
              </div>
            </div>
          ) : (
            <>
              {/* Summary card */}
              <div className="card card-pad" style={{ marginBottom: 20 }}>
                <div style={{ display: "grid", gridTemplateColumns: "1.3fr 1fr", gap: 16, alignItems: "start" }}>
                  <div>
                    {[
                      { k: "Checks this cycle", v: totalChecks },
                      { k: "Network gas", v: <span style={{ color: "var(--ok)", fontWeight: 700 }}>Sponsored by Q402</span> },
                      {
                        k: "Billing status",
                        v: pastDue
                          ? <span className="badge err"><span className="d" />Past due</span>
                          : <span className="badge ok"><span className="d" />Active</span>,
                      },
                    ].map(({ k, v }) => (
                      <div key={k as string} style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12, padding: "11px 0", borderBottom: "1px solid var(--line-soft)", fontSize: "13.5px" }}>
                        <span style={{ color: "var(--ink-70)" }}>{k}</span>
                        <span style={{ fontWeight: 600 }}>{v}</span>
                      </div>
                    ))}
                  </div>
                  <div>
                    <div style={{ fontSize: "12.5px", fontWeight: 600, color: "var(--ink-62)" }}>Spend this cycle</div>
                    <div style={{ fontSize: 34, fontWeight: 800, letterSpacing: "-0.03em", lineHeight: 1, margin: "8px 0 4px" }}>
                      ${totalSpend.toFixed(2)} <small style={{ fontSize: 15, fontWeight: 600, color: "var(--ink-62)" }}>USDC</small>
                    </div>
                    <div style={{ fontSize: "12.5px", color: "var(--ink-62)" }}>{totalChecks} checks at $0.02 each.</div>
                  </div>
                </div>
              </div>

              {/* Receipts */}
              <div className="card">
                <div className="card-head"><h3>Receipts</h3><span className="meta">Tap a row to expand</span></div>
                {receipts.map(r => {
                  const { text, cls } = billingLabel(r.billingStatus, r.amountUsdc);
                  const open = expandedIds.has(r.receiptId);
                  return (
                    <div key={r.receiptId} className={`exp-row${open ? " open" : ""}`}>
                      <button className="exp-head" onClick={() => toggleExpand(r.receiptId)} aria-expanded={open}>
                        <svg className="chev" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true"><path d="M9 6l6 6-6 6"/></svg>
                        <div style={{ display: "grid", gridTemplateColumns: "120px 1fr auto auto", gap: 14, alignItems: "center", width: "100%" }}>
                          <span className="tnum muted">{r.checkDate}</span>
                          <span>Daily checks — {shortAddr(r.address)}</span>
                          <span><span className={`badge ${cls}`}><span className="d" />{text}</span></span>
                          <span className="tnum" style={{ fontWeight: 600 }}>${r.amountUsdc.toFixed(2)}</span>
                        </div>
                      </button>
                      <div className="exp-body">
                        <div className="receipt-box">
                          <div className="rline"><span className="rk">Receipt ID</span><span>{r.receiptId}</span></div>
                          <div className="rline"><span className="rk">Checked at</span><span>{r.checkedAt}</span></div>
                          <div className="rline"><span className="rk">Agent wallet</span><span>{r.agentWalletAddress || "—"}</span></div>
                          <div className="rline"><span className="rk">Network gas</span><span>Sponsored (EIP-7702)</span></div>
                          <div className="rline">
                            <span className="rk">Billing</span>
                            <span>
                              {r.billingStatus === "pending_settlement"
                                ? `$${r.amountUsdc.toFixed(2)} USDC — pending settlement`
                                : r.billingStatus === "check_failed"
                                ? "Check failed — $0"
                                : r.billingStatus === "insufficient_balance"
                                ? "Insufficient balance"
                                : "No agent wallet"}
                            </span>
                          </div>
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
