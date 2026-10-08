"use client";

/**
 * WalletButton — Navbar identity chip. Two auth methods can coexist:
 *
 *   - Wallet  : ethers-context connection (MetaMask / OKX)
 *   - Email   : Q402 session cookie set by Google / magic-link signup
 *
 * Four UI states depending on which of {wallet, email} is active:
 *
 *   (none)          → "Connect" CTA → WalletModal
 *   (wallet only)   → Agent Wallet + addr chip (no nudge to add email)
 *   (email only)    → Agent Wallet + email chip + "+ Wallet" → WalletModal
 *   (both)          → Agent Wallet + email chip + addr chip + sign-out
 *
 * The leading "Agent Wallet" chip links to /dashboard. When the user is
 * ALREADY on /dashboard (usePathname), it would be a redundant self-link, so
 * we render a non-navigating identity chip (short address) in its place.
 *
 * The "+ Email" / "+ Wallet" pills let an existing user attach the second
 * method without leaving the page — important now that the dashboard's
 * email-session view recognises a wallet binding (sets address on the
 * KV session record via pairSessionWithWallet on trial activation).
 */

import { useEffect, useState } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useWallet } from "../context/WalletContext";
import WalletModal from "./WalletModal";
import ConnectModal from "./ConnectModal";

function shortAddr(addr: string) {
  return `${addr.slice(0, 6)}…${addr.slice(-4)}`;
}

interface EmailSession {
  email: string;
  address: string | null;
}

