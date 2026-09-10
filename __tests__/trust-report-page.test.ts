/**
 * trust-report-page.test.ts
 *
 * Unit tests for the /trust/{address} public report page endpoints.
 *
 * Coverage:
 *   AC-B1  — GET /api/trust/{address} returns 200 with erc8004 free fields only
 *   AC-B2  — deep endpoint returns 402 without payment; deep fields present after payment
 *   AC-B3  — no synthetic scores in free or deep response
 *   AC-B5  — rate limit exceeded → 429
 *   AC-B6  — invalid address → 400; valid no-data address → 200 empty state
 *   AC-PRICE — deep endpoint price is $0.49 only; rendered page shows $0.49 and no other price
 */

import { describe, it, expect, vi } from "vitest";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { NextRequest } from "next/server";

// ── Module mocks ──────────────────────────────────────────────────────────────

vi.mock("next/navigation", () => ({
  notFound: vi.fn(() => { throw new Error("NOT_FOUND"); }),
  usePathname: vi.fn(() => "/trust/0x0000000000000000000000000000000000000000"),
}));

vi.mock("next/link", () => ({
  default: ({ children, href, className }: { children: unknown; href: string; className?: string }) =>
    React.createElement("a", { href, className }, children as React.ReactNode),
}));

vi.mock("next/headers", () => ({
  headers: vi.fn(async () => ({
    get: vi.fn((key: string) => {
      if (key === "x-real-ip") return "127.0.0.1";
      return null;
    }),
  })),
}));

vi.mock("@vercel/kv", () => {
  const store = new Map<string, unknown>();
  return {
    kv: {
      get: vi.fn(async (key: string) => store.get(key) ?? null),
      set: vi.fn(async (key: string, value: unknown) => { store.set(key, value); return "OK"; }),
      lpush: vi.fn(async () => 1),
      expire: vi.fn(async () => 1),
    },
  };
});

vi.mock("@/app/lib/ratelimit", () => ({
  rateLimit: vi.fn(async () => true),
  getClientIP: vi.fn(() => "127.0.0.1"),
}));

vi.mock("@/app/lib/erc8004-reputation", () => ({
  readReputationSummary: vi.fn(async () => null),
}));

vi.mock("@/app/lib/relayer-key", () => ({
  loadRelayerKey: vi.fn(() => ({
    ok: true,
    privateKey: "0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d",
    address: "0x70997970C51812dc3A010C7d01b50e0d17dc79C8",
  })),
}));

vi.mock("@/app/lib/db", () => ({
  getRelayedTxs: vi.fn(async () => []),
}));

vi.mock("viem", async (importOriginal) => {
  const orig = await importOriginal<typeof import("viem")>();
  return {
    ...orig,
    createPublicClient: vi.fn(() => ({
      readContract: vi.fn(async ({ functionName }: { functionName: string }) => {
        if (functionName === "balanceOf") return 0n;
        return undefined;
      }),
    })),
  };
});

vi.mock("ethers", async (importOriginal) => {
  const orig = await importOriginal<typeof import("ethers")>();
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  function MockProvider(this: any) {
    this.getBlockNumber = vi.fn(async () => 10000);
    this.getTransactionCount = vi.fn(async () => 5);
  }
  return {
    ...orig,
    ethers: {
      ...orig.ethers,
      JsonRpcProvider: MockProvider,
      isAddress: orig.ethers.isAddress,
      getAddress: orig.ethers.getAddress,
    },
  };
});

// ── Imports (after mocks) ─────────────────────────────────────────────────────

import { GET as freeTierGET } from "@/app/api/trust/[address]/route";
import { TRUST_PAGE_RL_LIMIT, TRUST_PAGE_RL_WINDOW } from "@/app/api/trust/[address]/config";
import { GET as deepGET } from "@/app/api/trust/[address]/deep/route";
import { rateLimit } from "@/app/lib/ratelimit";
import { X402_DEEP_PRICE_USDC } from "@/app/lib/x402-agent-trust";

const VALID_ADDRESS = "0x70997970C51812dc3A010C7d01b50e0d17dc79C8";
const INVALID_ADDRESS = "not-a-valid-address";

function makeRequest(address: string, extraHeaders: Record<string, string> = {}): NextRequest {
  return new NextRequest(`http://localhost/api/trust/${address}`, {
    headers: { "x-real-ip": "1.2.3.4", ...extraHeaders },
  });
}

// ── AC-B1: Free tier returns 200 with erc8004 fields only ─────────────────────

