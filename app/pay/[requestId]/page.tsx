"use client";

import { use, useEffect, useState } from "react";
import Link from "next/link";
import Navbar from "@/app/components/Navbar";
import Footer from "@/app/components/Footer";

const CHAIN_META: Record<
  string,
  { name: string; logo: string; explorer?: string; explorerName?: string; bg?: string }
> = {
  bnb:      { name: "BNB Chain",       logo: "/bnb.png",       explorer: "https://bscscan.com/tx/",                       explorerName: "BscScan" },
  eth:      { name: "Ethereum",         logo: "/eth.png",       explorer: "https://etherscan.io/tx/",                      explorerName: "Etherscan" },
  avax:     { name: "Avalanche",        logo: "/avax.png",      explorer: "https://snowtrace.io/tx/",                      explorerName: "Snowtrace" },
  xlayer:   { name: "X Layer",          logo: "/xlayer.png",    explorer: "https://www.oklink.com/xlayer/tx/",             explorerName: "OKLink" },
  stable:   { name: "Stable",           logo: "/stable.jpg" },
  mantle:   { name: "Mantle",           logo: "/mantle.png",    explorer: "https://mantlescan.xyz/tx/",                    explorerName: "Mantlescan" },
  injective:{ name: "Injective",        logo: "/injective.png" },
  monad:    { name: "Monad",            logo: "/monad.png" },
  scroll:   { name: "Scroll",           logo: "/scroll.png",    explorer: "https://scrollscan.com/tx/",                    explorerName: "Scrollscan" },
  arbitrum: { name: "Arbitrum",         logo: "/arbitrum.png",  explorer: "https://arbiscan.io/tx/",                       explorerName: "Arbiscan" },
  base:     { name: "Base",             logo: "/base.png",      explorer: "https://basescan.org/tx/",                      explorerName: "Basescan" },
  robinhood:{ name: "Robinhood Chain",  logo: "/robinhood.svg", explorer: "https://robinhoodchain.blockscout.com/tx/",      explorerName: "Blockscout", bg: "#00C805" },
};

interface PublicRequest {
  id: string;
  recipient: string;
  chain: string;
  token: "USDC" | "USDT";
  amount: string;
  memo?: string;
  status: "open" | "paid" | "expired" | "cancelled";
  createdAt: string;
  expiresAt: string;
  paidTxHash?: string;
  paidAt?: string;
  paidBy?: string;
  receiptId?: string;
  sandbox: boolean;
}

function short(a: string): string {
  return a.length > 12 ? `${a.slice(0, 6)}…${a.slice(-4)}` : a;
}
function fmtDate(iso: string): string {
  return new Date(iso).toLocaleDateString("en-US", { year: "numeric", month: "short", day: "numeric" });
}
function fmtDateTime(iso: string): string {
  return new Date(iso).toLocaleString("en-US", {
    year: "numeric", month: "short", day: "numeric", hour: "2-digit", minute: "2-digit", timeZoneName: "short",
  });
}

function useCountdown(expiresAt: string | null) {
  const [remaining, setRemaining] = useState<number | null>(null);

  useEffect(() => {
    if (!expiresAt) return;
    const target = new Date(expiresAt).getTime();
    const tick = () => setRemaining(Math.max(0, target - Date.now()));
    tick();
    const id = setInterval(tick, 1000);
    return () => clearInterval(id);
  }, [expiresAt]);

  return remaining;
}

function formatCountdown(ms: number): string {
  const s = Math.floor(ms / 1000);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  if (h > 0) return `${h}h ${m}m`;
  if (m > 0) return `${m}m ${sec}s`;
  return `${sec}s`;
}

