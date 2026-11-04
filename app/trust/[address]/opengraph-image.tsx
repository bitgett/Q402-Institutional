/**
 * Dynamic OG image for /trust/{address}
 *
 * AC-B4: og:image URL resolves to 200 + image/png; image contains the address identifier.
 * Generated per-address at request time (force-dynamic).
 * Direction-A style: navy bg, ledger-grid, ONE yellow element (horizontal bar accent).
 */

import { ImageResponse } from "next/og";
import { headers } from "next/headers";
import { isAddress } from "viem";
import { rateLimit } from "@/app/lib/ratelimit";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const alt = "Q402 Agent Trust Report";
export const size = { width: 1200, height: 630 };
export const contentType = "image/png";

/** Fallback image returned for invalid addresses or rate-limited requests. */
function fallbackImage() {
  return new ImageResponse(
    (
      <div style={{
        width: "100%", height: "100%",
        display: "flex", alignItems: "center", justifyContent: "center",
        background: "#0F1D35",
      }}>
        <span style={{ color: "#FFFFFF", fontSize: "72px", fontWeight: 700 }}>Q402</span>
      </div>
    ),
    { ...size },
  );
}

export default async function Image({
  params,
}: {
  params: { address: string };
}) {
  const { address } = params;

  // AC-B6: validate address before the rate limit check
  if (!isAddress(address)) return fallbackImage();

  // Per-IP rate limit — 10 renders/min — fail-open
  const headersList = await headers();
  const ip =
    headersList.get("x-real-ip") ??
    headersList.get("x-forwarded-for")?.split(",")[0].trim() ??
    "unknown";
  const allowed = await rateLimit(ip, "trust-og", 10, 60, true);
  if (!allowed) return fallbackImage();

  // Truncate address for display
  const shortAddr =
    address.length > 20
      ? `${address.slice(0, 10)}…${address.slice(-8)}`
      : address;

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

        {/* Top: Q402 brand + Trust Report tag */}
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
            Trust Report
          </span>
        </div>

        {/* Middle: ONE yellow element — horizontal bar accent + address + subtitle */}
        <div style={{ display: "flex", flexDirection: "column", gap: "18px" }}>
          {/* Yellow bar accent = SINGLE focal */}
          <div style={{
            width: "52px",
            height: "5px",
            borderRadius: "3px",
            background: "#FFDA00",
            display: "flex",
          }} />

          {/* AC-B4: image contains the address identifier */}
          <span style={{
            color: "#FFFFFF",
            fontSize: "38px",
            fontWeight: 700,
            letterSpacing: "-0.5px",
            fontFamily: "monospace",
          }}>
            {shortAddr}
          </span>

          <span style={{
            color: "rgba(255,255,255,0.45)",
            fontSize: "22px",
            fontWeight: 600,
          }}>
            ERC-8004 identity · on-chain activity · risk signals
          </span>
        </div>

        {/* Bottom: URL */}
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
          <span style={{ fontSize: "14px", color: "rgba(255,255,255,0.35)" }}>
            All data sourced from public blockchains — no synthetic scores
          </span>
          <span style={{ color: "rgba(255,255,255,0.40)", fontSize: "18px", fontWeight: 500 }}>
            q402.quackai.ai
          </span>
        </div>
      </div>
    ),
    size,
  );
}
