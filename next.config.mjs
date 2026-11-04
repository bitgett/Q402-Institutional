import { fileURLToPath } from "node:url";
import { dirname } from "node:path";

const __dirname = dirname(fileURLToPath(import.meta.url));

/** @type {import('next').NextConfig} */
const nextConfig = {
  // Pin the file-tracing root to THIS project. Without this, Next walks up
  // looking for the nearest lockfile and sometimes lands on a stray
  // package-lock.json in the parent directory (e.g. C:\Users\user\), which
  // makes serverless deploy traces bundle unrelated files. Explicit > inferred.
  outputFileTracingRoot: __dirname,
  // Ship the OG card's Poppins TTFs with the route in case it is served
  // dynamically (the fs.readFile in opengraph-image.tsx files is not auto-traced).
  outputFileTracingIncludes: {
    "/opengraph-image": ["./app/_fonts/**"],
    "/trust/[address]/opengraph-image": ["./app/_fonts/**"],
  },
  // Clean URL for the standalone Vision page (static file in /public).
  async rewrites() {
    return [
      { source: "/vision", destination: "/vision.html" },
      // x402 resource under the brand domain. The 402 challenge, the X-PAYMENT
      // retry, and the X-PAYMENT-RESPONSE receipt are all served by the
      // visualization backend; this only fixes the public URL so it stays
      // stable if that backend ever moves. Indexers register a URL once.
      {
        source: "/x402/:path*",
        destination: "https://q402-viz-backend.onrender.com/x402/:path*",
      },
    ];
  },
  async headers() {
    return [
      {
        source: "/(.*)",
        headers: [
          { key: "X-Frame-Options", value: "DENY" },
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
          { key: "Strict-Transport-Security", value: "max-age=63072000; includeSubDomains" },
          { key: "X-DNS-Prefetch-Control", value: "on" },
          { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=()" },
          // Structural CSP only (no script/style allow-list, so nothing in the
          // app can break): no framing of our signing pages, no <base> hijack,
          // forms post only to us, no plugins.
          {
            key: "Content-Security-Policy",
            value: "frame-ancestors 'none'; base-uri 'self'; form-action 'self'; object-src 'none'",
          },
        ],
      },
      {
        // x402 clients read the settlement receipt out of a custom response
        // header. Without Access-Control-Expose-Headers a browser-side payer
        // gets 200 but cannot see X-PAYMENT-RESPONSE at all.
        source: "/x402/:path*",
        headers: [
          { key: "Access-Control-Allow-Origin", value: "*" },
          { key: "Access-Control-Allow-Methods", value: "GET, POST, OPTIONS" },
          { key: "Access-Control-Allow-Headers", value: "Content-Type, X-PAYMENT, PAYMENT-SIGNATURE" },
          { key: "Access-Control-Expose-Headers", value: "X-PAYMENT-RESPONSE, PAYMENT-RESPONSE" },
        ],
      },
      {
        source: "/api/relay/:path*",
        headers: [
          { key: "Access-Control-Allow-Origin", value: "*" },
          { key: "Access-Control-Allow-Methods", value: "GET, POST, OPTIONS" },
          { key: "Access-Control-Allow-Headers", value: "Content-Type, Authorization" },
        ],
      },
    ];
  },
};

export default nextConfig;
