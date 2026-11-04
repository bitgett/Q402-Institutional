import { ImageResponse } from "next/og";
import { getPaymentRequest } from "@/app/lib/payment-request";

export const runtime = "nodejs";
export const alt = "Q402 Payment Request";
export const size = { width: 1200, height: 630 };
export const contentType = "image/png";

const CHAIN_LABELS: Record<string, string> = {
  bnb:       "BNB Chain",
  eth:       "Ethereum",
  avax:      "Avalanche",
  xlayer:    "X Layer",
  stable:    "Stable",
  mantle:    "Mantle",
  injective: "Injective",
  monad:     "Monad",
  scroll:    "Scroll",
  arbitrum:  "Arbitrum",
  base:      "Base",
  robinhood: "Robinhood Chain",
};

// The share card stays generic on purpose: it shows only what the request
// record itself says (amount, token, chain, sandbox flag). It never shows a
// payee name or a "verified" mark, because Q402 does not verify who created
// a payment request.
export default async function Image({
  params,
}: {
  params: Promise<{ requestId: string }>;
}) {
  const { requestId } = await params;

  let amount: string | null = null;
  let token: string | null = null;
  let chainLabel: string | null = null;
  let sandbox = false;
  try {
    const req = await getPaymentRequest(requestId);
    if (req) {
      amount = req.amount;
      token = req.token;
      chainLabel = CHAIN_LABELS[req.chain] ?? req.chain;
      sandbox = req.sandbox;
    }
  } catch {
    // KV unavailable: fall back to the generic card below.
  }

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

        {/* Middle: amount (if known), chain, sandbox label */}
        <div style={{ display: "flex", flexDirection: "column", gap: "14px" }}>
          {amount && token ? (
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
                  {amount}
                </span>
              </span>
              <span style={{ fontSize: "36px", fontWeight: 600, color: "rgba(255,255,255,0.55)", letterSpacing: "-1px" }}>
                {token}
              </span>
            </div>
          ) : (
            <span style={{ fontSize: "64px", fontWeight: 800, letterSpacing: "-2px", color: "#FFFFFF", lineHeight: 1 }}>
              Payment request
            </span>
          )}

          <div style={{ display: "flex", alignItems: "center", gap: "12px" }}>
            {chainLabel && (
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
                {chainLabel}
              </div>
            )}
            {sandbox && (
              <div style={{
                display: "flex", alignItems: "center",
                background: "rgba(255,170,0,0.16)",
                border: "1px solid rgba(255,170,0,0.45)",
                borderRadius: "999px",
                padding: "6px 14px",
                fontSize: "14px",
                fontWeight: 700,
                color: "#FFC24D",
              }}>
                Sandbox test request, not a real payment
              </div>
            )}
          </div>
        </div>

        {/* Bottom: assurance text + URL */}
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
          <span style={{ fontSize: "15px", color: "rgba(255,255,255,0.40)", letterSpacing: "-0.2px" }}>
            Payee identity is not verified by Q402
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
