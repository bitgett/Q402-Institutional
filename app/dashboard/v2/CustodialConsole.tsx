"use client";

/**
 * CustodialConsole — the single-purpose dashboard for an email user who has a
 * server-managed (custodial) Agent Wallet and NO external EOA connected.
 *
 * Deliberately ISOLATED from the wagmi-coupled WalletsView / DashboardV2 view
 * router. A custodial user has no owner EOA and no signer; every read/write is
 * authenticated by the trial LIVE apiKey:
 *   - reads   → POST /api/wallet/agentic/info-by-key  (apiKey)
 *   - send    → AgenticWalletSendModal in its Mode C branch (apiKey, no sig)
 *   - receive → AgenticWalletReceiveModal (address only)
 * Keeping this in its own component means the proven EOA dashboard is never
 * touched — the custodial path adds surface, it doesn't fork the live one.
 *
 * BNB-only: the trial key settles only on BNB Chain (Q402 sponsors gas), so
 * Send is locked to allowedChains=["bnb"].
 */

import { useCallback, useEffect, useState } from "react";
import { Eyebrow, displayFont, bodyFont, shortAddr } from "./primitives";
import { v2, fs, glass, subCard } from "./theme";
import { SendGlyph, ReceiveGlyph } from "@/app/dashboard/components/action-icons";
import { AgenticWalletSendModal } from "@/app/dashboard/components/AgenticWalletSendModal";
import { AgenticWalletReceiveModal } from "@/app/dashboard/components/AgenticWalletReceiveModal";
import type { DashboardCustodial } from "./identity-context";

interface ChainBucket {
  chain: string;
  usdc: { usd: number } | null;
  usdt: { usd: number } | null;
  totalUsd: number | null;
}
interface BalanceInfo {
  totalUsd: number;
  perChain: ChainBucket[];
}
interface WalletInfo {
  dailyLimitUsd: number | null;
  perTxMaxUsd: number | null;
}