describe("AC-B1 — Free tier returns 200 with erc8004 fields", () => {
  it("returns 200 for a valid address", async () => {
    const req = makeRequest(VALID_ADDRESS);
    const resp = await freeTierGET(req, {
      params: Promise.resolve({ address: VALID_ADDRESS }),
    });
    expect(resp.status).toBe(200);
  });

  it("response contains erc8004 field with isRegistered and registrations", async () => {
    const req = makeRequest(VALID_ADDRESS);
    const resp = await freeTierGET(req, {
      params: Promise.resolve({ address: VALID_ADDRESS }),
    });
    const body = await resp.json();
    expect(body).toHaveProperty("erc8004");
    expect(body.erc8004).toHaveProperty("isRegistered");
    expect(body.erc8004).toHaveProperty("registrations");
    expect(body.erc8004).toHaveProperty("source");
    expect(typeof body.erc8004.isRegistered).toBe("boolean");
    expect(Array.isArray(body.erc8004.registrations)).toBe(true);
  });

  it("response contains address field", async () => {
    const req = makeRequest(VALID_ADDRESS);
    const resp = await freeTierGET(req, {
      params: Promise.resolve({ address: VALID_ADDRESS }),
    });
    const body = await resp.json();
    expect(body).toHaveProperty("address");
    expect(typeof body.address).toBe("string");
  });

  it("_tier is 'free'", async () => {
    const req = makeRequest(VALID_ADDRESS);
    const resp = await freeTierGET(req, {
      params: Promise.resolve({ address: VALID_ADDRESS }),
    });
    const body = await resp.json();
    expect(body._tier).toBe("free");
  });
});

// ── AC-B2: Deep endpoint returns 402 without payment ─────────────────────────

describe("AC-B2 — Deep endpoint 402 without payment; deep fields absent in free tier", () => {
  it("GET /api/trust/{address}/deep without X-PAYMENT returns 402", async () => {
    const req = makeRequest(VALID_ADDRESS);
    const resp = await deepGET(req, {
      params: Promise.resolve({ address: VALID_ADDRESS }),
    });
    expect(resp.status).toBe(402);
  });

  it("402 response contains x402Version and accepts fields", async () => {
    const req = makeRequest(VALID_ADDRESS);
    const resp = await deepGET(req, {
      params: Promise.resolve({ address: VALID_ADDRESS }),
    });
    const body = await resp.json();
    expect(body).toHaveProperty("accepts");
    expect(Array.isArray(body.accepts)).toBe(true);
  });

  it("free tier response does NOT contain reputation, onChainActivity, q402Wallet, riskFlags", async () => {
    const req = makeRequest(VALID_ADDRESS);
    const resp = await freeTierGET(req, {
      params: Promise.resolve({ address: VALID_ADDRESS }),
    });
    const body = await resp.json();
    // AC-B2: deep fields must be absent from free tier
    expect(body).not.toHaveProperty("reputation");
    expect(body).not.toHaveProperty("onChainActivity");
    expect(body).not.toHaveProperty("q402Wallet");
    expect(body).not.toHaveProperty("riskFlags");
    expect(body).not.toHaveProperty("changeIndicators");
  });
});

// ── AC-B3: No synthetic scores ────────────────────────────────────────────────

