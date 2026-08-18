"use client";

/**
 * /dashboard/usage — usage & receipts view (AC-A8).
 *
 * Shows per-address/per-day check counts and spend.
 * Receipts include billingStatus + transaction details.
 *
 * Pricing shown: $0.15/address/day (AC-PRICE).
 * Auth: wallet required; redirects to "/" if not connected.
 */

import { useEffect, useState, useCallback } from "react";
import { useRouter } from "next/navigation";
import { useWallet } from "@/app/context/WalletContext";
import { getAuthCreds } from "@/app/lib/auth-client";

interface DailyUsage {
  date: string;
  count: number;
  totalUsdc: number;
}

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

export default function UsagePage() {
  const { address, isConnected, signMessage } = useWallet();
  const router = useRouter();
  const [summary, setSummary] = useState<DailyUsage[]>([]);
  const [receipts, setReceipts] = useState<Receipt[]>([]);
  const [loading, setLoading] = useState(true);
  const [expandedReceipt, setExpandedReceipt] = useState<string | null>(null);

  const fetchUsage = useCallback(async () => {
    if (!address || !signMessage) return;
    const creds = await getAuthCreds(address, signMessage);
    if (!creds) { setLoading(false); return; }
    const resp = await fetch(
      `/api/watchlist/usage?address=${encodeURIComponent(address)}&nonce=${encodeURIComponent(creds.nonce)}&signature=${encodeURIComponent(creds.signature)}`,
    );
    if (resp.ok) {
      const data = await resp.json();
      setSummary(data.summary ?? []);
      setReceipts(data.receipts ?? []);
    }
    setLoading(false);
  }, [address, signMessage]);

  useEffect(() => {
    if (!isConnected) { router.replace("/"); return; }
    (async () => { await fetchUsage(); })();
  }, [isConnected, fetchUsage, router]);

  if (!isConnected) return null;

  const totalSpend = summary.reduce((s, d) => s + d.totalUsdc, 0);

  return (
    <div className="min-h-screen bg-gray-950 text-gray-100 p-6 font-sans">
      <div className="max-w-3xl mx-auto">
        <h1 className="text-2xl font-bold mb-1">Usage &amp; Receipts</h1>
        <p className="text-sm text-gray-400 mb-6">
          Monitoring rate:{" "}
          <span className="font-mono text-green-400">$0.15/address/day</span>.
          Charged from your agent wallet USDC balance on Base.
        </p>

        {loading ? (
          <p className="text-gray-400 text-sm">Loading…</p>
        ) : (
          <>
            {/* Daily summary */}
            <section className="mb-8">
              <h2 className="text-lg font-semibold mb-3">
                30-Day Summary
                {totalSpend > 0 && (
                  <span className="text-sm font-normal text-gray-400 ml-3">
                    Total: ${totalSpend.toFixed(2)} USDC
                  </span>
                )}
              </h2>
              {summary.length === 0 ? (
                <p className="text-gray-500 text-sm">No usage in the last 30 days.</p>
              ) : (
                <table className="w-full text-sm">
                  <thead>
                    <tr className="text-left text-gray-400 border-b border-gray-800">
                      <th className="pb-2 pr-4">Date</th>
                      <th className="pb-2 pr-4">Checks</th>
                      <th className="pb-2">Spend</th>
                    </tr>
                  </thead>
                  <tbody>
                    {summary.map((d) => (
                      <tr key={d.date} className="border-b border-gray-800/50">
                        <td className="py-2 pr-4 text-gray-300">{d.date}</td>
                        <td className="py-2 pr-4 text-gray-300">{d.count}</td>
                        <td className="py-2 text-green-400">${d.totalUsdc.toFixed(2)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </section>

            {/* Receipts (AC-A8: view single-check settlement receipts) */}
            <section>
              <h2 className="text-lg font-semibold mb-3">Recent Receipts</h2>
              {receipts.length === 0 ? (
                <p className="text-gray-500 text-sm">No receipts yet.</p>
              ) : (
                <div className="space-y-2">
                  {receipts.map((r) => (
                    <div
                      key={r.receiptId}
                      className="border border-gray-800 rounded-lg p-3 text-xs"
                    >
                      <button
                        onClick={() =>
                          setExpandedReceipt(
                            expandedReceipt === r.receiptId ? null : r.receiptId,
                          )
                        }
                        className="w-full flex items-center justify-between text-left"
                      >
                        <div className="flex items-center gap-3">
                          <span className="text-gray-400">{r.checkDate}</span>
                          <span className="font-mono text-gray-300 break-all">
                            {r.address.slice(0, 10)}…{r.address.slice(-4)}
                          </span>
                          {r.billingStatus === "pending_settlement" ? (
                            <span className="text-blue-400">${r.amountUsdc.toFixed(2)} pending</span>
                          ) : r.billingStatus === "check_failed" ? (
                            <span className="text-gray-500">Check failed</span>
                          ) : r.billingStatus === "insufficient_balance" ? (
                            <span className="text-amber-400">余额不足</span>
                          ) : (
                            <span className="text-gray-500">No wallet</span>
                          )}
                        </div>
                        <span className="text-gray-500">{expandedReceipt === r.receiptId ? "▲" : "▼"}</span>
                      </button>
                      {expandedReceipt === r.receiptId && (
                        <div className="mt-3 pt-3 border-t border-gray-800 space-y-1 text-gray-400">
                          <div>
                            <span className="text-gray-500">Receipt ID:</span>{" "}
                            <span className="font-mono">{r.receiptId}</span>
                          </div>
                          <div>
                            <span className="text-gray-500">Checked at:</span>{" "}
                            {r.checkedAt}
                          </div>
                          <div>
                            <span className="text-gray-500">Agent wallet:</span>{" "}
                            <span className="font-mono break-all">{r.agentWalletAddress || "—"}</span>
                          </div>
                          <div>
                            <span className="text-gray-500">Billing:</span>{" "}
                            {r.billingStatus === "pending_settlement"
                              ? `$${r.amountUsdc.toFixed(2)} USDC — pending settlement`
                              : r.billingStatus === "check_failed"
                              ? "Check failed — $0"
                              : r.billingStatus === "insufficient_balance"
                              ? "Skipped — insufficient balance"
                              : "Skipped — no agent wallet"}
                          </div>
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </section>
          </>
        )}

        <div className="mt-8 text-sm">
          <a href="/dashboard/results" className="text-blue-400 hover:text-blue-300">
            ← Check results
          </a>
        </div>
      </div>
    </div>
  );
}
