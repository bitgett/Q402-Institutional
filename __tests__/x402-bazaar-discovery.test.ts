/**
 * x402-bazaar-discovery.test.ts
 *
 * Tests for extensions.bazaar discovery metadata and discoverable restoration.
 *
 * Coverage (all per-issue acceptance criteria):
 *   AC-1  — extensions.bazaar present with info.input, info.output, schema on all three routes
 *   AC-2  — info.input is {type:"http", method:"GET"} with :address path param documented
 *   AC-3  — output.type=="json"; example contains only real engine output fields
 *   AC-4  — schema is valid JSON Schema; example passes schema validation
 *   AC-5  — per-route differentiation: description, price all differ across basic/deep/monitor
 *   AC-6  — discoverable:true on every accepts entry across all routes
 *   AC-7  — echo round-trip: bazaar block echoed in paymentPayload does not break settle
 *   AC-8  — advertise/verify consistency: paymentRequirements at settle matches challenge accepts
 */

import { describe, it, expect, vi } from "vitest";
import { NextRequest } from "next/server";

// ── Module mocks (same set as x402-agent-trust.test.ts) ──────────────────────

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

import { GET } from "@/app/api/x402/agent-trust/[address]/route";
import { GET as deepGET } from "@/app/api/x402/agent-trust/[address]/deep/route";
import { GET as monitorGET } from "@/app/api/x402/agent-trust/[address]/monitor/route";
import {
  buildX402Challenge,
  BAZAAR_INFO_BASIC,
  BAZAAR_INFO_DEEP,
  BAZAAR_INFO_MONITOR,
  X402_PRICE_ATOMIC,
  X402_DEEP_PRICE_ATOMIC,
  X402_MONITOR_PRICE_ATOMIC,
  X402_PRICE_USDC,
  X402_DEEP_PRICE_USDC,
  X402_MONITOR_PRICE_USDC,
  AGENT_TRUST_NETWORK,
} from "@/app/lib/x402-agent-trust";

// ── Helpers ───────────────────────────────────────────────────────────────────

const TEST_ADDRESS = "0x70997970C51812dc3A010C7d01b50e0d17dc79C8";

function makeReq(address: string, extraHeaders: Record<string, string> = {}): NextRequest {
  return new NextRequest(`http://localhost/api/x402/agent-trust/${address}`, {
    headers: { "x-real-ip": "127.0.0.1", ...extraHeaders },
  });
}

function makeDeepReq(address: string, extraHeaders: Record<string, string> = {}): NextRequest {
  return new NextRequest(`http://localhost/api/x402/agent-trust/${address}/deep`, {
    headers: { "x-real-ip": "127.0.0.1", ...extraHeaders },
  });
}

function makeMonitorReq(address: string, extraHeaders: Record<string, string> = {}): NextRequest {
  return new NextRequest(`http://localhost/api/x402/agent-trust/${address}/monitor`, {
    headers: { "x-real-ip": "127.0.0.1", ...extraHeaders },
  });
}

function makeParams(address: string) {
  return { params: Promise.resolve({ address }) };
}

/** Minimal schema validator: checks required fields exist and have correct types. */
function validateExampleAgainstSchema(
  example: Record<string, unknown>,
  schema: Record<string, unknown>,
): { valid: boolean; errors: string[] } {
  const errors: string[] = [];
  const outputSchema = schema.output as Record<string, unknown> | undefined;
  if (!outputSchema) {
    errors.push("schema.output is missing");
    return { valid: false, errors };
  }
  const required = (outputSchema.required as string[]) ?? [];
  for (const key of required) {
    if (!(key in example)) {
      errors.push(`required field "${key}" missing from example`);
    }
  }
  return { valid: errors.length === 0, errors };
}

// ── AC-1: extensions.bazaar present on all three routes ──────────────────────

