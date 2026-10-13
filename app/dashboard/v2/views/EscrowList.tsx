"use client";

/**
 * EscrowList - the track + act half of the Escrow view.
 *
 * B1: CHAIN_META is now loaded dynamically from /api/escrow/chains — no
 *     hardcoded chain name or explorer-URL whitelist remains in this file.
 * B2: owner-EOA escrows on chains with supportsX402=true now show a Fund
 *     button that drives the complete x402 EIP-3009 flow (402 challenge →
 *     TransferWithAuthorization sign → retry with PAYMENT-SIGNATURE).
 * B3: Before signing any typed-data action (release/dispute/x402 lock),
 *     wallet_switchEthereumChain is issued. Rejection is distinguished from
 *     other errors so the message is accurate.
 * M3: Structured limit-exceeded errors from the backend (spent/limit/requested)
 *     are formatted into human-readable text instead of showing the raw enum.
 */

import { useCallback, useEffect, useState } from "react";
import { useWallet } from "@/app/context/WalletContext";
import { v2, fs } from "../theme";
import { displayFont, shortAddr } from "../primitives";
import { getAuthCreds, clearAuthCache, getActionAuth } from "@/app/lib/auth-client";
import { getEscrowInfo, buildEscrowActionTypedData, randomEscrowNonce } from "@/app/lib/escrow-sign";
import { getEscrowChains, type ChainMeta } from "@/app/lib/escrow-chains-client";

type EscrowAction = "lock" | "release" | "dispute" | "refund";

interface PublicEscrow {
  id: string;
  onchainEscrowId: string;
  buyer: string;
  fundedBy: "owner" | "agent";
  seller: string;
  chain: string;
  token: "USDC" | "USDT";
  amount: string;
  arbiter?: string;
  memo?: string;
  releaseDeadline: string;
  status: "pending" | "open" | "disputed" | "released" | "refunded" | "cancelled" | "expired";
  createdAt: string;
  lockTxHash?: string;
  settleTxHash?: string;
  disputeTxHash?: string;
  receiptId?: string;
  sandbox: boolean;
}

// Chain colors are UI-only metadata — not part of the API response.
const CHAIN_COLORS: Record<string, string> = {
  bnb: "#F0B90B",
  sepolia: "#627EEA",
  "base-sepolia": "#0052FF",
  base: "#0052FF",
};

const STATUS: Record<PublicEscrow["status"], { color: string; label: string }> = {
  pending: { color: v2.yellow, label: "Pending funding" },
  open: { color: v2.mint, label: "Funded" },
  disputed: { color: "#ff9d5c", label: "Disputed" },
  released: { color: v2.mint, label: "Released" },
  refunded: { color: v2.muted, label: "Refunded" },
  cancelled: { color: v2.muted, label: "Cancelled" },
  expired: { color: v2.muted, label: "Expired" },
};

const DEEP_REPORT_PAGE_LIVE = true;

const PAGE_SIZE = 100;
const RESOLVE_WINDOW_MS = 14 * 24 * 60 * 60 * 1000;

const ACTIVE_STATUSES = new Set<PublicEscrow["status"]>(["pending", "open", "disputed"]);
function bucketOf(s: PublicEscrow["status"]): "active" | "history" {
  return ACTIVE_STATUSES.has(s) ? "active" : "history";
}
export type EscrowFilter = "active" | "history" | "all";
export interface EscrowCounts {
  active: number;
  history: number;
  total: number;
}

function fmtDate(iso: string) {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? "-" : d.toLocaleDateString("en-US", { month: "short", day: "numeric" });
}
function shortHash(h: string) {
  return h ? `${h.slice(0, 8)}…${h.slice(-6)}` : "-";
}

/** Format structured limit errors from the backend into human-readable text. */
function formatActionError(data: Record<string, unknown>, fallback: string): string {
  if (data.error === "DAILY_LIMIT_EXCEEDED" && data.spent != null && data.limit != null && data.requested != null) {
    return `Daily limit exceeded: $${data.requested} requested, $${data.spent} of $${data.limit} already spent today.`;
  }
  if (data.error === "PER_TX_LIMIT_EXCEEDED" && data.limit != null && data.requested != null) {
    return `Per-transaction limit exceeded: $${data.requested} requested, max $${data.limit}.`;
  }
  return (data.error as string | undefined) ?? fallback;
}

