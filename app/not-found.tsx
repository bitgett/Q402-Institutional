import Navbar from "@/app/components/Navbar";
import Footer from "@/app/components/Footer";
import Link from "next/link";

export const metadata = {
  title: "404 — Page Not Found · Q402",
};

export default function NotFound() {
  return (
    <>
      <style>{`
        .err-page { min-height: 100vh; background: var(--q-white); display: flex; flex-direction: column; }
        .err-main {
          flex: 1;
          display: flex;
          flex-direction: column;
          align-items: center;
          justify-content: center;
          padding: 80px 24px;
          text-align: center;
        }
        .err-code {
          font-size: clamp(96px, 18vw, 160px);
          font-weight: 800;
          letter-spacing: -0.06em;
          color: var(--q-navy);
          line-height: 1;
          position: relative;
          display: inline-flex;
          align-items: baseline;
          gap: 0.02em;
          margin-bottom: 32px;
        }
        .err-zero {
          position: relative;
          display: inline-block;
        }
        .err-zero::after {
          content: "";
          position: absolute;
          left: 0; right: 0;
          bottom: 0.08em;
          height: 0.13em;
          background: var(--q-yellow);
          z-index: -1;
          border-radius: 2px;
        }
        .err-h1 {
          font-size: clamp(22px, 4vw, 32px);
          font-weight: 700;
          letter-spacing: -0.025em;
          color: var(--q-ink);
          margin: 0 0 14px;
        }
        .err-p {
          font-size: 16px;
          color: var(--q-ink-62);
          max-width: 44ch;
          line-height: 1.6;
          margin: 0 0 36px;
        }
        .err-btns {
          display: flex;
          gap: 12px;
          flex-wrap: wrap;
          justify-content: center;
          margin-bottom: 48px;
        }
        .err-status {
          display: inline-flex;
          align-items: center;
          gap: 7px;
          font-size: 13px;
          color: var(--q-ok);
          font-weight: 600;
          margin-bottom: 40px;
        }
        .err-status-dot { width: 7px; height: 7px; border-radius: 50%; background: var(--q-ok); }
        .err-links {
          display: flex;
          gap: 20px;
          flex-wrap: wrap;
          justify-content: center;
          font-size: 13.5px;
        }
        .err-links a {
          color: var(--q-ink-62);
          text-decoration: underline;
          text-underline-offset: 3px;
        }
        .err-links a:hover { color: var(--q-ink); }
      `}</style>

      <div className="err-page">
        <Navbar />

        <main className="err-main">
          <div className="err-code">
            4<span className="err-zero">0</span>4
          </div>

          <h1 className="err-h1">This page settled elsewhere.</h1>
          <p className="err-p">
            The link you followed may be broken, expired, or the page may have moved.
            Check the URL and try again, or head back to the home page.
          </p>

          <div className="err-status">
            <span className="err-status-dot" />
            All systems operational
          </div>

          <div className="err-btns">
            <Link href="/" className="q-btn q-btn-primary q-btn-lg">
              Back to home
            </Link>
            <Link href="/docs" className="q-btn q-btn-secondary q-btn-lg">
              View documentation
            </Link>
          </div>

          <div className="err-links">
            <Link href="/pay">Payments</Link>
            <Link href="/trust">Trust reports</Link>
            <Link href="/receipt">Trust Receipts</Link>
            <Link href="/#pricing">Pricing</Link>
          </div>
        </main>

        <Footer />
      </div>
    </>
  );
}
