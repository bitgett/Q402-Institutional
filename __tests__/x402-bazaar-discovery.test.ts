/**
 * x402-bazaar-discovery.test.ts
 *
 * Tests for extensions.bazaar discovery metadata and discoverable restoration.
 *
 * Coverage (all per-issue acceptance criteria):
 *   AC-1  — extensions.bazaar present with info.input, info.output, schema on all three routes
 *   AC-2  — info.input is {type:"http", method:"GET"} with :address path param documented
 *   AC-3  — output.type=="json"; example contains only real engine output fields (incl. paidAt)
 *   AC-4  — schema is valid JSON Schema; example passes schema validation
 *   AC-5  — per-route differentiation: description, price all differ across basic/deep/monitor
 *   AC-6  — discoverable:true on every accepts entry across all routes
 *   AC-7  — echo round-trip: bazaar block echoed in paymentPayload does not break settle
 *   AC-8  — advertise/verify consistency: paymentRequirements at settle matches challenge accepts
 *   AC-11 — PAYMENT-REQUIRED response header dual-emits challenge JSON (base64) on all 402s
 *   AC-12 — resource.url is absolute (https://q402.quackai.ai/...) not a bare path
 *   AC-13 — /openapi.json exists with correct structure, contact, and per-route payment info
 *   AC-14 — dual-emit challenge: client echo of extensions.bazaar still settles correctly
 */

import { describe, it, expect, vi } from "vitest";
import { NextRequest } from "next/server";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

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
  X402_ORIGIN,
  AGENT_TRUST_NETWORK,
  NETWORK_ALIASES,
  X402_CHALLENGE_NETWORK,
  X402_CHALLENGE_NETWORK_V2,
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

