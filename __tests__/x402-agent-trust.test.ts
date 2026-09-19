/**
 * x402-agent-trust.test.ts
 *
 * Unit tests for GET /api/x402/agent-trust/{address}.
 *
 * Coverage:
 *   AC-1  — 402 challenge shape (scheme, asset, network, payTo, price)
 *   AC-2  — settle failure never returns 200 or trust data
 *   AC-3  — 200 path includes receipt field
 *   AC-4  — every field has source; q402Wallet has no amounts or counterparties
 *   AC-5  — second request within 60 s served from KV cache (no extra RPC)
 *   AC-6  — rate-limit exceeded → 429
 *   AC-7  — kv.lpush called for stats on paid call
 */

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { NextRequest } from "next/server";

// ── Module mocks ──────────────────────────────────────────────────────────────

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

// Default: relayer returns failure (tests with invalid payloads never reach it anyway).
vi.mock("@/app/lib/relayer", () => ({
  settlePaymentEIP3009: vi.fn(async () => ({
    success: false,
    error: "relayer not configured in test (default mock)",
  })),
}));

// Avoid actual RPC calls: mock viem createPublicClient to return balanceOf=0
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

// Avoid actual Base RPC calls: mock ethers JsonRpcProvider as a proper constructor.
// Arrow functions cannot be used with `new`, so we use a regular function here.
vi.mock("ethers", async (importOriginal) => {
  const orig = await importOriginal<typeof import("ethers")>();
  function MockProvider() {
    return {
      getBlockNumber: vi.fn(async () => 10000),
      getTransactionCount: vi.fn(async () => 5),
    };
  }
  return {
    ...orig,
    ethers: {
      ...orig.ethers,
      isAddress: orig.ethers.isAddress,
      JsonRpcProvider: MockProvider,
    },
  };
});

// ── Imports ───────────────────────────────────────────────────────────────────

import {
  buildAgentTrustChallenge,
  hasX402Payment,
  settleViaFacilitator,
  translateToV2PaymentPayload,
  toCdpWirePayload,
  txCountBucket,
  settlementBucket,
  gatherTrustData,
  logPaidCall,
  logEscrowPrecheckCall,
  AGENT_TRUST_NETWORK,
  X402_CHALLENGE_NETWORK,
  X402_CHALLENGE_NETWORK_V2,
  USDC_BASE_ADDRESS,
  X402_PRICE_ATOMIC,
  X402_DEFAULT_PRICE_USDC,
  CACHE_TTL_SEC,
  CDP_FACILITATOR_VERIFY_URL,
  CDP_FACILITATOR_SETTLE_URL,
} from "@/app/lib/x402-agent-trust";
import * as x402Lib from "@/app/lib/x402-agent-trust";
import { GET } from "@/app/api/x402/agent-trust/[address]/route";
import { rateLimit } from "@/app/lib/ratelimit";
import { kv } from "@vercel/kv";
// ── Helpers ───────────────────────────────────────────────────────────────────

const TEST_ADDRESS = "0x70997970C51812dc3A010C7d01b50e0d17dc79C8";

function makeReq(address: string, extraHeaders: Record<string, string> = {}): NextRequest {
  return new NextRequest(`http://localhost/api/x402/agent-trust/${address}`, {
    headers: { "x-real-ip": "127.0.0.1", ...extraHeaders },
  });
}

function makeParams(address: string) {
  return { params: Promise.resolve({ address }) };
}

// ── AC-1: 402 challenge shape (v2) ────────────────────────────────────────────

describe("AC-1: 402 challenge shape (x402 v2)", () => {
  it("returns HTTP 402 for a valid address without payment header", async () => {
    const req = makeReq(TEST_ADDRESS);
    const res = await GET(req, makeParams(TEST_ADDRESS));
    expect(res.status).toBe(402);
  });

  it("challenge body has x402Version=1 (v1/slug), top-level resource object, and an accepts array", async () => {
    const req = makeReq(TEST_ADDRESS);
    const res = await GET(req, makeParams(TEST_ADDRESS));
    const body = await res.json();
    // body is v1/slug; PAYMENT-REQUIRED header carries the v2/CAIP-2 variant
    expect(body.x402Version).toBe(1);
    expect(typeof body.resource).toBe("object");
    expect(typeof body.resource.url).toBe("string");
    expect(typeof body.resource.mimeType).toBe("string");
    expect(Array.isArray(body.accepts)).toBe(true);
    expect(body.accepts.length).toBeGreaterThan(0);
  });

  // body is v1/slug; header is v2/CAIP-2 — see AC-4 dialect test below
  it("body accepts[] has exactly one entry with slug network 'base'", async () => {
    const req = makeReq(TEST_ADDRESS);
    const res = await GET(req, makeParams(TEST_ADDRESS));
    const { accepts } = await res.json();
    const networks = accepts.map((e: Record<string, unknown>) => e.network);
    expect(networks).toEqual(["base"]);
    expect(accepts.length).toBe(1);
  });

  it("each accepts[] entry carries mimeType, resource (string URL), description, amount, and maxAmountRequired (AC-A)", async () => {
    const req = makeReq(TEST_ADDRESS);
    const res = await GET(req, makeParams(TEST_ADDRESS));
    const { accepts } = await res.json();
    for (const entry of accepts as Record<string, unknown>[]) {
      expect(typeof entry.mimeType).toBe("string");
      expect((entry.mimeType as string).length).toBeGreaterThan(0);
      expect(typeof entry.resource).toBe("string");   // string URL in each entry
      expect((entry.resource as string).length).toBeGreaterThan(0);
      expect(typeof entry.description).toBe("string");
      expect((entry.description as string).length).toBeGreaterThan(0);
      expect(entry.amount).toBe(X402_PRICE_ATOMIC);
      expect(entry.maxAmountRequired).toBe(X402_PRICE_ATOMIC); // D1: both present
    }
  });

  it("accepts[0] carries correct scheme, network, asset, amount, and maxAmountRequired (D1)", async () => {
    const req = makeReq(TEST_ADDRESS);
    const res = await GET(req, makeParams(TEST_ADDRESS));
    const { accepts } = await res.json();
    const entry = accepts[0];
    expect(entry.scheme).toBe("exact");
    expect(entry.network).toBe(X402_CHALLENGE_NETWORK); // "base" slug, D1v2 single-emit
    expect(entry.asset).toBe(USDC_BASE_ADDRESS);        // 0x833...2913 — AC-9 row-2
    expect(entry.amount).toBe(X402_PRICE_ATOMIC);       // v2 amount field
    expect(entry.maxAmountRequired).toBe(X402_PRICE_ATOMIC); // D1: v1 compat field
    expect(entry.decimals).toBeUndefined();             // decimals not in v2 accepts
  });

  it("payTo is a string (value comes from X402_PAYTO_ADDRESS env)", async () => {
    const req = makeReq(TEST_ADDRESS);
    const res = await GET(req, makeParams(TEST_ADDRESS));
    const { accepts } = await res.json();
    expect(typeof accepts[0].payTo).toBe("string");
  });

  it("returns 402 for an invalid address (paywall answers before address validation per discovery probing contract)", async () => {
    // commit 084c9ea: discovery probes (e.g. x402scan) send the literal "{address}"
    // template — the route must answer 402 before validating the address so that
    // probing bots can discover payment requirements without a valid EVM address.
    const req = makeReq("not-an-address");
    const res = await GET(req, makeParams("not-an-address"));
    expect(res.status).toBe(402);
  });

  it("returns 400 for an invalid address when payment header is present", async () => {
    // Address validation runs after the paywall check (discovery probes must see 402).
    // A paid request with an invalid address is rejected 400 before any settlement attempt.
    const req = makeReq("not-an-address", { "x-payment": "dW5wYXJzZWFibGU=" });
    const res = await GET(req, makeParams("not-an-address"));
    expect(res.status).toBe(400);
  });

  it("buildAgentTrustChallenge returns a 402 NextResponse", () => {
    const req = makeReq(TEST_ADDRESS);
    const res = buildAgentTrustChallenge(TEST_ADDRESS, req);
    expect(res.status).toBe(402);
  });

  it("hasX402Payment returns false when no payment header", () => {
    expect(hasX402Payment(makeReq(TEST_ADDRESS))).toBe(false);
  });

  it("hasX402Payment returns true when x-payment header is set", () => {
    expect(hasX402Payment(makeReq(TEST_ADDRESS, { "x-payment": "payload" }))).toBe(true);
  });

  it("hasX402Payment returns true when payment-signature header is set", () => {
    expect(hasX402Payment(makeReq(TEST_ADDRESS, { "payment-signature": "payload" }))).toBe(true);
  });

  it("settle failure with payment header includes settleError in re-challenge body", async () => {
    const req = makeReq(TEST_ADDRESS, { "payment-signature": "bad-payload" });
    const res = await GET(req, makeParams(TEST_ADDRESS));
    expect(res.status).toBe(402);
    const body = await res.json();
    // CDP not configured → settleError should surface
    expect(typeof body.settleError).toBe("string");
    expect(body.settleError.length).toBeGreaterThan(0);
  });
});

// ── AC-4 dialect dispatch: body=v1/slug, header=v2/CAIP-2 ─────────────────────

