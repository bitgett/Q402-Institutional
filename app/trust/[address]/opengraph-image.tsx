/**
 * Dynamic OG image for /trust/{address}
 *
 * AC-B4: og:image URL resolves to 200 + image/png; image contains the address identifier.
 * Generated per-address at request time (force-dynamic).
 */

import { ImageResponse } from "next/og";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { headers } from "next/headers";
import { isAddress } from "viem";
import { rateLimit } from "@/app/lib/ratelimit";

// Node.js runtime — same constraint as app/opengraph-image.tsx (edge bundle > 1 MB)
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const alt = "Q402 Agent Trust Report";
export const size = { width: 1200, height: 630 };
export const contentType = "image/png";

/** Fallback image returned for invalid addresses or rate-limited requests. */
function fallbackImage() {
  return new ImageResponse(
    (
      <div
        style={{
          width: "100%",
          height: "100%",
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          background: "#060c17",
        }}
      >
        <span style={{ color: "#F5C518", fontSize: "72px", fontWeight: 700 }}>Q402</span>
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

  // AC-B6: validate address before the expensive font load
  if (!isAddress(address)) return fallbackImage();

  // Per-IP rate limit — 10 renders/min — fail-open so a KV outage doesn't break OG crawlers
  const headersList = await headers();
  const ip =
    headersList.get("x-real-ip") ??
    headersList.get("x-forwarded-for")?.split(",")[0].trim() ??
    "unknown";
  const allowed = await rateLimit(ip, "trust-og", 10, 60, true);
  if (!allowed) return fallbackImage();

  const fontDir = join(process.cwd(), "app", "_fonts");
  const [extraBold, bold, semiBold] = await Promise.all([
    readFile(join(fontDir, "Poppins-ExtraBold.ttf")),
    readFile(join(fontDir, "Poppins-Bold.ttf")),
    readFile(join(fontDir, "Poppins-SemiBold.ttf")),
  ]);

  // Truncate address for display: show first 10 + ... + last 8 chars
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
          padding: "78px 80px",
          fontFamily: "Poppins",
          background: "linear-gradient(140deg, #16345c 0%, #0b1729 50%, #060c17 100%)",
          position: "relative",
        }}
      >
        {/* Gold glow — brand accent */}
        <div
          style={{
            position: "absolute",
            top: "-180px",
            right: "-140px",
            width: "620px",
            height: "620px",
            borderRadius: "50%",
            background: "radial-gradient(circle, rgba(247,202,22,0.18) 0%, transparent 70%)",
            display: "flex",
          }}
        />

        {/* Top: Q402 brand lockup */}
        <div style={{ display: "flex", alignItems: "center", gap: "16px" }}>
          <div
            style={{
              display: "flex",
              width: "56px",
              height: "56px",
              borderRadius: "13px",
              background: "#F5C518",
              alignItems: "center",
              justifyContent: "center",
              boxShadow: "0 0 24px rgba(245,197,24,0.45)",
            }}
          >
            <div
              style={{
                display: "flex",
                width: "24px",
                height: "24px",
                borderRadius: "5px",
                background: "rgba(7,16,31,0.9)",
              }}
            />
          </div>
          <span style={{ color: "#F5C518", fontSize: "44px", fontWeight: 700, letterSpacing: "-1.5px" }}>
            Q402
          </span>
          <div style={{ display: "flex", width: "2px", height: "30px", borderRadius: "1px", background: "rgba(255,255,255,0.20)" }} />
          <span style={{ color: "rgba(255,255,255,0.52)", fontSize: "25px", fontWeight: 600 }}>
            by Quack AI
          </span>
        </div>

        {/* Bottom: Trust Report label + address */}
        <div style={{ display: "flex", flexDirection: "column" }}>
          <div style={{ display: "flex", alignItems: "center", gap: "14px", marginBottom: "22px" }}>
            <div style={{ display: "flex", width: "32px", height: "4px", borderRadius: "2px", background: "#F5C518" }} />
            <span style={{ color: "#F5C518", fontSize: "25px", fontWeight: 600, letterSpacing: "4px" }}>
              AGENT TRUST REPORT
            </span>
          </div>
          {/* AC-B4: image contains the address identifier */}
          <span
            style={{
              color: "#ffffff",
              fontSize: "36px",
              fontWeight: 700,
              letterSpacing: "-0.5px",
              fontFamily: "monospace",
            }}
          >
            {shortAddr}
          </span>
          <span style={{ color: "rgba(255,255,255,0.45)", fontSize: "20px", fontWeight: 600, marginTop: "12px" }}>
            ERC-8004 identity · on-chain activity · risk signals
          </span>
        </div>
      </div>
    ),
    {
      ...size,
      fonts: [
        { name: "Poppins", data: extraBold, weight: 800, style: "normal" },
        { name: "Poppins", data: bold, weight: 700, style: "normal" },
        { name: "Poppins", data: semiBold, weight: 600, style: "normal" },
      ],
    },
  );
}