export interface EscrowListProps {
  ownerAddress: string | null;
  signMessage: (message: string) => Promise<string | null>;
  refreshKey?: number;
  onCreate?: () => void;
  filter?: EscrowFilter;
  onCounts?: (c: EscrowCounts) => void;
}

export function EscrowList({ ownerAddress, signMessage, refreshKey, onCreate, filter = "all", onCounts }: EscrowListProps) {
  const { signTypedData, switchChain } = useWallet();
  const [escrows, setEscrows] = useState<PublicEscrow[]>([]);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [offset, setOffset] = useState(0);
  const [hasMore, setHasMore] = useState(false);
  const [copied, setCopied] = useState<string | null>(null);
  const [confirming, setConfirming] = useState<{ id: string; action: EscrowAction } | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [actionErr, setActionErr] = useState<{ id: string; msg: string } | null>(null);
  const [riskUpsell, setRiskUpsell] = useState<{
    escrowId: string;
    chain: string;
    riskFlags: { flag: string; severity: string }[];
    deepReportUrl: string;
    priceUsdc: number;
  } | null>(null);
  // B1: dynamic chain metadata loaded from /api/escrow/chains
  const [chainMeta, setChainMeta] = useState<Record<string, ChainMeta>>({});

  useEffect(() => {
    getEscrowChains().then((list) => {
      const m: Record<string, ChainMeta> = {};
      for (const c of list) m[c.key] = c;
      setChainMeta(m);
    });
  }, []);

  const fetchPage = useCallback(
    async (pageOffset: number, append: boolean) => {
      if (!ownerAddress) return;
      setLoading(true);
      setLoadError(null);
      try {
        let auth = await getAuthCreds(ownerAddress, signMessage);
        if (!auth.ok) { setLoading(false); return; }
        const url = (a: { nonce: string; signature: string }) =>
          `/api/escrow?address=${ownerAddress}&nonce=${encodeURIComponent(a.nonce)}&sig=${encodeURIComponent(a.signature)}&limit=${PAGE_SIZE}&offset=${pageOffset}`;
        let res = await fetch(url(auth));
        if (res.status === 401) {
          clearAuthCache(ownerAddress);
          auth = await getAuthCreds(ownerAddress, signMessage);
          if (!auth.ok) { setLoading(false); return; }
          res = await fetch(url(auth));
        }
        if (!res.ok) { setLoadError("Could not load escrows."); setLoading(false); return; }
        const data = (await res.json()) as { escrows: PublicEscrow[]; hasMore?: boolean };
        const incoming = data.escrows ?? [];
        setEscrows((prev) => (append ? [...prev, ...incoming] : incoming));
        setHasMore(!!data.hasMore);
        setOffset(pageOffset + PAGE_SIZE);
      } catch {
        setLoadError("Could not load escrows.");
      } finally {
        setLoading(false);
      }
    },
    [ownerAddress, signMessage],
  );

  useEffect(() => { void fetchPage(0, false); }, [fetchPage, refreshKey]);

  useEffect(() => {
    if (!onCounts) return;
    let active = 0;
    for (const e of escrows) if (bucketOf(e.status) === "active") active++;
    onCounts({ active, history: escrows.length - active, total: escrows.length });
  }, [escrows, onCounts]);

  const runAction = useCallback(
    async (esc: PublicEscrow, action: EscrowAction) => {
      setActionErr(null);
      setConfirming(null);
      setBusy(esc.id);

      try {
        // ── B2: x402 EIP-3009 lock for owner-EOA escrows on capable chains ───
        if (action === "lock" && esc.fundedBy !== "agent") {
          const meta = chainMeta[esc.chain];
          if (!meta?.supportsX402) {
            setActionErr({ id: esc.id, msg: "Fund this escrow via a Q402 agent (q402_escrow_lock)." });
            setBusy(null);
            return;
          }

          // Step 1: POST without payment to obtain the 402 challenge
          const res1 = await fetch(`/api/escrow/${esc.id}/lock`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: "{}",
          });
          if (res1.status !== 402) {
            const d = (await res1.json().catch(() => ({}))) as Record<string, unknown>;
            setActionErr({ id: esc.id, msg: formatActionError(d, "Could not initiate lock.") });
            setBusy(null);
            return;
          }
          const challenge = (await res1.json().catch(() => null)) as {
            accepts?: { network?: string; asset?: string; amount?: string; payTo?: string; maxTimeoutSeconds?: number; extra?: { name?: string; version?: string } }[];
          } | null;
          const accept = challenge?.accepts?.[0];
          if (!accept?.network || !accept.asset || !accept.amount || !accept.payTo) {
            setActionErr({ id: esc.id, msg: "Unexpected challenge format from server." });
            setBusy(null);
            return;
          }

          // Step 2: B3 - Switch to the target chain before signing
          const chainId = parseInt(accept.network.split(":")[1] ?? "0", 10);
          if (!chainId) {
            setActionErr({ id: esc.id, msg: "Could not determine chain from payment challenge." });
            setBusy(null);
            return;
          }
          const sw = await switchChain(chainId, {
            chainName: meta.name,
            rpcUrl: meta.rpc,
            explorerUrl: meta.explorerTx.replace(/\/tx\/$/, ""),
          });
          if (!sw.ok) {
            setActionErr({
              id: esc.id,
              msg: sw.rejected
                ? "Chain switch rejected. Please switch to the correct network and try again."
                : "Could not switch to the required chain.",
            });
            setBusy(null);
            return;
          }

          // Step 3: Build and sign TransferWithAuthorization typed data
          const tokenAddress = accept.asset;
          const vault = accept.payTo;
          const amount = accept.amount;
          const tokenDomain = accept.extra;
          const validAfter = "0";
          const validBefore = String(Math.floor(Date.now() / 1000) + (accept.maxTimeoutSeconds ?? 300));
          const nonceBytes = new Uint8Array(32);
          crypto.getRandomValues(nonceBytes);
          const nonce32 = "0x" + Array.from(nonceBytes).map((b) => b.toString(16).padStart(2, "0")).join("");

          const typedData = {
            types: {
              EIP712Domain: [
                { name: "name", type: "string" },
                { name: "version", type: "string" },
                { name: "chainId", type: "uint256" },
                { name: "verifyingContract", type: "address" },
              ],
              TransferWithAuthorization: [
                { name: "from", type: "address" },
                { name: "to", type: "address" },
                { name: "value", type: "uint256" },
                { name: "validAfter", type: "uint256" },
                { name: "validBefore", type: "uint256" },
                { name: "nonce", type: "bytes32" },
              ],
            },
            primaryType: "TransferWithAuthorization",
            domain: {
              name: tokenDomain?.name ?? "USD Coin",
              version: tokenDomain?.version ?? "2",
              chainId,
              verifyingContract: tokenAddress,
            },
            message: {
              from: esc.buyer,
              to: vault,
              value: amount,
              validAfter,
              validBefore,
              nonce: nonce32,
            },
          };

          const sig = await signTypedData(typedData);
          if (!sig) {
            setActionErr({ id: esc.id, msg: "Signature rejected." });
            setBusy(null);
            return;
          }

          // Step 4: Retry with PAYMENT-SIGNATURE header
          const paymentPayload = {
            scheme: "exact",
            network: accept.network,
            payload: {
              signature: sig,
              authorization: {
                from: esc.buyer,
                to: vault,
                value: amount,
                validAfter,
                validBefore,
                nonce: nonce32,
              },
            },
          };
          const paymentHeader = btoa(JSON.stringify(paymentPayload));

          const res2 = await fetch(`/api/escrow/${esc.id}/lock`, {
            method: "POST",
            headers: { "Content-Type": "application/json", "PAYMENT-SIGNATURE": paymentHeader },
            body: "{}",
          });
          const data2 = (await res2.json().catch(() => ({}))) as Record<string, unknown> & {
            trustPrecheck?: {
              riskFlags: { flag: string; severity: string }[];
              hasRisks: boolean;
              deepReportUpsell?: { url: string; priceUsdc: number };
            };
          };
          if (!res2.ok) {
            setActionErr({ id: esc.id, msg: formatActionError(data2, "Lock failed.") });
            setBusy(null);
            return;
          }
          if (data2.trustPrecheck?.hasRisks && data2.trustPrecheck.deepReportUpsell) {
            setRiskUpsell({
              escrowId: esc.id,
              chain: esc.chain,
              riskFlags: data2.trustPrecheck.riskFlags,
              deepReportUrl: data2.trustPrecheck.deepReportUpsell.url,
              priceUsdc: data2.trustPrecheck.deepReportUpsell.priceUsdc,
            });
          }
          await fetchPage(0, false);
          return;
        }

        let body: string;
        if (action === "refund") {
          body = "{}";
        } else if (esc.fundedBy === "agent") {
          if (!ownerAddress) {
            setActionErr({ id: esc.id, msg: "Connect your wallet." });
            setBusy(null);
            return;
          }
          const intent = {
            escrowId: esc.id, onchainEscrowId: esc.onchainEscrowId, chain: esc.chain,
            seller: esc.seller, amount: esc.amount, walletId: esc.buyer,
          };
          const auth = await getActionAuth(ownerAddress, `escrow_${action}`, intent, signMessage);
          if (!auth) {
            setActionErr({ id: esc.id, msg: "Approve the action in your wallet (or it was rejected)." });
            setBusy(null);
            return;
          }
          body = JSON.stringify({ address: ownerAddress, challenge: auth.challenge, signature: auth.signature });
        } else {
          // Owner-EOA signed vault action (release / dispute)
          const info = await getEscrowInfo(esc.chain);

          // B3: Switch to the correct chain before requesting the signature
          const sw = await switchChain(info.chainId, {
            chainName: chainMeta[esc.chain]?.name ?? esc.chain,
            rpcUrl: chainMeta[esc.chain]?.rpc ?? "",
          });
          if (!sw.ok) {
            setActionErr({
              id: esc.id,
              msg: sw.rejected
                ? "Chain switch rejected. Please switch to the correct network and try again."
                : "Could not switch to the required chain.",
            });
            setBusy(null);
            return;
          }

          const nonce = randomEscrowNonce();
          const deadline = String(Math.floor(Date.now() / 1000) + 900);
          const typedData = buildEscrowActionTypedData(action as "release" | "dispute", info, esc.onchainEscrowId, nonce, deadline);
          const sig = await signTypedData(typedData);
          if (!sig) {
            setActionErr({ id: esc.id, msg: "Signature rejected." });
            setBusy(null);
            return;
          }
          body = JSON.stringify({ sig, nonce, deadline });
        }

        const res = await fetch(`/api/escrow/${esc.id}/${action}`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body,
        });
        const data = (await res.json().catch(() => ({}))) as Record<string, unknown> & {
          trustPrecheck?: {
            riskFlags: { flag: string; severity: string }[];
            hasRisks: boolean;
            deepReportUpsell?: { url: string; priceUsdc: number };
          };
        };
        if (!res.ok) {
          setActionErr({ id: esc.id, msg: formatActionError(data, `Could not ${action}.`) });
          setBusy(null);
          return;
        }
        if (action === "lock" && data.trustPrecheck?.hasRisks && data.trustPrecheck.deepReportUpsell) {
          setRiskUpsell({
            escrowId: esc.id,
            chain: esc.chain,
            riskFlags: data.trustPrecheck.riskFlags,
            deepReportUrl: data.trustPrecheck.deepReportUpsell.url,
            priceUsdc: data.trustPrecheck.deepReportUpsell.priceUsdc,
          });
        }
        await fetchPage(0, false);
      } catch (e) {
        setActionErr({ id: esc.id, msg: e instanceof Error ? e.message : `Could not ${action}.` });
      } finally {
        setBusy(null);
      }
    },
    [signTypedData, switchChain, ownerAddress, signMessage, fetchPage, chainMeta],
  );

  function copyId(id: string) {
    navigator.clipboard.writeText(id).then(() => {
      setCopied(id);
      setTimeout(() => setCopied((c) => (c === id ? null : c)), 1800);
    });
  }

  if (!ownerAddress) return <Empty text="Connect your wallet to see your escrows." />;
  if (loadError) return <Empty text={loadError} tone="red" />;
  if (loading && escrows.length === 0) return <Empty text="Loading escrows…" />;

  const displayed = filter === "all" ? escrows : escrows.filter((e) => bucketOf(e.status) === filter);
  if (displayed.length === 0) {
    const isHistory = filter === "history";
    return (
      <div style={{ padding: "44px 20px", textAlign: "center" }}>
        <div style={{ width: 56, height: 56, borderRadius: 16, margin: "0 auto", background: "rgba(255,218,0,.08)", border: `1px solid ${v2.yellow}2e`, display: "grid", placeItems: "center", color: v2.yellow }}>
          <VaultGlyph size={26} />
        </div>
        <div style={{ color: v2.text, fontFamily: displayFont, fontSize: fs.title, fontWeight: 600, marginTop: 16 }}>
          {isHistory ? "Nothing settled yet" : filter === "active" ? "No active escrows" : "No escrows yet"}
        </div>
        <div style={{ color: v2.muted, fontSize: fs.base, lineHeight: 1.55, maxWidth: 380, margin: "6px auto 0" }}>
          {isHistory
            ? "Released, refunded, and disputed escrows will show up here once they settle."
            : "Create one to hold funds safely until the work is delivered, then release to the seller or get refunded."}
        </div>
        {!isHistory && onCreate && (
          <button onClick={onCreate} style={emptyCta}>Create {filter === "active" ? "an" : "your first"} escrow</button>
        )}
      </div>
    );
  }

  return (
    <div style={{ overflowX: "auto" }}>
      {riskUpsell && (
        <RiskUpsellBanner
          riskFlags={riskUpsell.riskFlags}
          deepReportUrl={riskUpsell.deepReportUrl}
          priceUsdc={riskUpsell.priceUsdc}
          isTestnet={!!chainMeta[riskUpsell.chain]?.isTestnet}
          onDismiss={() => setRiskUpsell(null)}
        />
      )}
      <table style={{ width: "100%", minWidth: 720, borderCollapse: "collapse" }}>
        <thead>
          <tr style={{ borderBottom: `1px solid ${v2.line}` }}>
            <Th>Escrow</Th>
            <Th>Seller</Th>
            <Th>Network</Th>
            <Th>Status</Th>
            <Th align="right">Amount</Th>
            <Th align="right">Action</Th>
          </tr>
        </thead>
        <tbody>
          {displayed.map((e, i) => {
            const meta = chainMeta[e.chain];
            const explorerBase = meta?.explorerTx ?? "";
            const settleUrl = e.settleTxHash && explorerBase ? explorerBase + e.settleTxHash : "";
            const lockUrl = e.lockTxHash && explorerBase ? explorerBase + e.lockTxHash : "";
            const now = Date.now();
            const deadlineMs = new Date(e.releaseDeadline).getTime();
            const refundReady =
              (e.status === "open" && now >= deadlineMs) ||
              (e.status === "disputed" && now >= deadlineMs + RESOLVE_WINDOW_MS);
            const chainName = meta?.name ?? e.chain.toUpperCase();
            const chainColor = CHAIN_COLORS[e.chain] ?? v2.muted;
            return (
              <tr key={e.id} style={{ borderBottom: i === displayed.length - 1 ? "none" : `1px solid rgba(255,255,255,.05)` }}>
                <Td>
                  <div style={{ fontSize: fs.cardTitle, color: v2.text, fontWeight: 500 }}>{e.memo || "Escrow"}</div>
                  <div style={{ fontSize: fs.body, color: v2.muted2, marginTop: 3, display: "flex", flexWrap: "wrap", alignItems: "center", gap: 4 }}>
                    <span>{fmtDate(e.createdAt)}</span>
                    <Dot />
                    <button onClick={() => copyId(e.id)} style={linkBtn}>
                      {copied === e.id ? "copied" : "copy id"}
                    </button>
                    {e.arbiter && (
                      <>
                        <Dot />
                        <span title={`Arbiter ${e.arbiter}`} style={{ color: v2.muted2 }}>
                          arbiter {shortAddr(e.arbiter)}
                        </span>
                      </>
                    )}
                    {lockUrl && (
                      <>
                        <Dot />
                        <a href={lockUrl} target="_blank" rel="noopener noreferrer" title="Funding (lock) transaction" style={{ color: v2.mint, fontFamily: displayFont, textDecoration: "none" }}>
                          lock {shortHash(e.lockTxHash!)} ↗
                        </a>
                      </>
                    )}
                    {settleUrl && (
                      <>
                        <Dot />
                        <a href={settleUrl} target="_blank" rel="noopener noreferrer" title="Settlement (release/refund) transaction" style={{ color: v2.yellow, fontFamily: displayFont, textDecoration: "none" }}>
                          settle {shortHash(e.settleTxHash!)} ↗
                        </a>
                      </>
                    )}
                    {e.receiptId && (
                      <>
                        <Dot />
                        <a href={`/receipt/${e.receiptId}`} target="_blank" rel="noopener noreferrer" style={{ color: v2.mint, textDecoration: "none" }}>
                          Receipt ↗
                        </a>
                      </>
                    )}
                    {actionErr?.id === e.id && (
                      <>
                        <Dot />
                        <span style={{ color: v2.red }}>{actionErr.msg}</span>
                      </>
                    )}
                  </div>
                </Td>
                <Td>
                  <span style={{ fontSize: fs.base, color: v2.muted, fontFamily: displayFont }} title={e.seller}>
                    {shortAddr(e.seller)}
                  </span>
                </Td>
                <Td>
                  <span style={{ display: "inline-flex", alignItems: "center", gap: 6, fontSize: fs.base, color: v2.muted }}>
                    <span style={{ width: 7, height: 7, borderRadius: 999, background: chainColor, flexShrink: 0 }} />
                    {chainName}
                  </span>
                </Td>
                <Td>
                  <StatusPill status={e.status} />
                </Td>
                <Td align="right">
                  <span style={{ fontSize: fs.base, fontWeight: 600, fontFamily: displayFont }}>
                    {e.amount} <span style={{ color: v2.muted2, fontWeight: 400 }}>{e.token}</span>
                  </span>
                </Td>
                <Td align="right">
                  <ActionCell
                    esc={e}
                    refundReady={refundReady}
                    busy={busy === e.id}
                    confirming={confirming?.id === e.id ? confirming.action : null}
                    x402Capable={!!chainMeta[e.chain]?.supportsX402}
                    onArm={(action) => { setActionErr(null); setConfirming({ id: e.id, action }); }}
                    onCancel={() => setConfirming(null)}
                    onConfirm={(action) => runAction(e, action)}
                  />
                </Td>
              </tr>
            );
          })}
        </tbody>
      </table>

      {hasMore && (
        <div style={{ paddingTop: 16, textAlign: "center", borderTop: `1px solid ${v2.line}`, marginTop: 4 }}>
          <button onClick={() => fetchPage(offset, true)} disabled={loading} style={loadMoreBtn}>
            {loading ? "Loading…" : "Load more"}
          </button>
        </div>
      )}
    </div>
  );
}