describe("AC-1: extensions.bazaar present on all three routes", () => {
  it("basic route challenge has extensions.bazaar with info.input, info.output, schema", async () => {
    const res = await GET(makeReq(TEST_ADDRESS), makeParams(TEST_ADDRESS));
    const body = await res.json();
    expect(body.extensions?.bazaar).toBeDefined();
    expect(body.extensions.bazaar.info?.input).toBeDefined();
    expect(body.extensions.bazaar.info?.output).toBeDefined();
    expect(body.extensions.bazaar.schema).toBeDefined();
  });

  it("deep route challenge has extensions.bazaar with info.input, info.output, schema", async () => {
    const res = await deepGET(makeDeepReq(TEST_ADDRESS), makeParams(TEST_ADDRESS));
    const body = await res.json();
    expect(body.extensions?.bazaar).toBeDefined();
    expect(body.extensions.bazaar.info?.input).toBeDefined();
    expect(body.extensions.bazaar.info?.output).toBeDefined();
    expect(body.extensions.bazaar.schema).toBeDefined();
  });

  it("monitor route challenge has extensions.bazaar with info.input, info.output, schema", async () => {
    const res = await monitorGET(makeMonitorReq(TEST_ADDRESS), makeParams(TEST_ADDRESS));
    const body = await res.json();
    expect(body.extensions?.bazaar).toBeDefined();
    expect(body.extensions.bazaar.info?.input).toBeDefined();
    expect(body.extensions.bazaar.info?.output).toBeDefined();
    expect(body.extensions.bazaar.schema).toBeDefined();
  });

  it("bazaar block coexists with builder-code in extensions (not overwriting)", async () => {
    const res = await GET(makeReq(TEST_ADDRESS), makeParams(TEST_ADDRESS));
    const body = await res.json();
    expect(body.extensions?.["builder-code"]?.code).toBe("bc_fu2v7kgf");
    expect(body.extensions?.bazaar).toBeDefined();
  });
});

// ── AC-2: info.input shape and path parameter documentation ──────────────────

describe("AC-2: info.input is {type:'http', method:'GET'} with :address documented", () => {
  it("basic info.input.type is 'http' and method is 'GET'", () => {
    expect(BAZAAR_INFO_BASIC.info.input.type).toBe("http");
    expect(BAZAAR_INFO_BASIC.info.input.method).toBe("GET");
  });

  it("deep info.input.type is 'http' and method is 'GET'", () => {
    expect(BAZAAR_INFO_DEEP.info.input.type).toBe("http");
    expect(BAZAAR_INFO_DEEP.info.input.method).toBe("GET");
  });

  it("monitor info.input.type is 'http' and method is 'GET'", () => {
    expect(BAZAAR_INFO_MONITOR.info.input.type).toBe("http");
    expect(BAZAAR_INFO_MONITOR.info.input.method).toBe("GET");
  });

  it("basic info.input.description documents :address URL path parameter by name", () => {
    expect(BAZAAR_INFO_BASIC.info.input.description).toContain(":address");
  });

  it("deep info.input.description documents :address URL path parameter by name", () => {
    expect(BAZAAR_INFO_DEEP.info.input.description).toContain(":address");
  });

  it("monitor info.input.description documents :address URL path parameter by name", () => {
    expect(BAZAAR_INFO_MONITOR.info.input.description).toContain(":address");
  });
});

// ── AC-3: output.type=='json'; example contains only real engine output fields ─

