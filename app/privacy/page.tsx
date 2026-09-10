"use client";

import Navbar from "@/app/components/Navbar";
import Footer from "@/app/components/Footer";
import { useEffect, useRef, useState } from "react";

export default function PrivacyPage() {
  const [activeSection, setActiveSection] = useState("s1");
  const observerRef = useRef<IntersectionObserver | null>(null);

  useEffect(() => {
    const sections = document.querySelectorAll(".prose section[id]");
    if (observerRef.current) observerRef.current.disconnect();

    observerRef.current = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (entry.isIntersecting) {
            setActiveSection(entry.target.id);
          }
        }
      },
      { rootMargin: "-20% 0px -70% 0px" },
    );

    sections.forEach((s) => observerRef.current!.observe(s));
    return () => observerRef.current?.disconnect();
  }, []);

  const tocItems = [
    { id: "s1", label: "Information we collect" },
    { id: "s2", label: "How we use information" },
    { id: "s3", label: "On-chain data" },
    { id: "s4", label: "Sharing and disclosure" },
    { id: "s5", label: "Data retention" },
    { id: "s6", label: "Your rights" },
    { id: "s7", label: "Contact" },
  ];

  return (
    <>
      <style>{`
        .legal-page { min-height: 100vh; background: var(--q-white); }
        .legal-outer { padding: 44px 0 80px; }
        @media (max-width: 560px) { .legal-outer { padding: 26px 0 40px; } }

        .legal-head { max-width: 760px; margin-bottom: 40px; }
        .legal-head h1 { margin: 14px 0 0; font-size: clamp(28px, 4vw, 40px); font-weight: 700; letter-spacing: -0.025em; color: var(--q-ink); }
        .legal-meta { margin-top: 16px; display: flex; align-items: center; gap: 8px 16px; flex-wrap: wrap; font-size: 13.5px; color: var(--q-ink-62); }
        .legal-intro { margin-top: 22px; font-size: 17px; color: var(--q-ink-70); line-height: 1.6; max-width: 680px; }
        .legal-flag {
          margin-top: 22px;
          display: flex; gap: 10px; align-items: flex-start;
          font-size: 13.5px; color: var(--q-warn);
          background: var(--q-warn-bg);
          border-radius: var(--q-radius-sm);
          padding: 12px 15px; max-width: 760px;
        }
        .legal-flag svg { width: 16px; height: 16px; flex: none; margin-top: 1px; }

        .legal-grid { display: grid; grid-template-columns: 240px 1fr; gap: 48px; align-items: start; }
        @media (max-width: 900px) {
          .legal-grid { grid-template-columns: 1fr; gap: 26px; }
          .toc { position: static !important; border: 1px solid var(--q-line); border-radius: var(--q-radius-md); padding: 18px; }
          .toc-a { border-left: none !important; padding-left: 24px !important; }
        }

        .toc { position: sticky; top: 92px; }
        .toc-label { font-size: 11.5px; font-weight: 700; letter-spacing: 0.12em; text-transform: uppercase; color: var(--q-ink-62); margin-bottom: 12px; }
        .toc-ol { list-style: none; margin: 0; padding: 0; counter-reset: toc; }
        .toc-li { counter-increment: toc; }
        .toc-a {
          display: block; font-size: 14px; color: var(--q-ink-70);
          padding: 7px 0 7px 26px; position: relative;
          border-left: 2px solid var(--q-line); line-height: 1.4;
          text-decoration: none;
        }
        .toc-a::before {
          content: counter(toc, decimal-leading-zero);
          position: absolute; left: 10px;
          font-size: 11px; color: var(--q-ink-40);
          font-variant-numeric: tabular-nums;
        }
        .toc-a:hover { color: var(--q-ink); border-left-color: var(--q-line-strong); }
        .toc-a.active { color: var(--q-ink); border-left-color: var(--q-navy); font-weight: 600; }

        .prose { max-width: 720px; }
        .prose section { padding-bottom: 34px; margin-bottom: 34px; border-bottom: 1px solid var(--q-line-soft); }
        .prose section:last-child { border-bottom: none; }
        .prose h2 {
          font-size: 22px; letter-spacing: -0.02em;
          scroll-margin-top: 92px;
          color: var(--q-ink); margin: 0 0 0;
        }
        .prose h2 .n { color: var(--q-ink-40); font-weight: 700; margin-right: 10px; font-variant-numeric: tabular-nums; }
        .prose h3 { font-size: 15.5px; margin-top: 22px; color: var(--q-ink); }
        .prose p { font-size: 15.5px; color: var(--q-ink-80); line-height: 1.7; margin: 14px 0 0; }
        .prose ul { margin: 14px 0 0; padding-left: 20px; }
        .prose li { font-size: 15.5px; color: var(--q-ink-80); line-height: 1.7; margin-top: 7px; }
        .ph { color: var(--q-ink-62); font-style: italic; }
      `}</style>

      <div className="legal-page">
        <Navbar />

        <main className="legal-outer">
          <div className="q-wrap">
            {/* Head */}
            <div className="legal-head">
              <span className="q-eyebrow">
                <span className="q-dot" />
                Legal
              </span>
              <h1>Privacy Policy</h1>
              <div className="legal-meta">
                <span className="q-spill ok">
                  <span className="q-spill-d" />
                  In effect
                </span>
                <span>Last updated: <strong>[PLACEHOLDER date]</strong></span>
                <span>Effective: <strong>[PLACEHOLDER date]</strong></span>
              </div>
              <p className="legal-intro">
                This policy explains what data Q402 processes when you use the payment interface, trust reports, and receipts, and how that data is handled. Q402 is non-custodial: we do not hold your funds.
              </p>
              <div className="legal-flag">
                <svg viewBox="0 0 24 24" fill="none">
                  <path d="M12 9v4" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round"/>
                  <circle cx="12" cy="16.5" r="1.1" fill="currentColor"/>
                  <path d="M10.3 3.9 2.5 18a2 2 0 0 0 1.75 3h15.5a2 2 0 0 0 1.75-3L13.7 3.9a2 2 0 0 0-3.4 0Z" stroke="currentColor" strokeWidth="1.8" strokeLinejoin="round"/>
                </svg>
                <span>All body copy below is <strong>[PLACEHOLDER]</strong> for layout only. Final legal wording must be supplied and approved by Quack AI legal before launch.</span>
              </div>
            </div>

            {/* Grid: TOC + Prose */}
            <div className="legal-grid">
              <nav className="toc" aria-label="Sections">
                <div className="toc-label">On this page</div>
                <ol className="toc-ol">
                  {tocItems.map((item) => (
                    <li key={item.id} className="toc-li">
                      <a
                        href={`#${item.id}`}
                        className={`toc-a${activeSection === item.id ? " active" : ""}`}
                      >
                        {item.label}
                      </a>
                    </li>
                  ))}
                </ol>
              </nav>

              <div className="prose">
                <section id="s1">
                  <h2><span className="n">01</span>Information we collect</h2>
                  <p className="ph">[PLACEHOLDER] Describe the categories of data collected: wallet addresses connected to the interface, transaction metadata, request identifiers, and technical/usage data such as device and browser information.</p>
                  <h3>On-chain identifiers</h3>
                  <ul>
                    <li className="ph">[PLACEHOLDER] Wallet addresses submitted to or detected by the payment interface.</li>
                    <li className="ph">[PLACEHOLDER] Transaction hashes, chain identifiers, and token amounts associated with payment requests.</li>
                  </ul>
                  <h3>Usage data</h3>
                  <ul>
                    <li className="ph">[PLACEHOLDER] Technical metadata such as IP addresses (used for rate-limiting only), request timestamps, and error logs.</li>
                    <li className="ph">[PLACEHOLDER] Receipt and trust report identifiers generated by the platform.</li>
                  </ul>
                </section>

                <section id="s2">
                  <h2><span className="n">02</span>How we use information</h2>
                  <p className="ph">[PLACEHOLDER] Explain how collected data is used: operating the service, preventing abuse, enforcing rate limits, generating trust reports, and providing receipts. Clarify that data is not sold or shared for advertising.</p>
                  <ul>
                    <li className="ph">[PLACEHOLDER] To process payment requests and issue verifiable Trust Receipts.</li>
                    <li className="ph">[PLACEHOLDER] To generate on-chain trust reports for wallet addresses.</li>
                    <li className="ph">[PLACEHOLDER] To enforce rate limits and prevent abuse of the API.</li>
                    <li className="ph">[PLACEHOLDER] To respond to support requests submitted by users.</li>
                  </ul>
                </section>

                <section id="s3">
                  <h2><span className="n">03</span>On-chain data</h2>
                  <p className="ph">[PLACEHOLDER] Clarify that blockchain transaction data is public and immutable. Q402 reads and indexes this data but does not control it. Explain that wallet addresses and transaction hashes submitted to the relay are permanently visible on public blockchains.</p>
                  <p className="ph">[PLACEHOLDER] Describe how ERC-8004 registry data is fetched from public smart contracts on BNB Chain and Base, and what that data represents.</p>
                </section>

                <section id="s4">
                  <h2><span className="n">04</span>Sharing and disclosure</h2>
                  <p className="ph">[PLACEHOLDER] State that Q402 does not sell user data. List the categories of third parties data may be shared with: infrastructure providers (Vercel/KV), public blockchain networks, and law enforcement when legally required.</p>
                  <ul>
                    <li className="ph">[PLACEHOLDER] Infrastructure providers such as Vercel for hosting and key-value storage.</li>
                    <li className="ph">[PLACEHOLDER] Public blockchain networks as part of normal relay operations.</li>
                    <li className="ph">[PLACEHOLDER] Law enforcement or regulatory authorities when legally required.</li>
                  </ul>
                </section>

                <section id="s5">
                  <h2><span className="n">05</span>Data retention</h2>
                  <p className="ph">[PLACEHOLDER] Describe how long different categories of data are retained: payment request records, trust receipts, rate-limit counters, and inquiry form submissions. Note that on-chain data is permanent and outside Q402&apos;s control.</p>
                  <ul>
                    <li className="ph">[PLACEHOLDER] Payment request and receipt records: retained for [X] days after settlement or expiry.</li>
                    <li className="ph">[PLACEHOLDER] Rate-limit counters: expire automatically within 60–600 seconds per endpoint.</li>
                    <li className="ph">[PLACEHOLDER] Inquiry submissions: retained until actioned or deleted upon request.</li>
                  </ul>
                </section>

                <section id="s6">
                  <h2><span className="n">06</span>Your rights</h2>
                  <p className="ph">[PLACEHOLDER] Describe user rights regarding their data: access, deletion, correction, and portability where applicable. Note limitations for on-chain data. Provide the contact address for rights requests.</p>
                  <ul>
                    <li className="ph">[PLACEHOLDER] Access: you may request a copy of data Q402 holds associated with your wallet address.</li>
                    <li className="ph">[PLACEHOLDER] Deletion: you may request removal of off-chain records. On-chain data cannot be deleted.</li>
                    <li className="ph">[PLACEHOLDER] Correction: you may request updates to inquiry contact details.</li>
                  </ul>
                </section>

                <section id="s7">
                  <h2><span className="n">07</span>Contact</h2>
                  <p className="ph">[PLACEHOLDER] Provide a contact email address or form for privacy-related requests, including data access and deletion requests. State the expected response time.</p>
                  <p className="ph">[PLACEHOLDER] Contact address: [PLACEHOLDER email] — please include your wallet address in the subject line.</p>
                </section>
              </div>
            </div>
          </div>
        </main>

        <Footer />
      </div>
    </>
  );
}
