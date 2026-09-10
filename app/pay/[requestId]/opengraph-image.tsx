import { ImageResponse } from "next/og";

export const runtime = "nodejs";
export const alt = "Q402 Payment Request";
export const size = { width: 1200, height: 630 };
export const contentType = "image/png";

export default async function Image({
  params,
}: {
  params: Promise<{ requestId: string }>;
}) {
  void params;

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

        {/* Top: Q402 brand + Payment request tag */}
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
            Payment request
          </span>
        </div>

        {/* Middle: amount with yellow swipe (SINGLE focal), recipient, chain */}
        <div style={{ display: "flex", flexDirection: "column", gap: "14px" }}>
          {/* Amount — yellow swipe = SINGLE yellow focal */}
          <div style={{ display: "flex", alignItems: "baseline", gap: "16px" }}>
            <span style={{ position: "relative", display: "flex", alignItems: "baseline" }}>
              <span style={{
                position: "absolute",
                left: 0, right: 0, bottom: "0.05em",
                height: "0.17em", background: "#FFDA00",
                zIndex: 0, borderRadius: "2px",
              }} />
              <span style={{
                position: "relative", zIndex: 1,
                fontSize: "96px", fontWeight: 800,
                letterSpacing: "-4px", color: "#FFFFFF", lineHeight: 1,
              }}>
                $49.00
              </span>
            </span>
            <span style={{ fontSize: "36px", fontWeight: 600, color: "rgba(255,255,255,0.55)", letterSpacing: "-1px" }}>
              USDC
            </span>
          </div>

          {/* Recipient + verified badge (white, NOT yellow) */}
          <div style={{ display: "flex", alignItems: "center", gap: "12px" }}>
            <span style={{ fontSize: "26px", fontWeight: 700, color: "rgba(255,255,255,0.85)" }}>
              Pay Northwind Studio
            </span>
            <div style={{
              display: "flex", alignItems: "center", gap: "5px",
              background: "rgba(255,255,255,0.12)",
              border: "1px solid rgba(255,255,255,0.20)",
              borderRadius: "999px",
              padding: "4px 12px",
              fontSize: "13px",
              fontWeight: 700,
              color: "rgba(255,255,255,0.85)",
            }}>
              <span>✓</span>
              <span>Verified</span>
            </div>
          </div>

          {/* Chain pill */}
          <div style={{
            display: "flex", alignItems: "center", gap: "8px",
            background: "rgba(255,255,255,0.08)",
            border: "1px solid rgba(255,255,255,0.14)",
            borderRadius: "999px",
            padding: "6px 14px",
            fontSize: "14px",
            fontWeight: 600,
            color: "rgba(255,255,255,0.70)",
          }}>
            Base
          </div>
        </div>

        {/* Bottom: assurance text + URL */}
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
          <span style={{ fontSize: "15px", color: "rgba(255,255,255,0.40)", letterSpacing: "-0.2px" }}>
            Non-custodial · settles directly to the recipient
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