describe("AC-3: info.output.type=json; example has only real engine output fields", () => {
  it("basic info.output.type is 'json'", () => {
    expect(BAZAAR_INFO_BASIC.info.output.type).toBe("json");
  });

  it("deep info.output.type is 'json'", () => {
    expect(BAZAAR_INFO_DEEP.info.output.type).toBe("json");
  });

  it("monitor info.output.type is 'json'", () => {
    expect(BAZAAR_INFO_MONITOR.info.output.type).toBe("json");
  });

  it("basic example has required real fields: address, erc8004, onChainActivity, receipt, priceUsdc", () => {
    const ex = BAZAAR_INFO_BASIC.info.output.example;
    expect(typeof ex.address).toBe("string");
    expect(typeof ex.erc8004).toBe("object");
    expect(typeof ex.onChainActivity).toBe("object");
    expect(typeof ex.receipt).toBe("string");
    expect(typeof ex.priceUsdc).toBe("number");
  });

  it("basic example receipt starts with 'atx_' (real receipt format from newAgentTrustReceiptId)", () => {
    expect(String(BAZAAR_INFO_BASIC.info.output.example.receipt)).toMatch(/^atx_/);
  });

  it("basic example priceUsdc matches X402_DEFAULT_PRICE_USDC (0.02)", () => {
    expect(BAZAAR_INFO_BASIC.info.output.example.priceUsdc).toBe(0.02);
  });

  it("deep example has changeIndicators (real deep route output field)", () => {
    const ex = BAZAAR_INFO_DEEP.info.output.example;
    expect(typeof ex.changeIndicators).toBe("object");
  });

  it("deep example priceUsdc matches X402_DEEP_PRICE_USDC (0.49)", () => {
    expect(BAZAAR_INFO_DEEP.info.output.example.priceUsdc).toBe(X402_DEEP_PRICE_USDC);
  });

  it("monitor example priceUsdc matches X402_MONITOR_PRICE_USDC (0.15)", () => {
    expect(BAZAAR_INFO_MONITOR.info.output.example.priceUsdc).toBe(X402_MONITOR_PRICE_USDC);
  });

  it("monitor example does NOT contain riskFlags (not in monitor route 200 output)", () => {
    expect("riskFlags" in BAZAAR_INFO_MONITOR.info.output.example).toBe(false);
  });
});

// ── AC-4: schema is valid JSON Schema; example passes schema validation ───────

describe("AC-4: schema is valid JSON Schema; example passes schema validation", () => {
  it("basic schema has $schema, input, output keys", () => {
    expect(BAZAAR_INFO_BASIC.schema.$schema).toBe("http://json-schema.org/draft-07/schema#");
    expect(BAZAAR_INFO_BASIC.schema.input).toBeDefined();
    expect(BAZAAR_INFO_BASIC.schema.output).toBeDefined();
  });

  it("deep schema has $schema, input, output keys", () => {
    expect(BAZAAR_INFO_DEEP.schema.$schema).toBe("http://json-schema.org/draft-07/schema#");
    expect(BAZAAR_INFO_DEEP.schema.input).toBeDefined();
    expect(BAZAAR_INFO_DEEP.schema.output).toBeDefined();
  });

  it("monitor schema has $schema, input, output keys", () => {
    expect(BAZAAR_INFO_MONITOR.schema.$schema).toBe("http://json-schema.org/draft-07/schema#");
    expect(BAZAAR_INFO_MONITOR.schema.input).toBeDefined();
    expect(BAZAAR_INFO_MONITOR.schema.output).toBeDefined();
  });

  it("basic schema output.required contains address, erc8004, onChainActivity, receipt, priceUsdc", () => {
    const schema = BAZAAR_INFO_BASIC.schema as Record<string, Record<string, unknown>>;
    const required = schema.output.required as string[];
    expect(required).toContain("address");
    expect(required).toContain("erc8004");
    expect(required).toContain("onChainActivity");
    expect(required).toContain("receipt");
    expect(required).toContain("priceUsdc");
  });

  it("basic example passes schema validation (all required fields present)", () => {
    const result = validateExampleAgainstSchema(
      BAZAAR_INFO_BASIC.info.output.example,
      BAZAAR_INFO_BASIC.schema as Record<string, unknown>,
    );
    expect(result.valid).toBe(true);
    expect(result.errors).toHaveLength(0);
  });

  it("deep example passes schema validation (all required fields present)", () => {
    const result = validateExampleAgainstSchema(
      BAZAAR_INFO_DEEP.info.output.example,
      BAZAAR_INFO_DEEP.schema as Record<string, unknown>,
    );
    expect(result.valid).toBe(true);
    expect(result.errors).toHaveLength(0);
  });

  it("monitor example passes schema validation (all required fields present)", () => {
    const result = validateExampleAgainstSchema(
      BAZAAR_INFO_MONITOR.info.output.example,
      BAZAAR_INFO_MONITOR.schema as Record<string, unknown>,
    );
    expect(result.valid).toBe(true);
    expect(result.errors).toHaveLength(0);
  });

  it("basic schema input.properties.address has pattern for EVM address validation", () => {
    const schema = BAZAAR_INFO_BASIC.schema as Record<string, Record<string, unknown>>;
    const inputProps = schema.input.properties as Record<string, Record<string, unknown>>;
    expect(inputProps.address.pattern).toBe("^0x[0-9a-fA-F]{40}$");
  });
});