describe("AC-4 dialect dispatch: body v1/slug, PAYMENT-REQUIRED header v2/CAIP-2", () => {
  it("body accepts[0].network is the slug 'base' and x402Version is 1", async () => {
    const req = makeReq(TEST_ADDRESS);
    const res = await GET(req, makeParams(TEST_ADDRESS));
    const body = await res.json();
    expect(body.x402Version).toBe(1);
    expect(body.accepts[0].network).toBe(X402_CHALLENGE_NETWORK);
  });

  it("PAYMENT-REQUIRED header decodes to x402Version=2 with CAIP-2 network", async () => {
    const req = makeReq(TEST_ADDRESS);
    const res = await GET(req, makeParams(TEST_ADDRESS));
    const headerB64 = res.headers.get("PAYMENT-REQUIRED");
    expect(headerB64).toBeTruthy();
    const headerChallenge = JSON.parse(Buffer.from(headerB64!, "base64").toString("utf-8"));
    expect(headerChallenge.x402Version).toBe(2);
    expect(headerChallenge.accepts[0].network).toBe(X402_CHALLENGE_NETWORK_V2);
  });

  it("body and header accepts[0] are deep-equal except for the network field", async () => {
    const req = makeReq(TEST_ADDRESS);
    const res = await GET(req, makeParams(TEST_ADDRESS));
    const body = await res.json();
    const headerB64 = res.headers.get("PAYMENT-REQUIRED");
    const headerChallenge = JSON.parse(Buffer.from(headerB64!, "base64").toString("utf-8"));

    const bodyEntry = { ...body.accepts[0] };
    const headerEntry = { ...headerChallenge.accepts[0] };

    // network is the only field that should differ
    expect(bodyEntry.network).toBe("base");
    expect(headerEntry.network).toBe("eip155:8453");

    // all other accepts[0] fields must be identical
    const { network: _bn, ...bodyRest } = bodyEntry;
    const { network: _hn, ...headerRest } = headerEntry;
    expect(bodyRest).toEqual(headerRest);
  });

  it("buildAgentTrustChallenge dialect: header network=eip155:8453, body network=base", () => {
    const req = makeReq(TEST_ADDRESS);
    const res = buildAgentTrustChallenge(TEST_ADDRESS, req);
    const headerB64 = res.headers.get("PAYMENT-REQUIRED");
    expect(headerB64).toBeTruthy();
    const headerChallenge = JSON.parse(Buffer.from(headerB64!, "base64").toString("utf-8"));
    expect(headerChallenge.accepts[0].network).toBe(X402_CHALLENGE_NETWORK_V2);
    expect(headerChallenge.x402Version).toBe(2);
  });
});

// ── AC-2: settle failure never returns 200 ────────────────────────────────────

describe("AC-2: settle failure → 402, no trust data in body", () => {
  it("settleViaFacilitator returns ok=false when CDP_API_KEY_ID/CDP_API_KEY_SECRET are unset", async () => {
    const req = makeReq(TEST_ADDRESS, { "x-payment": "base64payload" });
    const result = await settleViaFacilitator(req, TEST_ADDRESS);
    expect(result.ok).toBe(false);
  });

  it("GET with payment header but CDP not configured → 402, body has no erc8004/trust fields", async () => {
    const req = makeReq(TEST_ADDRESS, { "x-payment": "base64payload" });
    const res = await GET(req, makeParams(TEST_ADDRESS));
    expect(res.status).toBe(402);
    const body = await res.json();
    expect(body.erc8004).toBeUndefined();
    expect(body.onChainActivity).toBeUndefined();
    expect(body.receipt).toBeUndefined();
  });

  it("settleViaFacilitator returns 402 when payment header is missing", async () => {
    const req = makeReq(TEST_ADDRESS);
    const result = await settleViaFacilitator(req, TEST_ADDRESS);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.status).toBe(402);
  });
});

// ── AC-5 (facilitator): target URL + Authorization: Bearer <JWT> header ──────

describe("AC-5 (facilitator): correct URL and Bearer JWT auth header", () => {
  it("CDP_FACILITATOR_VERIFY_URL points to the CDP platform v2 verify endpoint", () => {
    expect(CDP_FACILITATOR_VERIFY_URL).toBe(
      "https://api.cdp.coinbase.com/platform/v2/x402/verify",
    );
  });

  it("CDP_FACILITATOR_SETTLE_URL points to the CDP platform v2 settle endpoint", () => {
    expect(CDP_FACILITATOR_SETTLE_URL).toBe(
      "https://api.cdp.coinbase.com/platform/v2/x402/settle",
    );
  });

  it("settleViaFacilitator sends v2 VerifyRequest with decoded paymentPayload to CDP endpoints", async () => {
    // CDP_API_KEY_ID/SECRET are module-level consts — reload the module with env set.
    vi.stubEnv("CDP_API_KEY_ID", "test-key-id-ac5");
    vi.stubEnv("CDP_API_KEY_SECRET", "test-secret-ac5");
    vi.stubEnv("X402_PAYTO_ADDRESS", "0xpayto_ac5");
    vi.resetModules();

    // Mock generateJwt so no real crypto is attempted.
    vi.doMock("@coinbase/cdp-sdk/auth", () => ({
      generateJwt: vi.fn(async () => "mocked.jwt.ac5"),
    }));

    const fetchSpy = vi.spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({ isValid: true, payer: "0xpayer", invalidReason: null }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        ),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({ success: true, txHash: "0xtx", payer: "0xpayer" }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        ),
      );

    // Encode a v2 paymentPayload as base64 JSON — this is what v2 clients send
    const v2Payload = {
      x402Version: 2,
      accepted: { scheme: "exact", network: "eip155:8453" },
      payload: { signature: "0xsig", authorization: {} },
    };
    const paymentHeaderValue = Buffer.from(JSON.stringify(v2Payload)).toString("base64");

    const { settleViaFacilitator: settle } = await import("@/app/lib/x402-agent-trust");
    const req = new NextRequest(
      `http://localhost/api/x402/agent-trust/${TEST_ADDRESS}`,
      { headers: { "payment-signature": paymentHeaderValue, "x-real-ip": "127.0.0.1" } },
    );

    await settle(req, TEST_ADDRESS);

    // ① facilitator called the correct endpoints
    const urls = fetchSpy.mock.calls.map(([url]) => url as string);
    expect(urls).toContain("https://api.cdp.coinbase.com/platform/v2/x402/verify");
    expect(urls).toContain("https://api.cdp.coinbase.com/platform/v2/x402/settle");

    // ② every facilitator fetch call carries Authorization: Bearer <token>
    for (const [, init] of fetchSpy.mock.calls) {
      const headers = (init as RequestInit).headers as Record<string, string>;
      expect(headers["Authorization"]).toMatch(/^Bearer \S+/);
    }

    // ③ v2 VerifyRequest body: x402Version=2, paymentPayload is decoded object (not base64 string)
    const verifyBody = JSON.parse((fetchSpy.mock.calls[0][1] as RequestInit).body as string);
    expect(verifyBody.x402Version).toBe(2);
    expect(typeof verifyBody.paymentPayload).toBe("object");
    expect(verifyBody.paymentPayload).not.toBeNull();
    // AC-C revised by live CDP 400: both amount and maxAmountRequired are sent
    // (CDP schema variants and payer clients disagree on the field name).
    expect(verifyBody.paymentRequirements?.maxAmountRequired).toBeDefined();
    expect(verifyBody.paymentRequirements?.amount).toBeDefined();

    fetchSpy.mockRestore();
    vi.unstubAllEnvs();
    vi.resetModules();
  });
});

// ── AC-3: 200 path includes receipt field ─────────────────────────────────────

describe("AC-3: 200 path includes receipt field", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(rateLimit).mockResolvedValue(true);
    vi.mocked(kv.get).mockResolvedValue(null);
    vi.mocked(kv.set).mockResolvedValue("OK" as unknown as void);
    vi.mocked(kv.lpush).mockResolvedValue(1);
    vi.mocked(kv.expire).mockResolvedValue(1);
  });

  it("GET with successful settlement returns HTTP 200", async () => {
    const spy = vi.spyOn(x402Lib, "settleViaFacilitator").mockResolvedValueOnce({
      ok: true,
      txHash: "0xdeadbeef",
      payer: "0xabcd1234",
    });
    const req = makeReq(TEST_ADDRESS, { "x-payment": "base64payload" });
    const res = await GET(req, makeParams(TEST_ADDRESS));
    expect(res.status).toBe(200);
    spy.mockRestore();
  });

  it("200 response body includes receipt field pointing to a verification record", async () => {
    const spy = vi.spyOn(x402Lib, "settleViaFacilitator").mockResolvedValueOnce({
      ok: true,
      txHash: "0xdeadbeef",
      payer: "0xabcd1234",
    });
    const req = makeReq(TEST_ADDRESS, { "x-payment": "base64payload" });
    const res = await GET(req, makeParams(TEST_ADDRESS));
    const body = await res.json();
    expect(body.receipt).toBeDefined();
    expect(typeof body.receipt).toBe("string");
    expect(body.receipt).toMatch(/^atx_/);
    spy.mockRestore();
  });
});

// ── AC-4: source fields; zero PII; bucket-only counts ────────────────────────

