import type { MetadataRoute } from "next";

// Payment requests, trust reports and receipts stay crawlable on purpose:
// each sets noindex, and Google has to fetch a page to see that tag and drop
// any copy it already indexed. The API / x402 / dashboard surfaces are not
// content, so crawlers skip them.
export default function robots(): MetadataRoute.Robots {
  return {
    rules: {
      userAgent: "*",
      allow: "/",
      disallow: ["/api/", "/x402/", "/dashboard"],
    },
  };
}
