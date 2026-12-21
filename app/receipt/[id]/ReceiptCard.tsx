"use client";

import { useEffect, useMemo, useState } from "react";
import {
  verifyReceiptSignature,
  verifyReceiptPqSignature,
  type Receipt,
  type ReceiptSignedFields,
} from "@/app/lib/receipt-shared";
import { RELAYER_ADDRESS } from "@/app/lib/wallets";
import {
  RECEIPT_PQ_ALG,
  RECEIPT_PQ_PUBLIC_KEY,
  RECEIPT_PQ_REQUIRED_FROM,
  receiptPqKeyId,
} from "@/app/lib/receipt-pq-key";

// Shown labels come from the verifier's own constants, never from the receipt.
const PQ_KEY_ID = RECEIPT_PQ_PUBLIC_KEY ? receiptPqKeyId(RECEIPT_PQ_PUBLIC_KEY) : "";

// ─────────────────────────────────────────────────────────────────────────────
// Constants
// ─────────────────────────────────────────────────────────────────────────────

const EXPLORERS: Record<string, { name: string; tx: (h: string) => string }> = {
  bnb:       { name: "BscScan",         tx: h => `https://bscscan.com/tx/${h}` },
  eth:       { name: "Etherscan",        tx: h => `https://etherscan.io/tx/${h}` },
  avax:      { name: "Snowtrace",        tx: h => `https://snowtrace.io/tx/${h}` },
  xlayer:    { name: "OKLink",           tx: h => `https://www.oklink.com/xlayer/tx/${h}` },
  stable:    { name: "Stable Explorer",  tx: h => `https://stable-explorer.io/tx/${h}` },
  mantle:    { name: "Mantlescan",       tx: h => `https://mantlescan.xyz/tx/${h}` },
  injective: { name: "Blockscout",       tx: h => `https://blockscout.injective.network/tx/${h}` },
  monad:     { name: "Monadscan",        tx: h => `https://monadscan.com/tx/${h}` },
  scroll:    { name: "Scrollscan",       tx: h => `https://scrollscan.com/tx/${h}` },
  arbitrum:  { name: "Arbiscan",         tx: h => `https://arbiscan.io/tx/${h}` },
  base:      { name: "Basescan",         tx: h => `https://basescan.org/tx/${h}` },
};

const CHAIN_LABELS: Record<string, string> = {
  bnb:       "BNB Chain",
  eth:       "Ethereum",
  avax:      "Avalanche",
  xlayer:    "X Layer",
  stable:    "Stable",
  mantle:    "Mantle",
  injective: "Injective EVM",
  monad:     "Monad",
  scroll:    "Scroll",
  arbitrum:  "Arbitrum One",
  base:      "Base",
};

const POLL_INTERVAL_MS      = 2_500;
const POLL_SLOW_INTERVAL_MS = 10_000;
const POLL_MAX_DURATION     = 90_000;

// ─────────────────────────────────────────────────────────────────────────────
// Types
// ─────────────────────────────────────────────────────────────────────────────

type VerifyState =
  | { kind: "idle" }
  | { kind: "verifying" }
  | { kind: "ok" }
  | { kind: "fail"; reason: string };

// ─────────────────────────────────────────────────────────────────────────────
// Component
// ─────────────────────────────────────────────────────────────────────────────