describe("AC-4: field sources + zero-PII", () => {
  it("gatherTrustData returns erc8004 with non-empty source", async () => {
    const data = await gatherTrustData(TEST_ADDRESS);
    expect(data.erc8004.source.length).toBeGreaterThan(0);
  });

  it("onChainActivity has non-empty source and txCountBucket is a string", async () => {
    const data = await gatherTrustData(TEST_ADDRESS);
    expect(data.onChainActivity.source.length).toBeGreaterThan(0);
    expect(typeof data.onChainActivity.txCountBucket).toBe("string");
  });

  it("q402Wallet (when present) has no raw amounts, no counterparty fields", async () => {
    const data = await gatherTrustData(TEST_ADDRESS);
    if (data.q402Wallet) {
      const w = data.q402Wallet as unknown as Record<string, unknown>;
      expect(w.amountUsdc).toBeUndefined();
      expect(w.recipient).toBeUndefined();
      expect(w.settlementCount).toBeUndefined();
      expect(typeof data.q402Wallet.settlementCountBucket).toBe("string");
      expect(data.q402Wallet.source.length).toBeGreaterThan(0);
    }
  });

  it("txCountBucket returns the correct range string for boundary values", () => {
    expect(txCountBucket(0)).toBe("0");
    expect(txCountBucket(1)).toBe("1-9");
    expect(txCountBucket(9)).toBe("1-9");
    expect(txCountBucket(10)).toBe("10-49");
    expect(txCountBucket(49)).toBe("10-49");
    expect(txCountBucket(50)).toBe("50-99");
    expect(txCountBucket(99)).toBe("50-99");
    expect(txCountBucket(100)).toBe("100-499");
    expect(txCountBucket(499)).toBe("100-499");
    expect(txCountBucket(500)).toBe("500-999");
    expect(txCountBucket(999)).toBe("500-999");
    expect(txCountBucket(1000)).toBe("1000+");
    expect(txCountBucket(1e6)).toBe("1000+");
  });

  it("settlementBucket returns the correct range string for boundary values", () => {
    expect(settlementBucket(0)).toBe("0");
    expect(settlementBucket(1)).toBe("1-4");
    expect(settlementBucket(4)).toBe("1-4");
    expect(settlementBucket(5)).toBe("5-9");
    expect(settlementBucket(9)).toBe("5-9");
    expect(settlementBucket(10)).toBe("10-49");
    expect(settlementBucket(49)).toBe("10-49");
    expect(settlementBucket(50)).toBe("50+");
    expect(settlementBucket(999)).toBe("50+");
  });
});

// ── AC-5: 60 s KV cache ───────────────────────────────────────────────────────

describe("AC-5: per-address 60 s KV cache", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    // restore default: rateLimit allows, kv.get returns null
    vi.mocked(rateLimit).mockResolvedValue(true);
    vi.mocked(kv.get).mockResolvedValue(null);
    vi.mocked(kv.set).mockResolvedValue("OK" as unknown as void);
    vi.mocked(kv.lpush).mockResolvedValue(1);
    vi.mocked(kv.expire).mockResolvedValue(1);
  });

  it("gatherTrustData calls kv.set with ex=60 on cache miss", async () => {
    vi.mocked(kv.get).mockResolvedValueOnce(null);
    await gatherTrustData(TEST_ADDRESS);
    expect(kv.set).toHaveBeenCalledWith(
      expect.stringContaining("x402:agent-trust:"),
      expect.anything(),
      { ex: CACHE_TTL_SEC },
    );
    expect(CACHE_TTL_SEC).toBe(60);
  });

  it("second call returns cached value without calling createPublicClient again", async () => {
    const cachedValue = {
      address: TEST_ADDRESS,
      erc8004: { isRegistered: false, registrations: [], source: "cached" },
      reputation: null,
      onChainActivity: {
        txCountBucket: "1-9",
        recentActivityDetected: false,
        recentActivityWindowBlocks: 900,
        source: "cached",
      },
      q402Wallet: null,
    };

    // First call: cache miss
    vi.mocked(kv.get).mockResolvedValueOnce(null);
    const { createPublicClient } = await import("viem");
    vi.mocked(createPublicClient).mockClear();

    await gatherTrustData(TEST_ADDRESS);
    const callsAfterFirst = vi.mocked(createPublicClient).mock.calls.length;

    // Second call: cache hit
    vi.mocked(kv.get).mockResolvedValueOnce(cachedValue);
    const result = await gatherTrustData(TEST_ADDRESS);

    expect(result).toEqual(cachedValue);
    // createPublicClient should NOT have been called on the cache-hit path
    expect(vi.mocked(createPublicClient).mock.calls.length).toBe(callsAfterFirst);
  });
});

// ── AC-6: rate limit → 429 ────────────────────────────────────────────────────

describe("AC-6: per-IP rate limit → 429", () => {
  afterEach(() => {
    vi.mocked(rateLimit).mockResolvedValue(true);
  });

  it("returns 429 when rate limit is exceeded", async () => {
    vi.mocked(rateLimit).mockResolvedValueOnce(false);
    const req = makeReq(TEST_ADDRESS);
    const res = await GET(req, makeParams(TEST_ADDRESS));
    expect(res.status).toBe(429);
  });

  it("rateLimit is invoked with the 'x402-agent-trust' endpoint label", async () => {
    const req = makeReq(TEST_ADDRESS);
    await GET(req, makeParams(TEST_ADDRESS));
    expect(rateLimit).toHaveBeenCalledWith(
      "127.0.0.1",
      "x402-agent-trust",
      expect.any(Number),
      expect.any(Number),
    );
  });
});

// ── AC-7: stats log on paid call ──────────────────────────────────────────────

describe("AC-7: structured stats log", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(kv.lpush).mockResolvedValue(1);
    vi.mocked(kv.expire).mockResolvedValue(1);
  });

  it("logPaidCall calls kv.lpush with correct key prefix and record shape", async () => {
    await logPaidCall("0xpayer", "0xtxhash");
    expect(kv.lpush).toHaveBeenCalledWith(
      expect.stringContaining("stats:x402:agent-trust:"),
      expect.objectContaining({
        endpoint: "/api/x402/agent-trust/{address}",
        payer: "0xpayer",
        network: AGENT_TRUST_NETWORK,
      }),
    );
  });

  it("logPaidCall calls kv.expire to set a long TTL", async () => {
    await logPaidCall("0xpayer", "0xtxhash");
    expect(kv.expire).toHaveBeenCalledWith(
      expect.stringContaining("stats:x402:agent-trust:"),
      expect.any(Number),
    );
  });
});

// ── AC-A1: basic check reprice to $0.02 ──────────────────────────────────────

describe("AC-A1: basic check reprice to $0.02", () => {
  it("X402_DEFAULT_PRICE_USDC is 0.02", () => {
    expect(X402_DEFAULT_PRICE_USDC).toBe(0.02);
  });
  it("X402_PRICE_ATOMIC is '20000'", () => {
    expect(X402_PRICE_ATOMIC).toBe("20000");
  });
});

// ── AC-E3: logEscrowPrecheckCall real KV payload ──────────────────────────────

describe("logEscrowPrecheckCall / KV payload (AC-E3)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(kv.lpush).mockResolvedValue(1);
    vi.mocked(kv.expire).mockResolvedValue(1);
  });

  it("writes to an isolated stats:x402:escrow-precheck: key (not stats:counter:*)", async () => {
    await logEscrowPrecheckCall("esc_001", "0xabc", false);
    const [key] = vi.mocked(kv.lpush).mock.calls[0];
    expect(key).toMatch(/^stats:x402:escrow-precheck:/);
    expect(key).not.toMatch(/stats:counter/);
  });

  it("payload has internalUse:true and no settleTxHash or amountUsdc field", async () => {
    await logEscrowPrecheckCall("esc_002", "0xABC", false);
    const [, payload] = vi.mocked(kv.lpush).mock.calls[0] as [string, Record<string, unknown>];
    expect(payload.internalUse).toBe(true);
    expect(payload.settleTxHash).toBeUndefined();
    expect(payload.amountUsdc).toBeUndefined();
  });

  it("payload includes escrowId and lowercased counterparty", async () => {
    await logEscrowPrecheckCall("esc_003", "0xABC123", false);
    const [, payload] = vi.mocked(kv.lpush).mock.calls[0] as [string, Record<string, unknown>];
    expect(payload.escrowId).toBe("esc_003");
    expect(payload.counterparty).toBe("0xabc123");
  });

  it("payload records isFreeBasic=true and degradationReason when provided", async () => {
    await logEscrowPrecheckCall("esc_004", "0xdef", true, "no_usdc_for_fee");
    const [, payload] = vi.mocked(kv.lpush).mock.calls[0] as [string, Record<string, unknown>];
    expect(payload.isFreeBasic).toBe(true);
    expect(payload.degradationReason).toBe("no_usdc_for_fee");
  });

  it("calls kv.expire to set a long TTL on the stats key", async () => {
    await logEscrowPrecheckCall("esc_005", "0xfed", false);
    expect(vi.mocked(kv.expire)).toHaveBeenCalledWith(
      expect.stringMatching(/^stats:x402:escrow-precheck:/),
      expect.any(Number),
    );
  });
});

// ── AC-D1: builderCode always present ─────────────────────────────────────────
// ── AC-D1: builderCode in challenge-level extensions (v2) ────────────────────

describe("AC-D1: builderCode in challenge extensions (v2)", () => {
  it("basic challenge includes builder-code in top-level extensions, not in accepts", async () => {
    const req = makeReq(TEST_ADDRESS);
    const res = await GET(req, makeParams(TEST_ADDRESS));
    const body = await res.json();
    // v2: builderCode is in extensions block at challenge level
    expect(body.extensions?.["builder-code"]?.code).toBe("bc_fu2v7kgf");
    // v2: builderCode is NOT inside accepts entries
    expect(body.accepts[0].builderCode).toBeUndefined();
    // AC-6: discoverable restored in accepts for CDP Bazaar indexing
    expect(body.accepts[0].discoverable).toBe(true);
  });
});

// ── AC-C2: monitor route bundle rejection ────────────────────────────────────

describe("AC-C2: bundle rejection on monitor route", () => {
  it("monitor route rejects ?addresses= param with 400", async () => {
    const req = new NextRequest(
      `http://localhost/api/x402/agent-trust/${TEST_ADDRESS}/monitor?addresses=0x1,0x2`,
      { headers: { "x-real-ip": "127.0.0.1" } },
    );
    const { GET: monitorGET } = await import("@/app/api/x402/agent-trust/[address]/monitor/route");
    const res = await monitorGET(req, makeParams(TEST_ADDRESS));
    expect(res.status).toBe(400);
  });
});