function ActionCell({
  esc, refundReady, busy, confirming, x402Capable, onArm, onCancel, onConfirm,
}: {
  esc: PublicEscrow;
  refundReady: boolean;
  busy: boolean;
  confirming: EscrowAction | null;
  x402Capable: boolean;
  onArm: (a: EscrowAction) => void;
  onCancel: () => void;
  onConfirm: (a: EscrowAction) => void;
}) {
  if (busy) return <span style={{ fontSize: fs.body, color: v2.muted2 }}>Working…</span>;

  if (confirming) {
    const label =
      confirming === "release" ? "Release funds?"
      : confirming === "refund" ? "Refund to you?"
      : confirming === "lock" ? "Fund the escrow?"
      : "Open dispute?";
    const tone = confirming === "release" || confirming === "lock" ? v2.mint : confirming === "refund" ? v2.yellow : v2.red;
    return (
      <span style={{ display: "inline-flex", alignItems: "center", gap: 6, justifyContent: "flex-end" }}>
        <span style={{ color: v2.muted2, fontSize: fs.body }}>{label}</span>
        <button onClick={() => onConfirm(confirming)} style={{ ...linkBtn, color: tone }}>yes</button>
        <button onClick={onCancel} style={{ ...linkBtn, color: v2.muted }}>no</button>
      </span>
    );
  }

  if (esc.status === "pending") {
    // Agent-wallet escrows: server signs the lock
    if (esc.fundedBy === "agent") {
      return <button onClick={() => onArm("lock")} style={primaryPill}>Fund</button>;
    }
    // Owner-EOA escrows: Fund button when chain supports x402; hint otherwise
    return x402Capable ? (
      <button onClick={() => onArm("lock")} style={primaryPill}>Fund</button>
    ) : (
      <span title="Fund with a Q402 agent (q402_escrow_lock)" style={{ fontSize: fs.body, color: v2.muted2 }}>Fund via agent</span>
    );
  }

  if (esc.status === "open") {
    return (
      <span style={{ display: "inline-flex", alignItems: "center", gap: 8, justifyContent: "flex-end", flexWrap: "wrap" }}>
        <button onClick={() => onArm("release")} style={primaryPill}>Release</button>
        {esc.arbiter && <button onClick={() => onArm("dispute")} style={ghostPill}>Dispute</button>}
        {refundReady && <button onClick={() => onArm("refund")} style={ghostPill}>Refund</button>}
      </span>
    );
  }

  if (esc.status === "disputed") {
    return refundReady ? (
      <button onClick={() => onArm("refund")} style={primaryPill}>Refund</button>
    ) : (
      <span style={{ fontSize: fs.body, color: v2.muted2 }}>Arbiter resolving</span>
    );
  }

  return <span style={{ color: v2.muted2 }}>-</span>;
}

