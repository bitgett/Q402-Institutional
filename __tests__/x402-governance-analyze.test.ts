/**
 * x402-governance-analyze.test.ts
 *
 * Unit tests for POST /api/x402/governance/analyze.
 *
 * Coverage:
 *   AC-1: no payment header => 402, x402Version:2, exact scheme, amount:50000, network:eip155:8453
 *   AC-2: payment-signature and x-payment headers both accepted
 *   AC-3: settle failure => re-issue 402, never return 200
 *   AC-7: pre-settle validation: missing proposal, bad weights, bad body, customPrompt+weights conflict
 *   AC-7: settle NOT called for any invalid input (facilitator mock verified)
 *   AC-8: cache hit returns cached:true; cache miss returns cached:false
 *   AC-8-fp: different weight configs produce different fingerprints - no cross-buyer cache hit
 *   AC-9: logGovernanceAnalysisCall called on successful settle
 *   AC-14: engine failure after settle → paid:true + receipt + engine_failed audit
 */

import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

// ── KV mock ───────────────────────────────────────────────────────────────────

const kvStore = new Map<string, unknown>();
vi.mock("@vercel/kv", () => ({
  kv: {
    get: vi.fn(async (key: string) => kvStore.get(key) ?? null),
    set: vi.fn(async (key: string, value: unknown) => { kvStore.set(key, value); return "OK"; }),
    lpush: vi.fn(async () => 1),
    expire: vi.fn(async () => 1),
    del: vi.fn(async () => 1),
    srem: vi.fn(async () => 1),
    smembers: vi.fn(async () => []),
    sadd: vi.fn(async () => 1),
  },
}));

// ── DAO ingestion mock ────────────────────────────────────────────────────────

const mockProposal = {
  dao: "uniswap",
  proposalId: "QmTest123",
  title: "Test Proposal",
  body: "This is a detailed proposal body for testing purposes.",
  state: "closed" as const,
  startTime: 1000000,
  endTime: 1100000,
  choices: ["For", "Against", "Abstain"],
  url: "https://snapshot.org/#/QmTest123",
  sources: [{ type: "snapshot", url: "https://hub.snapshot.org/graphql", fetchedAt: "2026-09-07T00:00:00.000Z" }],
};

vi.mock("@/app/lib/dao-ingestion", () => ({
  getProposal: vi.fn(async (dao: string, proposalId: string) => {
    if (dao === "aerodrome") {
      return {
        ok: false,
        dao,
        proposalId,
        sourceUrl: "https://aerodrome.finance/governance",
        reason: "Aerodrome uses a ve(3,3) gauge-weight voting model with no text proposal system.",
      };
    }
    if (proposalId === "notfound") {
      return {
        ok: false,
        dao,
        proposalId,
        sourceUrl: "",
        reason: "Snapshot proposal not found or could not be fetched: proposal notfound not found on Snapshot",
      };
    }
    return { ok: true, proposal: { ...mockProposal, dao, proposalId } };
  }),
}));

// ── Governance engine mock ────────────────────────────────────────────────────

const mockEngineResult = {
  vote_choice: "For",
  final_reasoning: "Strong alignment with protocol goals.",
  dimensions: [
    { name: "Impact", rating: "Good", justification: "Clear impact." },
    { name: "Feasibility & Alignment", rating: "Excellent", justification: "Aligns well." },
    { name: "Value & Sustainability", rating: "Good", justification: "Sustainable." },
    { name: "Innovation & Differentiation", rating: "Adequate", justification: "Incremental." },
    { name: "Risk & Mitigation", rating: "Good", justification: "Risks mitigated." },
  ],
};

vi.mock("@/app/lib/governance-engine/engine", () => ({
  analyzeProposal: vi.fn(async () => ({ ok: true, result: mockEngineResult })),
}));

// ── x402-agent-trust mock ─────────────────────────────────────────────────────
// vi.mock is hoisted so we cannot reference outer variables inside the factory.
// We export vi.fn() stubs; tests interact via vi.mocked(importedFn).