// ── AC-B4: changeIndicators ───────────────────────────────────────────────────

describe("AC-B4: changeIndicators", () => {
  it("first deep report check returns empty changeIndicators", async () => {
    vi.mocked(kv.get).mockResolvedValueOnce(null); // no snapshot
    const { computeChangeIndicators } = await import("@/app/lib/x402-agent-trust");
    const trust = await gatherTrustData(TEST_ADDRESS);
    const flags: import("@/app/lib/x402-agent-trust").RiskFlag[] = [];
    const indicators = await computeChangeIndicators(TEST_ADDRESS, trust, flags);
    expect(indicators.reputation_delta).toBeNull();
    expect(indicators.new_risk_flags).toEqual([]);
    expect(indicators.activity_delta_7d).toBeNull();
    expect(indicators.identity_events).toEqual([]);
  });

  it("second check with changed data populates changeIndicators", async () => {
    const { computeChangeIndicators } = await import("@/app/lib/x402-agent-trust");
    const prior: import("@/app/lib/x402-agent-trust").DeepReportSnapshot = {
      timestamp: new Date(Date.now() - 86400000).toISOString(),
      reputation_summary_value: "100",
      risk_flag_ids: [],
      tx_count_bucket: "1-9",
      is_registered: false,
    };
    // First kv.get is for the trust cache (return null = cache miss), second is for the snapshot
    vi.mocked(kv.get).mockResolvedValueOnce(null).mockResolvedValueOnce(prior);
    const trust = await gatherTrustData(TEST_ADDRESS);
    const flags: import("@/app/lib/x402-agent-trust").RiskFlag[] = [{
      flag: "no_8004_identity",
      severity: "low",
      evidence: "test",
    }];
    const indicators = await computeChangeIndicators(TEST_ADDRESS, trust, flags);
    expect(indicators.new_risk_flags).toContain("no_8004_identity");
  });
});

// ── Helper: a minimal valid x402 v2 payload with ERC-3009 authorization ───────

function makeValidX402Payload(opts: {
  payTo?: string;
  value?: string;
  scheme?: string;
  network?: string;
  shape?: "v1" | "v2";
} = {}): string {
  const {
    payTo = "0xpayto",
    value = "20000",
    scheme = "exact",
    network = "eip155:8453",
    shape = "v2",
  } = opts;
  const inner = {
    signature: "0xsig",
    authorization: {
      from: TEST_ADDRESS,
      to: payTo,
      value,
      validAfter: "0",
      validBefore: "9999999999",
      nonce: "0x1234567890abcdef1234567890abcdef1234567890abcdef1234567890abcdef",
    },
  };
  // v2 (@x402/core PaymentPayload): scheme/network under `accepted`.
  // v1 legacy (X-PAYMENT): scheme/network at the top level, no `accepted`.
  const payload =
    shape === "v1"
      ? { x402Version: 1, scheme, network, payload: inner }
      : { x402Version: 2, accepted: { scheme, network }, payload: inner };
  return Buffer.from(JSON.stringify(payload)).toString("base64");
}

// ── AC-2 (SCA-520): resource URL injected into paymentPayload for CDP ─────────

describe("AC-2 (SCA-520): paymentPayload.resource present in CDP settle body", () => {
  it("CDP verify request body contains paymentPayload.resource with the full route URL", async () => {
    vi.stubEnv("CDP_API_KEY_ID", "test-key-ac2");
    vi.stubEnv("CDP_API_KEY_SECRET", "test-secret-ac2");
    vi.stubEnv("X402_PAYTO_ADDRESS", "0xpayto_ac2");
    vi.resetModules();

    vi.doMock("@coinbase/cdp-sdk/auth", () => ({
      generateJwt: vi.fn(async () => "mocked.jwt.ac2"),
    }));
    vi.doMock("@/app/lib/relayer", () => ({
      settlePaymentEIP3009: vi.fn(async () => ({ success: false, error: "mock" })),
    }));

    const fetchSpy = vi.spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ isValid: true, payer: "0xpayer", invalidReason: null }), {
          status: 200, headers: { "Content-Type": "application/json" },
        }),
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ success: true, txHash: "0xtxac2", payer: "0xpayer" }), {
          status: 200, headers: { "Content-Type": "application/json" },
        }),
      );

    const { settleViaFacilitator: settle } = await import("@/app/lib/x402-agent-trust");
    const req = new NextRequest(
      `http://localhost/api/x402/agent-trust/${TEST_ADDRESS}`,
      { headers: { "payment-signature": makeValidX402Payload(), "x-real-ip": "127.0.0.1" } },
    );

    await settle(req, TEST_ADDRESS);

    const verifyBody = JSON.parse((fetchSpy.mock.calls[0][1] as RequestInit).body as string);
    // paymentRequirements.resource is the string URL for CDP matching
    expect(typeof verifyBody.paymentRequirements.resource).toBe("string");
    expect(verifyBody.paymentRequirements.resource).toContain("/api/x402/agent-trust/");
    // SCA-776: v2 wire — paymentPayload.resource is the top-level resource object
    const payloadResource = verifyBody.paymentPayload.resource as Record<string, unknown>;
    expect(typeof payloadResource).toBe("object");
    expect((payloadResource.url as string)).toContain("/api/x402/agent-trust/");

    fetchSpy.mockRestore();
    vi.unstubAllEnvs();
    vi.resetModules();
  });
});

// ── AC-3 (SCA-520): fallback to self-built relayer on CDP failure ─────────────

describe("AC-3 (SCA-520): fallback to self-built relayer when CDP is unavailable", () => {
  it("CDP returns 5xx → self-built relayer completes settlement successfully", async () => {
    vi.stubEnv("CDP_API_KEY_ID", "test-key-ac3a");
    vi.stubEnv("CDP_API_KEY_SECRET", "test-secret-ac3a");
    vi.stubEnv("X402_PAYTO_ADDRESS", "0xpayto_ac3a");
    vi.resetModules();

    vi.doMock("@coinbase/cdp-sdk/auth", () => ({
      generateJwt: vi.fn(async () => "mocked.jwt.ac3a"),
    }));
    vi.doMock("@/app/lib/relayer", () => ({
      settlePaymentEIP3009: vi.fn(async () => ({
        success: true,
        txHash: "0xfallback5xx",
      })),
    }));

    // CDP returns 5xx server error on verify (before settle is reached)
    const fetchSpy = vi.spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(
        new Response("internal server error", { status: 500 }),
      );

    const { settleViaFacilitator: settle } = await import("@/app/lib/x402-agent-trust");
    const req = new NextRequest(
      `http://localhost/api/x402/agent-trust/${TEST_ADDRESS}`,
      // payTo must match X402_PAYTO_ADDRESS so fallback relayer validation passes
      { headers: { "payment-signature": makeValidX402Payload({ payTo: "0xpayto_ac3a" }), "x-real-ip": "127.0.0.1" } },
    );

    const result = await settle(req, TEST_ADDRESS);

    // AC-3: fallback relayer must complete settlement — result is ok
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.txHash).toBe("0xfallback5xx");

    fetchSpy.mockRestore();
    vi.unstubAllEnvs();
    vi.resetModules();
  });

  it("CDP credentials not configured → self-built relayer completes settlement successfully", async () => {
    // No CDP_API_KEY_ID / CDP_API_KEY_SECRET set
    vi.stubEnv("X402_PAYTO_ADDRESS", "0xpayto_ac3b");
    vi.resetModules();

    vi.doMock("@/app/lib/relayer", () => ({
      settlePaymentEIP3009: vi.fn(async () => ({
        success: true,
        txHash: "0xfallbacknocreds",
      })),
    }));

    const fetchSpy = vi.spyOn(globalThis, "fetch");

    const { settleViaFacilitator: settle } = await import("@/app/lib/x402-agent-trust");
    const req = new NextRequest(
      `http://localhost/api/x402/agent-trust/${TEST_ADDRESS}`,
      // payTo must match X402_PAYTO_ADDRESS so fallback relayer validation passes
      { headers: { "payment-signature": makeValidX402Payload({ payTo: "0xpayto_ac3b" }), "x-real-ip": "127.0.0.1" } },
    );

    const result = await settle(req, TEST_ADDRESS);

    // AC-3: self-built relayer must handle settlement when CDP is unconfigured
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.txHash).toBe("0xfallbacknocreds");

    // CDP endpoints must NOT be called when credentials are absent
    const cdpCalls = fetchSpy.mock.calls.filter(
      ([url]) => (url as string).includes("api.cdp.coinbase.com"),
    );
    expect(cdpCalls).toHaveLength(0);

    fetchSpy.mockRestore();
    vi.unstubAllEnvs();
    vi.resetModules();
  });

  it("CDP returns 402 (invalid payment) → does NOT fallback to self-built relayer", async () => {
    vi.stubEnv("CDP_API_KEY_ID", "test-key-ac3c");
    vi.stubEnv("CDP_API_KEY_SECRET", "test-secret-ac3c");
    vi.stubEnv("X402_PAYTO_ADDRESS", "0xpayto_ac3c");
    vi.resetModules();

    vi.doMock("@coinbase/cdp-sdk/auth", () => ({
      generateJwt: vi.fn(async () => "mocked.jwt.ac3c"),
    }));
    let relayerCalled = false;
    vi.doMock("@/app/lib/relayer", () => ({
      settlePaymentEIP3009: vi.fn(async () => {
        relayerCalled = true;
        return { success: true, txHash: "0xshouldnotreach" };
      }),
    }));

    // CDP returns a payment-validation failure (402 = invalid payment)
    const fetchSpy = vi.spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ isValid: false, invalidReason: "expired payment" }), {
          status: 200, headers: { "Content-Type": "application/json" },
        }),
      );

    const { settleViaFacilitator: settle } = await import("@/app/lib/x402-agent-trust");
    const req = new NextRequest(
      `http://localhost/api/x402/agent-trust/${TEST_ADDRESS}`,
      { headers: { "payment-signature": makeValidX402Payload(), "x-real-ip": "127.0.0.1" } },
    );

    const result = await settle(req, TEST_ADDRESS);

    // Payment is genuinely invalid — must propagate error, not fallback
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toContain("expired payment");
    expect(relayerCalled).toBe(false);

    fetchSpy.mockRestore();
    vi.unstubAllEnvs();
    vi.resetModules();
  });
});