function Dot() { return <span style={{ color: v2.muted2 }}>·</span>; }

function Th({ children, align = "left" }: { children: React.ReactNode; align?: "left" | "right" }) {
  return (
    <th style={{ textAlign: align, fontSize: fs.label, letterSpacing: ".12em", textTransform: "uppercase", fontWeight: 700, color: v2.muted2, padding: "0 13px 12px" }}>
      {children}
    </th>
  );
}
function Td({ children, align = "left" }: { children: React.ReactNode; align?: "left" | "right" }) {
  return <td style={{ textAlign: align, padding: "14px 13px", verticalAlign: "middle" }}>{children}</td>;
}

function StatusPill({ status }: { status: PublicEscrow["status"] }) {
  const { color, label } = STATUS[status];
  return (
    <span style={{ display: "inline-flex", alignItems: "center", gap: 5, fontSize: fs.label, fontWeight: 700, color, background: `${color}14`, border: `1px solid ${color}33`, padding: "5px 10px", borderRadius: 999, whiteSpace: "nowrap" }}>
      <span style={{ width: 5, height: 5, borderRadius: 999, background: color }} />
      {label}
    </span>
  );
}

function Empty({ text, tone }: { text: string; tone?: "red" }) {
  return (
    <div style={{ padding: "40px 16px", textAlign: "center", fontSize: fs.base, color: tone === "red" ? v2.red : v2.muted, lineHeight: 1.5 }}>
      {text}
    </div>
  );
}

