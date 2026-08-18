"use client";

/**
 * /dashboard/watchlist — monitored address CRUD (AC-A1, AC-A2).
 *
 * Requires wallet connection. Redirects to "/" if not authenticated.
 * Displays add-address form + address list with delete controls.
 *
 * Pricing shown: $0.15/address/day (AC-PRICE).
 */

import { useEffect, useRef, useState, useCallback } from "react";
import { useRouter } from "next/navigation";
import { useWallet } from "@/app/context/WalletContext";
import { getAuthCreds } from "@/app/lib/auth-client";

interface WatchlistEntry {
  address: string;
}

export default function WatchlistPage() {
  const { address, isConnected, signMessage, connect } = useWallet();
  const router = useRouter();

  const [entries, setEntries] = useState<WatchlistEntry[]>([]);
  const [loading, setLoading] = useState(true);
  const [newAddress, setNewAddress] = useState("");
  const [addError, setAddError] = useState("");
  const [addLoading, setAddLoading] = useState(false);
  const [deleteLoading, setDeleteLoading] = useState<string | null>(null);
  const [statusMsg, setStatusMsg] = useState("");

  const fetchList = useCallback(async () => {
    if (!address || !signMessage) return;
    const creds = await getAuthCreds(address, signMessage);
    if (!creds) return;
    const resp = await fetch(
      `/api/watchlist?address=${encodeURIComponent(address)}&nonce=${encodeURIComponent(creds.nonce)}&signature=${encodeURIComponent(creds.signature)}`,
    );
    if (resp.ok) {
      const data = await resp.json();
      setEntries((data.addresses as string[]).map((a: string) => ({ address: a })));
    }
    setLoading(false);
  }, [address, signMessage]);

  useEffect(() => {
    if (!isConnected) {
      router.replace("/");
      return;
    }
    fetchList();
  }, [isConnected, fetchList, router]);

  const handleAdd = async (e: React.FormEvent) => {
    e.preventDefault();
    setAddError("");
    setStatusMsg("");
    if (!address || !signMessage) return;

    const trimmed = newAddress.trim();
    if (!trimmed) {
      setAddError("Enter an EVM address.");
      return;
    }
    if (!/^0x[0-9a-fA-F]{40}$/.test(trimmed)) {
      setAddError("Invalid EVM address — must be 0x followed by 40 hex characters.");
      return;
    }

    setAddLoading(true);
    try {
      const creds = await getAuthCreds(address, signMessage);
      if (!creds) {
        setAddError("Auth failed. Please reconnect your wallet.");
        return;
      }
      const resp = await fetch("/api/watchlist", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          owner: address,
          nonce: creds.nonce,
          signature: creds.signature,
          address: trimmed,
        }),
      });
      if (resp.ok) {
        setNewAddress("");
        setStatusMsg("Address added.");
        await fetchList();
      } else {
        const json = await resp.json().catch(() => ({}));
        setAddError(json.error ?? `Error ${resp.status}`);
      }
    } catch {
      setAddError("Network error.");
    } finally {
      setAddLoading(false);
    }
  };

  const handleDelete = async (addr: string) => {
    if (!address || !signMessage) return;
    setDeleteLoading(addr);
    try {
      const creds = await getAuthCreds(address, signMessage);
      if (!creds) return;
      await fetch(`/api/watchlist/${encodeURIComponent(addr)}`, {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ owner: address, nonce: creds.nonce, signature: creds.signature }),
      });
      await fetchList();
      setStatusMsg("Address removed.");
    } catch {
      /* ignore */
    } finally {
      setDeleteLoading(null);
    }
  };

  if (!isConnected) return null;

  return (
    <div className="min-h-screen bg-gray-950 text-gray-100 p-6 font-sans">
      <div className="max-w-2xl mx-auto">
        <h1 className="text-2xl font-bold mb-1">Monitored Addresses</h1>
        <p className="text-sm text-gray-400 mb-6">
          Daily trust checks run automatically. Rate:{" "}
          <span className="font-mono text-green-400">$0.15/address/day</span>, charged
          from your agent wallet.
        </p>

        {/* Add-address form (AC-A1) */}
        <form onSubmit={handleAdd} className="flex gap-2 mb-6">
          <input
            type="text"
            placeholder="0x… (EVM address)"
            value={newAddress}
            onChange={(e) => setNewAddress(e.target.value)}
            className="flex-1 bg-gray-800 border border-gray-700 rounded px-3 py-2 text-sm font-mono focus:outline-none focus:border-green-500"
            disabled={addLoading}
          />
          <button
            type="submit"
            disabled={addLoading}
            className="bg-green-600 hover:bg-green-700 disabled:opacity-50 px-4 py-2 rounded text-sm font-medium"
          >
            {addLoading ? "Adding…" : "Add Address"}
          </button>
        </form>

        {addError && (
          <p className="text-red-400 text-sm mb-4">{addError}</p>
        )}
        {statusMsg && (
          <p className="text-green-400 text-sm mb-4">{statusMsg}</p>
        )}

        {/* Watchlist table */}
        {loading ? (
          <p className="text-gray-400 text-sm">Loading…</p>
        ) : entries.length === 0 ? (
          <p className="text-gray-500 text-sm">
            No addresses in your watchlist yet. Add one above.
          </p>
        ) : (
          <table className="w-full text-sm">
            <thead>
              <tr className="text-left text-gray-400 border-b border-gray-800">
                <th className="pb-2">Address</th>
                <th className="pb-2 w-24 text-right">Action</th>
              </tr>
            </thead>
            <tbody>
              {entries.map(({ address: addr }) => (
                <tr key={addr} className="border-b border-gray-800/50">
                  <td className="py-3 font-mono text-xs break-all">{addr}</td>
                  <td className="py-3 text-right">
                    <button
                      onClick={() => handleDelete(addr)}
                      disabled={deleteLoading === addr}
                      className="text-red-400 hover:text-red-300 disabled:opacity-50 text-xs"
                    >
                      {deleteLoading === addr ? "Removing…" : "Remove"}
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}

        <div className="mt-8 flex gap-4 text-sm">
          <a href="/dashboard/results" className="text-blue-400 hover:text-blue-300">
            → View check results
          </a>
          <a href="/dashboard/usage" className="text-blue-400 hover:text-blue-300">
            → Usage &amp; receipts
          </a>
        </div>
      </div>
    </div>
  );
}