// ── AC-1 (SCA-520): CDP only used on agent-trust route, not on BNB/others ─────

describe("AC-1 (SCA-520): CDP settlement is exclusive to agent-trust routes", () => {
  it("when CDP succeeds, self-built relayer is NOT called (no cross-contamination)", async () => {
    vi.stubEnv("CDP_API_KEY_ID", "test-key-ac1");
    vi.stubEnv("CDP_API_KEY_SECRET", "test-secret-ac1");
    vi.stubEnv("X402_PAYTO_ADDRESS", "0xpayto_ac1");
    vi.resetModules();

    vi.doMock("@coinbase/cdp-sdk/auth", () => ({
      generateJwt: vi.fn(async () => "mocked.jwt.ac1"),
    }));
    let relayerCallCount = 0;
    vi.doMock("@/app/lib/relayer", () => ({
      settlePaymentEIP3009: vi.fn(async () => {
        relayerCallCount++;
        return { success: true, txHash: "0xrelayershouldbeskipped" };
      }),
    }));

    const fetchSpy = vi.spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ isValid: true, payer: "0xpayer", invalidReason: null }), {
          status: 200, headers: { "Content-Type": "application/json" },
        }),
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ success: true, txHash: "0xcdptxac1", payer: "0xpayer" }), {
          status: 200, headers: { "Content-Type": "application/json" },
        }),
      );

    const { settleViaFacilitator: settle } = await import("@/app/lib/x402-agent-trust");
    const req = new NextRequest(
      `http://localhost/api/x402/agent-trust/${TEST_ADDRESS}`,
      { headers: { "payment-signature": makeValidX402Payload(), "x-real-ip": "127.0.0.1" } },
    );

    const result = await settle(req, TEST_ADDRESS);
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.txHash).toBe("0xcdptxac1");

    // AC-1: when CDP handles the settlement, self-built BNB/Base relayer is not invoked
    expect(relayerCallCount).toBe(0);

    fetchSpy.mockRestore();
    vi.unstubAllEnvs();
    vi.resetModules();
  });

  it("Q402_CDP_FACILITATOR_ROUTES=disabled forces self-built relayer (circuit-breaker)", async () => {
    vi.stubEnv("CDP_API_KEY_ID", "test-key-ac1b");
    vi.stubEnv("CDP_API_KEY_SECRET", "test-secret-ac1b");
    vi.stubEnv("X402_PAYTO_ADDRESS", "0xpayto_ac1b");
    vi.stubEnv("Q402_CDP_FACILITATOR_ROUTES", "disabled");
    vi.resetModules();

    vi.doMock("@/app/lib/relayer", () => ({
      settlePaymentEIP3009: vi.fn(async () => ({
        success: true,
        txHash: "0xforcedrelayer",
      })),
    }));

    const fetchSpy = vi.spyOn(globalThis, "fetch");

    const { settleViaFacilitator: settle } = await import("@/app/lib/x402-agent-trust");
    const req = new NextRequest(
      `http://localhost/api/x402/agent-trust/${TEST_ADDRESS}`,
      // payTo must match X402_PAYTO_ADDRESS so fallback relayer validation passes
      { headers: { "payment-signature": makeValidX402Payload({ payTo: "0xpayto_ac1b" }), "x-real-ip": "127.0.0.1" } },
    );

    const result = await settle(req, TEST_ADDRESS);
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.txHash).toBe("0xforcedrelayer");

    // With CDP disabled via env, no CDP calls should have been made
    const cdpCalls = fetchSpy.mock.calls.filter(
      ([url]) => (url as string).includes("api.cdp.coinbase.com"),
    );
    expect(cdpCalls).toHaveLength(0);

    fetchSpy.mockRestore();
    vi.unstubAllEnvs();
    vi.resetModules();
  });
});

// ── AC-7 (SCA-520): v1 (X-PAYMENT) and v2 (PAYMENT-SIGNATURE) both accepted ──

describe("AC-7 (SCA-520): v1 (X-PAYMENT) and v2 (PAYMENT-SIGNATURE) headers both work with CDP", () => {
  async function runWithHeader(headerName: "x-payment" | "payment-signature"): Promise<{ ok: boolean; cdpCalled: boolean }> {
    vi.stubEnv("CDP_API_KEY_ID", "test-key-ac7");
    vi.stubEnv("CDP_API_KEY_SECRET", "test-secret-ac7");
    vi.stubEnv("X402_PAYTO_ADDRESS", "0xpayto_ac7");
    vi.resetModules();

    vi.doMock("@coinbase/cdp-sdk/auth", () => ({
      generateJwt: vi.fn(async () => "mocked.jwt.ac7"),
    }));
    vi.doMock("@/app/lib/relayer", () => ({
      settlePaymentEIP3009: vi.fn(async () => ({ success: false, error: "should not be called" })),
    }));

    const fetchSpy = vi.spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ isValid: true, payer: "0xpayer", invalidReason: null }), {
          status: 200, headers: { "Content-Type": "application/json" },
        }),
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ success: true, txHash: "0xtxac7", payer: "0xpayer" }), {
          status: 200, headers: { "Content-Type": "application/json" },
        }),
      );

    const { settleViaFacilitator: settle } = await import("@/app/lib/x402-agent-trust");
    const req = new NextRequest(
      `http://localhost/api/x402/agent-trust/${TEST_ADDRESS}`,
      { headers: { [headerName]: makeValidX402Payload(), "x-real-ip": "127.0.0.1" } },
    );

    const result = await settle(req, TEST_ADDRESS);
    const cdpCalled = fetchSpy.mock.calls.some(
      ([url]) => (url as string).includes("api.cdp.coinbase.com"),
    );

    fetchSpy.mockRestore();
    vi.unstubAllEnvs();
    vi.resetModules();

    return { ok: result.ok, cdpCalled };
  }

  it("v2 PAYMENT-SIGNATURE header reaches CDP settlement and succeeds", async () => {
    const { ok, cdpCalled } = await runWithHeader("payment-signature");
    expect(ok).toBe(true);
    expect(cdpCalled).toBe(true);
  });

  it("v1 X-PAYMENT header reaches CDP settlement and succeeds", async () => {
    const { ok, cdpCalled } = await runWithHeader("x-payment");
    expect(ok).toBe(true);
    expect(cdpCalled).toBe(true);
  });
});

// ── SCA-593 Bug-1: fallback relayer validates recipient, amount, scheme, network ─

describe("SCA-593 Bug-1: fallback relayer rejects tampered payment fields (relayer call count = 0)", () => {
  async function runFallbackValidation(payloadOpts: Parameters<typeof makeValidX402Payload>[0]): Promise<{ result: Awaited<ReturnType<typeof import("@/app/lib/x402-agent-trust").settleViaFacilitator>>; relayerCallCount: number }> {
    vi.stubEnv("X402_PAYTO_ADDRESS", "0xcorrect_payto");
    vi.stubEnv("Q402_CDP_FACILITATOR_ROUTES", "disabled");
    vi.resetModules();

    let relayerCallCount = 0;
    vi.doMock("@/app/lib/relayer", () => ({
      settlePaymentEIP3009: vi.fn(async () => {
        relayerCallCount++;
        return { success: true, txHash: "0xshouldnotreach" };
      }),
    }));

    const { settleViaFacilitator: settle } = await import("@/app/lib/x402-agent-trust");
    const req = new NextRequest(
      `http://localhost/api/x402/agent-trust/${TEST_ADDRESS}`,
      { headers: { "payment-signature": makeValidX402Payload(payloadOpts), "x-real-ip": "127.0.0.1" } },
    );

    const result = await settle(req, TEST_ADDRESS);

    vi.unstubAllEnvs();
    vi.resetModules();

    return { result, relayerCallCount };
  }

  it("recipient mismatch → returns 402 and relayer is NOT called", async () => {
    const { result, relayerCallCount } = await runFallbackValidation({
      payTo: "0xattacker_address",  // does not match X402_PAYTO_ADDRESS
      value: "20000",
    });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.status).toBe(402);
    expect(relayerCallCount).toBe(0);
  });

  it("amount less than required price → returns 402 and relayer is NOT called", async () => {
    const { result, relayerCallCount } = await runFallbackValidation({
      payTo: "0xcorrect_payto",
      value: "1",  // 1 atomic unit instead of required 20000
    });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.status).toBe(402);
    expect(relayerCallCount).toBe(0);
  });

  it("network mismatch → returns 402 and relayer is NOT called", async () => {
    const { result, relayerCallCount } = await runFallbackValidation({
      payTo: "0xcorrect_payto",
      value: "20000",
      network: "eip155:1",  // Ethereum mainnet instead of Base
    });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.status).toBe(402);
    expect(relayerCallCount).toBe(0);
  });

  it("scheme not 'exact' → returns 402 and relayer is NOT called", async () => {
    const { result, relayerCallCount } = await runFallbackValidation({
      payTo: "0xcorrect_payto",
      value: "20000",
      scheme: "stream",  // not 'exact'
    });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.status).toBe(402);
    expect(relayerCallCount).toBe(0);
  });

  it("valid payload with correct fields → relayer IS called", async () => {
    const { result, relayerCallCount } = await runFallbackValidation({
      payTo: "0xcorrect_payto",
      value: "20000",
      scheme: "exact",
      network: "eip155:8453",
    });
    expect(result.ok).toBe(true);
    expect(relayerCallCount).toBe(1);
  });

  // AC-7 regression guard: v1 legacy (X-PAYMENT) payloads carry scheme/network at the
  // top level, not under `accepted`. Validation must accept that shape too — reading
  // `accepted` only would 402 every v1 payment on the fallback path.
  it("valid v1-shaped payload (top-level scheme/network) → relayer IS called", async () => {
    const { result, relayerCallCount } = await runFallbackValidation({
      payTo: "0xcorrect_payto",
      value: "20000",
      scheme: "exact",
      network: "eip155:8453",
      shape: "v1",
    });
    expect(result.ok).toBe(true);
    expect(relayerCallCount).toBe(1);
  });

  it("v1-shaped payload with network mismatch → returns 402 and relayer is NOT called", async () => {
    const { result, relayerCallCount } = await runFallbackValidation({
      payTo: "0xcorrect_payto",
      value: "20000",
      network: "eip155:1",
      shape: "v1",
    });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.status).toBe(402);
    expect(relayerCallCount).toBe(0);
  });
});

