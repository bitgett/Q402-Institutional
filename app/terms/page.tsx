"use client";

import Navbar from "@/app/components/Navbar";
import Footer from "@/app/components/Footer";
import { useEffect, useRef, useState } from "react";

export default function TermsPage() {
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
    { id: "s1", label: "Acceptance of terms" },
    { id: "s2", label: "The service" },
    { id: "s3", label: "Non-custodial nature" },
    { id: "s4", label: "Fees and gas sponsorship" },
    { id: "s5", label: "Acceptable use" },
    { id: "s6", label: "Disclaimers and liability" },
    { id: "s7", label: "Changes and contact" },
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
              <h1>Terms of Service</h1>
              <div className="legal-meta">
                <span className="q-spill ok">
                  <span className="q-spill-d" />
                  In effect
                </span>
                <span>Last updated: <strong>[PLACEHOLDER date]</strong></span>
                <span>Effective: <strong>[PLACEHOLDER date]</strong></span>
              </div>
              <p className="legal-intro">
                These terms govern your use of the Q402 payment interface and related services. By connecting a wallet or initiating a payment, you agree to them. Q402 is non-custodial software: you remain in control of your funds at all times.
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
                  <h2><span className="n">01</span>Acceptance of terms</h2>
                  <p className="ph">[PLACEHOLDER] State that use of the interface constitutes acceptance, who may use the service, and eligibility/jurisdiction conditions.</p>
                  <p className="ph">[PLACEHOLDER] Clarify that continued use after updates to these terms constitutes acceptance of the revised terms.</p>
                </section>

                <section id="s2">
                  <h2><span className="n">02</span>The service</h2>
                  <p className="ph">[PLACEHOLDER] Describe what Q402 provides: a gasless stablecoin payment interface that enables users to initiate and receive ERC-20 token transfers without holding native gas tokens. Note supported chains, tokens, and any limitations.</p>
                  <ul>
                    <li className="ph">[PLACEHOLDER] Q402 acts as a relayer, sponsoring gas on behalf of users. It does not act as a payment processor, money transmitter, or financial institution.</li>
                    <li className="ph">[PLACEHOLDER] The service includes the payment request interface, trust reports, trust receipts, and related APIs.</li>
                  </ul>
                </section>

                <section id="s3">
                  <h2><span className="n">03</span>Non-custodial nature</h2>
                  <p className="ph">[PLACEHOLDER] Explicitly state that Q402 does not custody, hold, or control user funds at any point. All token transfers occur directly between user wallets and recipients.</p>
                  <p className="ph">[PLACEHOLDER] Clarify that Q402 only signs and broadcasts relayed transactions on behalf of users — it cannot redirect or intercept funds. Users retain full control of their private keys and wallet balances.</p>
                </section>

                <section id="s4">
                  <h2><span className="n">04</span>Fees and gas sponsorship</h2>
                  <p className="ph">[PLACEHOLDER] Describe how gas fees are sponsored: Q402 covers network transaction fees on supported chains. Note any conditions under which gas sponsorship may be limited, paused, or unavailable.</p>
                  <p className="ph">[PLACEHOLDER] Describe any platform fees charged for use of the payment interface, trust reports, or receipt issuance. Note that deep trust report unlocks cost $0.49 via x402 protocol.</p>
                </section>

                <section id="s5">
                  <h2><span className="n">05</span>Acceptable use</h2>
                  <p className="ph">[PLACEHOLDER] List prohibited uses of the service, including but not limited to: facilitating transactions that violate applicable laws, processing payments for sanctioned parties, conducting money laundering or fraud, exploiting the relay infrastructure, or attempting to abuse rate limits.</p>
                  <ul>
                    <li className="ph">[PLACEHOLDER] Transactions violating applicable laws or regulations in any jurisdiction.</li>
                    <li className="ph">[PLACEHOLDER] Payments to or from sanctioned individuals, entities, or countries (OFAC, EU, UN lists).</li>
                    <li className="ph">[PLACEHOLDER] Money laundering, terrorist financing, or financial crime.</li>
                    <li className="ph">[PLACEHOLDER] Attempts to exploit, reverse-engineer, or abuse the relay infrastructure.</li>
                  </ul>
                </section>

                <section id="s6">
                  <h2><span className="n">06</span>Disclaimers and liability</h2>
                  <p className="ph">[PLACEHOLDER] State that the service is provided &quot;as is&quot; without warranties. Blockchain networks are outside Q402&apos;s control. Q402 is not liable for failed transactions due to network conditions, chain outages, or external factors.</p>
                  <p className="ph">[PLACEHOLDER] Include an aggregate liability cap tied to amounts paid, if applicable. Note that Q402 is not a financial institution and does not provide financial advice.</p>
                </section>

                <section id="s7">
                  <h2><span className="n">07</span>Changes and contact</h2>
                  <p className="ph">[PLACEHOLDER] Describe the process for updating these terms: material changes will be communicated via dashboard notice or email. Continued use after the effective date constitutes acceptance.</p>
                  <p className="ph">[PLACEHOLDER] Provide a contact email for questions about these terms. State the governing law and dispute resolution process.</p>
                  <p className="ph">[PLACEHOLDER] Contact address: [PLACEHOLDER email]</p>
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