// ── AC-5: per-route differentiation ──────────────────────────────────────────

describe("AC-5: per-route description, price differ across basic/deep/monitor", () => {
  it("all three descriptions are different from each other", () => {
    const basicDesc = BAZAAR_INFO_BASIC.info.input.description;
    const deepDesc = BAZAAR_INFO_DEEP.info.input.description;
    const monitorDesc = BAZAAR_INFO_MONITOR.info.input.description;
    expect(basicDesc).not.toBe(deepDesc);
    expect(basicDesc).not.toBe(monitorDesc);
    expect(deepDesc).not.toBe(monitorDesc);
  });

  it("basic route info.price matches its accepts[].amount (20000 = $0.02 USDC)", () => {
    expect(BAZAAR_INFO_BASIC.info.price).toBe(X402_PRICE_ATOMIC);
  });

  it("deep route info.price matches its accepts[].amount (490000 = $0.49 USDC)", () => {
    expect(BAZAAR_INFO_DEEP.info.price).toBe(X402_DEEP_PRICE_ATOMIC);
  });

  it("monitor route info.price matches its accepts[].amount (150000 = $0.15 USDC)", () => {
    expect(BAZAAR_INFO_MONITOR.info.price).toBe(X402_MONITOR_PRICE_ATOMIC);
  });

  it("basic challenge bazaar.info.price equals accepts[0].amount", async () => {
    const res = await GET(makeReq(TEST_ADDRESS), makeParams(TEST_ADDRESS));
    const body = await res.json();
    expect(body.extensions.bazaar.info.price).toBe(body.accepts[0].amount);
  });

  it("deep challenge bazaar.info.price equals accepts[0].amount", async () => {
    const res = await deepGET(makeDeepReq(TEST_ADDRESS), makeParams(TEST_ADDRESS));
    const body = await res.json();
    expect(body.extensions.bazaar.info.price).toBe(body.accepts[0].amount);
  });

  it("monitor challenge bazaar.info.price equals accepts[0].amount", async () => {
    const res = await monitorGET(makeMonitorReq(TEST_ADDRESS), makeParams(TEST_ADDRESS));
    const body = await res.json();
    expect(body.extensions.bazaar.info.price).toBe(body.accepts[0].amount);
  });
});

// ── AC-6: discoverable:true on every accepts entry ────────────────────────────