// ── SCA-593 Bug-2: CDP settle-phase errors do NOT fallback to built-in relayer ─

describe("SCA-593 Bug-2: CDP settle-phase errors do not trigger self-built relayer fallback", () => {
  async function runSettlePhaseError(mockSettleResponse: () => Promise<Response> | never): Promise<{ result: Awaited<ReturnType<typeof import("@/app/lib/x402-agent-trust").settleViaFacilitator>>; relayerCallCount: number }> {
    vi.stubEnv("CDP_API_KEY_ID", "test-key-sca593");
    vi.stubEnv("CDP_API_KEY_SECRET", "test-secret-sca593");
    vi.stubEnv("X402_PAYTO_ADDRESS", "0xpayto_sca593");
    vi.resetModules();

    vi.doMock("@coinbase/cdp-sdk/auth", () => ({
      generateJwt: vi.fn(async () => "mocked.jwt.sca593"),
    }));
    let relayerCallCount = 0;
    vi.doMock("@/app/lib/relayer", () => ({
      settlePaymentEIP3009: vi.fn(async () => {
        relayerCallCount++;
        return { success: true, txHash: "0xshouldnotreach" };
      }),
    }));

    const fetchSpy = vi.spyOn(globalThis, "fetch")
      // CDP verify succeeds
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ isValid: true, payer: "0xpayer", invalidReason: null }), {
          status: 200, headers: { "Content-Type": "application/json" },
        }),
      )
      // CDP settle: controlled by test
      .mockImplementationOnce(mockSettleResponse);

    const { settleViaFacilitator: settle } = await import("@/app/lib/x402-agent-trust");
    const req = new NextRequest(
      `http://localhost/api/x402/agent-trust/${TEST_ADDRESS}`,
      { headers: { "payment-signature": makeValidX402Payload({ payTo: "0xpayto_sca593" }), "x-real-ip": "127.0.0.1" } },
    );

    const result = await settle(req, TEST_ADDRESS);

    fetchSpy.mockRestore();
    vi.unstubAllEnvs();
    vi.resetModules();

    return { result, relayerCallCount };
  }

  it("CDP settle returns 503 → self-built relayer is NOT called, error returned", async () => {
    const { result, relayerCallCount } = await runSettlePhaseError(async () =>
      new Response("service unavailable", { status: 503 }),
    );
    expect(result.ok).toBe(false);
    // Must not have fallen back to relayer — on-chain state unknown, double-spend risk
    expect(relayerCallCount).toBe(0);
    // Error message must signal fundsMoved:unknown so the caller knows not to retry
    if (!result.ok) expect(result.error).toContain("fundsMoved: unknown");
  });

  it("CDP settle throws network error → self-built relayer is NOT called, error returned", async () => {
    const { result, relayerCallCount } = await runSettlePhaseError(() => {
      throw new Error("ECONNRESET");
    });
    expect(result.ok).toBe(false);
    expect(relayerCallCount).toBe(0);
    if (!result.ok) expect(result.error).toContain("fundsMoved: unknown");
  });
});

// ── AC-B (SCA-739): v1→v2 payload translation + malformed rejection ───────────

describe("AC-B (SCA-739): translateToV2PaymentPayload — v1/v2/malformed shapes", () => {
  it("v2 payload (has accepted.scheme + accepted.network) is returned unchanged", () => {
    const v2 = { x402Version: 2, accepted: { scheme: "exact", network: "eip155:8453" }, payload: {} };
    const result = translateToV2PaymentPayload(v2);
    expect(result).not.toBeNull();
    expect(result?.accepted).toEqual({ scheme: "exact", network: "eip155:8453" });
    expect((result?.accepted as Record<string, unknown>).scheme).toBe("exact");
  });

  it("v1 payload (top-level scheme/network) is translated: network ends up under accepted.network", () => {
    const v1 = { x402Version: 1, scheme: "exact", network: "eip155:8453", payload: { signature: "0xsig" } };
    const result = translateToV2PaymentPayload(v1);
    expect(result).not.toBeNull();
    const accepted = result?.accepted as Record<string, unknown> | undefined;
    expect(accepted).toBeDefined();
    expect(accepted?.network).toBe("eip155:8453");
    expect(accepted?.scheme).toBe("exact");
    expect(result?.x402Version).toBe(2);
    // v1-specific top-level keys must not remain
    expect("scheme" in (result ?? {})).toBe(false);
    expect("network" in (result ?? {})).toBe(false);
  });

  it("malformed payload (neither v1 nor v2 shape) returns null without calling CDP", () => {
    const malformed = { x402Version: 99, payload: { signature: "0xsig" } };
    const result = translateToV2PaymentPayload(malformed);
    expect(result).toBeNull();
  });

  it("null input returns null", () => {
    expect(translateToV2PaymentPayload(null)).toBeNull();
  });
});

// ── AC-B (SCA-739): malformed payload returns 402, never reaches CDP ──────────

describe("AC-B (SCA-739): malformed payload → 402, CDP not called", () => {
  it("payload with no v1/v2 shape returns 402 without calling CDP", async () => {
    vi.stubEnv("CDP_API_KEY_ID", "test-key-acb-malformed");
    vi.stubEnv("CDP_API_KEY_SECRET", "test-secret-acb-malformed");
    vi.stubEnv("X402_PAYTO_ADDRESS", "0xpayto_acb");
    vi.resetModules();

    vi.doMock("@coinbase/cdp-sdk/auth", () => ({
      generateJwt: vi.fn(async () => "mocked.jwt.acb"),
    }));

    const fetchSpy = vi.spyOn(globalThis, "fetch");

    const { settleViaFacilitator: settle } = await import("@/app/lib/x402-agent-trust");
    // Build a base64 payload that has no scheme/network anywhere (malformed)
    const malformedPayload = Buffer.from(JSON.stringify({ x402Version: 99, randomField: true })).toString("base64");
    const req = new NextRequest(
      `http://localhost/api/x402/agent-trust/${TEST_ADDRESS}`,
      { headers: { "payment-signature": malformedPayload, "x-real-ip": "127.0.0.1" } },
    );

    const result = await settle(req, TEST_ADDRESS);

    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.status).toBe(402);
    // CDP must not be called for a malformed payload
    const cdpCalls = fetchSpy.mock.calls.filter(([url]) => (url as string).includes("api.cdp.coinbase.com"));
    expect(cdpCalls).toHaveLength(0);

    fetchSpy.mockRestore();
    vi.unstubAllEnvs();
    vi.resetModules();
  });
});

// ── AC-B (SCA-739): v1 payload translated to v2 before CDP VerifyRequest ──────

describe("AC-B (SCA-739 / SCA-776): v1 X-PAYMENT payload upgraded to v2 CDP wire", () => {
  it("v1 payload → CDP VerifyRequest has paymentPayload x402Version=2 with accepted.network eip155:8453", async () => {
    vi.stubEnv("CDP_API_KEY_ID", "test-key-acb-v1");
    vi.stubEnv("CDP_API_KEY_SECRET", "test-secret-acb-v1");
    vi.stubEnv("X402_PAYTO_ADDRESS", "0xpayto_acb_v1");
    vi.resetModules();

    vi.doMock("@coinbase/cdp-sdk/auth", () => ({
      generateJwt: vi.fn(async () => "mocked.jwt.acb.v1"),
    }));

    const fetchSpy = vi.spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ isValid: true, payer: "0xpayer" }), {
          status: 200, headers: { "Content-Type": "application/json" },
        }),
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ success: true, txHash: "0xtx_v1", payer: "0xpayer" }), {
          status: 200, headers: { "Content-Type": "application/json" },
        }),
      );

    const { settleViaFacilitator: settle } = await import("@/app/lib/x402-agent-trust");
    // v1 shaped payload: scheme/network at top level, no `accepted`
    const v1Payload = {
      x402Version: 1,
      scheme: "exact",
      network: "eip155:8453",
      payload: {
        signature: "0xsig",
        authorization: {
          from: TEST_ADDRESS,
          to: "0xpayto_acb_v1",
          value: "20000",
          validAfter: "0",
          validBefore: "9999999999",
          nonce: "0x1234567890abcdef1234567890abcdef1234567890abcdef1234567890abcdef",
        },
      },
    };
    const v1Header = Buffer.from(JSON.stringify(v1Payload)).toString("base64");
    const req = new NextRequest(
      `http://localhost/api/x402/agent-trust/${TEST_ADDRESS}`,
      { headers: { "x-payment": v1Header, "x-real-ip": "127.0.0.1" } },
    );

    await settle(req, TEST_ADDRESS);

    const verifyBody = JSON.parse((fetchSpy.mock.calls[0][1] as RequestInit).body as string);
    // SCA-776: v1 inbound is upgraded to v2 wire with accepted block and CAIP-2 network
    const sentPayload = verifyBody.paymentPayload as Record<string, unknown>;
    expect(sentPayload.x402Version).toBe(2);
    const sentAccepted = sentPayload.accepted as Record<string, unknown>;
    expect(sentAccepted).toBeDefined();
    expect(sentAccepted.scheme).toBe("exact");
    expect(sentAccepted.network).toBe("eip155:8453");
    expect(sentPayload.scheme).toBeUndefined();
    expect(sentPayload.network).toBeUndefined();

    fetchSpy.mockRestore();
    vi.unstubAllEnvs();
    vi.resetModules();
  });
});

