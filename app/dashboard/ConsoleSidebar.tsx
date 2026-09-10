"use client";
import Link from "next/link";
import { usePathname } from "next/navigation";

interface ConsoleSidebarProps {
  watchlistCount?: number;
  flagCount?: number;
  email?: string | null;
  walletAddress?: string | null;
}

export function ConsoleSidebar({ watchlistCount, flagCount, email, walletAddress }: ConsoleSidebarProps) {
  const pathname = usePathname();
  const isOverview = pathname === "/dashboard";
  const isWatchlist = pathname === "/dashboard/watchlist";
  const isResults = pathname === "/dashboard/results";
  const isUsage = pathname === "/dashboard/usage";
  const isAddresses = pathname.startsWith("/dashboard/address");
  const initials = email
    ? email.slice(0, 2).toUpperCase()
    : walletAddress
    ? walletAddress.slice(2, 4).toUpperCase()
    : "··";
  const displayName = email ? email.split("@")[0] : walletAddress ? `${walletAddress.slice(0, 6)}…${walletAddress.slice(-4)}` : "";
  const displaySub = email || (walletAddress ? `${walletAddress.slice(0, 10)}…${walletAddress.slice(-4)}` : "");

  return (
    <aside className="side">
      <Link className="brand" href="/dashboard">
        <img className="mark" src="/quack-logomark.png" alt="Quack logomark" style={{ width: 28, height: 28, borderRadius: 7 }} />
        <span className="word">Q402</span>
      </Link>
      <div className="env">
        <button className="test" aria-pressed="true">Test</button>
        <button className="live" aria-pressed="false">Live</button>
      </div>
      <div className="nlabel">Console</div>
      <nav>
        <Link className={isOverview ? "active" : ""} href="/dashboard">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true"><rect x="3" y="3" width="7" height="7" rx="1"/><rect x="14" y="3" width="7" height="7" rx="1"/><rect x="3" y="14" width="7" height="7" rx="1"/><rect x="14" y="14" width="7" height="7" rx="1"/></svg>
          Overview
        </Link>
        <Link className={isWatchlist ? "active" : ""} href="/dashboard/watchlist">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true"><path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7-10-7-10-7z"/><circle cx="12" cy="12" r="3"/></svg>
          Watchlist
          {watchlistCount != null && <span className="cnt">{watchlistCount}</span>}
        </Link>
        <Link className={isResults || isAddresses ? "active" : ""} href="/dashboard/results">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true"><path d="M4 4h16v4H4z"/><path d="M4 12h16M4 18h16"/></svg>
          Results
          {flagCount != null && flagCount > 0 && <span className="cnt flag">{flagCount}</span>}
        </Link>
        <Link className={isUsage ? "active" : ""} href="/dashboard/usage">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true"><path d="M3 3v18h18"/><path d="M7 14l3-3 3 3 5-6"/></svg>
          Usage
        </Link>
        <Link className={isAddresses ? "active" : ""} href="/dashboard/watchlist">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true"><path d="M12 21s-7-5.6-7-11a7 7 0 0114 0c0 5.4-7 11-7 11z"/><circle cx="12" cy="10" r="2.5"/></svg>
          Addresses
        </Link>
      </nav>
      {(displayName || displaySub) && (
        <div className="acct">
          <div className="av">{initials}</div>
          <div className="who">
            <div className="n">{displayName}</div>
            <div className="e">{displaySub}</div>
          </div>
        </div>
      )}
    </aside>
  );
}