export default function ReceiptCard({ initialReceipt }: { initialReceipt: Receipt }) {
  const [receipt,     setReceipt]     = useState<Receipt>(initialReceipt);
  const [verify,      setVerify]      = useState<VerifyState>({ kind: "idle" });
  const [pqVerify,    setPqVerify]    = useState<"idle" | "ok" | "fail">("idle");
  const [shareTip,    setShareTip]    = useState<string | null>(null);
  const [pollingNote, setPollingNote] = useState<string | null>(null);

  // ── Live webhook delivery polling ─────────────────────────────────────────
  useEffect(() => {
    if (typeof window === "undefined") return;
    const status = receipt.webhook.deliveryStatus;
    if (status === "delivered" || status === "failed" || status === "not_configured") return;

    let cancelled = false;
    const startedAt = Date.now();

    const tick = async () => {
      if (cancelled) return;
      let nextDelay = POLL_INTERVAL_MS;
      try {
        const res = await fetch(`/api/receipt/${receipt.receiptId}`, { cache: "no-store" });
        if (res.status === 429) {
          setPollingNote("Live status delayed — retrying soon.");
          nextDelay = POLL_SLOW_INTERVAL_MS;
        } else if (res.ok) {
          setPollingNote(null);
          const next = (await res.json()) as Receipt;
          if (!cancelled) setReceipt(next);
          const ns = next.webhook.deliveryStatus;
          if (ns === "delivered" || ns === "failed") return;
        }
      } catch {
        /* network blip — keep trying at the normal interval */
      }
      if (!cancelled && Date.now() - startedAt < POLL_MAX_DURATION) {
        setTimeout(tick, nextDelay);
      }
    };

    setTimeout(tick, POLL_INTERVAL_MS);
    return () => { cancelled = true; };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [receipt.receiptId]);

  // ── Canonical fields for Verify
  const signedFields: ReceiptSignedFields = useMemo(() => {
    const fields: ReceiptSignedFields = {
      receiptId:      receipt.receiptId,
      createdAt:      receipt.createdAt,
      txHash:         receipt.txHash,
      chain:          receipt.chain,
      payer:          receipt.payer,
      recipient:      receipt.recipient,
      token:          receipt.token,
      tokenAmount:    receipt.tokenAmount,
      tokenAmountRaw: receipt.tokenAmountRaw,
      method:         receipt.method,
      sandbox:        receipt.sandbox,
    };
    if (receipt.ruleCheckVersion) fields.ruleCheckVersion = receipt.ruleCheckVersion;
    if (receipt.ruleCheckedAt)    fields.ruleCheckedAt    = receipt.ruleCheckedAt;
    if (receipt.ruleCheckResult)  fields.ruleCheckResult  = receipt.ruleCheckResult;
    return fields;
  }, [receipt]);

  // Receipts minted after co-signing became mandatory must carry it; a missing
  // co-signature on those is a failure, not "older receipt".
  const pqRequired =
    RECEIPT_PQ_REQUIRED_FROM !== "" && receipt.createdAt >= RECEIPT_PQ_REQUIRED_FROM;
  const showPq = Boolean(receipt.pqSignature) || pqRequired;

  const onVerify = () => {
    setVerify({ kind: "verifying" });
    setTimeout(() => {
      const anchored = RELAYER_ADDRESS.toLowerCase();
      const ok =
        receipt.signedBy.toLowerCase() === anchored &&
        verifyReceiptSignature(signedFields, receipt.signature, anchored);
      setVerify(ok
        ? { kind: "ok" }
        : { kind: "fail", reason: "Signature does not recover to the Q402 relayer address." });
      if (receipt.pqSignature) {
        void verifyReceiptPqSignature(signedFields, receipt.pqSignature, RECEIPT_PQ_PUBLIC_KEY)
          .then(pqOk => setPqVerify(pqOk ? "ok" : "fail"));
      } else if (pqRequired) {
        setPqVerify("fail");
      }
    }, 400);
  };

  const onShare = async () => {
    if (typeof window === "undefined") return;
    const url = window.location.href;
    try {
      await navigator.clipboard.writeText(url);
      setShareTip("Receipt URL copied");
    } catch {
      setShareTip("Copy failed — select the URL bar manually");
    }
    setTimeout(() => setShareTip(null), 2_500);
  };

  const explorer  = EXPLORERS[receipt.chain];
  const chainLabel = CHAIN_LABELS[receipt.chain] ?? receipt.chain;

  const settled = !receipt.sandbox;
  const sealStatus: "settled" | "pending" | "failed" =
    !receipt.sandbox
      ? "settled"
      : receipt.webhook.deliveryStatus === "failed"
        ? "failed"
        : "pending";

  // ── Render ────────────────────────────────────────────────────────────────
  return (
    <>
      <style>{`
        .rcpt-outer {
          padding: 56px 0 80px;
          display: flex;
          flex-direction: column;
          align-items: center;
        }
        .rcpt {
          width: 100%;
          max-width: 620px;
          background: var(--q-white);
          border: 1px solid var(--q-line);
          border-radius: var(--q-radius-lg);
          box-shadow: var(--q-shadow-lg);
          overflow: hidden;
        }

        /* Settled banner */
        .rcpt-settled-banner {
          background: var(--q-navy);
          color: var(--q-on-navy);
          padding: 18px 28px;
          display: flex;
          align-items: center;
          gap: 14px;
        }
        .rcpt-settled-banner.warn { background: var(--q-warn-bg); }
        .rcpt-settled-banner.err  { background: var(--q-err-bg); }
        .seal {
          width: 44px;
          height: 44px;
          border-radius: 50%;
          display: flex;
          align-items: center;
          justify-content: center;
          flex-shrink: 0;
        }
        .seal-settled {
          background: var(--q-yellow);
          color: var(--q-navy);
        }
        .seal-pending {
          background: var(--q-warn-bg);
          color: var(--q-warn);
          border: 2px solid var(--q-warn);
        }
        .seal-failed {
          background: var(--q-err-bg);
          color: var(--q-err);
          border: 2px solid var(--q-err);
        }
        .rcpt-banner-text {}
        .rcpt-banner-label {
          font-size: 10px;
          text-transform: uppercase;
          letter-spacing: 0.18em;
          font-weight: 700;
          opacity: 0.7;
        }
        .rcpt-banner-title {
          font-size: 17px;
          font-weight: 700;
          letter-spacing: -0.02em;
        }

        /* Sandbox banner */
        .rcpt-sandbox-banner {
          background: var(--q-warn-bg);
          color: var(--q-warn);
          padding: 10px 28px;
          font-size: 12px;
          font-weight: 700;
          display: flex;
          align-items: center;
          gap: 8px;
        }

        /* Flow: from → to */
        .rcpt-flow {
          padding: 22px 28px;
          border-bottom: 1px solid var(--q-line-soft);
        }
        .flow-row {
          display: flex;
          align-items: center;
          gap: 14px;
          justify-content: center;
          flex-wrap: wrap;
        }
        .flow-party {
          display: flex;
          flex-direction: column;
          align-items: center;
          gap: 4px;
        }
        .flow-avatar {
          width: 40px;
          height: 40px;
          border-radius: var(--q-radius-sm);
          background: var(--q-surface-alt);
          border: 1px solid var(--q-line);
          display: flex;
          align-items: center;
          justify-content: center;
          font-size: 16px;
          font-weight: 700;
          color: var(--q-ink);
        }
        .flow-addr {
          font-size: 11px;
          font-family: var(--q-font-mono);
          color: var(--q-ink-55);
        }
        .flow-label {
          font-size: 11px;
          font-weight: 600;
          text-transform: uppercase;
          letter-spacing: 0.10em;
          color: var(--q-ink-40);
        }
        .flow-arrow {
          color: var(--q-ink-40);
          font-size: 20px;
          flex-shrink: 0;
        }

        /* Amount row */
        .rcpt-amount-block {
          padding: 18px 28px;
          border-bottom: 1px solid var(--q-line-soft);
          display: flex;
          align-items: baseline;
          gap: 10px;
        }
        .rcpt-amount { font-size: 44px; font-weight: 800; letter-spacing: -0.04em; color: var(--q-ink); }
        .rcpt-token  { font-size: 20px; font-weight: 600; color: var(--q-ink-55); }

        /* Detail rows */
        .rcpt-section { padding: 16px 28px; border-bottom: 1px solid var(--q-line-soft); }
        .drow {
          display: flex;
          align-items: baseline;
          justify-content: space-between;
          gap: 12px;
          padding: 7px 0;
          font-size: 13.5px;
        }
        .drow:not(:last-child) { border-bottom: 1px solid var(--q-line-soft); }
        .drow-label { color: var(--q-ink-55); flex-shrink: 0; }
        .drow-val { color: var(--q-ink-80); text-align: right; font-weight: 500; word-break: break-all; }
        .drow-val.mono { font-family: var(--q-font-mono); font-size: 12.5px; }
        .drow-val.ok { color: var(--q-ok); font-weight: 700; }

        /* Sig box */
        .sigbox {
          padding: 16px 28px;
          border-bottom: 1px solid var(--q-line-soft);
          background: var(--q-surface-alt);
        }
        .sigbox-label {
          font-size: 11px;
          font-weight: 700;
          text-transform: uppercase;
          letter-spacing: 0.12em;
          color: var(--q-ink-40);
          margin-bottom: 8px;
        }
        .sigbox-value {
          font-size: 11.5px;
          font-family: var(--q-font-mono);
          color: var(--q-ink-62);
          word-break: break-all;
          line-height: 1.55;
        }

        /* Verify block */
        .verify-block {
          padding: 16px 28px;
          border-bottom: 1px solid var(--q-line-soft);
          display: flex;
          align-items: center;
          gap: 14px;
        }
        .verify-icon {
          width: 44px;
          height: 44px;
          border-radius: 50%;
          display: flex;
          align-items: center;
          justify-content: center;
          flex-shrink: 0;
          font-size: 18px;
          border: 1px solid var(--q-line);
        }
        .verify-text { flex: 1; }
        .verify-title { font-size: 13.5px; font-weight: 600; color: var(--q-ink); margin-bottom: 2px; }
        .verify-sub { font-size: 12px; color: var(--q-ink-55); }

        /* Footer buttons */
        .rcpt-footer {
          padding: 20px 28px;
          display: flex;
          gap: 10px;
          flex-wrap: wrap;
        }

        /* Polling note */
        .polling-note {
          font-size: 11px;
          color: var(--q-warn);
          font-weight: 600;
          padding: 6px 28px;
          background: var(--q-warn-bg);
        }

        /* Delivery trace */
        .delivery-section { padding: 16px 28px; border-bottom: 1px solid var(--q-line-soft); }
        .delivery-title {
          font-size: 11px;
          font-weight: 700;
          text-transform: uppercase;
          letter-spacing: 0.12em;
          color: var(--q-ink-40);
          margin-bottom: 12px;
        }
        .trace-step { display: flex; align-items: flex-start; gap: 10px; padding: 6px 0; }
        .trace-dot {
          width: 18px;
          height: 18px;
          border-radius: 50%;
          display: flex;
          align-items: center;
          justify-content: center;
          font-size: 11px;
          flex-shrink: 0;
          margin-top: 2px;
        }
        .trace-dot.done { background: var(--q-ok-bg); color: var(--q-ok); }
        .trace-dot.pending { background: var(--q-warn-bg); color: var(--q-warn); }
        .trace-dot.failed { background: var(--q-err-bg); color: var(--q-err); }
        .trace-dot.muted { background: var(--q-surface-alt); color: var(--q-ink-40); }
        .trace-body {}
        .trace-label { font-size: 13px; font-weight: 600; color: var(--q-ink-80); }
        .trace-detail { font-size: 12px; color: var(--q-ink-55); margin-top: 1px; }

        @media (max-width: 560px) {
          .rcpt { border-radius: 0; border-left: none; border-right: none; }
          .rcpt-outer { padding: 0 0 60px; }
        }
        @keyframes spin { to { transform: rotate(360deg); } }
      `}</style>

      <main className="rcpt-outer">
        {/* Sandbox banner */}
        {receipt.sandbox && (
          <div className="rcpt-sandbox-banner" style={{ maxWidth: 620, width: "100%" }}>
            <span>⚠</span>
            SANDBOX — NOT A REAL SETTLEMENT
          </div>
        )}

        <div className="rcpt">
          {/* Settled banner */}
          <div className={`rcpt-settled-banner${receipt.sandbox ? " warn" : ""}`}>
            {/* Yellow seal = SINGLE focal element (settled non-sandbox only) */}
            <div className={`seal seal-${sealStatus}`}>
              <svg width="22" height="22" viewBox="0 0 24 24" fill="none">
                {settled ? (
                  <path d="M4 12l5 5L20 7" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round"/>
                ) : (
                  <path d="M12 9v4M12 16.5h.01" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round"/>
                )}
              </svg>
            </div>
            <div className="rcpt-banner-text">
              <div className="rcpt-banner-label">
                {receipt.sandbox ? "Simulated" : "Trust Receipt"}
              </div>
              <div className="rcpt-banner-title" style={{ color: receipt.sandbox ? "var(--q-warn)" : "var(--q-on-navy)" }}>
                {receipt.sandbox ? "Sandbox settlement (not real)" : "Settled — funds delivered"}
              </div>
            </div>
          </div>

          {/* Flow: From → To */}
          <div className="rcpt-flow">
            <div className="flow-row">
              <div className="flow-party">
                <div className="flow-avatar">P</div>
                <span className="flow-label">From</span>
                <span className="flow-addr">{shortAddr(receipt.payer)}</span>
              </div>
              <div className="flow-arrow">→</div>
              <div className="flow-party">
                <div className="flow-avatar">R</div>
                <span className="flow-label">To</span>
                <span className="flow-addr">{shortAddr(receipt.recipient)}</span>
              </div>
            </div>
          </div>

          {/* Amount */}
          <div className="rcpt-amount-block">
            <span className="rcpt-amount">{receipt.tokenAmount}</span>
            <span className="rcpt-token">{receipt.token}</span>
          </div>

          {/* Detail rows */}
          <div className="rcpt-section">
            <div className="drow">
              <span className="drow-label">Network</span>
              <span className="drow-val">{chainLabel}</span>
            </div>
            <div className="drow">
              <span className="drow-label">Asset</span>
              <span className="drow-val">{receipt.token}</span>
            </div>
            <div className="drow">
              <span className="drow-label">Network fee</span>
              <span className="drow-val ok">$0.00 — sponsored by Q402</span>
            </div>
            {!receipt.sandbox && (
              <div className="drow">
                <span className="drow-label">Transaction hash</span>
                <span className="drow-val mono">
                  {explorer ? (
                    <a href={explorer.tx(receipt.txHash)} target="_blank" rel="noopener noreferrer"
                       style={{ color: "var(--q-ink-80)", textDecoration: "underline", textUnderlineOffset: 2 }}>
                      {receipt.txHash.slice(0, 12)}…{receipt.txHash.slice(-8)}
                    </a>
                  ) : (
                    <>{receipt.txHash.slice(0, 12)}…{receipt.txHash.slice(-8)}</>
                  )}
                </span>
              </div>
            )}
            <div className="drow">
              <span className="drow-label">Receipt ID</span>
              <span className="drow-val mono">{receipt.receiptId}</span>
            </div>
          </div>

          {/* Signature box */}
          <div className="sigbox">
            <div className="sigbox-label">EIP-712 Signature (signedBy relayer)</div>
            <div className="sigbox-value">{receipt.signature}</div>
          </div>

          {/* Verify block */}
          <div className="verify-block">
            <div className={`verify-icon`} style={{
              background: verify.kind === "ok" ? "var(--q-ok-bg)"
                        : verify.kind === "fail" ? "var(--q-err-bg)"
                        : "var(--q-surface-alt)",
            }}>
              {verify.kind === "ok"        ? <span style={{ color: "var(--q-ok)", fontSize: 20 }}>✓</span>
             : verify.kind === "fail"      ? <span style={{ color: "var(--q-err)", fontSize: 20 }}>✗</span>
             : verify.kind === "verifying" ? <Spinner />
             :                              <span style={{ fontSize: 18 }}>🔏</span>}
            </div>
            <div className="verify-text">
              <div className="verify-title">
                {verify.kind === "ok"        ? "Verified — ECDSA signature matched"
               : verify.kind === "fail"      ? "Verification failed"
               : verify.kind === "verifying" ? "Verifying signature…"
               :                              "Cryptographic proof"}
              </div>
              <div className="verify-sub">
                {verify.kind === "ok"
                  ? `Signed by ${shortAddr(receipt.signedBy)} · recovered locally`
                : verify.kind === "fail"
                  ? verify.reason
                : verify.kind === "verifying"
                  ? "Recovering relayer address from canonical hash…"
                  : `Signed by ${shortAddr(receipt.signedBy)} · click to verify`}
              </div>
            </div>
          </div>

          {/* Post-quantum co-signature (only on receipts that carry one) */}
          {showPq && (
            <div className="verify-block">
              <div className="verify-icon" style={{
                background: pqVerify === "ok" ? "var(--q-ok-bg)"
                          : pqVerify === "fail" ? "var(--q-err-bg)"
                          : "var(--q-surface-alt)",
              }}>
                {pqVerify === "ok"   ? <span style={{ color: "var(--q-ok)", fontSize: 20 }}>✓</span>
               : pqVerify === "fail" ? <span style={{ color: "var(--q-err)", fontSize: 20 }}>✗</span>
               :                       <span style={{ fontSize: 18 }}>🛡</span>}
              </div>
              <div className="verify-text">
                <div className="verify-title">
                  {pqVerify === "ok"   ? "Quantum-resistant signature verified"
                 : pqVerify === "fail" ? (receipt.pqSignature
                                          ? "Quantum-resistant signature did not verify"
                                          : "Quantum-resistant signature missing")
                 :                       "Quantum-resistant signature"}
                </div>
                <div className="verify-sub">
                  {`${RECEIPT_PQ_ALG} · NIST FIPS 204 · key ${PQ_KEY_ID}`}
                  {pqVerify === "idle" ? " · click to verify" : " · checked locally"}
                </div>
              </div>
            </div>
          )}

          {/* Delivery trace */}
          {pollingNote && <div className="polling-note">{pollingNote}</div>}
          <div className="delivery-section">
            <div className="delivery-title">Delivery trace</div>
            <div className="trace-step">
              <div className={`trace-dot ${receipt.sandbox ? "muted" : "done"}`}>
                {receipt.sandbox ? "○" : "✓"}
              </div>
              <div className="trace-body">
                <div className="trace-label">On-chain settlement</div>
                <div className="trace-detail">{receipt.sandbox ? "Skipped (sandbox)" : "Confirmed"}</div>
              </div>
            </div>
            <div className="trace-step">
              <div className={`trace-dot ${
                !receipt.webhook.configured ? "muted"
                : receipt.webhook.deliveryStatus === "pending" ? "pending"
                : receipt.webhook.deliveryStatus === "delivered" ? "done"
                : "failed"
              }`}>
                {!receipt.webhook.configured ? "○"
                : receipt.webhook.deliveryStatus === "pending" ? "…"
                : receipt.webhook.deliveryStatus === "delivered" ? "✓"
                : "✗"}
              </div>
              <div className="trace-body">
                <div className="trace-label">Webhook delivery</div>
                <div className="trace-detail">
                  {!receipt.webhook.configured ? "No webhook configured"
                  : receipt.webhook.deliveryStatus === "pending" ? "Dispatching…"
                  : receipt.webhook.deliveryStatus === "delivered"
                    ? `Delivered · ${receipt.webhook.lastStatusCode ?? 200} · attempt ${receipt.webhook.attempts ?? 1}`
                    : `Failed after ${receipt.webhook.attempts ?? 0} attempts${receipt.webhook.lastError ? ` · ${receipt.webhook.lastError}` : ""}`
                  }
                </div>
              </div>
            </div>
            {receipt.webhook.payloadSha256 && (
              <div style={{ marginTop: 8, fontSize: 11, fontFamily: "var(--q-font-mono)", color: "var(--q-ink-40)", wordBreak: "break-all" }}>
                payload sha256: {receipt.webhook.payloadSha256}
              </div>
            )}
          </div>

          {/* Footer buttons */}
          <div className="rcpt-footer">
            <button
              onClick={onVerify}
              disabled={verify.kind === "verifying"}
              className="q-btn q-btn-primary"
            >
              {verify.kind === "ok" ? "Verify again" : "Verify this receipt"}
            </button>
            <button onClick={onShare} className="q-btn q-btn-secondary">
              {shareTip ?? "Download PDF"}
            </button>
          </div>
        </div>

        <p style={{ marginTop: 20, fontSize: 12, color: "var(--q-ink-40)" }}>
          Powered by Q402 · machine-verifiable settlement record
        </p>
      </main>
    </>
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// Tiny helpers
// ─────────────────────────────────────────────────────────────────────────────

function shortAddr(a: string): string {
  return a.length > 12 ? `${a.slice(0, 6)}…${a.slice(-4)}` : a;
}

function Spinner() {
  return (
    <span
      style={{
        display: "inline-block",
        width: 18, height: 18,
        border: "2.5px solid rgba(15,29,53,0.15)",
        borderTopColor: "var(--q-navy)",
        borderRadius: "50%",
        animation: "spin 0.7s linear infinite",
      }}
    />
  );
}
