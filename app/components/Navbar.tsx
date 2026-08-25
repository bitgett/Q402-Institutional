"use client";

import Image from "next/image";
import Link from "next/link";
import { usePathname } from "next/navigation";
import WalletButton from "./WalletButton";
import NavDropdown, { type NavDropdownItem } from "./NavDropdown";
import MobileMenu from "./MobileMenu";
import { EVENT_MODE } from "@/app/lib/feature-flags";

const PRODUCT_ITEMS: NavDropdownItem[] = [
  { href: "/agents",        label: "Agent Wallet", description: "Gasless, bounded spend for AI agents." },
  { href: "/claude",        label: "MCP server",   description: "Q402 in Claude, Codex, Cursor, Cline." },
  { href: "/#how-it-works", label: "How it works", description: "EIP-712 signing + facilitator relay, end to end." },
  { href: "/#use-cases",    label: "Use cases",    description: "DeFi, AI agents, payments, payouts." },
  { href: "/#pricing",      label: "Pricing",      description: "Per-30-day credits across all chains." },
];

const DEVELOPER_ITEMS: NavDropdownItem[] = [
  { href: "/docs",                                              label: "Docs",   description: "SDK, API reference, quickstart." },
  { href: "https://github.com/quackai-org/Q402-Institutional",  label: "GitHub", description: "Open source: landing, relayer, SDK.", external: true },
];

const GROUPS = [
  { label: "Product",    items: PRODUCT_ITEMS },
  { label: "Developers", items: DEVELOPER_ITEMS },
];

const LINKS = [
  { href: "/grant",         label: "Grant" },
  { href: "/visualization", label: "Visualization" },
];

export default function Navbar() {
  const pathname = usePathname();

  return (
    <>
      <style>{`
        .q-nav-shell { position: sticky; top: 14px; z-index: 60; padding: 0 24px; }
        .q-nav { max-width: 1200px; margin: 14px auto 0; background: var(--q-navy); color: var(--q-on-navy); border-radius: 18px; box-shadow: var(--q-shadow-nav); display: flex; align-items: center; gap: 8px; padding: 12px 14px 12px 18px; }
        .q-brand { display: inline-flex; align-items: center; gap: 10px; flex-shrink: 0; }
        .q-brand-mark { width: 30px; height: 30px; border-radius: 8px; display: block; box-shadow: 0 0 0 1px rgba(255,255,255,0.06); }
        .q-brand-word { font-size: 19px; font-weight: 700; letter-spacing: -0.02em; color: #fff; }
        .q-nav-links { display: flex; align-items: center; gap: 4px; margin-left: 12px; }
        .q-nav-link { font-size: 14.5px; font-weight: 500; color: var(--q-on-navy-70); padding: 8px 12px; border-radius: 9px; }
        .q-nav-link:hover { color: #fff; background: rgba(255,255,255,0.06); }
        .q-nav-link.active { color: #fff; }
        .q-nav-right { margin-left: auto; display: flex; align-items: center; gap: 10px; }
        .q-btn-login { font-size: 14.5px; font-weight: 600; color: #fff; padding: 9px 18px; border-radius: 999px; border: 1.5px solid var(--q-on-navy-line); background: rgba(255,255,255,0.02); }
        .q-btn-login:hover { background: rgba(255,255,255,0.08); }
        .q-event-pill { font-size: 13px; font-weight: 700; color: var(--q-navy); background: var(--q-yellow); padding: 7px 14px; border-radius: 999px; margin-right: 4px; }
        @media (max-width: 900px) { .q-nav-links { display: none !important; } }
        @media (max-width: 560px) { .q-nav-shell { padding: 0 18px; } }
      `}</style>

      <div className="q-nav-shell">
        <nav className="q-nav">
          {/* Brand: Quack logomark left of "Q402" wordmark */}
          <Link href="/" aria-label="Q402 home" className="q-brand">
            <Image
              src="/quack-logomark.png"
              alt="Quack logomark"
              width={30}
              height={30}
              className="q-brand-mark"
            />
            <span className="q-brand-word">Q402</span>
          </Link>

          {/* Desktop nav */}
          <div className="q-nav-links">
            {EVENT_MODE && (
              <Link href="/event" className="q-event-pill">Free trial</Link>
            )}
            <NavDropdown label="Product"    items={PRODUCT_ITEMS} />
            <NavDropdown label="Developers" items={DEVELOPER_ITEMS} />
            {LINKS.map((l) => (
              <Link
                key={l.href}
                href={l.href}
                className={`q-nav-link${pathname === l.href ? " active" : ""}`}
              >
                {l.label}
              </Link>
            ))}
          </div>

          {/* Right */}
          <div className="q-nav-right">
            <Link href="/dashboard" className="q-btn-login">Login</Link>
            <WalletButton />
            <MobileMenu groups={GROUPS} links={LINKS} eventMode={EVENT_MODE} />
          </div>
        </nav>
      </div>
    </>
  );
}