function VaultGlyph({ size = 24, color }: { size?: number; color?: string }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke={color ?? "currentColor"} strokeWidth={1.7} strokeLinecap="round" strokeLinejoin="round">
      <rect x="4" y="9" width="16" height="11" rx="2" />
      <path d="M8 9V6.5a4 4 0 0 1 8 0V9" />
      <circle cx="12" cy="14" r="1.6" />
      <path d="M12 15.6V17.5" />
    </svg>
  );
}

function RiskUpsellBanner({
  riskFlags, deepReportUrl, priceUsdc, isTestnet, onDismiss,
}: {
  riskFlags: { flag: string; severity: string }[];
  deepReportUrl: string;
  priceUsdc: number;
  isTestnet: boolean;
  onDismiss: () => void;
}) {
  const flagCount = riskFlags.length;
  return (
    <div style={upsellBanner}>
      <div style={{ display: "flex", alignItems: "flex-start", gap: 10 }}>
        <span style={upsellIcon}><ShieldWarnGlyph size={18} /></span>
        <div style={{ flex: 1, minWidth: 0 }}>
          <div style={{ color: v2.text, fontWeight: 600, fontSize: fs.base, marginBottom: 3 }}>
            {flagCount} risk signal{flagCount !== 1 ? "s" : ""} found for this seller
          </div>
          <div style={{ color: v2.muted, fontSize: fs.label, lineHeight: 1.5 }}>
            The trust pre-check flagged{" "}
            {riskFlags.map((f) => f.flag.replace(/_/g, " ")).join(", ")}.
            {isTestnet ? (
              <>{" "}Deep reports are a mainnet paid service (${priceUsdc.toFixed(2)}) — not available on testnets.</>
            ) : (
              <>{" "}Get the full deep report for{" "}
              <span style={{ color: v2.yellow, fontWeight: 700 }}>${priceUsdc.toFixed(2)}</span>
              {" "}to review on-chain evidence before releasing.</>
            )}
          </div>
        </div>
        <button onClick={onDismiss} style={upsellDismiss} aria-label="Dismiss">×</button>
      </div>
      <div style={{ display: "flex", gap: 8, marginTop: 10, marginLeft: 28 }}>
        {!isTestnet && (DEEP_REPORT_PAGE_LIVE ? (
          <a href={deepReportUrl} target="_blank" rel="noopener noreferrer" style={upsellCta}>
            Get deep report · ${priceUsdc.toFixed(2)}
          </a>
        ) : (
          <span style={{ ...upsellCta, opacity: 0.4, cursor: "default" }} title="Deep report coming soon">
            Get deep report · ${priceUsdc.toFixed(2)}
          </span>
        ))}
        <button onClick={onDismiss} style={isTestnet ? upsellCta : upsellSkip}>Proceed anyway</button>
      </div>
    </div>
  );
}

