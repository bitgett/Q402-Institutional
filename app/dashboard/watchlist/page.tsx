"use client";

import { useEffect, useRef, useState, useCallback } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { useWallet } from "@/app/context/WalletContext";
import { getAuthCreds } from "@/app/lib/auth-client";
import { authHeaders } from "@/app/lib/auth-headers";
import { ConsoleSidebar } from "../ConsoleSidebar";

const EVM_RE = /^0x[a-fA-F0-9]{40}$/;

function shortAddr(a: string) {
  return `${a.slice(0, 6)}…${a.slice(-4)}`;
}

export default function WatchlistPage() {
  const { address, isConnected, signMessage } = useWallet();
  const router = useRouter();

  const [entries, setEntries] = useState<string[]>([]);
  const [loading, setLoading] = useState(true);
  const [newAddress, setNewAddress] = useState("");
  const [newLabel, setNewLabel] = useState("");
  const [addError, setAddError] = useState("");
  const [addLoading, setAddLoading] = useState(false);
  const [toastVisible, setToastVisible] = useState(false);
  const toastTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [newChain, setNewChain] = useState("Base");
  const [deleteTarget, setDeleteTarget] = useState<string | null>(null);
  const [deleteLoading, setDeleteLoading] = useState(false);

  const fetchList = useCallback(async () => {
    if (!address || !signMessage) return;
    const creds = await getAuthCreds(address, signMessage);
    if (!creds.ok) return;
    const resp = await fetch(
      `/api/watchlist?address=${encodeURIComponent(address)}`,
      { headers: authHeaders(creds) },
    );
    if (resp.ok) {
      const data = await resp.json();
      setEntries(data.addresses as string[]);
    }
    setLoading(false);
  }, [address, signMessage]);

  useEffect(() => {
    if (!isConnected) { router.replace("/"); return; }
    fetchList();
  }, [isConnected, fetchList, router]);

  const handleAdd = async (e: React.FormEvent) => {
    e.preventDefault();
    setAddError("");
    if (!address || !signMessage) return;
    const trimmed = newAddress.trim();
    if (!trimmed) { setAddError("Enter a valid EVM address: 0x followed by 40 hex characters."); return; }
    if (!EVM_RE.test(trimmed)) { setAddError("Enter a valid EVM address: 0x followed by 40 hex characters."); return; }
    setAddLoading(true);
    try {
      const creds = await getAuthCreds(address, signMessage);
      if (!creds.ok) { setAddError("Auth failed. Reconnect your wallet."); return; }
      const resp = await fetch("/api/watchlist", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ owner: address, nonce: creds.nonce, signature: creds.signature, address: trimmed }),
      });
      if (resp.ok) {
        setNewAddress("");
        setNewLabel("");
        await fetchList();
        if (toastTimer.current) clearTimeout(toastTimer.current);
        setToastVisible(true);
        toastTimer.current = setTimeout(() => setToastVisible(false), 2200);
      } else {
        const json = await resp.json().catch(() => ({}));
        setAddError(json.error ?? `Error ${resp.status}`);
      }
    } catch { setAddError("Network error."); }
    finally { setAddLoading(false); }
  };

  const confirmDelete = async () => {
    if (!deleteTarget || !address || !signMessage) return;
    setDeleteLoading(true);
    try {
      const creds = await getAuthCreds(address, signMessage);
      if (!creds.ok) return;
      await fetch(`/api/watchlist/${encodeURIComponent(deleteTarget)}`, {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ owner: address, nonce: creds.nonce, signature: creds.signature }),
      });
      await fetchList();
    } catch { /* ignore */ }
    finally { setDeleteLoading(false); setDeleteTarget(null); }
  };

  if (!isConnected) return null;

  return (
    <div className="console">
      <ConsoleSidebar watchlistCount={entries.length} walletAddress={address} />

      <div className="console-main">
        <div className="topbar">
          <div className="crumbs">
            <Link className="root" href="/dashboard" style={{ color: "var(--ink-62)", fontWeight: 500 }}>Q402</Link>
            <span className="sep">/</span>
            <span className="cur">Watchlist</span>
          </div>
          <div className="tb-right">
            <span className="wallet-chip">
              <span className="d" />
              {address ? shortAddr(address) : "Not connected"}
            </span>
          </div>
        </div>

        <div className="content">
          <div className="page-head">
            <div>
              <h1>Watchlist</h1>
              <div className="sub">
                Addresses checked once daily at 06:00 UTC.{" "}
                <b>{entries.length} of 50 on your plan.</b>
              </div>
            </div>
          </div>

          {/* Add form */}
          <div className="card card-pad" style={{ marginBottom: 20 }}>
            <form className="add-grid" onSubmit={handleAdd}>
              <div className={`field${addError ? " invalid" : ""}`}>
                <label htmlFor="wl-addr">Address <span className="req">*</span></label>
                <input
                  id="wl-addr"
                  className="input mono"
                  placeholder="0x0000000000000000000000000000000000000000"
                  value={newAddress}
                  onChange={e => { setNewAddress(e.target.value); setAddError(""); }}
                  disabled={addLoading}
                  autoComplete="off"
                />
                {addError && (
                  <div className="errmsg add-err">
                    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true"><circle cx="12" cy="12" r="10"/><path d="M12 8v4M12 16h.01"/></svg>
                    {addError}
                  </div>
                )}
              </div>
              <div className="field">
                <label htmlFor="wl-label">Label</label>
                <input
                  id="wl-label"
                  className="input"
                  placeholder="e.g. Treasury ops"
                  value={newLabel}
                  onChange={e => setNewLabel(e.target.value)}
                  disabled={addLoading}
                />
              </div>
              <div className="field">
                <label htmlFor="wl-chain">Chain</label>
                <select
                  id="wl-chain"
                  className="select"
                  value={newChain}
                  onChange={e => setNewChain(e.target.value)}
                  disabled={addLoading}
                >
                  <option>Base</option>
                  <option>Ethereum</option>
                  <option>Arbitrum</option>
                  <option>BNB Chain</option>
                  <option>All chains</option>
                </select>
              </div>
              <button type="submit" className="btn btn-primary btn-sm" disabled={addLoading}>
                {addLoading ? "Adding…" : "Add address"}
              </button>
            </form>
          </div>

          {/* List / empty */}
          {loading ? (
            <div className="card">
              <div className="table-wrap">
                <table className="dt">
                  <thead><tr><th>Address</th><th>Label</th><th>Chain</th><th>Status</th><th className="num">Actions</th></tr></thead>
                  <tbody>
                    {[0,1,2].map(i => (
                      <tr key={i}>
                        <td><div className="sk" style={{ width: 120 }} /></td>
                        <td><div className="sk" style={{ width: 90 }} /></td>
                        <td><div className="sk" style={{ width: 60 }} /></td>
                        <td><div className="sk" style={{ width: 80 }} /></td>
                        <td><div className="sk" style={{ width: 60, marginLeft: "auto" }} /></td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          ) : entries.length === 0 ? (
            <div className="card">
              <div className="state-block">
                <div className="glyph muted">
                  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true"><path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7-10-7-10-7z"/><circle cx="12" cy="12" r="3"/></svg>
                </div>
                <h3>No addresses yet</h3>
                <p>Add an EVM address above to start daily monitoring.</p>
              </div>
            </div>
          ) : (
            <div className="card">
              <div className="card-head">
                <h3>Watched addresses</h3>
                <span className="meta"><b>{entries.length}</b> addresses</span>
              </div>
              <div className="table-wrap">
                <table className="dt">
                  <thead>
                    <tr>
                      <th>Address</th>
                      <th>Label</th>
                      <th>Chain</th>
                      <th>Status</th>
                      <th className="num">Actions</th>
                    </tr>
                  </thead>
                  <tbody>
                    {entries.map(addr => (
                      <tr key={addr}>
                        <td className="addr">{shortAddr(addr)}</td>
                        <td>—</td>
                        <td>Base</td>
                        <td><span className="badge neutral"><span className="d" />Not checked yet</span></td>
                        <td className="num">
                          <span className="row-act">
                            <Link className="tbtn" href={`/dashboard/address/${addr}`}>View</Link>
                            <button className="tbtn danger" onClick={() => setDeleteTarget(addr)}>Delete</button>
                          </span>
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

      {/* Toast */}
      <div className={`toast${toastVisible ? " show" : ""}`} role="status" aria-live="polite">
        <span className="ic">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true"><path d="M20 6L9 17l-5-5"/></svg>
        </span>
        Address added to watchlist
      </div>

      {/* Delete confirm modal */}
      <div id="m-del" className={`modal-scrim${deleteTarget ? " open" : ""}`} role="dialog" aria-modal="true" aria-label="Confirm delete">
        <div className="modal">
          <div className="modal-head">
            <h3>Remove address?</h3>
            <button className="x" onClick={() => setDeleteTarget(null)} aria-label="Close">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true"><path d="M18 6 6 18M6 6l12 12"/></svg>
            </button>
          </div>
          <div className="modal-body modal-center">
            <p>Remove <span className="addr" style={{ fontFamily: "var(--mono)", fontSize: 13 }}>{deleteTarget ? shortAddr(deleteTarget) : ""}</span> from your watchlist?</p>
            <p>Past results for this address are kept in history.</p>
            <div className="modal-actions">
              <button
                className="btn btn-primary"
                style={{ background: "var(--err)", borderColor: "var(--err)" }}
                onClick={confirmDelete}
                disabled={deleteLoading}
              >
                {deleteLoading ? "Removing…" : "Delete address"}
              </button>
              <button className="btn btn-secondary" onClick={() => setDeleteTarget(null)}>Keep watching</button>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