function fmtUsd(n: number | null | undefined): string {
  if (n == null || !Number.isFinite(n)) return "$—";
  if (n === 0) return "$0.00";
  if (n < 0.01) return "<$0.01";
  return `$${n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

export default function CustodialConsole({ custodial }: { custodial: DashboardCustodial }) {
  const apiKey = custodial.apiKey ?? "";
  const walletId = custodial.walletId ?? "";
  const walletAddress = custodial.walletAddress ?? "";

  const [balance, setBalance] = useState<BalanceInfo | null>(null);
  const [walletInfo, setWalletInfo] = useState<WalletInfo | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [sendOpen, setSendOpen] = useState(false);
  const [receiveOpen, setReceiveOpen] = useState(false);
  const [copied, setCopied] = useState<"addr" | "key" | null>(null);

  const load = useCallback(async () => {
    if (!apiKey || !walletId) return;
    setError(null);
    try {
      const res = await fetch("/api/wallet/agentic/info-by-key", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ apiKey, walletId }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        // Keep it user-facing — never surface raw backend codes
        // (INVALID_API_KEY, AGENTIC_WALLET_NOT_FOUND, …), matching the send
        // modal's friendlyError posture.
        setError("Couldn't load your wallet balance. Tap Refresh to retry.");
        return;
      }
      if (data.wallet) {
        setWalletInfo({
          dailyLimitUsd: data.wallet.dailyLimitUsd ?? null,
          perTxMaxUsd: data.wallet.perTxMaxUsd ?? null,
        });
      }
      if (data.balance) {
        setBalance({
          totalUsd: data.balance.totalUsd ?? 0,
          perChain: Array.isArray(data.balance.perChain) ? data.balance.perChain : [],
        });
      }
    } catch {
      // Network/parse failure — keep the message generic (same posture as the
      // !res.ok branch above), no raw JS error string.
      setError("Couldn't reach the server. Tap Refresh to retry.");
    } finally {
      setLoading(false);
    }
  }, [apiKey, walletId]);

  useEffect(() => {
    void load();
  }, [load]);

  const bnb = balance?.perChain.find((c) => c.chain === "bnb") ?? null;

  async function copy(kind: "addr" | "key") {
    try {
      await navigator.clipboard.writeText(kind === "addr" ? walletAddress : apiKey);
      setCopied(kind);
      setTimeout(() => setCopied(null), 1500);
    } catch {
      /* ignore */
    }
  }

  return (
    <div style={{ maxWidth: 720, margin: "18px auto 0", fontFamily: bodyFont }}>
      {/* ── Hero: balance + address + primary actions ─────────────────────── */}
      <div style={{ ...glass(19), padding: "24px 25px" }}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: 12 }}>
          <div>
            <Eyebrow>Agent Wallet · Managed by Q402</Eyebrow>
            <div style={{ marginTop: 10, font: `600 ${fs.hero}px ${displayFont}`, color: v2.text, letterSpacing: "-0.02em" }}>
              {loading && balance == null ? "…" : fmtUsd(balance?.totalUsd)}
            </div>
            <div style={{ marginTop: 6, display: "flex", alignItems: "center", gap: 8, color: v2.muted, fontSize: fs.label }}>
              <span style={{ fontFamily: displayFont }}>{walletAddress ? shortAddr(walletAddress) : "—"}</span>
              <button
                type="button"
                onClick={() => copy("addr")}
                style={{ border: 0, background: "none", color: v2.yellow, fontSize: fs.label, cursor: "pointer", padding: 0 }}
              >
                {copied === "addr" ? "Copied" : "Copy"}
              </button>
            </div>
          </div>
          <button
            type="button"
            onClick={() => void load()}
            style={{ border: `1px solid ${v2.line}`, background: "rgba(255,255,255,.02)", color: v2.muted, fontSize: fs.label, padding: "7px 11px", borderRadius: 9, cursor: "pointer" }}
          >
            Refresh
          </button>
        </div>

        <div style={{ display: "flex", gap: 10, marginTop: 20 }}>
          <button
            type="button"
            onClick={() => setSendOpen(true)}
            style={{ flex: 1, display: "inline-flex", alignItems: "center", justifyContent: "center", gap: 8, border: 0, background: v2.yellow, color: v2.actionText, fontSize: fs.base, fontWeight: 700, padding: "12px 14px", borderRadius: 11, cursor: "pointer" }}
          >
            <SendGlyph size={17} color={v2.actionText} /> Send
          </button>
          <button
            type="button"
            onClick={() => setReceiveOpen(true)}
            style={{ flex: 1, display: "inline-flex", alignItems: "center", justifyContent: "center", gap: 8, border: `1px solid ${v2.line}`, background: "rgba(255,255,255,.02)", color: v2.text, fontSize: fs.base, fontWeight: 600, padding: "12px 14px", borderRadius: 11, cursor: "pointer" }}
          >
            <ReceiveGlyph size={17} color={v2.cyan} /> Receive
          </button>
        </div>

        {error && (
          <div style={{ marginTop: 14, fontSize: fs.label, color: v2.red }}>{error}</div>
        )}
      </div>

      {/* ── BNB breakdown ─────────────────────────────────────────────────── */}
      <div style={{ ...subCard(13), padding: 16, marginTop: 14 }}>
        <Eyebrow style={{ marginBottom: 10 }}>BNB Chain balance</Eyebrow>
        <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 10 }}>
          {(["usdc", "usdt"] as const).map((tok) => (
            <div key={tok} style={{ ...subCard(11), padding: "12px 14px", display: "flex", justifyContent: "space-between", alignItems: "center" }}>
              <span style={{ color: v2.muted, fontSize: fs.label, textTransform: "uppercase", letterSpacing: ".05em" }}>{tok}</span>
              <span style={{ font: `600 ${fs.cardTitle}px ${displayFont}`, color: v2.text }}>
                {fmtUsd(bnb?.[tok]?.usd ?? (loading ? null : 0))}
              </span>
            </div>
          ))}
        </div>
        <div style={{ marginTop: 10, fontSize: fs.micro, color: v2.muted2 }}>
          Trial wallets settle on BNB Chain only. Q402 sponsors gas.
        </div>
      </div>

      {/* ── API key (for agents / the Q402 MCP) ──────────────────────────── */}
      <div style={{ ...subCard(13), padding: 16, marginTop: 14 }}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 10 }}>
          <Eyebrow>Live API key</Eyebrow>
          <button
            type="button"
            onClick={() => copy("key")}
            style={{ border: 0, background: "none", color: v2.yellow, fontSize: fs.label, cursor: "pointer", padding: 0 }}
          >
            {copied === "key" ? "Copied" : "Copy"}
          </button>
        </div>
        <div style={{ background: v2.inputFill, border: `1px solid ${v2.line}`, borderRadius: 10, padding: "11px 12px", fontFamily: "ui-monospace, SFMono-Regular, Menlo, monospace", fontSize: 12, color: "rgba(255,255,255,.85)", wordBreak: "break-all", lineHeight: 1.5 }}>
          {apiKey || "—"}
        </div>
        <div style={{ marginTop: 8, fontSize: fs.micro, color: v2.muted2, lineHeight: 1.5 }}>
          Use this key with the Q402 MCP or your agent to let it pay from this wallet. Keep it secret.
        </div>
      </div>

      {/* ── Optional self-custody upsell ─────────────────────────────────── */}
      <div style={{ marginTop: 14, fontSize: fs.label, color: v2.muted, lineHeight: 1.55 }}>
        Prefer full self-custody? Connect an external wallet (top right) to bind this account to your own address.
      </div>

      {/* ── Modals — reused, Mode C for send ─────────────────────────────── */}
      {sendOpen && walletAddress && (
        <AgenticWalletSendModal
          walletAddress={walletAddress}
          walletId={walletId}
          custodial={{ apiKey }}
          allowedChains={["bnb"]}
          perTxMaxUsd={walletInfo?.perTxMaxUsd ?? null}
          dailyLimitUsd={walletInfo?.dailyLimitUsd ?? null}
          onClose={() => setSendOpen(false)}
          onSent={() => {
            setSendOpen(false);
            void load();
          }}
        />
      )}
      {receiveOpen && walletAddress && (
        <AgenticWalletReceiveModal
          walletAddress={walletAddress}
          onClose={() => setReceiveOpen(false)}
        />
      )}
    </div>
  );
}