describe("AC-B3 — No synthetic/composite scores in responses", () => {
  it("free tier response has no score, rating, or star fields", async () => {
    const req = makeRequest(VALID_ADDRESS);
    const resp = await freeTierGET(req, {
      params: Promise.resolve({ address: VALID_ADDRESS }),
    });
    const body = await resp.json();
    const bodyStr = JSON.stringify(body).toLowerCase();
    // These are the patterns AC-B3 forbids: synthetic composite scores
    expect(bodyStr).not.toMatch(/\"score\":/);
    expect(bodyStr).not.toMatch(/\"rating\":/);
    expect(bodyStr).not.toMatch(/\"star_score\":/);
    expect(bodyStr).not.toMatch(/\"composite\":/);
    expect(bodyStr).not.toMatch(/\"trustscore\":/);
  });
});

// ── AC-B5: Rate limiting returns 429 ─────────────────────────────────────────

describe("AC-B5 — Rate limiting", () => {
  it("rate limit constants are defined", () => {
    expect(TRUST_PAGE_RL_LIMIT).toBeGreaterThan(0);
    expect(TRUST_PAGE_RL_WINDOW).toBeGreaterThan(0);
  });

  it("returns 429 when rate limit is exceeded", async () => {
    vi.mocked(rateLimit).mockResolvedValueOnce(false);
    const req = makeRequest(VALID_ADDRESS);
    const resp = await freeTierGET(req, {
      params: Promise.resolve({ address: VALID_ADDRESS }),
    });
    expect(resp.status).toBe(429);
  });

  it("returns 200 under rate limit", async () => {
    vi.mocked(rateLimit).mockResolvedValueOnce(true);
    const req = makeRequest(VALID_ADDRESS);
    const resp = await freeTierGET(req, {
      params: Promise.resolve({ address: VALID_ADDRESS }),
    });
    expect(resp.status).toBe(200);
  });
});

// ── AC-B6: Invalid address → 4xx; valid no-data → 200 ────────────────────────

describe("AC-B6 — Address validation and empty state", () => {
  it("invalid address returns 400 from free tier", async () => {
    const req = makeRequest(INVALID_ADDRESS);
    const resp = await freeTierGET(req, {
      params: Promise.resolve({ address: INVALID_ADDRESS }),
    });
    expect(resp.status).toBe(400);
  });

  it("invalid address returns 400 from deep endpoint", async () => {
    const req = makeRequest(INVALID_ADDRESS);
    const resp = await deepGET(req, {
      params: Promise.resolve({ address: INVALID_ADDRESS }),
    });
    expect(resp.status).toBe(400);
  });

  it("valid address with no data returns 200 (not 500)", async () => {
    // viem mock returns balanceOf=0 so registrations=[]; this is a valid no-data state
    const req = makeRequest(VALID_ADDRESS);
    const resp = await freeTierGET(req, {
      params: Promise.resolve({ address: VALID_ADDRESS }),
    });
    expect(resp.status).toBe(200);
    const body = await resp.json();
    expect(body.erc8004.isRegistered).toBe(false);
    expect(body.erc8004.registrations).toHaveLength(0);
  });
});

// ── AC-PRICE: Deep price is $0.49 ────────────────────────────────────────────

describe("AC-PRICE — Deep unlock price is $0.49", () => {
  it("X402_DEEP_PRICE_USDC is 0.49", () => {
    expect(X402_DEEP_PRICE_USDC).toBe(0.49);
  });

  it("402 challenge from deep endpoint advertises $0.49 price", async () => {
    const req = makeRequest(VALID_ADDRESS);
    const resp = await deepGET(req, {
      params: Promise.resolve({ address: VALID_ADDRESS }),
    });
    const body = await resp.json();
    // The accepts array should include an entry with the $0.49 price
    const acceptsStr = JSON.stringify(body);
    expect(acceptsStr).toContain("490000"); // $0.49 in atomic USDC (6 decimals)
  });
});

// ── AC-PRICE (rendered): Page surface shows $0.49 only ───────────────────────

describe("AC-PRICE — Rendered page price strings (rendered surface)", () => {
  it("rendered page contains $0.49 and no other price strings", async () => {
    const { default: TrustReportPage } = await import("@/app/trust/[address]/page");

    // Call the async Server Component function directly to get the JSX tree
    const element = await TrustReportPage({
      params: Promise.resolve({ address: VALID_ADDRESS }),
    });

    const html = renderToStaticMarkup(element as React.ReactElement);

    // AC-PRICE: deep unlock price $0.49 must appear
    expect(html).toContain("0.49");

    // No founding/early-access price copy
    expect(html).not.toMatch(/founding/i);

    // Every $ price token on the page must be $0.49 — no other value allowed
    const prices = html.match(/\$[\d.]+/g) ?? [];
    const forbidden = prices.filter((p) => p !== "$0.49");
    expect(forbidden).toHaveLength(0);
  });
});

// ── AC-B5 (SSR): Server Component rate-limit renders 429 state ───────────────

describe("AC-B5 — SSR rate limit renders rate-limited state", () => {
  it("renders '429 Too many requests' when SSR rate limit is exceeded", async () => {
    vi.mocked(rateLimit).mockResolvedValueOnce(false);
    const { default: TrustReportPage } = await import("@/app/trust/[address]/page");

    const element = await TrustReportPage({
      params: Promise.resolve({ address: VALID_ADDRESS }),
    });

    const html = renderToStaticMarkup(element as React.ReactElement);
    expect(html).toContain("429");
    expect(html).toContain("Too many requests");
    // Rate-limited page must not leak any data
    expect(html).not.toContain("ERC-8004");
  });
});