vi.mock("@/app/lib/x402-agent-trust", () => ({
  hasX402Payment: vi.fn((req: NextRequest) =>
    !!(req.headers.get("payment-signature") || req.headers.get("x-payment"))
  ),
  buildGovernanceChallenge: vi.fn((req: NextRequest, settleError?: string) => {
    const body = JSON.stringify({
      x402Version: 2,
      error: settleError ?? "payment required",
      resource: { url: "https://q402.quackai.ai/api/x402/governance/analyze", description: "Paid API that reads a full DAO proposal and returns a structured voting recommendation with reasons.", mimeType: "application/json", serviceName: "Quack AI" },
      accepts: [{
        scheme: "exact",
        network: "eip155:8453",
        asset: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913",
        amount: "50000",
        payTo: "0xpayto",
        maxTimeoutSeconds: 300,
        extra: { name: "USD Coin", version: "2" },
        discoverable: true,
      }],
    });
    return new Response(body, {
      status: 402,
      headers: { "Content-Type": "application/json", "PAYMENT-REQUIRED": Buffer.from(body).toString("base64") },
    });
  }),
  settleViaFacilitator: vi.fn(async () => ({ ok: true, txHash: "0xabc", payer: "0xpayer" })),
  logGovernanceAnalysisCall: vi.fn(async () => undefined),
  logGovernanceEngineFailure: vi.fn(async () => undefined),
  newGovernanceReceiptId: vi.fn(() => "gov_testreceipt"),
  X402_GOVERNANCE_PRICE_USDC: 0.05,
  BAZAAR_INFO_GOVERNANCE: {
    info: {
      input: { type: "http", method: "POST", description: "Paid API that reads a full DAO proposal and returns a structured voting recommendation with reasons." },
      output: { type: "json", example: {} },
      price: "50000",
    },
    schema: { $schema: "http://json-schema.org/draft-07/schema#", properties: {} },
  },
}));

// ── Import route AFTER mocks ──────────────────────────────────────────────────

import { POST } from "@/app/api/x402/governance/analyze/route";
import { settleViaFacilitator, logGovernanceAnalysisCall, logGovernanceEngineFailure } from "@/app/lib/x402-agent-trust";
import { getProposal } from "@/app/lib/dao-ingestion";
import { analyzeProposal } from "@/app/lib/governance-engine/engine";
import { computeInputFingerprint } from "@/app/lib/governance-cache";

// ── Helpers ───────────────────────────────────────────────────────────────────

function makeReq(body: unknown, headers: Record<string, string> = {}): NextRequest {
  return new NextRequest("https://q402.quackai.ai/api/x402/governance/analyze", {
    method: "POST",
    headers: { "Content-Type": "application/json", ...headers },
    body: JSON.stringify(body),
  });
}

const VALID_WEIGHTS_BODY = {
  dao: "uniswap",
  proposalId: "QmTest123",
  Risk_Control: 50,
  Decentralization: 50,
  Sustainability: 50,
  Community_Impact: 50,
};

const PAYMENT_HEADER = { "payment-signature": "dGVzdA==" };

// ── Tests ─────────────────────────────────────────────────────────────────────

