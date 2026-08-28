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
  txCountBucket,
  settlementBucket,
  gatherTrustData,
  logPaidCall,
  logEscrowPrecheckCall,
  AGENT_TRUST_NETWORK,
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

  it("challenge body has x402Version=2, top-level resource object, and an accepts array", async () => {
    const req = makeReq(TEST_ADDRESS);
    const res = await GET(req, makeParams(TEST_ADDRESS));
    const body = await res.json();
    expect(body.x402Version).toBe(2);
    // v2: resource is a top-level object, not a string inside accepts
    expect(typeof body.resource).toBe("object");
    expect(typeof body.resource.url).toBe("string");
    expect(typeof body.resource.mimeType).toBe("string");
    expect(Array.isArray(body.accepts)).toBe(true);
    expect(body.accepts.length).toBeGreaterThan(0);
  });

  it("accepts[0] carries correct scheme, network, asset, and amount (no maxAmountRequired)", async () => {
    const req = makeReq(TEST_ADDRESS);
    const res = await GET(req, makeParams(TEST_ADDRESS));
    const { accepts } = await res.json();
    const entry = accepts[0];
    expect(entry.scheme).toBe("exact");
    expect(entry.network).toBe(AGENT_TRUST_NETWORK);  // eip155:8453 — AC-9 row-1
    expect(entry.asset).toBe(USDC_BASE_ADDRESS);       // 0x833...2913 — AC-9 row-2
    expect(entry.amount).toBe(X402_PRICE_ATOMIC);      // v2 uses amount (not maxAmountRequired)
    expect(entry.maxAmountRequired).toBeUndefined();   // v1 field removed in v2
    expect(entry.decimals).toBeUndefined();            // decimals not in v2 accepts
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
    // paymentRequirements must NOT contain maxAmountRequired (v1 field)
    expect(verifyBody.paymentRequirements?.maxAmountRequired).toBeUndefined();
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
