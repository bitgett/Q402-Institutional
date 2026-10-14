"use client";

/**
 * DashboardV2 — the v2 dashboard shell.
 *
 * Console layout: 248px sticky navy sidebar + fluid main column.
 * Sidebar carries: brand mark, scope env switcher, view nav, account chip.
 * Topbar carries: breadcrumb + wallet button.
 *
 * State owned here:
 *   - `view`  : which of the 5 task views is showing (default "wallets").
 *   - `scope` : "trial" | "multichain" — KEY IA DECISION. This is NOT two
 *               dashboards; it's a sidebar toggle that only changes which
 *               API key is active + which chains are selectable. Threaded
 *               into every view via props.
 *
 * Wallet identity comes from useWallet() (shared WalletContext). The owner
 * address + signMessage are passed down so the views' data layers can auth
 * via getAuthCreds.
 */

import { useCallback, useState, type CSSProperties } from "react";
import { useRouter } from "next/navigation";
import { useWallet } from "@/app/context/WalletContext";
import { shortAddr } from "./primitives";
import WalletButton from "@/app/components/WalletButton";
import { type Scope, type V2ViewId } from "./theme";
import { WalletsView } from "./views/WalletsView";
import { ActivityView } from "./views/ActivityView";
import { TreasuryView } from "./views/TreasuryView";
import { DeveloperView } from "./views/DeveloperView";
import { EscrowView } from "./views/EscrowView";
import DashboardBanners from "./DashboardBanners";
import { useDashboardIdentity } from "./identity-context";
import { Q402Mark } from "./logos";
import "../console.css";

// Nav items for the sidebar
const NAV_ITEMS: { id: V2ViewId; label: string; Icon: () => React.ReactNode }[] = [
  { id: "wallets",   label: "Wallets",   Icon: IconWallets },
  { id: "activity",  label: "Activity",  Icon: IconActivity },
  { id: "treasury",  label: "Treasury",  Icon: IconTreasury },
  { id: "developer", label: "Developer", Icon: IconDeveloper },
  { id: "escrow",    label: "Escrow",    Icon: IconEscrow },
];

const VIEW_LABELS: Record<V2ViewId, string> = {
  wallets:   "Wallets",
  activity:  "Activity",
  treasury:  "Treasury",
  developer: "Developer",
  escrow:    "Escrow",
};