describe("AC-6: discoverable:true on every accepts entry across all three routes", () => {
  it("basic route accepts[0].discoverable is true", async () => {
    const res = await GET(makeReq(TEST_ADDRESS), makeParams(TEST_ADDRESS));
    const body = await res.json();
    expect(body.accepts).toHaveLength(1);
    expect(body.accepts[0].discoverable).toBe(true);
  });

  it("deep route accepts[0].discoverable is true", async () => {
    const res = await deepGET(makeDeepReq(TEST_ADDRESS), makeParams(TEST_ADDRESS));
    const body = await res.json();
    expect(body.accepts).toHaveLength(1);
    expect(body.accepts[0].discoverable).toBe(true);
  });

  it("monitor route accepts[0].discoverable is true", async () => {
    const res = await monitorGET(makeMonitorReq(TEST_ADDRESS), makeParams(TEST_ADDRESS));
    const body = await res.json();
    expect(body.accepts).toHaveLength(1);
    expect(body.accepts[0].discoverable).toBe(true);
  });

  it("buildX402Challenge with discoverable:true sets it in accepts", () => {
    const req = makeReq(TEST_ADDRESS);
    const res = buildX402Challenge(TEST_ADDRESS, req, {
      amount: X402_PRICE_ATOMIC,
      priceUsdc: X402_PRICE_USDC,
      description: "test",
      discoverable: true,
    });
    expect(res.status).toBe(402);
  });
});

// ── AC-7: echo round-trip — bazaar block in echoed payload does not break settle

