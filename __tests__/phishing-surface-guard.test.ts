/**
 * phishing-surface-guard.test.ts
 *
 * Source-grep guards for the pages Google Safe Browsing (or a scammer)
 * could read as phishing:
 *   - shareable pay / trust / receipt pages must not show a hardcoded
 *     payee name, a "Verified" mark, or invented trust stats
 *   - those pages must be noindex and stay crawlable (so Google sees the tag)
 *   - OG cards must print the real domain (q402.quackai.ai)
 *   - the ended event promo stays off and the wallet mock is not served
 */
import { describe, it, expect } from "vitest";
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import robots from "../app/robots";
import { EVENT_MODE } from "../app/lib/feature-flags";

const ROOT = resolve(__dirname, "..");
const read = (p: string) => readFileSync(resolve(ROOT, p), "utf8");

const SHAREABLE_SURFACES = [
  "app/pay/[requestId]/page.tsx",
  "app/pay/[requestId]/opengraph-image.tsx",
  "app/trust/[address]/page.tsx",
  "app/trust/[address]/opengraph-image.tsx",
  "app/receipt/[id]/page.tsx",
  "app/receipt/[id]/ReceiptCard.tsx",
  "app/receipt/[id]/opengraph-image.tsx",
];

const OG_IMAGES = [
  "app/opengraph-image.tsx",
  "app/pay/[requestId]/opengraph-image.tsx",
  "app/receipt/[id]/opengraph-image.tsx",
  "app/trust/[address]/opengraph-image.tsx",
];

describe("shareable pages carry no fake identity", () => {
  for (const p of SHAREABLE_SURFACES) {
    it(`${p} has no hardcoded payee or verified badge`, () => {
      const src = read(p);
      expect(src).not.toMatch(/Northwind/i);
      expect(src).not.toMatch(/Verified recipient|Good standing|First seen Mar/);
      expect(src).not.toMatch(/className="q-vbadge"/);
    });
  }

  it("pay page shows no invented trust stats", () => {
    const src = read("app/pay/[requestId]/page.tsx");
    expect(src).not.toContain("1,204");
    expect(src).not.toMatch(/How this stays safe/);
    expect(src).toContain("Unverified payee");
    expect(src).toMatch(/req\.sandbox/);
  });

  it("receipt metadata is sandbox-aware", () => {
    const src = read("app/receipt/[id]/page.tsx");
    expect(src).not.toContain("Verified Q402 settlement");
    expect(src).toContain("Simulated Q402 receipt, not a real payment");
  });
});

describe("noindex + robots", () => {
  it("pay, trust and receipt routes declare noindex", () => {
    expect(read("app/pay/[requestId]/layout.tsx")).toMatch(/robots:\s*\{\s*index:\s*false,\s*follow:\s*false/);
    expect(read("app/trust/[address]/page.tsx")).toMatch(/robots:\s*\{\s*index:\s*false,\s*follow:\s*false/);
    expect(read("app/receipt/[id]/page.tsx")).toMatch(/robots:\s*\{\s*index:\s*false,\s*follow:\s*false/);
  });

  it("robots.txt skips API surfaces but keeps noindex pages crawlable, no sitemap", () => {
    const r = robots();
    const rules = Array.isArray(r.rules) ? r.rules[0] : r.rules;
    expect(rules.allow).toBe("/");
    expect(rules.disallow).toEqual(expect.arrayContaining(["/api/", "/x402/", "/dashboard"]));
    // Blocking these would hide their noindex tag from Google
    for (const p of ["/pay/", "/trust/", "/receipt/"]) expect(rules.disallow).not.toContain(p);
    expect(r.sitemap).toBeUndefined();
  });
});

describe("domain + promo hygiene", () => {
  for (const p of OG_IMAGES) {
    it(`${p} prints q402.quackai.ai`, () => {
      const src = read(p);
      expect(src).not.toContain("quack.ai");
      expect(src).toContain("q402.quackai.ai");
    });
  }

  it("event promo is off and has no claim wording", () => {
    expect(EVENT_MODE).toBe(false);
    expect(read("app/event/page.tsx")).not.toMatch(/Claim Agent Wallet|claim your Agent Wallet/);
  });

  it("the standalone wallet mock is not served from public/", () => {
    expect(existsSync(resolve(ROOT, "public", "wallet-mock.html"))).toBe(false);
  });
});

describe("design-preview pages never echo URL text", () => {
  it("/payment shows fixed example values and no Verified mark", () => {
    const src = read("app/payment/page.tsx");
    for (const k of ["recipient", "addr", "amount", "chain", "txid", "receiptId"]) {
      expect(src).not.toContain(`params.get("${k}")`);
    }
    expect(src).not.toMatch(/>\s*Verified\s*</);
    expect(src).toContain("This is not a payment request");
  });

  it("/onboarding does not put URL params in the key box or error text", () => {
    const src = read("app/onboarding/page.tsx");
    expect(src).not.toContain(`params.get("sandboxKey")`);
    expect(src).not.toContain(`params.get("ref")`);
  });

  it("/payment and /onboarding are noindex", () => {
    for (const p of ["app/payment/layout.tsx", "app/onboarding/layout.tsx"]) {
      expect(read(p)).toMatch(/robots:\s*\{\s*index:\s*false/);
    }
  });

  it("every page sends a frame-ancestors 'none' CSP", () => {
    expect(read("next.config.mjs")).toMatch(/Content-Security-Policy[\s\S]*frame-ancestors 'none'/);
  });
});