export default function DashboardV2({
  onScopeChange,
}: {
  /** Notifies the host (app/dashboard/page.tsx) when the user toggles the
   *  scope chip, so the credit-quota source (trialViewActive) stays in sync
   *  with the on-screen scope instead of frozen at its mount value. */
  onScopeChange?: (scope: Scope) => void;
} = {}) {
  const { address, signMessage, connect } = useWallet();
  const router = useRouter();
  // Initial view is deep-linkable via ?view= (e.g. friendly-error CTAs that
  // point at the Treasury gas tank or the Wallets clear-delegation action).
  // Seeded from window.location.search (not useSearchParams) so the shell stays
  // free of a Suspense boundary — only router.replace is used for writes, which
  // needs none. SSR-safe via the typeof window guard (defaults to "wallets").
  const [view, setView] = useState<V2ViewId>(() => {
    if (typeof window === "undefined") return "wallets";
    const v = new URLSearchParams(window.location.search).get("view");
    return (["wallets", "activity", "treasury", "developer", "escrow"] as const).includes(v as V2ViewId)
      ? (v as V2ViewId)
      : "wallets";
  });
  // KEY IA DECISION: scope is shell-level state, threaded to every view. Also
  // deep-linkable + restored on reload via ?scope= (read like ?view= above).
  const [scope, setScope] = useState<Scope>(() => {
    if (typeof window === "undefined") return "multichain";
    const s = new URLSearchParams(window.location.search).get("scope");
    return s === "trial" || s === "multichain" ? s : "multichain";
  });

  // URL persistence — mirror in-app view/scope changes back into the query so a
  // reload / share / back lands on the same view+scope instead of resetting to
  // wallets+multichain. We use router.replace (not push) so navigation doesn't
  // pollute the back stack, and { scroll: false } so switching views never
  // jumps the page. Writes go through these wrapped setters; the initializers
  // above handle the read side. (router.replace needs no Suspense boundary,
  // unlike useSearchParams — that's why the shell reads from window instead.)
  const writeUrl = useCallback(
    (nextView: V2ViewId, nextScope: Scope) => {
      if (typeof window === "undefined") return;
      const params = new URLSearchParams(window.location.search);
      params.set("view", nextView);
      params.set("scope", nextScope);
      router.replace(`?${params.toString()}`, { scroll: false });
    },
    [router],
  );

  const selectView = useCallback(
    (next: V2ViewId) => {
      setView(next);
      writeUrl(next, scope);
    },
    [writeUrl, scope],
  );

  const selectScope = useCallback(
    (next: Scope) => {
      setScope(next);
      writeUrl(view, next);
      // Keep the host's credit-quota scope (trialViewActive) in lockstep with
      // the chip, so the quota + banner never lag a scope toggle.
      onScopeChange?.(next);
    },
    [writeUrl, view, onScopeChange],
  );

  // Entitled-scope default, applied DURING RENDER (React's "adjust state when
  // data changes" pattern — not an effect, so no cascading render and no
  // set-state-in-effect). `scope` seeds to "multichain", but a non-paid
  // (trial / unpaid) wallet's real scope is "trial": leaving them on multichain
  // mislabels the whole dashboard and lands the "Active scope" badge on the
  // locked Multichain key. When hasPaid first resolves, snap a non-paid wallet
  // to "trial" — once, and never over a pinned ?scope=. No URL write: the
  // default is idempotent, and an explicit toggle still persists via
  // selectScope.
  const identity = useDashboardIdentity();
  const [scopePinned] = useState(
    () =>
      typeof window !== "undefined" &&
      new URLSearchParams(window.location.search).has("scope"),
  );
  const [autoScoped, setAutoScoped] = useState(false);
  if (!autoScoped && !scopePinned && identity.hasPaid != null) {
    setAutoScoped(true);
    if (identity.hasPaid === false && scope !== "trial") setScope("trial");
  }

  // Custodial mode: an email user with no external wallet, driven off the
  // apiKey (reads via /info-by-key, sends via Mode C). Published by page.tsx
  // through the identity context; null for wallet-connected + EOA users, so
  // every EOA code path below is completely unchanged for them. Custodial
  // users see the FULL dashboard — every nav tab and every view, exactly like a
  // connected user — but the EOA-only surfaces render dimmed + click-disabled.
  // The money-movement core (WalletsView: balance, Receive, Send, Withdraw) and
  // the live API key stay fully usable via the apiKey; connecting a wallet
  // un-dims everything.
  const custodial = identity.custodial;
  const custodialActive = !!custodial?.active;

  // Custodial is trial-scoped (BNB + Base [+ Mantle during promo]). Scope is forced to trial (a
  // custodial user can't run multichain without an EOA), but the nav + every
  // view stay visible — the non-Wallets views just render dimmed below.
  const effectiveScope: Scope = custodialActive ? "trial" : scope;
  const effectiveView: V2ViewId = view;

  // Shared props every view consumes. signMessage from WalletContext is
  // already non-null typed; views forward it to the agentic data layer.
  // SECURITY: for a custodial user, force ownerAddress to null even if they've
  // connected an external wallet (custodialReady stays true until they BIND).
  // Every view's EOA-signed side-effects gate on a null ownerAddress, so this
  // one line stops a wallet signature prompt from firing after the "Connect
  // wallet" CTA. Custodial data paths use custodial.apiKey, not ownerAddress.
  //
  // Synthetic EOA: if no wagmi wallet is connected but a synthetic owner address
  // was injected via the identity context (previewGuard-gated test-session path),
  // use it as the ownerAddress so WalletsView can trigger the wallet-list fetch
  // via the double-gated /api/wallet/agentic GET bypass. Has zero effect on any
  // real-user code path — syntheticOwnerAddress is null for all real users.
  const effectiveAddress = address ?? identity.syntheticOwnerAddress ?? null;
  const viewProps = { ownerAddress: custodialActive ? null : effectiveAddress, signMessage, scope: effectiveScope };

  // Custodial dim treatment for the EOA-only views (Activity / Treasury /
  // Developer / Escrow): shown in full, greyed out, pointer-events off. The CTA
  // banner above them routes to wallet-connect (self-custody upgrade).
  const custodialDim: CSSProperties = {
    opacity: 0.5,
    pointerEvents: "none",
    filter: "grayscale(0.35)",
  };

  // Shortened address for account chip
  const shortAddress = effectiveAddress ? shortAddr(effectiveAddress) : null;

  return (
    <div className="console">
      {/* ── Sidebar ── */}
      <aside className="side">
        {/* Brand */}
        <div className="brand">
          <span style={{ display: "flex", alignItems: "center", gap: 8 }}>
            <Q402Mark surface="dark" size={28} />
            <span className="word" style={{ fontWeight: 700, fontSize: 17, letterSpacing: "-0.025em" }}>Q402</span>
          </span>
        </div>

        {/* Scope / Env switcher */}
        <div className="env">
          <button
            type="button"
            aria-pressed={effectiveScope === "trial"}
            onClick={() => custodialActive ? void connect() : selectScope("trial")}
          >
            Trial
          </button>
          <button
            type="button"
            aria-pressed={effectiveScope === "multichain"}
            onClick={() => custodialActive ? void connect() : selectScope("multichain")}
          >
            Multichain
          </button>
        </div>

        {/* Nav */}
        <div className="nlabel">Navigation</div>
        <nav>
          {NAV_ITEMS.map((item) => (
            <a
              key={item.id}
              href="#"
              role="button"
              aria-current={effectiveView === item.id ? "page" : undefined}
              className={effectiveView === item.id ? "active" : undefined}
              onClick={(e) => { e.preventDefault(); selectView(item.id); }}
            >
              <item.Icon />
              {item.label}
            </a>
          ))}
        </nav>

        {/* Account chip */}
        <div className="acct">
          <div className="av">
            {shortAddress ? shortAddress.slice(2, 4).toUpperCase() : "—"}
          </div>
          <div className="who">
            <div className="n">{shortAddress ?? "Not connected"}</div>
            <div className="e">Agent Wallet</div>
          </div>
        </div>
      </aside>

      {/* ── Main column ── */}
      <div className="console-main">
        {/* Topbar */}
        <header className="topbar">
          <div className="crumbs">
            <span className="root">Q402</span>
            <span className="sep">/</span>
            <span className="cur">{VIEW_LABELS[effectiveView]}</span>
          </div>
          <div className="tb-right">
            <WalletButton />
          </div>
        </header>

        {/* Content */}
        <div className="content" style={{ maxWidth: "1600px" }}>
          {/* Banners slot — top-of-shell mount point for the expiry / quota /
              plan lifecycle banners, driven by the dashboard identity context
              (useDashboardIdentity → isExpired, daysLeft, quota, plan). Renders
              ABOVE the view router without disturbing the sticky topbar; the
              component itself returns null when there's nothing to warn about,
              so the slot adds no empty bar. */}
          <DashboardBanners />

          {/* View router. key re-mounts on switch so the enter animation replays.
              Custodial users see every view: Wallets is the live apiKey console
              (its own dim treatment inside); the other four render in full but
              dimmed + click-disabled, behind a Connect-wallet CTA. EOA users are
              byte-for-byte unchanged. */}
          <div key={effectiveView} className="v2-view-enter">
            {effectiveView === "wallets" && (
              <WalletsView {...viewProps} custodial={custodial} onNavigate={selectView} />
            )}
            {/* Developer + Activity are usable without a self-custody wallet:
                Developer hosts the live Free Trial API key (its normal home),
                Activity is read-only history. Rendered normally for custodial. */}
            {effectiveView === "developer" && <DeveloperView {...viewProps} custodial={custodial} />}
            {effectiveView === "activity" && <ActivityView {...viewProps} custodial={custodial} />}
            {/* Treasury (gas tank) + Escrow are self-custody-wallet actions: shown
                in full but dimmed + click-disabled for custodial, behind a
                Connect-wallet CTA. */}
            {(effectiveView === "treasury" || effectiveView === "escrow") && (
              <>
                {custodialActive && (
                  <button
                    type="button"
                    onClick={() => { void connect(); }}
                    className="banner info"
                    style={{ width: "100%", textAlign: "left", cursor: "pointer", marginBottom: 14 }}
                  >
                    <div className="bb">
                      <div className="t">Connect a wallet to unlock this view</div>
                      <div className="d">
                        Preview — the gas tank and escrow are managed with a self-custody wallet.
                      </div>
                    </div>
                  </button>
                )}
                <div style={custodialActive ? custodialDim : undefined}>
                  {effectiveView === "treasury" && <TreasuryView {...viewProps} />}
                  {effectiveView === "escrow" && <EscrowView {...viewProps} />}
                </div>
              </>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

// ── Nav icons (24-viewBox, currentColor, 1.7 stroke) ──────────────────────────
function svgBase(children: React.ReactNode) {
  return (
    <svg width={17} height={17} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.7} strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      {children}
    </svg>
  );
}
function IconWallets() {
  return svgBase(<><rect x="2" y="7" width="20" height="14" rx="2"/><path d="M16 3H8a2 2 0 0 0-2 2v2h12V5a2 2 0 0 0-2-2z"/><circle cx="17" cy="14" r="1.2" fill="currentColor" stroke="none"/></>);
}
function IconActivity() {
  return svgBase(<><polyline points="22 12 18 12 15 21 9 3 6 12 2 12"/></>);
}
function IconTreasury() {
  return svgBase(<><path d="M3 9h18M9 21V9M15 21V9M21 9V6a1 1 0 0 0-1-1H4a1 1 0 0 0-1 1v3"/><rect x="3" y="9" width="18" height="12" rx="1"/></>);
}
function IconDeveloper() {
  return svgBase(<><polyline points="16 18 22 12 16 6"/><polyline points="8 6 2 12 8 18"/></>);
}
function IconEscrow() {
  return svgBase(<><path d="M12 3l7 3v5c0 4.5-3 8-7 10-4-2-7-5.5-7-10V6z"/><path d="M9 12l2 2 4-4"/></>);
}