export default function PayRequestPage({ params }: { params: Promise<{ requestId: string }> }) {
  const { requestId } = use(params);
  const [state, setState] = useState<"loading" | "ready" | "notfound" | "error">("loading");
  const [req, setReq] = useState<PublicRequest | null>(null);
  const [copied, setCopied] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const res = await fetch(`/api/request/${requestId}`);
        if (res.status === 404) { if (!cancelled) setState("notfound"); return; }
        if (!res.ok) { if (!cancelled) setState("error"); return; }
        const data = (await res.json()) as { request: PublicRequest };
        if (!cancelled) { setReq(data.request); setState("ready"); }
      } catch {
        if (!cancelled) setState("error");
      }
    })();
    return () => { cancelled = true; };
  }, [requestId]);

  function copy(key: string, value: string) {
    navigator.clipboard.writeText(value).then(() => {
      setCopied(key);
      setTimeout(() => setCopied((c) => (c === key ? null : c)), 1800);
    });
  }

  const chain = req ? CHAIN_META[req.chain] : undefined;

  // Countdown for expiry
  const countdown = useCountdown(req?.status === "open" ? req.expiresAt : null);
  const isExpiringSoon = countdown !== null && countdown < 15 * 60 * 1000; // < 15 min

  const spillLabel: Record<PublicRequest["status"], string> = {
    open: "Open",
    paid: "Paid",
    expired: "Expired",
    cancelled: "Cancelled",
  };

  return (
    <>
      <style>{`
        .pay-page { min-height: 100vh; background: var(--q-white); }
        .pay-outer { padding: 56px 0 80px; }
        .pay-grid {
          display: grid;
          grid-template-columns: 1.15fr 0.85fr;
          gap: 28px;
          align-items: start;
        }
        @media (max-width: 900px) {
          .pay-grid { grid-template-columns: 1fr; }
        }

        /* Paycard */
        .paycard {
          background: var(--q-white);
          border: 1px solid var(--q-line);
          border-radius: var(--q-radius-lg);
          box-shadow: var(--q-shadow-md);
          overflow: hidden;
        }
        .paycard-head {
          padding: 24px 26px 20px;
          border-bottom: 1px solid var(--q-line-soft);
          display: flex;
          align-items: flex-start;
          gap: 14px;
        }
        .paycard-avatar {
          width: 52px;
          height: 52px;
          border-radius: var(--q-radius-md);
          background: var(--q-navy);
          color: var(--q-white);
          font-size: 22px;
          font-weight: 700;
          display: flex;
          align-items: center;
          justify-content: center;
          flex-shrink: 0;
          letter-spacing: -0.02em;
        }
        .paycard-head-info { flex: 1; min-width: 0; }
        .paycard-name {
          font-size: 18px;
          font-weight: 700;
          color: var(--q-ink);
          letter-spacing: -0.02em;
          display: flex;
          align-items: center;
          gap: 8px;
          flex-wrap: wrap;
        }
        .paycard-addr {
          font-size: 12px;
          color: var(--q-ink-55);
          font-family: var(--q-font-mono);
          margin-top: 4px;
        }

        .paycard-amount-block {
          padding: 28px 26px 20px;
          border-bottom: 1px solid var(--q-line-soft);
        }
        .paycard-amount-row {
          display: flex;
          align-items: baseline;
          gap: 12px;
          flex-wrap: wrap;
        }
        .paycard-amount {
          font-size: 52px;
          font-weight: 800;
          letter-spacing: -0.04em;
          color: var(--q-ink);
          line-height: 1;
        }

        .paycard-breakdown {
          padding: 18px 26px;
          border-bottom: 1px solid var(--q-line-soft);
        }
        .brow {
          display: flex;
          align-items: baseline;
          justify-content: space-between;
          font-size: 14px;
          color: var(--q-ink-62);
          padding: 5px 0;
        }
        .brow.strong { font-weight: 600; color: var(--q-ink); border-top: 1px solid var(--q-line-soft); margin-top: 4px; padding-top: 10px; }
        .brow-ok { color: var(--q-ok); font-weight: 600; font-size: 13px; }

        .paycard-meta {
          padding: 16px 26px;
          border-bottom: 1px solid var(--q-line-soft);
          display: grid;
          grid-template-columns: 1fr 1fr;
          gap: 0;
        }
        .pmeta-item { padding: 10px 0; }
        .pmeta-item:nth-child(odd) { padding-right: 16px; border-right: 1px solid var(--q-line-soft); }
        .pmeta-item:nth-child(even) { padding-left: 16px; }
        .pmeta-label { font-size: 11px; text-transform: uppercase; letter-spacing: 0.12em; color: var(--q-ink-40); font-weight: 600; margin-bottom: 4px; }
        .pmeta-val { font-size: 13px; color: var(--q-ink-80); font-weight: 500; }
        .pmeta-val.mono { font-family: var(--q-font-mono); }

        .sandbox-banner {
          padding: 10px 26px;
          background: var(--q-warn-bg);
          color: var(--q-warn);
          font-size: 13px;
          font-weight: 700;
          border-bottom: 1px solid var(--q-line-soft);
        }

        .expire-banner {
          margin: 0 26px 0;
          padding: 10px 14px;
          border-radius: var(--q-radius-sm);
          background: var(--q-warn-bg);
          color: var(--q-warn);
          font-size: 13px;
          font-weight: 600;
          display: flex;
          align-items: center;
          gap: 8px;
          margin-top: 16px;
        }

        .paycard-cta {
          padding: 20px 26px 24px;
          display: flex;
          flex-direction: column;
          gap: 10px;
        }
        .secure-line {
          display: flex;
          align-items: center;
          gap: 6px;
          font-size: 12px;
          color: var(--q-ink-55);
          margin-top: 4px;
          justify-content: center;
        }

        /* Expired / paid empty state */
        .pay-empty {
          padding: 48px 26px;
          text-align: center;
        }
        .pay-empty h2 { font-size: 20px; font-weight: 700; letter-spacing: -0.02em; color: var(--q-ink); margin: 0 0 10px; }
        .pay-empty p { font-size: 14px; color: var(--q-ink-62); }

        /* Aside */
        .pay-aside { display: flex; flex-direction: column; gap: 16px; }
        .trust-mini {
          background: var(--q-surface-alt);
          border: 1px solid var(--q-line);
          border-radius: var(--q-radius-lg);
          padding: 20px;
        }
        .trust-mini-label {
          font-size: 11px;
          text-transform: uppercase;
          letter-spacing: 0.12em;
          color: var(--q-ink-40);
          font-weight: 700;
          margin-bottom: 14px;
        }
        .trust-row {
          display: flex;
          justify-content: space-between;
          align-items: baseline;
          font-size: 13px;
          color: var(--q-ink-70);
          padding: 7px 0;
          border-bottom: 1px solid var(--q-line-soft);
        }
        .trust-row:last-child { border-bottom: none; }
        .trust-val { font-weight: 600; color: var(--q-ink); }
        .trust-link { display: block; margin-top: 12px; font-size: 12.5px; color: var(--q-ink-62); text-decoration: underline; text-underline-offset: 3px; }
        .trust-link:hover { color: var(--q-ink); }

        .assurance-card {
          background: var(--q-white);
          border: 1px solid var(--q-line);
          border-radius: var(--q-radius-lg);
          padding: 20px;
        }
        .assurance-title {
          font-size: 13px;
          font-weight: 700;
          color: var(--q-ink);
          margin-bottom: 14px;
          letter-spacing: -0.01em;
        }
        .assurance-row {
          display: flex;
          gap: 10px;
          align-items: flex-start;
          font-size: 13px;
          color: var(--q-ink-70);
          line-height: 1.5;
          padding: 6px 0;
        }
        .assurance-icon { color: var(--q-ok); font-size: 14px; flex-shrink: 0; margin-top: 1px; }

        /* loading / error states */
        .pay-state-shell {
          min-height: 60vh;
          display: flex;
          align-items: center;
          justify-content: center;
        }
        .pay-state-box {
          text-align: center;
          max-width: 400px;
        }
        .pay-state-box h2 { font-size: 22px; font-weight: 700; letter-spacing: -0.02em; margin: 0 0 10px; }
        .pay-state-box p { font-size: 15px; color: var(--q-ink-62); }
      `}</style>

      <div className="pay-page">
        <Navbar />

        <main className="pay-outer">
          <div className="q-wrap">
            {state === "loading" && (
              <div className="pay-state-shell">
                <div className="pay-state-box">
                  <p style={{ color: "var(--q-ink-55)" }}>Loading request…</p>
                </div>
              </div>
            )}

            {state === "notfound" && (
              <div className="pay-state-shell">
                <div className="pay-state-box">
                  <h2>Request not found</h2>
                  <p>This payment request does not exist or has expired from the ledger.</p>
                  <Link href="/" className="q-btn q-btn-primary" style={{ marginTop: 24, display: "inline-flex" }}>Back to home</Link>
                </div>
              </div>
            )}

            {state === "error" && (
              <div className="pay-state-shell">
                <div className="pay-state-box">
                  <h2>Couldn&apos;t load request</h2>
                  <p>Something went wrong. Refresh to try again.</p>
                </div>
              </div>
            )}

            {state === "ready" && req && (
              <div className="pay-grid">
                {/* Paycard */}
                <div className="paycard">
                  {/* Head */}
                  <div className="paycard-head">
                    <div className="paycard-avatar" style={{ fontSize: 16, fontFamily: "var(--q-font-mono)" }}>0x</div>
                    <div className="paycard-head-info">
                      <div className="paycard-name">
                        {/* Payee identity: the raw recipient address only.
                            Q402 does not verify who created a request, so no
                            name or "verified" mark is shown here. */}
                        <span style={{ fontFamily: "var(--q-font-mono)" }}>{short(req.recipient)}</span>
                        <span className="q-spill">Unverified payee</span>
                        {/* Status spill */}
                        <span className={`q-spill${req.status === "paid" ? " ok" : req.status === "expired" ? " warn" : req.status === "cancelled" ? " err" : ""}`}>
                          <span className="q-spill-d" />
                          {spillLabel[req.status]}
                        </span>
                      </div>
                      <div className="paycard-addr">
                        <button
                          onClick={() => copy("recipient", req.recipient)}
                          style={{ background: "none", border: "none", cursor: "pointer", color: "inherit", fontFamily: "inherit", fontSize: "inherit", padding: 0, textAlign: "left", wordBreak: "break-all" }}
                        >
                          {req.recipient}{" "}
                          <span style={{ color: "var(--q-ink-40)", fontSize: 11 }}>{copied === "recipient" ? "copied" : "copy"}</span>
                        </button>
                      </div>
                    </div>
                  </div>

                  {/* Sandbox requests are created with a test key and never move funds */}
                  {req.sandbox && (
                    <div className="sandbox-banner" role="note">
                      Sandbox / test request, not a real payment
                    </div>
                  )}

                  {/* Amount */}
                  {(req.status === "open" || req.status === "paid") && (
                    <div className="paycard-amount-block">
                      <div className="paycard-amount-row">
                        <div className="paycard-amount">
                          <span className="q-swipe">${req.amount}</span>
                        </div>
                        {/* Chain pill */}
                        <span className="q-chainpill">
                          {chain?.logo && (
                            // eslint-disable-next-line @next/next/no-img-element
                            <img
                              src={chain.logo}
                              alt={chain.name}
                              style={chain.bg ? { background: chain.bg, borderRadius: "50%", objectFit: "contain", padding: 2 } : { borderRadius: "50%" }}
                            />
                          )}
                          {req.token}
                        </span>
                      </div>
                    </div>
                  )}

                  {/* Breakdown */}
                  {req.status === "open" && (
                    <div className="paycard-breakdown">
                      <div className="brow">
                        <span>Subtotal</span>
                        <span>{req.amount} {req.token}</span>
                      </div>
                      <div className="brow">
                        <span>Network fee</span>
                        <span className="brow-ok">$0.00, covered by Q402</span>
                      </div>
                      <div className="brow strong">
                        <span>You pay</span>
                        <span>{req.amount} {req.token}</span>
                      </div>
                    </div>
                  )}

                  {/* Meta grid */}
                  <div className="paycard-meta">
                    <div className="pmeta-item">
                      <div className="pmeta-label">Request ID</div>
                      <div className="pmeta-val mono" style={{ fontSize: 11 }}>{req.id.slice(0, 16)}…</div>
                    </div>
                    <div className="pmeta-item">
                      <div className="pmeta-label">Network</div>
                      <div className="pmeta-val">{chain?.name ?? req.chain}</div>
                    </div>
                    {req.memo && (
                      <div className="pmeta-item" style={{ gridColumn: "1 / -1", borderTop: "1px solid var(--q-line-soft)", borderRight: "none", paddingRight: 0 }}>
                        <div className="pmeta-label">Memo</div>
                        <div className="pmeta-val">{req.memo}</div>
                      </div>
                    )}
                    <div className="pmeta-item">
                      <div className="pmeta-label">Settlement</div>
                      <div className="pmeta-val">Gasless · EIP-712</div>
                    </div>
                    <div className="pmeta-item">
                      <div className="pmeta-label">{req.status === "open" ? "Expires" : "Created"}</div>
                      <div className="pmeta-val">{fmtDate(req.status === "open" ? req.expiresAt : req.createdAt)}</div>
                    </div>
                  </div>

                  {/* Expire banner — show only when open and expiring */}
                  {req.status === "open" && countdown !== null && isExpiringSoon && countdown > 0 && (
                    <div className="expire-banner" aria-live="polite" aria-atomic="true">
                      <svg width="15" height="15" viewBox="0 0 24 24" fill="none">
                        <circle cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="2"/>
                        <path d="M12 7v5l3 3" stroke="currentColor" strokeWidth="2" strokeLinecap="round"/>
                      </svg>
                      Expires in {formatCountdown(countdown)}
                    </div>
                  )}

                  {/* Expired empty-state */}
                  {req.status === "expired" && (
                    <div className="pay-empty">
                      <h2>This request has expired</h2>
                      <p>Contact the recipient to request a new payment link.</p>
                      <a href={`mailto:?subject=Payment Request Expired&body=Request ID: ${req.id}`}
                         className="q-btn q-btn-primary"
                         style={{ marginTop: 20, display: "inline-flex" }}>
                        Request a new link
                      </a>
                    </div>
                  )}

                  {/* Paid confirmation */}
                  {req.status === "paid" && (
                    <div className="pay-empty">
                      <div style={{ fontSize: 36, marginBottom: 8 }}>✓</div>
                      <h2>Paid</h2>
                      {req.paidAt && <p>Settled {fmtDateTime(req.paidAt)}</p>}
                      {req.receiptId && (
                        <Link href={`/receipt/${req.receiptId}`} className="q-btn q-btn-primary" style={{ marginTop: 16, display: "inline-flex" }}>
                          View Trust Receipt
                        </Link>
                      )}
                    </div>
                  )}

                  {/* Cancelled */}
                  {req.status === "cancelled" && (
                    <div className="pay-empty">
                      <h2>Request cancelled</h2>
                      <p>The creator cancelled this payment request.</p>
                    </div>
                  )}

                  {/* CTA — only for open requests */}
                  {req.status === "open" && countdown !== 0 && (
                    <div className="paycard-cta">
                      <button className="q-btn q-btn-primary q-btn-block q-btn-lg">
                        Pay {req.amount} {req.token}
                      </button>
                      <button
                        className="q-btn q-btn-secondary q-btn-block"
                        style={{ fontSize: 14 }}
                      >
                        Connect a different wallet
                      </button>
                      <div className="secure-line">
                        <svg width="13" height="13" viewBox="0 0 24 24" fill="none">
                          <path d="M12 2L4 6v6c0 5.25 3.5 10.15 8 11.5 4.5-1.35 8-6.25 8-11.5V6L12 2z" stroke="currentColor" strokeWidth="2" strokeLinejoin="round"/>
                        </svg>
                        EIP-712 signed · non-custodial · gasless settlement
                      </div>
                    </div>
                  )}
                </div>

                {/* Aside */}
                <div className="pay-aside">
                  {/* Recipient card: only fields from the request record itself */}
                  <div className="trust-mini">
                    <div className="trust-mini-label">Recipient</div>
                    <div className="trust-row">
                      <span>Address</span>
                      <span className="trust-val" style={{ fontFamily: "var(--q-font-mono)" }}>{short(req.recipient)}</span>
                    </div>
                    <div className="trust-row">
                      <span>Identity</span>
                      <span className="trust-val">Not verified</span>
                    </div>
                    <div className="trust-row">
                      <span>Network</span>
                      <span className="trust-val">{chain?.name ?? req.chain}</span>
                    </div>
                    <div className="trust-row">
                      <span>Mode</span>
                      <span className="trust-val" style={req.sandbox ? { color: "var(--q-warn)" } : undefined}>
                        {req.sandbox ? "Sandbox (test)" : "Live"}
                      </span>
                    </div>
                    <Link href={`/trust/${req.recipient}`} className="trust-link">
                      View address report →
                    </Link>
                  </div>

                  {/* Payer caution card */}
                  <div className="assurance-card">
                    <div className="assurance-title">Before you pay</div>
                    <div className="assurance-row">
                      <span className="assurance-icon" style={{ color: "var(--q-ink-55)" }}>•</span>
                      <span>Q402 does not verify who created this request. Confirm the recipient address with the sender through a channel you already trust.</span>
                    </div>
                    <div className="assurance-row">
                      <span className="assurance-icon" style={{ color: "var(--q-ink-55)" }}>•</span>
                      <span>Payments go straight to the address above. Q402 never holds funds, and an on-chain payment cannot be reversed.</span>
                    </div>
                    <div className="assurance-row">
                      <span className="assurance-icon" style={{ color: "var(--q-ink-55)" }}>•</span>
                      <span>Check the amount and recipient in your wallet before you sign. If anything differs, do not sign.</span>
                    </div>
                    <div className="assurance-row">
                      <span className="assurance-icon" style={{ color: "var(--q-ink-55)" }}>•</span>
                      <span>Q402 will never ask for your seed phrase or private key.</span>
                    </div>
                  </div>
                </div>
              </div>
            )}
          </div>
        </main>

        <Footer />
      </div>
    </>
  );
}
