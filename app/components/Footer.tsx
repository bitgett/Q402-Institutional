"use client";

import Image from "next/image";
import Link from "next/link";
import { useState } from "react";
import RegisterModal from "./RegisterModal";

const NAV: { heading: string; links: { label: string; href?: string; external?: boolean; action?: "openContactModal" }[] }[] = [
  {
    heading: "Product",
    links: [
      { label: "How it works",    href: "/#how-it-works" },
      { label: "Capabilities",    href: "/#use-cases" },
      { label: "Pricing",         href: "/#pricing" },
      { label: "For AI agents",   href: "/agents" },
      { label: "MCP for AI clients", href: "/claude" },
    ],
  },
  {
    heading: "Developers",
    links: [
      { label: "Documentation",  href: "/docs" },
      { label: "MCP server",     href: "https://www.npmjs.com/package/@quackai/q402-mcp", external: true },
      { label: "Trust Receipts", href: "/docs#trust-receipt" },
      { label: "GitHub",         href: "https://github.com/quackai-org", external: true },
    ],
  },
  {
    heading: "Company",
    links: [
      { label: "Grant program",       href: "/grant" },
      { label: "Contact sales",       action: "openContactModal" },
      { label: "Quack AI on IQ.wiki", href: "https://iq.wiki/wiki/quack-ai", external: true },
      { label: "Terms",               href: "/terms" },
      { label: "Privacy",             href: "/privacy" },
    ],
  },
];

export default function Footer() {
  const [showModal, setShowModal] = useState(false);

  return (
    <>
      <style>{`
        .q-footer { background: var(--q-navy); color: var(--q-on-navy); margin-top: 90px; padding: 64px 0 30px; }
        .q-foot-wrap { max-width: 1200px; margin: 0 auto; padding: 0 24px; }
        .q-foot-grid { display: grid; grid-template-columns: 1.6fr 1fr 1fr 1fr; gap: 40px; }
        .q-foot-brand p { margin: 16px 0 0; font-size: 14px; color: var(--q-on-navy-70); max-width: 30ch; line-height: 1.6; }
        .q-foot-status { margin-top: 18px; display: inline-flex; align-items: center; gap: 8px; font-size: 12.5px; color: var(--q-on-navy-70); }
        .q-foot-status .d { width: 7px; height: 7px; border-radius: 50%; background: var(--q-yellow); }
        .q-foot-col h4 { margin: 0 0 16px; font-size: 12px; font-weight: 700; letter-spacing: 0.12em; text-transform: uppercase; color: var(--q-on-navy-55); }
        .q-foot-col a, .q-foot-col button { display: block; font-size: 14px; color: var(--q-on-navy-70); padding: 6px 0; background: none; border: none; cursor: pointer; text-align: left; font-family: inherit; }
        .q-foot-col a:hover, .q-foot-col button:hover { color: #fff; }
        .q-foot-bottom { border-top: 1px solid var(--q-on-navy-line); margin-top: 44px; padding-top: 22px; display: flex; align-items: center; justify-content: space-between; gap: 16px; flex-wrap: wrap; }
        .q-foot-lgl { font-size: 12.5px; color: var(--q-on-navy-55); }
        .q-foot-soc { display: flex; gap: 18px; font-size: 13px; color: var(--q-on-navy-70); }
        .q-foot-soc a:hover { color: #fff; }
        .q-brand-foot { display: inline-flex; align-items: center; gap: 10px; }
        .q-brand-foot .word { font-size: 19px; font-weight: 700; letter-spacing: -0.02em; color: #fff; }
        @media (max-width: 900px) { .q-foot-grid { grid-template-columns: 1fr 1fr; gap: 30px; } }
        @media (max-width: 560px) { .q-foot-wrap { padding: 0 18px; } }
      `}</style>

      <footer className="q-footer">
        <div className="q-foot-wrap">
          <div className="q-foot-grid">
            {/* Brand column */}
            <div className="q-foot-brand">
              <Link href="/" className="q-brand-foot" aria-label="Q402 home">
                <Image
                  src="/quack-logomark.png"
                  alt="Quack logomark"
                  width={30}
                  height={30}
                  style={{ borderRadius: 8, boxShadow: "0 0 0 1px rgba(255,255,255,0.06)", display: "block" }}
                />
                <span className="word">Q402</span>
              </Link>
              <p>Gasless stablecoin payment infrastructure for AI agents and Web3 apps. EIP-712 + EIP-7702, live on mainnet. By Quack AI.</p>
              <span className="q-foot-status">
                <span className="d" />
                Live · Mainnet · 12 chains
              </span>
            </div>

            {/* Nav columns */}
            {NAV.map((col) => (
              <div key={col.heading} className="q-foot-col">
                <h4>{col.heading}</h4>
                {col.links.map((link) =>
                  link.action === "openContactModal" ? (
                    <button key={link.label} onClick={() => setShowModal(true)}>
                      {link.label}
                    </button>
                  ) : (
                    <a
                      key={link.label}
                      href={link.href}
                      {...(link.external ? { target: "_blank", rel: "noopener noreferrer" } : {})}
                    >
                      {link.label}
                    </a>
                  )
                )}
              </div>
            ))}
          </div>

          <div className="q-foot-bottom">
            <span className="q-foot-lgl">© 2026 Quack AI · Powered by Q402</span>
            <span className="q-foot-soc">
              <a href="https://x.com/QuackAI_AI" target="_blank" rel="noopener noreferrer">X</a>
              <a href="https://github.com/quackai-org" target="_blank" rel="noopener noreferrer">GitHub</a>
              <a href="https://www.npmjs.com/package/@quackai/q402-mcp" target="_blank" rel="noopener noreferrer">npm</a>
              <a href="mailto:business@quackai.ai">business@quackai.ai</a>
            </span>
          </div>
        </div>
      </footer>

      {showModal && <RegisterModal onClose={() => setShowModal(false)} />}
    </>
  );
}