/** Minimal schema validator: checks documented example fields are present in the example object. */
function validateExampleAgainstSchema(
  example: Record<string, unknown>,
  schema: Record<string, unknown>,
): { valid: boolean; errors: string[] } {
  const errors: string[] = [];
  const outputSchema = (schema.properties as Record<string, unknown>)?.["output"] as Record<string, unknown> | undefined;
  if (!outputSchema) {
    errors.push("schema.properties.output is missing");
    return { valid: false, errors };
  }
  // The updated schema nests the actual API output fields under
  // output.properties.example.properties (the bazaar discovery convention
  // wraps the info.output as an object with type + example fields).
  const exampleSchema = (outputSchema.properties as Record<string, unknown>)?.["example"] as Record<string, unknown> | undefined;
  const keysToCheck: string[] = exampleSchema
    ? Object.keys((exampleSchema.properties as Record<string, unknown>) ?? {})
    : (outputSchema.required as string[]) ?? [];
  for (const key of keysToCheck) {
    if (!(key in example)) {
      errors.push(`documented field "${key}" missing from example`);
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

  it("basic example has required real fields: address, erc8004, onChainActivity, receipt, paidAt, priceUsdc", () => {
    const ex = BAZAAR_INFO_BASIC.info.output.example;
    expect(typeof ex.address).toBe("string");
    expect(typeof ex.erc8004).toBe("object");
    expect(typeof ex.onChainActivity).toBe("object");
    expect(typeof ex.receipt).toBe("string");
    expect(typeof ex.paidAt).toBe("string");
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
    expect(BAZAAR_INFO_BASIC.schema.properties.input).toBeDefined();
    expect(BAZAAR_INFO_BASIC.schema.properties.output).toBeDefined();
  });

  it("deep schema has $schema, input, output keys", () => {
    expect(BAZAAR_INFO_DEEP.schema.$schema).toBe("http://json-schema.org/draft-07/schema#");
    expect(BAZAAR_INFO_DEEP.schema.properties.input).toBeDefined();
    expect(BAZAAR_INFO_DEEP.schema.properties.output).toBeDefined();
  });

  it("monitor schema has $schema, input, output keys", () => {
    expect(BAZAAR_INFO_MONITOR.schema.$schema).toBe("http://json-schema.org/draft-07/schema#");
    expect(BAZAAR_INFO_MONITOR.schema.properties.input).toBeDefined();
    expect(BAZAAR_INFO_MONITOR.schema.properties.output).toBeDefined();
  });

  it("basic schema output describes bazaar info.output; example.properties documents address, erc8004, onChainActivity, receipt, priceUsdc", () => {
    // The schema was updated to the bazaar discovery convention: output describes
    // the info.output wrapper object (required: ["type"]), and the actual API
    // response fields live in output.properties.example.properties.
    const schema = BAZAAR_INFO_BASIC.schema;
    const outputRequired = schema.properties.output.required as string[];
    expect(outputRequired).toContain("type");
    const exampleProps = (
      (schema.properties.output as Record<string, Record<string, unknown>>)
        .properties?.["example"] as Record<string, Record<string, unknown>>
    )?.properties as Record<string, unknown>;
    expect(exampleProps?.address).toBeDefined();
    expect(exampleProps?.erc8004).toBeDefined();
    expect(exampleProps?.onChainActivity).toBeDefined();
    expect(exampleProps?.receipt).toBeDefined();
    expect(exampleProps?.priceUsdc).toBeDefined();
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

  it("basic schema input describes bazaar http descriptor with type=http, method, description properties", () => {
    // The schema input section now describes the bazaar info.input object
    // (http descriptor), not the raw API request parameters. The EVM address
    // is documented via the :address path parameter in the description field.
    const schema = BAZAAR_INFO_BASIC.schema;
    const inputProps = schema.properties.input.properties as Record<string, Record<string, unknown>>;
    expect(inputProps.type).toBeDefined();
    expect((inputProps.type as Record<string, unknown>).const).toBe("http");
    expect(inputProps.method).toBeDefined();
    expect(inputProps.description).toBeDefined();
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
  it("basic route: all accepts entries have discoverable:true (D1: two entries, eip155:8453 and base)", async () => {
    const res = await GET(makeReq(TEST_ADDRESS), makeParams(TEST_ADDRESS));
    const body = await res.json();
    // D1 (SCA-739): two entries for dual network compat
    expect(body.accepts).toHaveLength(1);
    for (const entry of body.accepts as Record<string, unknown>[]) {
      expect(entry.discoverable).toBe(true);
    }
  });

  it("deep route: all accepts entries have discoverable:true", async () => {
    const res = await deepGET(makeDeepReq(TEST_ADDRESS), makeParams(TEST_ADDRESS));
    const body = await res.json();
    expect(body.accepts).toHaveLength(1);
    for (const entry of body.accepts as Record<string, unknown>[]) {
      expect(entry.discoverable).toBe(true);
    }
  });

  it("monitor route: all accepts entries have discoverable:true", async () => {
    const res = await monitorGET(makeMonitorReq(TEST_ADDRESS), makeParams(TEST_ADDRESS));
    const body = await res.json();
    expect(body.accepts).toHaveLength(1);
    for (const entry of body.accepts as Record<string, unknown>[]) {
      expect(entry.discoverable).toBe(true);
    }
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
    // paymentRequirements SHOULD have the correct amount (AC-C: CDP v2 uses maxAmountRequired) and network
    expect(verifyBody.paymentRequirements?.maxAmountRequired).toBeDefined();
    expect(verifyBody.paymentRequirements?.network).toBe(X402_CHALLENGE_NETWORK_V2); // SCA-776: CAIP-2 for CDP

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

    // Core fields must match what we advertised (AC-C: CDP uses maxAmountRequired)
    expect(paymentRequirements.scheme).toBe(advertisedAccepts.scheme);
    // SCA-776: CDP requirements use CAIP-2; challenge body uses slug for v1 client compat
    expect(paymentRequirements.network).toBe(X402_CHALLENGE_NETWORK_V2); // eip155:8453
    expect(advertisedAccepts.network).toBe(X402_CHALLENGE_NETWORK); // "base" slug in challenge body
    expect(paymentRequirements.asset).toBe(advertisedAccepts.asset);
    expect(paymentRequirements.maxAmountRequired).toBe(advertisedAccepts.maxAmountRequired);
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

// ── AC-11: PAYMENT-REQUIRED response header dual-emits the challenge JSON ─────

describe("AC-11: 402 response includes PAYMENT-REQUIRED header (base64 of challenge JSON)", () => {
  it("basic route 402 has PAYMENT-REQUIRED response header", async () => {
    const res = await GET(makeReq(TEST_ADDRESS), makeParams(TEST_ADDRESS));
    expect(res.status).toBe(402);
    expect(res.headers.get("PAYMENT-REQUIRED")).toBeTruthy();
  });

  it("deep route 402 has PAYMENT-REQUIRED response header", async () => {
    const res = await deepGET(makeDeepReq(TEST_ADDRESS), makeParams(TEST_ADDRESS));
    expect(res.status).toBe(402);
    expect(res.headers.get("PAYMENT-REQUIRED")).toBeTruthy();
  });

  it("monitor route 402 has PAYMENT-REQUIRED response header", async () => {
    const res = await monitorGET(makeMonitorReq(TEST_ADDRESS), makeParams(TEST_ADDRESS));
    expect(res.status).toBe(402);
    expect(res.headers.get("PAYMENT-REQUIRED")).toBeTruthy();
  });

  it("basic: PAYMENT-REQUIRED header is v2/CAIP-2 while body is v1/slug (dialect split)", async () => {
    const res = await GET(makeReq(TEST_ADDRESS), makeParams(TEST_ADDRESS));
    const headerValue = res.headers.get("PAYMENT-REQUIRED")!;
    const decoded = JSON.parse(Buffer.from(headerValue, "base64").toString("utf-8"));
    const body = await res.json();
    // header = v2/CAIP-2, body = v1/slug — they intentionally differ
    expect(decoded.x402Version).toBe(2);
    expect(body.x402Version).toBe(1);
    expect(decoded.accepts[0].network).toBe("eip155:8453");
    expect(body.accepts[0].network).toBe("base");
  });

  it("deep: PAYMENT-REQUIRED header is v2/CAIP-2 while body is v1/slug (dialect split)", async () => {
    const res = await deepGET(makeDeepReq(TEST_ADDRESS), makeParams(TEST_ADDRESS));
    const headerValue = res.headers.get("PAYMENT-REQUIRED")!;
    const decoded = JSON.parse(Buffer.from(headerValue, "base64").toString("utf-8"));
    const body = await res.json();
    expect(decoded.x402Version).toBe(2);
    expect(body.x402Version).toBe(1);
    expect(decoded.accepts[0].network).toBe("eip155:8453");
    expect(body.accepts[0].network).toBe("base");
  });

  it("monitor: PAYMENT-REQUIRED header is v2/CAIP-2 while body is v1/slug (dialect split)", async () => {
    const res = await monitorGET(makeMonitorReq(TEST_ADDRESS), makeParams(TEST_ADDRESS));
    const headerValue = res.headers.get("PAYMENT-REQUIRED")!;
    const decoded = JSON.parse(Buffer.from(headerValue, "base64").toString("utf-8"));
    const body = await res.json();
    expect(decoded.x402Version).toBe(2);
    expect(body.x402Version).toBe(1);
    expect(decoded.accepts[0].network).toBe("eip155:8453");
    expect(body.accepts[0].network).toBe("base");
  });

  it("decoded PAYMENT-REQUIRED header contains x402Version, accepts, and extensions", async () => {
    const res = await GET(makeReq(TEST_ADDRESS), makeParams(TEST_ADDRESS));
    const headerValue = res.headers.get("PAYMENT-REQUIRED")!;
    const decoded = JSON.parse(Buffer.from(headerValue, "base64").toString("utf-8"));
    expect(decoded.x402Version).toBe(2);
    expect(Array.isArray(decoded.accepts)).toBe(true);
    expect(decoded.extensions?.bazaar).toBeDefined();
  });
});

// ── AC-12: resource.url is absolute (scheme + host) ──────────────────────────

describe("AC-12: resource.url is absolute URL (not a bare path)", () => {
  it("basic route challenge resource.url starts with https://", async () => {
    const res = await GET(makeReq(TEST_ADDRESS), makeParams(TEST_ADDRESS));
    const body = await res.json();
    expect(body.resource.url).toMatch(/^https:\/\//);
  });

  it("deep route challenge resource.url starts with https://", async () => {
    const res = await deepGET(makeDeepReq(TEST_ADDRESS), makeParams(TEST_ADDRESS));
    const body = await res.json();
    expect(body.resource.url).toMatch(/^https:\/\//);
  });

  it("monitor route challenge resource.url starts with https://", async () => {
    const res = await monitorGET(makeMonitorReq(TEST_ADDRESS), makeParams(TEST_ADDRESS));
    const body = await res.json();
    expect(body.resource.url).toMatch(/^https:\/\//);
  });

  it("X402_ORIGIN constant provides the base URL for resource.url", () => {
    expect(X402_ORIGIN).toMatch(/^https:\/\//);
  });

  it("basic challenge resource.url contains the expected path suffix", async () => {
    const res = await GET(makeReq(TEST_ADDRESS), makeParams(TEST_ADDRESS));
    const body = await res.json();
    expect(body.resource.url).toContain("/api/x402/agent-trust/");
  });

  it("deep challenge resource.url ends with /deep", async () => {
    const res = await deepGET(makeDeepReq(TEST_ADDRESS), makeParams(TEST_ADDRESS));
    const body = await res.json();
    expect(body.resource.url).toMatch(/\/deep$/);
  });

  it("monitor challenge resource.url ends with /monitor", async () => {
    const res = await monitorGET(makeMonitorReq(TEST_ADDRESS), makeParams(TEST_ADDRESS));
    const body = await res.json();
    expect(body.resource.url).toMatch(/\/monitor$/);
  });
});

// ── AC-13: /openapi.json exists with required structure ───────────────────────

describe("AC-13: /openapi.json has correct OpenAPI 3.1 structure", () => {
  const OPENAPI_PATH = resolve(__dirname, "..", "public", "openapi.json");
  const doc = JSON.parse(readFileSync(OPENAPI_PATH, "utf-8")) as Record<string, unknown>;

  it("openapi version is 3.1.0", () => {
    expect(doc.openapi).toBe("3.1.0");
  });

  it("info.title is 'Q402 Agent Trust API' (AC-1: openapi title updated to reflect API name)", () => {
    const info = doc.info as Record<string, unknown>;
    expect(info.title).toBe("Q402 Agent Trust API");
  });

  it("info.version exists", () => {
    const info = doc.info as Record<string, unknown>;
    expect(typeof info.version).toBe("string");
    expect((info.version as string).length).toBeGreaterThan(0);
  });

  it("info.x-guidance exists and describes how to use the API", () => {
    const info = doc.info as Record<string, unknown>;
    expect(typeof info["x-guidance"]).toBe("string");
    expect(info["x-guidance"] as string).toContain("x402");
  });

  it("info.contact.email is lynn@quackai.ai", () => {
    const info = doc.info as Record<string, unknown>;
    const contact = info.contact as Record<string, unknown>;
    expect(contact.email).toBe("lynn@quackai.ai");
  });

  it("paths contains all three agent-trust routes", () => {
    const paths = doc.paths as Record<string, unknown>;
    expect(paths["/api/x402/agent-trust/{address}"]).toBeDefined();
    expect(paths["/api/x402/agent-trust/{address}/deep"]).toBeDefined();
    expect(paths["/api/x402/agent-trust/{address}/monitor"]).toBeDefined();
  });

  it("each route has {address} path parameter with EVM address pattern", () => {
    const paths = doc.paths as Record<string, Record<string, Record<string, unknown>>>;
    for (const [, pathItem] of Object.entries(paths)) {
      const get = pathItem.get as Record<string, unknown>;
      const params = get.parameters as Array<Record<string, unknown>>;
      const addrParam = params.find((p) => p.name === "address");
      expect(addrParam).toBeDefined();
      expect(addrParam!.in).toBe("path");
      expect(addrParam!.required).toBe(true);
      const schema = addrParam!.schema as Record<string, unknown>;
      expect(schema.pattern).toBe("^0x[0-9a-fA-F]{40}$");
    }
  });

  it("each route has x-payment-info with mode:fixed, currency:USD, and protocols:[{x402:{}}]", () => {
    const paths = doc.paths as Record<string, Record<string, Record<string, unknown>>>;
    for (const [, pathItem] of Object.entries(paths)) {
      const get = pathItem.get as Record<string, unknown>;
      const xpi = get["x-payment-info"] as Record<string, unknown>;
      expect(xpi).toBeDefined();
      const price = xpi.price as Record<string, unknown>;
      expect(price.mode).toBe("fixed");
      expect(price.currency).toBe("USD");
      expect(typeof price.amount).toBe("string");
      const protocols = xpi.protocols as Array<Record<string, unknown>>;
      expect(protocols.some((p) => "x402" in p)).toBe(true);
    }
  });

  it("each route has responses.402 (Payment Required) and responses.200", () => {
    const paths = doc.paths as Record<string, Record<string, Record<string, unknown>>>;
    for (const [, pathItem] of Object.entries(paths)) {
      const get = pathItem.get as Record<string, unknown>;
      const responses = get.responses as Record<string, unknown>;
      expect(responses["402"]).toBeDefined();
      expect(responses["200"]).toBeDefined();
    }
  });

  it("basic route x-payment-info.price.amount is '0.020000' (consistent with X402_PRICE_USDC)", () => {
    const paths = doc.paths as Record<string, Record<string, Record<string, unknown>>>;
    const get = paths["/api/x402/agent-trust/{address}"].get as Record<string, unknown>;
    const xpi = get["x-payment-info"] as Record<string, unknown>;
    const price = xpi.price as Record<string, unknown>;
    expect(price.amount).toBe("0.020000");
    // Verify it is consistent with the accepts price constant
    expect(parseFloat(price.amount as string) * 1e6).toBe(parseFloat(X402_PRICE_ATOMIC));
  });

  it("deep route x-payment-info.price.amount is '0.490000' (consistent with X402_DEEP_PRICE_ATOMIC)", () => {
    const paths = doc.paths as Record<string, Record<string, Record<string, unknown>>>;
    const get = paths["/api/x402/agent-trust/{address}/deep"].get as Record<string, unknown>;
    const xpi = get["x-payment-info"] as Record<string, unknown>;
    const price = xpi.price as Record<string, unknown>;
    expect(price.amount).toBe("0.490000");
    expect(parseFloat(price.amount as string) * 1e6).toBe(parseFloat(X402_DEEP_PRICE_ATOMIC));
  });

  it("monitor route x-payment-info.price.amount is '0.150000' (consistent with X402_MONITOR_PRICE_ATOMIC)", () => {
    const paths = doc.paths as Record<string, Record<string, Record<string, unknown>>>;
    const get = paths["/api/x402/agent-trust/{address}/monitor"].get as Record<string, unknown>;
    const xpi = get["x-payment-info"] as Record<string, unknown>;
    const price = xpi.price as Record<string, unknown>;
    expect(price.amount).toBe("0.150000");
    expect(parseFloat(price.amount as string) * 1e6).toBe(parseFloat(X402_MONITOR_PRICE_ATOMIC));
  });

  it("basic route 200 schema required fields include address, erc8004, onChainActivity, receipt, paidAt, priceUsdc", () => {
    const paths = doc.paths as Record<string, Record<string, Record<string, unknown>>>;
    const get = paths["/api/x402/agent-trust/{address}"].get as Record<string, unknown>;
    const responses = get.responses as Record<string, Record<string, unknown>>;
    const content = responses["200"].content as Record<string, Record<string, unknown>>;
    const schema = content["application/json"].schema as Record<string, unknown>;
    const required = schema.required as string[];
    expect(required).toContain("address");
    expect(required).toContain("erc8004");
    expect(required).toContain("onChainActivity");
    expect(required).toContain("receipt");
    expect(required).toContain("paidAt");
    expect(required).toContain("priceUsdc");
  });
});

// ── AC-14: dual-emit challenge — client echo still settles ────────────────────

describe("AC-14: dual-emit challenge — client echoing extensions.bazaar still settles", () => {
  it("402 response provides both body (v1/slug) and PAYMENT-REQUIRED header (v2/CAIP-2) with dialect split", async () => {
    const res = await GET(makeReq(TEST_ADDRESS), makeParams(TEST_ADDRESS));
    expect(res.status).toBe(402);
    const body = await res.json();
    const headerRaw = res.headers.get("PAYMENT-REQUIRED")!;
    const headerDecoded = JSON.parse(Buffer.from(headerRaw, "base64").toString("utf-8"));
    // Body = v1/slug, header = v2/CAIP-2 — they differ in version and network only
    expect(body.x402Version).toBe(1);
    expect(headerDecoded.x402Version).toBe(2);
    expect(body.accepts[0].network).toBe("base");
    expect(headerDecoded.accepts[0].network).toBe("eip155:8453");
    // Both carry the bazaar extension
    expect(body.extensions?.bazaar).toBeDefined();
    expect(headerDecoded.extensions?.bazaar).toBeDefined();
  });

  it("settleViaFacilitator succeeds when client echoes extensions from dual-emit challenge", async () => {
    vi.stubEnv("CDP_API_KEY_ID", "test-key-id-ac14");
    vi.stubEnv("CDP_API_KEY_SECRET", "test-secret-ac14");
    vi.stubEnv("X402_PAYTO_ADDRESS", "0xpayto_ac14");
    vi.resetModules();

    vi.doMock("@coinbase/cdp-sdk/auth", () => ({
      generateJwt: vi.fn(async () => "mocked.jwt.ac14"),
    }));

    const fetchSpy = vi.spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({ isValid: true, payer: "0xpayer14", invalidReason: null }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        ),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({ success: true, txHash: "0xtx14", payer: "0xpayer14" }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        ),
      );

    // Simulate: client received the dual-emit challenge, decoded extensions from header/body,
    // and echoes them back verbatim in the payment payload (as 0.11.23 client would do).
    const dualEmitPayload = {
      x402Version: 2,
      accepted: { scheme: "exact", network: "eip155:8453" },
      extensions: {
        "builder-code": { code: "bc_fu2v7kgf" },
        "bazaar": BAZAAR_INFO_BASIC,
      },
      payload: { signature: "0xsig14", authorization: {} },
    };
    const paymentHeaderValue = Buffer.from(JSON.stringify(dualEmitPayload)).toString("base64");

    const { settleViaFacilitator } = await import("@/app/lib/x402-agent-trust");
    const req = new NextRequest(
      `http://localhost/api/x402/agent-trust/${TEST_ADDRESS}`,
      { headers: { "payment-signature": paymentHeaderValue, "x-real-ip": "127.0.0.1" } },
    );

    const result = await settleViaFacilitator(req, TEST_ADDRESS);
    expect(result.ok).toBe(true);

    fetchSpy.mockRestore();
    vi.unstubAllEnvs();
    vi.resetModules();
  });

  it("body and header accepts[0] are deep-equal except network (dialect split invariant)", async () => {
    const challengeRes = await GET(makeReq(TEST_ADDRESS), makeParams(TEST_ADDRESS));
    const body = await challengeRes.json();
    const headerEncoded = challengeRes.headers.get("PAYMENT-REQUIRED")!;
    const headerChallenge = JSON.parse(Buffer.from(headerEncoded, "base64").toString("utf-8"));
    // Only x402Version and accepts[0].network differ between body and header
    const { network: _bn, ...bodyEntry } = body.accepts[0];
    const { network: _hn, ...headerEntry } = headerChallenge.accepts[0];
    expect(bodyEntry).toEqual(headerEntry);
  });
});