// ── AC-G (SCA-744): network alias normalization base→eip155:8453 ──────────────

describe("toCdpWirePayload v2 output (SCA-776)", () => {
  it("toCdpWirePayload outputs v2 wire from both v1 and v2 input shapes", () => {
    const inner = { signature: "0xsig", authorization: { from: "0xa", to: "0xb", value: "50000", validAfter: "0", validBefore: "999", nonce: "0xn" } };
    const mockReqs = {
      scheme: "exact",
      network: X402_CHALLENGE_NETWORK_V2,
      asset: "0xasset",
      amount: "50000",
      maxAmountRequired: "50000",
      payTo: "0xpayto",
      maxTimeoutSeconds: 300,
      resource: "https://q402.quackai.ai/api/x402/test",
      description: "test endpoint",
      mimeType: "application/json",
      extra: { name: "USD Coin", version: "2" },
    };
    // v1 input → v2 output
    const v1 = { x402Version: 1, scheme: "exact", network: "base", payload: inner };
    const out1 = toCdpWirePayload(v1, mockReqs)!;
    expect(out1.x402Version).toBe(2);
    const acc1 = out1.accepted as Record<string, unknown>;
    expect(acc1.scheme).toBe("exact");
    expect(acc1.network).toBe("eip155:8453");
    expect(acc1.resource).toBe("https://q402.quackai.ai/api/x402/test");
    expect(out1.payload).toEqual(inner);
    const res1 = out1.resource as Record<string, unknown>;
    expect(res1.url).toBe("https://q402.quackai.ai/api/x402/test");
    expect(res1.mimeType).toBe("application/json");
    // v2 input → v2 output with CAIP-2 network
    const v2 = { x402Version: 2, accepted: { scheme: "exact", network: "eip155:8453" }, payload: inner };
    const out2 = toCdpWirePayload(v2, mockReqs)!;
    expect(out2.x402Version).toBe(2);
    const acc2 = out2.accepted as Record<string, unknown>;
    expect(acc2.network).toBe("eip155:8453");
    expect(acc2.scheme).toBe("exact");
    // malformed → null
    expect(toCdpWirePayload({ nothing: true }, mockReqs)).toBeNull();
  });
});

describe("AC-G (SCA-744): network alias normalization (base → eip155:8453)", () => {
  // Test 1 (SCA-776): v1 'base' inbound → CDP v2 wire with CAIP-2 accepted.network
  it("v1 payload with network='base' → CDP wire payload is v2 with accepted.network eip155:8453", async () => {
    vi.stubEnv("CDP_API_KEY_ID", "test-key-acg1");
    vi.stubEnv("CDP_API_KEY_SECRET", "test-secret-acg1");
    vi.stubEnv("X402_PAYTO_ADDRESS", "0xpayto_acg1");
    vi.resetModules();

    vi.doMock("@coinbase/cdp-sdk/auth", () => ({
      generateJwt: vi.fn(async () => "mocked.jwt.acg1"),
    }));

    const fetchSpy = vi.spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ isValid: true, payer: "0xpayer" }), {
          status: 200, headers: { "Content-Type": "application/json" },
        }),
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ success: true, txHash: "0xtx_acg1", payer: "0xpayer" }), {
          status: 200, headers: { "Content-Type": "application/json" },
        }),
      );

    const { settleViaFacilitator: settle } = await import("@/app/lib/x402-agent-trust");
    // v1 client picks the legacy "base" accept entry
    const v1BasePayload = makeValidX402Payload({ network: "base", payTo: "0xpayto_acg1", shape: "v1" });
    const req = new NextRequest(
      `http://localhost/api/x402/agent-trust/${TEST_ADDRESS}`,
      { headers: { "x-payment": v1BasePayload, "x-real-ip": "127.0.0.1" } },
    );

    await settle(req, TEST_ADDRESS);

    const verifyBody = JSON.parse((fetchSpy.mock.calls[0][1] as RequestInit).body as string);
    const wirePayload = verifyBody.paymentPayload as Record<string, unknown>;
    // v2 wire: accepted block with CAIP-2 network, no top-level scheme/network
    expect(wirePayload.x402Version).toBe(2);
    const wireAccepted = wirePayload.accepted as Record<string, unknown>;
    expect(wireAccepted).toBeDefined();
    expect(wireAccepted.network).toBe("eip155:8453");
    expect(wirePayload.network).toBeUndefined();

    fetchSpy.mockRestore();
    vi.unstubAllEnvs();
    vi.resetModules();
  });

  // Test 2: fallback relayer allows "base" payload (normalize-then-compare passes)
  it("fallback relayer: v1 payload with network='base' is settled (not rejected for network mismatch)", async () => {
    vi.stubEnv("X402_PAYTO_ADDRESS", "0xcorrect_acg2");
    vi.stubEnv("Q402_CDP_FACILITATOR_ROUTES", "disabled");
    vi.resetModules();

    let relayerCallCount = 0;
    vi.doMock("@/app/lib/relayer", () => ({
      settlePaymentEIP3009: vi.fn(async () => {
        relayerCallCount++;
        return { success: true, txHash: "0xfallback_acg2" };
      }),
    }));

    const { settleViaFacilitator: settle } = await import("@/app/lib/x402-agent-trust");
    const req = new NextRequest(
      `http://localhost/api/x402/agent-trust/${TEST_ADDRESS}`,
      {
        headers: {
          "payment-signature": makeValidX402Payload({ network: "base", payTo: "0xcorrect_acg2", shape: "v1" }),
          "x-real-ip": "127.0.0.1",
        },
      },
    );

    const result = await settle(req, TEST_ADDRESS);

    // "base" is a known alias for "eip155:8453"; fallback relayer must pass it through
    expect(result.ok).toBe(true);
    expect(relayerCallCount).toBe(1);

    vi.unstubAllEnvs();
    vi.resetModules();
  });

  // Test 3: unknown network name (e.g. "polygon") is still rejected 402
  it("unknown network name 'polygon' → 402 rejected (alias table only covers known chains)", async () => {
    vi.stubEnv("X402_PAYTO_ADDRESS", "0xcorrect_acg3");
    vi.stubEnv("Q402_CDP_FACILITATOR_ROUTES", "disabled");
    vi.resetModules();

    let relayerCallCount = 0;
    vi.doMock("@/app/lib/relayer", () => ({
      settlePaymentEIP3009: vi.fn(async () => {
        relayerCallCount++;
        return { success: true, txHash: "0xshouldnotreach" };
      }),
    }));

    const { settleViaFacilitator: settle } = await import("@/app/lib/x402-agent-trust");
    const req = new NextRequest(
      `http://localhost/api/x402/agent-trust/${TEST_ADDRESS}`,
      {
        headers: {
          "payment-signature": makeValidX402Payload({ network: "polygon", payTo: "0xcorrect_acg3", shape: "v1" }),
          "x-real-ip": "127.0.0.1",
        },
      },
    );

    const result = await settle(req, TEST_ADDRESS);

    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.status).toBe(402);
    expect(relayerCallCount).toBe(0);

    vi.unstubAllEnvs();
    vi.resetModules();
  });
});

// ── AC-D (SCA-739): CDP error body fully logged ───────────────────────────────

describe("AC-D (SCA-739): CDP error response body is fully logged (correlationId/invalidReason/invalidMessage)", () => {
  it("CDP verify 400 with correlationId+invalidReason → error string contains both fields", async () => {
    vi.stubEnv("CDP_API_KEY_ID", "test-key-acd");
    vi.stubEnv("CDP_API_KEY_SECRET", "test-secret-acd");
    vi.stubEnv("X402_PAYTO_ADDRESS", "0xpayto_acd");
    vi.resetModules();

    vi.doMock("@coinbase/cdp-sdk/auth", () => ({
      generateJwt: vi.fn(async () => "mocked.jwt.acd"),
    }));
    vi.doMock("@/app/lib/relayer", () => ({
      settlePaymentEIP3009: vi.fn(async () => ({ success: false, error: "mock" })),
    }));

    const cdpErrorBody = JSON.stringify({
      correlationId: "corr-abc-123",
      invalidReason: "invalid_network",
      invalidMessage: "network eip155:1 is not supported for asset 0x833...",
    });
    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      new Response(cdpErrorBody, {
        status: 400, headers: { "Content-Type": "application/json" },
      }),
    );

    const { settleViaFacilitator: settle } = await import("@/app/lib/x402-agent-trust");
    const req = new NextRequest(
      `http://localhost/api/x402/agent-trust/${TEST_ADDRESS}`,
      { headers: { "payment-signature": makeValidX402Payload(), "x-real-ip": "127.0.0.1" } },
    );

    const result = await settle(req, TEST_ADDRESS);

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error).toContain("corr-abc-123");       // correlationId present
      expect(result.error).toContain("invalid_network");    // invalidReason present
      expect(result.error).toContain("not supported");      // invalidMessage present (partial)
    }

    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    vi.resetModules();
  });
});

