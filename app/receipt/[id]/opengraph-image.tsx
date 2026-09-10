import { ImageResponse } from "next/og";
import { getReceipt, publicView } from "@/app/lib/receipt";

// Match the rest of the app: opengraph-image runs on Node so we can reuse
// the KV import. Also avoids the 1MB Edge bundle limit.
export const runtime = "nodejs";

export const alt          = "Q402 Trust Receipt — verified settlement";
export const size         = { width: 1200, height: 630 };
export const contentType  = "image/png";

const CHAIN_LABELS: Record<string, string> = {
  bnb:       "BNB Chain",
  eth:       "Ethereum",
  avax:      "Avalanche",
  xlayer:    "X Layer",
  stable:    "Stable",
  mantle:    "Mantle",
  injective: "Injective EVM",
  monad:     "Monad",
  scroll:    "Scroll",
  arbitrum:  "Arbitrum One",
  base:      "Base",
};

export default async function OgImage({
  params,
}: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const valid  = /^rct_[0-9a-f]{24}$/.test(id);
  const r      = valid ? await getReceipt(id) : null;
  const view   = r ? publicView(r) : null;

  if (!view) {
    return new ImageResponse(
      (
        <div style={{
          width: "100%", height: "100%",
          display: "flex", flexDirection: "column",
          justifyContent: "center", alignItems: "center",
          background: "#0F1D35",
          fontFamily: "system-ui, sans-serif",
        }}>
          <span style={{ color: "#FFFFFF", fontSize: "36px", fontWeight: 700 }}>
            Q402 · Receipt not found
          </span>
        </div>
      ),
      size,
    );
  }

  const chainLabel = CHAIN_LABELS[view.chain] ?? view.chain;

  return new ImageResponse(
    (
      <div
        style={{
          width: "100%",
          height: "100%",
          display: "flex",
          flexDirection: "column",
          justifyContent: "space-between",
          padding: "64px 72px",
          background: "#0F1D35",
          position: "relative",
          fontFamily: "system-ui, sans-serif",
          overflow: "hidden",
        }}
      >
        {/* Ledger-grid texture */}
        <div style={{ position: "absolute", inset: 0, display: "flex", opacity: 0.04 }}>
          {[...Array(16)].map((_, i) => (
            <div key={i} style={{
              position: "absolute", top: 0, bottom: 0,
              left: `${(i + 1) * (1200 / 17)}px`,
              width: 1, background: "#FFFFFF", display: "flex",
            }} />
          ))}
          {[...Array(9)].map((_, i) => (
            <div key={i} style={{
              position: "absolute", left: 0, right: 0,
              top: `${(i + 1) * (630 / 10)}px`,
              height: 1, background: "#FFFFFF", display: "flex",
            }} />
          ))}
        </div>

        {/* Top: Q402 brand + Trust Receipt tag */}
        <div style={{ display: "flex", alignItems: "center", gap: "14px" }}>
          <div style={{
            display: "flex", width: "52px", height: "52px",
            borderRadius: "13px", background: "#FFFFFF",
            alignItems: "center", justifyContent: "center",
          }}>
            <span style={{ color: "#0F1D35", fontSize: "28px", fontWeight: 900, lineHeight: 1 }}>Q</span>
          </div>
          <span style={{ color: "#FFFFFF", fontSize: "42px", fontWeight: 700, letterSpacing: "-1.5px" }}>
            Q402
          </span>
          <div style={{ display: "flex", width: "2px", height: "28px", borderRadius: "1px", background: "rgba(255,255,255,0.20)" }} />
          <span style={{
            color: "rgba(255,255,255,0.65)", fontSize: "16px", fontWeight: 600,
            letterSpacing: "2px", textTransform: "uppercase",
          }}>
            Trust Receipt
          </span>
        </div>

        {/* Middle: seal circle (yellow = SINGLE focal for settled) + SETTLED overline + amount + meta */}
        <div style={{ display: "flex", flexDirection: "column", gap: "16px" }}>
          <div style={{ display: "flex", alignItems: "center", gap: "20px" }}>
            {/* Seal — yellow circle with checkmark = SINGLE focal (settled non-sandbox) */}
            <div style={{
              width: "64px",
              height: "64px",
              borderRadius: "50%",
              background: view.sandbox ? "rgba(138,82,0,0.25)" : "#FFDA00",
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
              flexShrink: 0,
            }}>
              <svg width="32" height="32" viewBox="0 0 24 24" fill="none">
                {view.sandbox ? (
                  <path d="M12 9v4M12 16.5h.01" stroke={view.sandbox ? "#8A5200" : "#0F1D35"} strokeWidth="2.2" strokeLinecap="round"/>
                ) : (
                  <path d="M4 12l5 5L20 7" stroke="#0F1D35" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round"/>
                )}
              </svg>
            </div>

            <div style={{ display: "flex", flexDirection: "column", gap: "4px" }}>
              <span style={{
                fontSize: "12px", fontWeight: 700,
                letterSpacing: "3px", textTransform: "uppercase",
                color: view.sandbox ? "rgba(138,82,0,0.8)" : "rgba(255,255,255,0.55)",
              }}>
                {view.sandbox ? "SIMULATED" : "SETTLED"}
              </span>
              <div style={{ display: "flex", alignItems: "baseline", gap: "12px" }}>
                <span style={{ color: "#fff", fontSize: "72px", fontWeight: 800, letterSpacing: "-3px", lineHeight: 1 }}>
                  {view.tokenAmount}
                </span>
                <span style={{ color: "rgba(255,255,255,0.55)", fontSize: "32px", fontWeight: 600 }}>
                  {view.token}
                </span>
              </div>
            </div>
          </div>

          {/* Meta */}
          <div style={{ display: "flex", gap: "32px", color: "rgba(255,255,255,0.60)", fontSize: "18px" }}>
            <span>Chain: <span style={{ color: "#fff", fontWeight: 600 }}>{chainLabel}</span></span>
            <span>Method: <span style={{ color: "#fff", fontFamily: "monospace" }}>{view.method}</span></span>
            <span>Tx: <span style={{ color: "#fff", fontFamily: "monospace" }}>{view.txHash.slice(0, 10)}…</span></span>
          </div>
        </div>

        {/* Bottom: assurance + URL */}
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
          <span style={{ fontSize: "14px", color: "rgba(255,255,255,0.35)" }}>
            Cryptographically signed · independently verifiable
          </span>
          <span style={{ color: "rgba(255,255,255,0.40)", fontSize: "18px", fontWeight: 500 }}>
            q402.quack.ai
          </span>
        </div>
      </div>
    ),
    size,
  );
}