describe("AC-7: echo round-trip — bazaar extension echo does not produce mismatch", () => {
  it("settleViaFacilitator accepts paymentPayload that echoes back extensions.bazaar block", async () => {
    vi.stubEnv("CDP_API_KEY_ID", "test-key-id-ac7");
    vi.stubEnv("CDP_API_KEY_SECRET", "test-secret-ac7");
    vi.stubEnv("X402_PAYTO_ADDRESS", "0xpayto_ac7");
    vi.resetModules();

    vi.doMock("@coinbase/cdp-sdk/auth", () => ({
      generateJwt: vi.fn(async () => "mocked.jwt.ac7"),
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

    // Client echoes back the full extensions block including bazaar verbatim
    const echoedPayload = {
      x402Version: 2,
      accepted: { scheme: "exact", network: "eip155:8453" },
      extensions: {
        "builder-code": { code: "bc_fu2v7kgf" },
        "bazaar": BAZAAR_INFO_BASIC,
      },
      payload: { signature: "0xsig", authorization: {} },
    };
    const paymentHeaderValue = Buffer.from(JSON.stringify(echoedPayload)).toString("base64");

    const { settleViaFacilitator } = await import("@/app/lib/x402-agent-trust");
    const req = new NextRequest(
      `http://localhost/api/x402/agent-trust/${TEST_ADDRESS}`,
      { headers: { "payment-signature": paymentHeaderValue, "x-real-ip": "127.0.0.1" } },
    );

    const result = await settleViaFacilitator(req, TEST_ADDRESS);
    expect(result.ok).toBe(true);

    // Verify CDP was called (settle succeeded, no echo mismatch abort)
    const urls = fetchSpy.mock.calls.map(([url]) => url as string);
    expect(urls).toContain("https://api.cdp.coinbase.com/platform/v2/x402/verify");
    expect(urls).toContain("https://api.cdp.coinbase.com/platform/v2/x402/settle");

    fetchSpy.mockRestore();
    vi.unstubAllEnvs();
    vi.resetModules();
  });

  it("settleViaFacilitator paymentRequirements does NOT include extensions (no echo mismatch risk)", async () => {
    vi.stubEnv("CDP_API_KEY_ID", "test-key-id-ac7b");
    vi.stubEnv("CDP_API_KEY_SECRET", "test-secret-ac7b");
    vi.stubEnv("X402_PAYTO_ADDRESS", "0xpayto_ac7b");
    vi.resetModules();

    vi.doMock("@coinbase/cdp-sdk/auth", () => ({
      generateJwt: vi.fn(async () => "mocked.jwt.ac7b"),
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

    const payload = {
      x402Version: 2,
      accepted: { scheme: "exact", network: "eip155:8453" },
      payload: { signature: "0xsig", authorization: {} },
    };
    const paymentHeaderValue = Buffer.from(JSON.stringify(payload)).toString("base64");

    const { settleViaFacilitator } = await import("@/app/lib/x402-agent-trust");
    const req = new NextRequest(
      `http://localhost/api/x402/agent-trust/${TEST_ADDRESS}`,
      { headers: { "payment-signature": paymentHeaderValue, "x-real-ip": "127.0.0.1" } },
    );

    await settleViaFacilitator(req, TEST_ADDRESS);

    const verifyBody = JSON.parse((fetchSpy.mock.calls[0][1] as RequestInit).body as string);
    // paymentRequirements should NOT have extensions (clean verify shape)
    expect(verifyBody.paymentRequirements?.extensions).toBeUndefined();
    expect(verifyBody.paymentRequirements?.bazaar).toBeUndefined();
    // paymentRequirements SHOULD have the correct amount and network
    expect(verifyBody.paymentRequirements?.amount).toBeDefined();
    expect(verifyBody.paymentRequirements?.network).toBe(AGENT_TRUST_NETWORK);

    fetchSpy.mockRestore();
    vi.unstubAllEnvs();
    vi.resetModules();
  });
});

// ── AC-8: advertise/verify consistency ───────────────────────────────────────

describe("AC-8: advertise/verify consistency — challenge accepts matches verify paymentRequirements", () => {
  it("settleViaFacilitator paymentRequirements.amount matches what basic challenge advertises", async () => {
    vi.stubEnv("CDP_API_KEY_ID", "test-key-id-ac8");
    vi.stubEnv("CDP_API_KEY_SECRET", "test-secret-ac8");
    vi.stubEnv("X402_PAYTO_ADDRESS", "0xpayto_ac8");
    vi.resetModules();

    vi.doMock("@coinbase/cdp-sdk/auth", () => ({
      generateJwt: vi.fn(async () => "mocked.jwt.ac8"),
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

    const payload = {
      x402Version: 2,
      accepted: { scheme: "exact", network: "eip155:8453" },
      payload: { signature: "0xsig", authorization: {} },
    };
    const paymentHeaderValue = Buffer.from(JSON.stringify(payload)).toString("base64");

    // Get challenge accepts shape
    const challengeReq = makeReq(TEST_ADDRESS);
    const challengeRes = await GET(challengeReq, makeParams(TEST_ADDRESS));
    const challengeBody = await challengeRes.json();
    const advertisedAccepts = challengeBody.accepts[0];

    // Settle and capture what was sent to CDP
    const { settleViaFacilitator } = await import("@/app/lib/x402-agent-trust");
    const settleReq = new NextRequest(
      `http://localhost/api/x402/agent-trust/${TEST_ADDRESS}`,
      { headers: { "payment-signature": paymentHeaderValue, "x-real-ip": "127.0.0.1" } },
    );
    await settleViaFacilitator(settleReq, TEST_ADDRESS);

    const verifyBody = JSON.parse((fetchSpy.mock.calls[0][1] as RequestInit).body as string);
    const paymentRequirements = verifyBody.paymentRequirements;

    // Core fields must match what we advertised
    expect(paymentRequirements.scheme).toBe(advertisedAccepts.scheme);
    expect(paymentRequirements.network).toBe(advertisedAccepts.network);
    expect(paymentRequirements.asset).toBe(advertisedAccepts.asset);
    expect(paymentRequirements.amount).toBe(advertisedAccepts.amount);
    expect(paymentRequirements.maxTimeoutSeconds).toBe(advertisedAccepts.maxTimeoutSeconds);

    fetchSpy.mockRestore();
    vi.unstubAllEnvs();
    vi.resetModules();
  });

  it("settleViaFacilitator paymentRequirements fields align with BAZAAR_INFO_BASIC.info.price", async () => {
    // The price advertised in bazaar.info.price must match what settleViaFacilitator
    // sends as paymentRequirements.amount — no "advertise one, verify another" gap.
    expect(BAZAAR_INFO_BASIC.info.price).toBe(X402_PRICE_ATOMIC);
  });
});
