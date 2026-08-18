"use client";

/**
 * /dashboard/results — daily check results table (AC-A3).
 *
 * Columns: address, check date, ERC-8004 status, reputation, tx bucket, risk flags.
 * Risk rows carry className "risk-flag" for DOM assertions (AC-A3).
 * Insufficient-balance rows show "余额不足" (AC-A7).
 *
 * Auth: wallet required; redirects to "/" if not connected.
 * Pricing shown: $0.15/address/day (AC-PRICE).
 */

import { useEffect, useState, useCallback } from "react";
import { useRouter } from "next/navigation";
import { useWallet } from "@/app/context/WalletContext";
import { getAuthCreds } from "@/app/lib/auth-client";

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

const SEVERITY_COLOR: Record<string, string> = {
  high: "text-red-400",
  medium: "text-orange-400",
  low: "text-yellow-400",
};

export default function ResultsPage() {
  const { address, isConnected, signMessage } = useWallet();
  const router = useRouter();
  const [results, setResults] = useState<CheckResult[]>([]);
  const [loading, setLoading] = useState(true);

  const fetchResults = useCallback(async () => {
    if (!address || !signMessage) return;
    const creds = await getAuthCreds(address, signMessage);
    if (!creds) { setLoading(false); return; }
    const resp = await fetch(
      `/api/watchlist/results?address=${encodeURIComponent(address)}&nonce=${encodeURIComponent(creds.nonce)}&signature=${encodeURIComponent(creds.signature)}`,
    );
    if (resp.ok) {
      const data = await resp.json();
      setResults(data.results ?? []);
    }
    setLoading(false);
  }, [address, signMessage]);

  useEffect(() => {
    if (!isConnected) { router.replace("/"); return; }
    (async () => { await fetchResults(); })();
  }, [isConnected, fetchResults, router]);

  if (!isConnected) return null;

  return (
    <div className="min-h-screen bg-gray-950 text-gray-100 p-6 font-sans">
      <div className="max-w-5xl mx-auto">
        <h1 className="text-2xl font-bold mb-1">Check Results</h1>
        <p className="text-sm text-gray-400 mb-6">
          Daily trust checks at{" "}
          <span className="font-mono text-green-400">$0.15/address/day</span>.
          Risk rows are highlighted.
        </p>

        {loading ? (
          <p className="text-gray-400 text-sm">Loading…</p>
        ) : results.length === 0 ? (
          <p className="text-gray-500 text-sm">
            No results yet. Add addresses to your{" "}
            <a href="/dashboard/watchlist" className="text-blue-400 hover:underline">
              watchlist
            </a>{" "}
            and wait for the daily check.
          </p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm border-collapse">
              <thead>
                <tr className="text-left text-gray-400 border-b border-gray-800">
                  <th className="pb-2 pr-4">Address</th>
                  <th className="pb-2 pr-4">Check Date</th>
                  <th className="pb-2 pr-4">ERC-8004</th>
                  <th className="pb-2 pr-4">Reputation</th>
                  <th className="pb-2 pr-4">TX Bucket</th>
                  <th className="pb-2 pr-4">Risk Flags</th>
                  <th className="pb-2">Billing</th>
                </tr>
              </thead>
              <tbody>
                {results.map((r) => (
                  <tr
                    key={`${r.address}-${r.checkDate}`}
                    className={[
                      "border-b border-gray-800/50 align-top",
                      // AC-A3: risk-flag class on risk rows
                      r.hasRisk ? "risk-flag bg-red-950/20" : "",
                    ].join(" ")}
                  >
                    <td className="py-2 pr-4">
                      <a
                        href={`/dashboard/address/${r.address}`}
                        className="font-mono text-xs text-blue-400 hover:underline break-all"
                      >
                        {r.address.slice(0, 10)}…{r.address.slice(-4)}
                      </a>
                    </td>
                    <td className="py-2 pr-4 text-xs text-gray-300">{r.checkDate}</td>
                    <td className="py-2 pr-4 text-xs">
                      {r.billingStatus === "check_failed" || r.billingStatus === "insufficient_balance" || r.billingStatus === "no_wallet" ? (
                        <span className="text-gray-500">—</span>
                      ) : r.erc8004Registered ? (
                        <span className="text-green-400">✓ Registered</span>
                      ) : (
                        <span className="text-gray-400">Not registered</span>
                      )}
                    </td>
                    <td className="py-2 pr-4 text-xs text-gray-300">
                      {r.reputationValue ?? "—"}
                    </td>
                    <td className="py-2 pr-4 text-xs font-mono text-gray-300">
                      {r.txCountBucket}
                    </td>
                    <td className="py-2 pr-4">
                      {r.billingStatus === "check_failed" || r.billingStatus === "insufficient_balance" || r.billingStatus === "no_wallet" ? (
                        <span className="text-gray-500 text-xs">—</span>
                      ) : r.riskFlags.length === 0 ? (
                        <span className="text-green-400 text-xs">None</span>
                      ) : (
                        <ul className="text-xs space-y-0.5">
                          {r.riskFlags.map((f) => (
                            <li key={f.flag} className={SEVERITY_COLOR[f.severity] ?? "text-gray-400"}>
                              {f.flag}
                            </li>
                          ))}
                        </ul>
                      )}
                    </td>
                    <td className="py-2 text-xs">
                      {r.billingStatus === "pending_settlement" ? (
                        <span className="text-blue-400">${r.amountUsdc.toFixed(2)} pending</span>
                      ) : r.billingStatus === "check_failed" ? (
                        <span className="text-gray-500">Check failed</span>
                      ) : r.billingStatus === "insufficient_balance" ? (
                        <span className="text-amber-400 font-medium">余额不足</span>
                      ) : (
                        <span className="text-gray-500">No wallet</span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        <div className="mt-6 flex gap-4 text-sm">
          <a href="/dashboard/watchlist" className="text-blue-400 hover:text-blue-300">
            ← Manage watchlist
          </a>
          <a href="/dashboard/usage" className="text-blue-400 hover:text-blue-300">
            → Usage &amp; receipts
          </a>
        </div>
      </div>
    </div>
  );
}