export default function WalletButton() {
  const { address, isConnected, disconnect } = useWallet();
  const pathname = usePathname();
  // On the dashboard itself, the "Agent Wallet" chip would be a redundant
  // self-link, so we render a non-navigating identity chip there instead.
  const onDashboard = pathname?.startsWith("/dashboard") ?? false;
  const [showConnectModal, setShowConnectModal] = useState(false);
  const [showWalletModal, setShowWalletModal] = useState(false);
  const [session, setSession] = useState<EmailSession | null>(null);

  useEffect(() => {
    let cancelled = false;
    fetch("/api/auth/me", { credentials: "include" })
      .then(r => r.json())
      .then(d => {
        if (cancelled) return;
        if (d.authenticated && typeof d.email === "string") {
          setSession({ email: d.email, address: d.address ?? null });
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, []);

  async function signOut() {
    // Log out of BOTH methods so the user is genuinely "signed out". The
    // email session is server-side; the wallet is browser-side. Logging
    // out only one leaves a confusing half-state in the navbar.
    await fetch("/api/auth/logout", { method: "POST", credentials: "include" }).catch(() => {});
    setSession(null);
    if (isConnected) {
      try {
        disconnect();
      } catch {
        /* best-effort */
      }
    }
    if (typeof window !== "undefined") window.location.reload();
  }

  const hasWallet = isConnected && !!address;
  const hasEmail = !!session;

  // ── State 0: nothing connected ────────────────────────────────────────────
  if (!hasWallet && !hasEmail) {
    return (
      <>
        <button
          onClick={() => setShowConnectModal(true)}
          className="font-semibold text-sm px-5 py-2 rounded-full"
          style={{ background: "var(--q-yellow)", color: "var(--q-navy)" }}
          onMouseEnter={(e) => (e.currentTarget.style.background = "rgba(255,218,0,0.9)")}
          onMouseLeave={(e) => (e.currentTarget.style.background = "var(--q-yellow)")}
        >
          Connect
        </button>
        {showConnectModal && <ConnectModal onClose={() => setShowConnectModal(false)} />}
      </>
    );
  }

  // ── Shared chips: Agent Wallet (or on-dashboard identity), email, address ──
  // Off the dashboard: a navigating "Agent Wallet" chip → /dashboard.
  // On the dashboard: a non-navigating identity chip (short address) so the
  // user isn't offered a redundant link to the page they're already on.
  // AC-4: dashboard topbar is light (rgba(255,255,255,0.86)), so use dark ink
  // text + border. The old text-white/80 was invisible on the light background,
  // producing the empty yellow pill (white on white, only the animate-mypage
  // yellow glow was visible). Fix: dark text + dark border appropriate for the
  // console's light topbar context.
  const myPage = onDashboard ? (
    <div
      className="animate-mypage flex items-center gap-1.5 border text-xs font-bold px-3.5 py-2 rounded-full"
      style={{ borderColor: "rgba(15,29,53,0.2)", background: "rgba(15,29,53,0.05)", color: "var(--ink-80, rgba(15,29,53,0.8))" }}
      aria-label="Agent Wallet"
    >
      {address ? shortAddr(address) : "Agent Wallet"}
    </div>
  ) : (
    <Link
      href="/dashboard"
      className="animate-mypage flex items-center gap-1.5 border text-white/80 text-xs font-bold px-3.5 py-2 rounded-full"
      style={{ borderColor: "rgba(255,255,255,0.2)", background: "rgba(255,255,255,0.06)" }}
    >
      Agent Wallet
    </Link>
  );

  const emailChip = session && (
    onDashboard ? (
      <div className="flex items-center gap-1.5 bg-black/[0.06] border border-black/12 text-[11px] px-3 py-2 rounded-full max-w-[180px]" style={{ color: "rgba(15,29,53,0.7)" }}>
        <span className="w-1.5 h-1.5 rounded-full flex-shrink-0" style={{ background: "#8fa3b8" }} />
        <span className="truncate">{session.email}</span>
      </div>
    ) : (
      <div className="flex items-center gap-1.5 bg-white/[0.06] border border-white/12 text-white/85 text-xs px-3 py-2 rounded-full max-w-[180px]">
        <span className="w-1.5 h-1.5 rounded-full flex-shrink-0" style={{ background: "#cbd3dd" }} />
        <span className="truncate">{session.email}</span>
      </div>
    )
  );

  const walletChip = address && (
    onDashboard ? (
      <div className="flex items-center gap-1.5 bg-black/[0.06] border border-black/12 text-xs font-mono px-3 py-2 rounded-full" style={{ color: "rgba(15,29,53,0.85)" }}>
        <span className="w-1.5 h-1.5 rounded-full flex-shrink-0" style={{ background: "#f7ca16" }} />
        {shortAddr(address)}
      </div>
    ) : (
      <div className="flex items-center gap-1.5 bg-white/[0.06] border border-white/12 text-white text-xs font-mono px-3 py-2 rounded-full">
        <span className="w-1.5 h-1.5 rounded-full bg-yellow flex-shrink-0" />
        {shortAddr(address)}
      </div>
    )
  );

  const signOutBtn = (
    <button
      onClick={signOut}
      aria-label="Sign out"
      className={`text-sm transition-colors px-1 py-2 ${onDashboard ? "text-black/25 hover:text-black/60" : "text-white/25 hover:text-white/60"}`}
      title="Sign out"
    >
      ×
    </button>
  );

  return (
    <>
      <div className="flex items-center gap-2">
        {myPage}
        {hasEmail && emailChip}
        {/* On the dashboard the leading chip already shows the short address,
            so the separate wallet chip would duplicate it — suppress it there. */}
        {hasWallet && !onDashboard && walletChip}

        {/* "+ Wallet" pill — only shown to email-only users. Wallet-only
            users see no "+ Email" prompt; email pairing is optional and
            we don't push it after a wallet sign-in. */}
        {hasEmail && !hasWallet && (
          onDashboard ? (
            <button
              onClick={() => setShowWalletModal(true)}
              className="text-[11px] font-semibold px-3 py-2 rounded-full border transition-colors whitespace-nowrap"
              style={{ color: "rgba(15,29,53,0.6)", borderColor: "rgba(15,29,53,0.18)" }}
              title="Connect a wallet to this account"
            >
              + Wallet
            </button>
          ) : (
            <button
              onClick={() => setShowWalletModal(true)}
              className="text-[11px] font-semibold px-3 py-2 rounded-full border border-white/15 text-white/70 hover:text-white hover:border-white/30 hover:bg-white/[0.04] transition-colors whitespace-nowrap"
              title="Connect a wallet to this account"
            >
              + Wallet
            </button>
          )
        )}

        {signOutBtn}
      </div>

      {showWalletModal && <WalletModal onClose={() => setShowWalletModal(false)} />}
    </>
  );
}
