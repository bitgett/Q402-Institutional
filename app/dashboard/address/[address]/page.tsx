"use client";

/**
 * /dashboard/address/{address} — single-address check history (AC-A5).
 *
 * Shows history in reverse-chronological order.
 * Returns HTTP 200 with empty state when no records exist (AC-A5).
 *
 * Auth: wallet required; redirects to "/" if not connected.
 */

import { useEffect, useState, useCallback } from "react";
import { useRouter, useParams } from "next/navigation";
import { useWallet } from "@/app/context/WalletContext";
import { getAuthCreds } from "@/app/lib/auth-client";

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

export default function AddressHistoryPage() {
  const { address: walletAddress, isConnected, signMessage } = useWallet();
  const router = useRouter();
  const params = useParams<{ address: string }>();
  const targetAddress = params.address ?? "";

  const [history, setHistory] = useState<CheckResult[]>([]);
  const [loading, setLoading] = useState(true);

  const fetchHistory = useCallback(async () => {
    if (!walletAddress || !signMessage) return;
    const creds = await getAuthCreds(walletAddress, signMessage);
    if (!creds) { setLoading(false); return; }
    const resp = await fetch(
      `/api/watchlist/history/${encodeURIComponent(targetAddress)}?address=${encodeURIComponent(walletAddress)}&nonce=${encodeURIComponent(creds.nonce)}&signature=${encodeURIComponent(creds.signature)}`,
    );
    if (resp.ok) {
      const data = await resp.json();
      setHistory(data.history ?? []);
    }
    setLoading(false);
  }, [walletAddress, signMessage, targetAddress]);

  useEffect(() => {
    if (!isConnected) { router.replace("/"); return; }
    (async () => { await fetchHistory(); })();
  }, [isConnected, fetchHistory, router]);

  if (!isConnected) return null;

  return (
    <div className="min-h-screen bg-gray-950 text-gray-100 p-6 font-sans">
      <div className="max-w-3xl mx-auto">
        <a href="/dashboard/results" className="text-blue-400 hover:text-blue-300 text-sm mb-4 block">
          ← Back to results
        </a>
        <h1 className="text-2xl font-bold mb-1">Address History</h1>
        <p className="font-mono text-sm text-gray-400 break-all mb-6">{targetAddress}</p>

        {loading ? (
          <p className="text-gray-400 text-sm">Loading…</p>
        ) : history.length === 0 ? (
          /* AC-A5: empty state, HTTP 200, no error */
          <div className="text-gray-500 text-sm py-8 text-center">
            No check history for this address yet.
          </div>
        ) : (
          <div className="space-y-4">
            {history.map((r) => (
              <div
                key={r.checkDate}
                className={[
                  "rounded-lg border p-4",
                  r.hasRisk
                    ? "border-red-700 bg-red-950/20 risk-flag"
                    : "border-gray-700 bg-gray-900",
                ].join(" ")}
              >
                <div className="flex items-center justify-between mb-2">
                  <span className="font-medium text-sm">{r.checkDate}</span>
                  <span className="text-xs text-gray-400">{r.checkedAt}</span>
                </div>
                <div className="grid grid-cols-2 gap-x-4 gap-y-1 text-xs">
                  <div>
                    <span className="text-gray-400">ERC-8004:</span>{" "}
                    {r.billingStatus === "check_failed" || r.billingStatus === "insufficient_balance" || r.billingStatus === "no_wallet" ? "—" : r.erc8004Registered ? (
                      <span className="text-green-400">Registered</span>
                    ) : (
                      <span className="text-gray-300">Not registered</span>
                    )}
                  </div>
                  <div>
                    <span className="text-gray-400">Reputation:</span>{" "}
                    <span className="text-gray-300">{r.reputationValue ?? "—"}</span>
                  </div>
                  <div>
                    <span className="text-gray-400">TX bucket:</span>{" "}
                    <span className="font-mono text-gray-300">{r.txCountBucket}</span>
                  </div>
                  <div>
                    <span className="text-gray-400">Billing:</span>{" "}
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
                </div>
                {r.riskFlags.length > 0 && (
                  <div className="mt-3 pt-3 border-t border-red-800/50">
                    <p className="text-xs text-red-400 font-medium mb-1">Risk Flags</p>
                    <ul className="space-y-1">
                      {r.riskFlags.map((f) => (
                        <li key={f.flag} className="text-xs text-gray-300">
                          <span className="text-red-400 font-mono">{f.flag}</span>{" "}
                          <span className="text-gray-500">({f.severity})</span>:{" "}
                          {f.evidence}
                        </li>
                      ))}
                    </ul>
                  </div>
                )}
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