describe("POST /api/x402/governance/analyze", () => {
  beforeEach(() => {
    kvStore.clear();
    vi.clearAllMocks();
    // Default: settle succeeds
    vi.mocked(settleViaFacilitator).mockResolvedValue({ ok: true, txHash: "0xabc", payer: "0xpayer" });
  });

  // AC-1: no payment header → 402
  it("AC-1: returns 402 with x402 challenge when no payment header", async () => {
    const req = makeReq({});
    const res = await POST(req);
    expect(res.status).toBe(402);
    const data = await res.json() as Record<string, unknown>;
    expect(data["x402Version"]).toBe(2);
    const accepts = data["accepts"] as Array<Record<string, unknown>>;
    expect(accepts[0]["scheme"]).toBe("exact");
    expect(accepts[0]["network"]).toBe("eip155:8453");
    expect(accepts[0]["amount"]).toBe("50000");
    expect(res.headers.get("PAYMENT-REQUIRED")).toBeTruthy();
  });

  // AC-1: empty body with no payment → 402 (discovery probe)
  it("AC-1: empty body with no payment returns 402 (discovery probe)", async () => {
    const req = new NextRequest("https://q402.quackai.ai/api/x402/governance/analyze", {
      method: "POST",
      headers: {},
      body: null,
    });
    const res = await POST(req);
    expect(res.status).toBe(402);
  });

  // AC-2: payment-signature header accepted
  it("AC-2: payment-signature header is accepted", async () => {
    const req = makeReq(VALID_WEIGHTS_BODY, { "payment-signature": "dGVzdA==" });
    const res = await POST(req);
    expect(res.status).toBe(200);
  });

  // AC-2: x-payment header (v1 legacy) accepted
  it("AC-2: x-payment header is accepted (v1 legacy)", async () => {
    const req = makeReq(VALID_WEIGHTS_BODY, { "x-payment": "dGVzdA==" });
    const res = await POST(req);
    expect(res.status).toBe(200);
  });

  // AC-3: settle failure → re-issue 402, never 200
  it("AC-3: settle failure returns 402, never 200", async () => {
    vi.mocked(settleViaFacilitator).mockResolvedValueOnce(
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      { ok: false, status: 402, error: "invalid payment" } as any,
    );
    const req = makeReq(VALID_WEIGHTS_BODY, PAYMENT_HEADER);
    const res = await POST(req);
    expect(res.status).toBe(402);
  });

  // AC-7: missing both dao+proposalId and Proposal_Content → 400, no settle
  it("AC-7: missing proposal ref and content → 400, settle not called", async () => {
    const req = makeReq({ Risk_Control: 50, Decentralization: 50, Sustainability: 50, Community_Impact: 50 }, PAYMENT_HEADER);
    const res = await POST(req);
    expect(res.status).toBe(400);
    expect(settleViaFacilitator).not.toHaveBeenCalled();
  });

  // AC-7: invalid JSON → 400, no settle
  it("AC-7: invalid JSON → 400, settle not called", async () => {
    const req = new NextRequest("https://q402.quackai.ai/api/x402/governance/analyze", {
      method: "POST",
      headers: { "Content-Type": "application/json", "payment-signature": "dGVzdA==" },
      body: "not-json",
    });
    const res = await POST(req);
    expect(res.status).toBe(400);
    expect(settleViaFacilitator).not.toHaveBeenCalled();
  });

  // AC-7: non-existent proposal → 422, no settle
  it("AC-7: non-existent proposalId → 422, settle not called", async () => {
    const req = makeReq(
      { dao: "uniswap", proposalId: "notfound", Risk_Control: 50, Decentralization: 50, Sustainability: 50, Community_Impact: 50 },
      PAYMENT_HEADER,
    );
    const res = await POST(req);
    expect(res.status).toBe(422);
    expect(settleViaFacilitator).not.toHaveBeenCalled();
  });

  // AC-7: aerodrome → 422, no settle
  it("AC-7: aerodrome (unsupported DAO) → 422, settle not called", async () => {
    const req = makeReq(
      { dao: "aerodrome", proposalId: "0xabc", Risk_Control: 50, Decentralization: 50, Sustainability: 50, Community_Impact: 50 },
      PAYMENT_HEADER,
    );
    const res = await POST(req);
    expect(res.status).toBe(422);
    expect(settleViaFacilitator).not.toHaveBeenCalled();
  });

  // AC-7: out-of-range weight → 400, no settle
  it("AC-7: out-of-range weight → 400, settle not called", async () => {
    const req = makeReq(
      { dao: "uniswap", proposalId: "QmTest123", Risk_Control: 150, Decentralization: 50, Sustainability: 50, Community_Impact: 50 },
      PAYMENT_HEADER,
    );
    const res = await POST(req);
    expect(res.status).toBe(400);
    expect(settleViaFacilitator).not.toHaveBeenCalled();
  });

  // AC-7: non-integer weight → 400, no settle
  it("AC-7: non-integer weight → 400, settle not called", async () => {
    const req = makeReq(
      { dao: "uniswap", proposalId: "QmTest123", Risk_Control: 50.5, Decentralization: 50, Sustainability: 50, Community_Impact: 50 },
      PAYMENT_HEADER,
    );
    const res = await POST(req);
    expect(res.status).toBe(400);
    expect(settleViaFacilitator).not.toHaveBeenCalled();
  });

  // AC-7: customPrompt and weights mutually exclusive → 400, no settle
  it("AC-7: customPrompt + weights → 400, settle not called", async () => {
    const req = makeReq(
      { dao: "uniswap", proposalId: "QmTest123", customPrompt: "vote for", Risk_Control: 50, Decentralization: 50, Sustainability: 50, Community_Impact: 50 },
      PAYMENT_HEADER,
    );
    const res = await POST(req);
    expect(res.status).toBe(400);
    expect(settleViaFacilitator).not.toHaveBeenCalled();
  });

  // AC-8: cache miss → engine runs, cached:false returned
  it("AC-8: cache miss → engine runs, cached:false in response", async () => {
    const req = makeReq(VALID_WEIGHTS_BODY, PAYMENT_HEADER);
    const res = await POST(req);
    expect(res.status).toBe(200);
    const data = await res.json() as Record<string, unknown>;
    expect(data["cached"]).toBe(false);
    expect(data["vote_choice"]).toBe("For");
    expect(data["receipt"]).toMatch(/^gov_/);
  });

  // AC-8: cache hit → returns cached:true + cacheFingerprint
  it("AC-8: cache hit → cached:true with fingerprinted key", async () => {
    // Pre-populate cache using the fingerprinted key structure
    const fp = computeInputFingerprint({ Risk_Control: 50, Decentralization: 50, Sustainability: 50, Community_Impact: 50 });
    kvStore.set(`x402:governance:uniswap:QmTest123:${fp}`, mockEngineResult);

    const req = makeReq(VALID_WEIGHTS_BODY, PAYMENT_HEADER);
    const res = await POST(req);
    expect(res.status).toBe(200);
    const data = await res.json() as Record<string, unknown>;
    expect(data["cached"]).toBe(true);
    expect(data["vote_choice"]).toBe("For");
    expect(data["cacheFingerprint"]).toBe(fp);
  });

  // AC-8-fp: different weight configs → different fingerprints → two separate engine calls
  it("AC-8-fp: different weight configs use different cache keys, engine runs twice", async () => {
    const bodyA = { dao: "uniswap", proposalId: "QmTest123", Risk_Control: 50, Decentralization: 50, Sustainability: 50, Community_Impact: 50 };
    const bodyB = { dao: "uniswap", proposalId: "QmTest123", Risk_Control: 80, Decentralization: 20, Sustainability: 40, Community_Impact: 60 };

    const fpA = computeInputFingerprint({ Risk_Control: 50, Decentralization: 50, Sustainability: 50, Community_Impact: 50 });
    const fpB = computeInputFingerprint({ Risk_Control: 80, Decentralization: 20, Sustainability: 40, Community_Impact: 60 });
    expect(fpA).not.toBe(fpB);

    // First buyer with conservative weights
    const resA = await POST(makeReq(bodyA, PAYMENT_HEADER));
    expect(resA.status).toBe(200);
    const dataA = await resA.json() as Record<string, unknown>;
    expect(dataA["cached"]).toBe(false);

    // Second buyer with different weights on same proposal - must not hit A's cache
    const resB = await POST(makeReq(bodyB, PAYMENT_HEADER));
    expect(resB.status).toBe(200);
    const dataB = await resB.json() as Record<string, unknown>;
    expect(dataB["cached"]).toBe(false);

    // Engine should have been called twice (once per buyer)
    expect(vi.mocked(analyzeProposal)).toHaveBeenCalledTimes(2);
  });

  // AC-8-fp: same weights → cache hit on second call
  it("AC-8-fp: same weight config on second call returns cached:true", async () => {
    // First call: cache miss, engine runs, result cached (proposal state is "closed")
    const res1 = await POST(makeReq(VALID_WEIGHTS_BODY, PAYMENT_HEADER));
    expect((await res1.json() as Record<string, unknown>)["cached"]).toBe(false);

    // Second call: same weights → fingerprint matches → cache hit
    const res2 = await POST(makeReq(VALID_WEIGHTS_BODY, PAYMENT_HEADER));
    expect(res2.status).toBe(200);
    const data2 = await res2.json() as Record<string, unknown>;
    expect(data2["cached"]).toBe(true);
    // Engine should have only been called once (first call only)
    expect(vi.mocked(analyzeProposal)).toHaveBeenCalledTimes(1);
  });

  // AC-9: successful settle → logGovernanceAnalysisCall called
  it("AC-9: kv.lpush called for stats on paid call", async () => {
    const req = makeReq(VALID_WEIGHTS_BODY, PAYMENT_HEADER);
    await POST(req);
    expect(logGovernanceAnalysisCall).toHaveBeenCalledWith("0xpayer", "0xabc");
  });

  // AC-14: engine failure after settle → 503 with paid:true + receipt + engine_failed audit
  it("AC-14: engine failure after settle → response contains paid/receipt/txHash/priceUsdc", async () => {
    vi.mocked(analyzeProposal).mockResolvedValueOnce(
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      { ok: false, status: 503, error: { error: "AI service unavailable", code: "ENGINE_ERROR" } } as any,
    );
    const req = makeReq(VALID_WEIGHTS_BODY, PAYMENT_HEADER);
    const res = await POST(req);
    expect(res.status).toBe(503);
    const data = await res.json() as Record<string, unknown>;
    expect(data["paid"]).toBe(true);
    expect(data["receipt"]).toMatch(/^gov_/);
    expect(data["txHash"]).toBe("0xabc");
    expect(data["priceUsdc"]).toBe(0.05);
    expect(typeof data["message"]).toBe("string");
  });

  it("AC-14: engine failure after settle → logGovernanceEngineFailure called with engine_failed", async () => {
    vi.mocked(analyzeProposal).mockResolvedValueOnce(
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      { ok: false, status: 503, error: { error: "AI service unavailable", code: "ENGINE_ERROR" } } as any,
    );
    const req = makeReq(VALID_WEIGHTS_BODY, PAYMENT_HEADER);
    await POST(req);
    // logGovernanceEngineFailure must be called with payer, txHash, receiptId
    expect(logGovernanceEngineFailure).toHaveBeenCalledWith("0xpayer", "0xabc", "gov_testreceipt");
  });

  // AC-6: Proposal_Content direct mode (no dao/proposalId)
  it("AC-6: accepts direct Proposal_Content without dao/proposalId", async () => {
    const req = makeReq(
      {
        Proposal_Content: "A governance proposal about something important.",
        Risk_Control: 50,
        Decentralization: 50,
        Sustainability: 50,
        Community_Impact: 50,
      },
      PAYMENT_HEADER,
    );
    const res = await POST(req);
    expect(res.status).toBe(200);
    // getProposal should NOT have been called in this mode
    expect(getProposal).not.toHaveBeenCalled();
  });

  // AC-7: Proposal_Content direct mode with missing weights → 400, no settle
  it("AC-7: direct content mode with missing weights → 400, no settle", async () => {
    const req = makeReq(
      { Proposal_Content: "A proposal.", Risk_Control: 50, Decentralization: 50 },
      PAYMENT_HEADER,
    );
    const res = await POST(req);
    expect(res.status).toBe(400);
    expect(settleViaFacilitator).not.toHaveBeenCalled();
  });

  // customPrompt mode works without weights
  it("customPrompt mode works without weights", async () => {
    const req = makeReq(
      { dao: "uniswap", proposalId: "QmTest123", customPrompt: "Analyze this proposal as a conservative voter." },
      PAYMENT_HEADER,
    );
    const res = await POST(req);
    expect(res.status).toBe(200);
    const data = await res.json() as Record<string, unknown>;
    expect(data["cached"]).toBe(false);
  });
});
