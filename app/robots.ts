import type { MetadataRoute } from "next";

// Keep crawlers on the marketing + docs pages. Payment requests, trust
// reports and receipts are per-user, shareable-by-link pages (each also
// sets noindex), and the API / x402 / dashboard surfaces are not content.
export default function robots(): MetadataRoute.Robots {
  return {
    rules: {
      userAgent: "*",
      allow: "/",
      disallow: ["/pay/", "/trust/", "/receipt/", "/api/", "/x402/", "/dashboard"],
    },
  };
}
