import { ImageResponse } from "next/og";

// Node.js runtime — not latency-sensitive, OG image prerenders at build time.
export const runtime = "nodejs";
export const alt = "Q402 — Stablecoin payments with zero gas";
export const size = { width: 1200, height: 630 };
export const contentType = "image/png";

export default async function Image() {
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
        <div
          style={{
            position: "absolute",
            inset: 0,
            display: "flex",
            opacity: 0.04,
          }}
        >
          {/* Vertical lines */}
          {[...Array(16)].map((_, i) => (
            <div
              key={i}
              style={{
                position: "absolute",
                top: 0, bottom: 0,
                left: `${(i + 1) * (1200 / 17)}px`,
                width: 1,
                background: "#FFFFFF",
                display: "flex",
              }}
            />
          ))}
          {/* Horizontal lines */}
          {[...Array(9)].map((_, i) => (
            <div
              key={i}
              style={{
                position: "absolute",
                left: 0, right: 0,
                top: `${(i + 1) * (630 / 10)}px`,
                height: 1,
                background: "#FFFFFF",
                display: "flex",
              }}
            />
          ))}
        </div>

        {/* Top: Q402 brand + tag */}
        <div style={{ display: "flex", alignItems: "center", gap: "14px" }}>
          {/* Q mark */}
          <div
            style={{
              display: "flex",
              width: "52px",
              height: "52px",
              borderRadius: "13px",
              background: "#FFFFFF",
              alignItems: "center",
              justifyContent: "center",
            }}
          >
            <span style={{ color: "#0F1D35", fontSize: "28px", fontWeight: 900, lineHeight: 1 }}>Q</span>
          </div>
          <span style={{ color: "#FFFFFF", fontSize: "42px", fontWeight: 700, letterSpacing: "-1.5px" }}>
            Q402
          </span>
          <div style={{ display: "flex", width: "2px", height: "28px", borderRadius: "1px", background: "rgba(255,255,255,0.20)" }} />
          <span style={{
            color: "rgba(255,255,255,0.65)",
            fontSize: "16px",
            fontWeight: 600,
            letterSpacing: "2px",
            textTransform: "uppercase",
          }}>
            Gasless settlement
          </span>
        </div>

        {/* Middle: headline with ONE yellow element — "zero gas" swipe */}
        <div style={{ display: "flex", flexDirection: "column", gap: 0 }}>
          <div style={{
            display: "flex",
            flexWrap: "wrap",
            alignItems: "baseline",
            fontSize: "62px",
            fontWeight: 800,
            letterSpacing: "-2.5px",
            lineHeight: 1.05,
            color: "#FFFFFF",
          }}>
            <span>Stablecoin payments with&nbsp;</span>
            <span
              style={{
                position: "relative",
                display: "flex",
                color: "#FFFFFF",
              }}
            >
              {/* Yellow swipe = SINGLE focal */}
              <span style={{
                position: "absolute",
                left: 0, right: 0,
                bottom: "0.05em",
                height: "0.17em",
                background: "#FFDA00",
                zIndex: 0,
                borderRadius: "2px",
              }} />
              <span style={{ position: "relative", zIndex: 1 }}>zero gas</span>
            </span>
            <span>.</span>
          </div>
        </div>

        {/* Bottom: chain icons + URL */}
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
          <div style={{ display: "flex", alignItems: "center", gap: "10px" }}>
            {["ETH", "BNB", "BASE", "ARB", "AVAX", "SCROLL", "+6"].map((ch) => (
              <div key={ch} style={{
                display: "flex",
                alignItems: "center",
                justifyContent: "center",
                width: "38px",
                height: "38px",
                borderRadius: "50%",
                background: "rgba(255,255,255,0.10)",
                border: "1px solid rgba(255,255,255,0.15)",
                fontSize: "10px",
                fontWeight: 700,
                color: "rgba(255,255,255,0.65)",
                letterSpacing: "-0.2px",
              }}>
                {ch}
              </div>
            ))}
          </div>
          <span style={{ color: "rgba(255,255,255,0.40)", fontSize: "18px", fontWeight: 500 }}>
            q402.quackai.ai
          </span>
        </div>
      </div>
    ),
    size,
  );
}