// ── AC-5b: facilitator requirements deep-equal governance challenge accepts[0] ─

describe("AC-5b: governance settle requirements match challenge accepts[0]", () => {
  it("paymentRequirements sent to CDP match buildGovernanceChallenge accepts[0] except extensions/network", async () => {
    vi.stubEnv("CDP_API_KEY_ID", "test-key-id-ac5b");
    vi.stubEnv("CDP_API_KEY_SECRET", "test-secret-ac5b");
    vi.stubEnv("X402_PAYTO_ADDRESS", "0xpayto_ac5b");
    vi.resetModules();

    vi.doMock("@coinbase/cdp-sdk/auth", () => ({
      generateJwt: vi.fn(async () => "mocked.jwt.ac5b"),
    }));

    const fetchSpy = vi.spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({ isValid: true, payer: "0xpayer", invalidReason: null }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        ),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({ success: true, txHash: "0xtx", payer: "0xpayer" }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        ),
      );

    const v2Payload = {
      x402Version: 2,
      accepted: { scheme: "exact", network: "eip155:8453" },
      payload: { signature: "0xsig", authorization: {} },
    };
    const paymentHeaderValue = Buffer.from(JSON.stringify(v2Payload)).toString("base64");

    const {
      settleViaFacilitator: settle,
      buildGovernanceChallenge: buildChallenge,
      BAZAAR_INFO_GOVERNANCE: bazaarInfo,
    } = await import("@/app/lib/x402-agent-trust");

    const req = new NextRequest(
      "https://q402.quackai.ai/api/x402/governance/analyze",
      { headers: { "payment-signature": paymentHeaderValue, "x-real-ip": "127.0.0.1" } },
    );

    await settle(req, "governance", "50000", 0.05, {
      description: bazaarInfo.info.input.description,
      discoverable: true,
      bazaar: bazaarInfo,
    });

    const verifyBody = JSON.parse((fetchSpy.mock.calls[0][1] as RequestInit).body as string);
    const requirements = verifyBody.paymentRequirements as Record<string, unknown>;

    const challengeRes = buildChallenge(req);
    const challengeBody = await challengeRes.json();
    const accepts0 = challengeBody.accepts[0] as Record<string, unknown>;

    // requirements has extensions (for Bazaar) and network (slug); accepts[0] has network but no extensions
    // strip both so we can deep-compare the core payment fields
    const { extensions: _extReq, network: _netReq, ...reqCore } = requirements;
    const { network: _netAcc, ...acc0Core } = accepts0;
    expect(reqCore).toEqual(acc0Core);

    fetchSpy.mockRestore();
    vi.unstubAllEnvs();
    vi.resetModules();
  });
});

// ── SCA-776: PAYMENT-RESPONSE and X-PAYMENT-RESPONSE headers on 200 ────────────

describe("SCA-776: PAYMENT-RESPONSE and X-PAYMENT-RESPONSE on 200 response", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(rateLimit).mockResolvedValue(true);
    vi.mocked(kv.get).mockResolvedValue(null);
    vi.mocked(kv.set).mockResolvedValue("OK" as unknown as void);
    vi.mocked(kv.lpush).mockResolvedValue(1);
    vi.mocked(kv.expire).mockResolvedValue(1);
  });

  it("200 response includes PAYMENT-RESPONSE with {success, transaction, network, payer}", async () => {
    const spy = vi.spyOn(x402Lib, "settleViaFacilitator").mockResolvedValueOnce({
      ok: true,
      txHash: "0xdeadbeef111",
      payer: "0xabcd5678",
    });
    const req = makeReq(TEST_ADDRESS, { "x-payment": "base64payload" });
    const res = await GET(req, makeParams(TEST_ADDRESS));
    expect(res.status).toBe(200);
    const prHeader = res.headers.get("PAYMENT-RESPONSE");
    expect(prHeader).toBeTruthy();
    const pr = JSON.parse(Buffer.from(prHeader!, "base64").toString("utf-8"));
    expect(pr.success).toBe(true);
    expect(pr.transaction).toBe("0xdeadbeef111");
    expect(pr.network).toBe(AGENT_TRUST_NETWORK);
    expect(pr.payer).toBe("0xabcd5678");
    expect(pr.txHash).toBeUndefined();
    expect(pr.asset).toBeUndefined();
    spy.mockRestore();
  });

  it("200 response includes X-PAYMENT-RESPONSE identical to PAYMENT-RESPONSE", async () => {
    const spy = vi.spyOn(x402Lib, "settleViaFacilitator").mockResolvedValueOnce({
      ok: true,
      txHash: "0xdeadbeef222",
      payer: "0xabcd9012",
    });
    const req = makeReq(TEST_ADDRESS, { "x-payment": "base64payload" });
    const res = await GET(req, makeParams(TEST_ADDRESS));
    expect(res.status).toBe(200);
    const prHeader = res.headers.get("PAYMENT-RESPONSE");
    const xprHeader = res.headers.get("X-PAYMENT-RESPONSE");
    expect(xprHeader).toBeTruthy();
    expect(xprHeader).toBe(prHeader);
    spy.mockRestore();
  });
});

// ── SCA-776: paymentRequirements.network is CAIP-2 for CDP ────────────────────

describe("SCA-776: paymentRequirements.network is eip155:8453 (CAIP-2) for CDP", () => {
  it("CDP VerifyRequest paymentRequirements.network is eip155:8453, not the slug", async () => {
    vi.stubEnv("CDP_API_KEY_ID", "test-key-776net");
    vi.stubEnv("CDP_API_KEY_SECRET", "test-secret-776net");
    vi.stubEnv("X402_PAYTO_ADDRESS", "0xpayto_776net");
    vi.resetModules();

    vi.doMock("@coinbase/cdp-sdk/auth", () => ({
      generateJwt: vi.fn(async () => "mocked.jwt.776net"),
    }));

    const fetchSpy = vi.spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ isValid: true, payer: "0xpayer" }), {
          status: 200, headers: { "Content-Type": "application/json" },
        }),
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ success: true, txHash: "0xtx_776net", payer: "0xpayer" }), {
          status: 200, headers: { "Content-Type": "application/json" },
        }),
      );

    const { settleViaFacilitator: settle } = await import("@/app/lib/x402-agent-trust");
    const req = new NextRequest(
      `http://localhost/api/x402/agent-trust/${TEST_ADDRESS}`,
      { headers: { "payment-signature": makeValidX402Payload({ payTo: "0xpayto_776net" }), "x-real-ip": "127.0.0.1" } },
    );

    await settle(req, TEST_ADDRESS);

    const verifyBody = JSON.parse((fetchSpy.mock.calls[0][1] as RequestInit).body as string);
    expect(verifyBody.paymentRequirements.network).toBe("eip155:8453");

    fetchSpy.mockRestore();
    vi.unstubAllEnvs();
    vi.resetModules();
  });
});

// ── SCA-776: v2 CDP wire has accepted block filled from requirements ───────────

describe("SCA-776: CDP paymentPayload is v2 wire with accepted block from requirements", () => {
  it("v2 PAYMENT-SIGNATURE → CDP paymentPayload.accepted.network is eip155:8453 and resource object present", async () => {
    vi.stubEnv("CDP_API_KEY_ID", "test-key-776v2");
    vi.stubEnv("CDP_API_KEY_SECRET", "test-secret-776v2");
    vi.stubEnv("X402_PAYTO_ADDRESS", "0xpayto_776v2");
    vi.resetModules();

    vi.doMock("@coinbase/cdp-sdk/auth", () => ({
      generateJwt: vi.fn(async () => "mocked.jwt.776v2"),
    }));

    const fetchSpy = vi.spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ isValid: true, payer: "0xpayer" }), {
          status: 200, headers: { "Content-Type": "application/json" },
        }),
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ success: true, txHash: "0xtx_776v2", payer: "0xpayer" }), {
          status: 200, headers: { "Content-Type": "application/json" },
        }),
      );

    const { settleViaFacilitator: settle } = await import("@/app/lib/x402-agent-trust");
    const req = new NextRequest(
      `http://localhost/api/x402/agent-trust/${TEST_ADDRESS}`,
      { headers: { "payment-signature": makeValidX402Payload({ payTo: "0xpayto_776v2" }), "x-real-ip": "127.0.0.1" } },
    );

    await settle(req, TEST_ADDRESS);

    const verifyBody = JSON.parse((fetchSpy.mock.calls[0][1] as RequestInit).body as string);
    const sentPayload = verifyBody.paymentPayload as Record<string, unknown>;
    expect(sentPayload.x402Version).toBe(2);
    const sentAccepted = sentPayload.accepted as Record<string, unknown>;
    expect(sentAccepted).toBeDefined();
    expect(sentAccepted.network).toBe("eip155:8453");
    expect(sentAccepted.scheme).toBe("exact");
    expect(sentAccepted.asset).toBeDefined();
    expect(sentAccepted.amount).toBeDefined();
    expect(sentAccepted.payTo).toBeDefined();
    const resourceObj = sentPayload.resource as Record<string, unknown>;
    expect(typeof resourceObj).toBe("object");
    expect(typeof resourceObj.url).toBe("string");
    expect(typeof resourceObj.mimeType).toBe("string");

    fetchSpy.mockRestore();
    vi.unstubAllEnvs();
    vi.resetModules();
  });
});
