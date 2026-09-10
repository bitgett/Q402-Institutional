"use client";

import Navbar from "@/app/components/Navbar";
import Footer from "@/app/components/Footer";
import Link from "next/link";
import { useEffect } from "react";

interface ErrorProps {
  error: Error & { digest?: string };
  reset: () => void;
}

export default function GlobalError({ error, reset }: ErrorProps) {
  useEffect(() => {
    // Log the error for monitoring
    console.error(error);
  }, [error]);

  const refChip = error.digest ?? `err_PLACEHOLDER`;

  return (
    <>
      <style>{`
        .glerr-page { min-height: 100vh; background: var(--q-white); display: flex; flex-direction: column; }
        .glerr-main {
          flex: 1;
          display: flex;
          flex-direction: column;
          align-items: center;
          justify-content: center;
          padding: 80px 24px;
          text-align: center;
        }
        /* Navy square with yellow alert triangle — single focal */
        .glerr-icon-wrap {
          width: 84px;
          height: 84px;
          border-radius: 22px;
          background: var(--q-navy);
          display: flex;
          align-items: center;
          justify-content: center;
          margin-bottom: 28px;
          flex-shrink: 0;
        }
        .glerr-h1 {
          font-size: clamp(24px, 4vw, 36px);
          font-weight: 700;
          letter-spacing: -0.025em;
          color: var(--q-ink);
          margin: 0 0 14px;
        }
        .glerr-p {
          font-size: 16px;
          color: var(--q-ink-62);
          max-width: 48ch;
          line-height: 1.6;
          margin: 0 0 32px;
        }
        .glerr-btns {
          display: flex;
          gap: 12px;
          flex-wrap: wrap;
          justify-content: center;
          margin-bottom: 28px;
        }
        .glerr-ref {
          font-size: 12px;
          font-family: var(--q-font-mono);
          color: var(--q-ink-40);
          background: var(--q-surface-alt);
          border: 1px solid var(--q-line);
          border-radius: var(--q-radius-pill);
          padding: 4px 12px;
          display: inline-block;
          margin-bottom: 32px;
        }
        .glerr-assurance {
          display: flex;
          align-items: center;
          gap: 7px;
          font-size: 13px;
          color: var(--q-ink-55);
        }
      `}</style>

      <div className="glerr-page">
        <Navbar />

        <main className="glerr-main">
          {/* Navy square + yellow alert triangle = SINGLE yellow focal */}
          <div className="glerr-icon-wrap">
            <svg
              width="40"
              height="40"
              viewBox="0 0 24 24"
              fill="none"
              aria-hidden
            >
              <path
                d="M10.3 3.9 2.5 18a2 2 0 0 0 1.75 3h15.5a2 2 0 0 0 1.75-3L13.7 3.9a2 2 0 0 0-3.4 0Z"
                stroke="#FFDA00"
                strokeWidth="1.8"
                strokeLinejoin="round"
              />
              <path
                d="M12 9v4"
                stroke="#FFDA00"
                strokeWidth="2.2"
                strokeLinecap="round"
              />
              <circle cx="12" cy="16.5" r="1.1" fill="#FFDA00" />
            </svg>
          </div>

          <h1 className="glerr-h1">Something went wrong.</h1>
          <p className="glerr-p">
            We hit an unexpected error and no funds were moved. Nothing was charged.
          </p>

          <div className="glerr-btns">
            <button onClick={reset} className="q-btn q-btn-primary q-btn-lg">
              Try again
            </button>
            <Link href="/" className="q-btn q-btn-secondary q-btn-lg">
              Back to home
            </Link>
          </div>

          <div className="glerr-ref">{refChip}</div>

          <div className="glerr-assurance">
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none">
              <path
                d="M12 2L4 6v6c0 5.25 3.5 10.15 8 11.5 4.5-1.35 8-6.25 8-11.5V6L12 2z"
                stroke="var(--q-ink-55)"
                strokeWidth="1.8"
                strokeLinejoin="round"
              />
            </svg>
            Non-custodial · your funds are always in your control
          </div>
        </main>

        <Footer />
      </div>
    </>
  );
}
