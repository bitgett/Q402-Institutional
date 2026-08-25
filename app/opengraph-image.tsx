import { ImageResponse } from "next/og";

// Node.js runtime — not latency-sensitive, OG image prerenders at build time.
export const runtime = "nodejs";
export const alt = "Q402 Agentic Wallet | Gasless payments for AI agents";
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
          padding: "78px 80px",
          background: "#0F1D35",
          position: "relative",
        }}
      >
        {/* Subtle yellow glow accent */}
        <div
          style={{
            position: "absolute",
            top: "-180px",
            right: "-140px",
            width: "620px",
            height: "620px",
            borderRadius: "50%",
            background: "radial-gradient(circle, rgba(255,218,0,0.12) 0%, transparent 70%)",
            display: "flex",
          }}
        />

        {/* Top-left: mark + Q402 + by Quack AI */}
        <div style={{ display: "flex", alignItems: "center", gap: "16px" }}>
          <div
            style={{
              display: "flex",
              width: "56px",
              height: "56px",
              borderRadius: "13px",
              background: "#FFFFFF",
              alignItems: "center",
              justifyContent: "center",
            }}
          >
            <span style={{ color: "#0F1D35", fontSize: "30px", fontWeight: 900 }}>Q</span>
          </div>
          <span style={{ color: "#FFFFFF", fontSize: "44px", fontWeight: 700, letterSpacing: "-1.5px" }}>Q402</span>
          <div style={{ display: "flex", width: "2px", height: "30px", borderRadius: "1px", background: "rgba(255,255,255,0.20)" }} />
          <span style={{ color: "rgba(255,255,255,0.52)", fontSize: "25px", fontWeight: 600 }}>by Quack AI</span>
        </div>

        {/* Bottom-left: yellow eyebrow + two-line headline */}
        <div style={{ display: "flex", flexDirection: "column" }}>
          <div style={{ display: "flex", alignItems: "center", gap: "14px", marginBottom: "22px" }}>
            <div style={{ display: "flex", width: "32px", height: "4px", borderRadius: "2px", background: "#FFDA00" }} />
            <span style={{ color: "#FFDA00", fontSize: "25px", fontWeight: 600, letterSpacing: "4px" }}>AGENTIC WALLET</span>
          </div>
          <div style={{ display: "flex", alignItems: "baseline", fontSize: "60px", fontWeight: 800, letterSpacing: "-2px", whiteSpace: "nowrap" }}>
            <span style={{ color: "#ffffff" }}>Gasless payments for</span>
            <span style={{ color: "#FFDA00", marginLeft: "17px" }}>AI agents</span>
          </div>
        </div>
      </div>
    ),
    { ...size },
  );
}