function ShieldWarnGlyph({ size = 18 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round">
      <path d="M12 3l7 3v5c0 4.5-3 8-7 10-4-2-7-5.5-7-10V6z" />
      <path d="M12 9v4" />
      <circle cx="12" cy="16" r=".6" fill="currentColor" />
    </svg>
  );
}

const upsellBanner: React.CSSProperties = { background: "rgba(255,110,50,.07)", border: "1px solid rgba(255,110,50,.28)", borderRadius: 12, padding: "13px 14px", marginBottom: 14, color: "#ff9d5c" };
const upsellIcon: React.CSSProperties = { flexShrink: 0, marginTop: 1, color: "#ff9d5c" };
const upsellDismiss: React.CSSProperties = { background: "transparent", border: "none", color: v2.muted2, fontSize: 18, lineHeight: 1, cursor: "pointer", padding: "0 2px", flexShrink: 0 };
const upsellCta: React.CSSProperties = { display: "inline-block", background: v2.yellow, color: v2.actionText, border: "none", borderRadius: 8, padding: "7px 13px", fontSize: fs.body, fontWeight: 700, cursor: "pointer", textDecoration: "none" };
const upsellSkip: React.CSSProperties = { background: "rgba(255,255,255,.04)", border: `1px solid ${v2.line}`, borderRadius: 8, padding: "7px 13px", fontSize: fs.body, fontWeight: 600, color: v2.text, cursor: "pointer" };
const emptyCta: React.CSSProperties = { marginTop: 18, background: v2.yellow, color: v2.actionText, border: "none", borderRadius: 10, padding: "10px 18px", fontSize: fs.base, fontWeight: 700, cursor: "pointer", boxShadow: `0 8px 24px ${v2.yellow}2e` };
const linkBtn: React.CSSProperties = { background: "transparent", border: "none", color: v2.yellow, fontSize: fs.body, cursor: "pointer", padding: 0, fontFamily: displayFont };
const primaryPill: React.CSSProperties = { background: v2.yellow, color: v2.actionText, border: "none", borderRadius: 8, padding: "6px 12px", fontSize: fs.body, fontWeight: 700, cursor: "pointer" };
const ghostPill: React.CSSProperties = { background: "rgba(255,255,255,.04)", border: `1px solid ${v2.line}`, borderRadius: 8, padding: "6px 12px", fontSize: fs.body, fontWeight: 600, color: v2.text, cursor: "pointer" };
const loadMoreBtn: React.CSSProperties = { background: "rgba(255,255,255,.03)", border: `1px solid ${v2.line}`, borderRadius: 9, color: v2.text, fontSize: fs.body, fontWeight: 600, padding: "8px 14px", cursor: "pointer" };
