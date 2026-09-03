/**
 * Governance Analysis Engine — unit tests
 *
 * AC-1: Input validation (weights, customPrompt, mutual exclusion)
 * AC-2: Output schema enforcement
 * AC-3: No regex JSON extraction (structural — grep guard in PR description)
 * AC-4: Failure semantics — structured error on LLM failure, no fake success
 */

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

// --------------------------------------------------------------------------
// Mock Anthropic SDK before any engine imports
// --------------------------------------------------------------------------

const mockMessagesCreate = vi.fn();

vi.mock("@anthropic-ai/sdk", () => {
  class MockAnthropic {
    messages = { create: mockMessagesCreate };
    static APIError = class APIError extends Error {
      status: number;
      constructor(status: number, _body: unknown, message: string) {
        super(message);
        this.status = status;
        this.name = "APIError";
      }
    };
  }
  return { default: MockAnthropic, ...MockAnthropic };
});

// --------------------------------------------------------------------------
// Helpers
// --------------------------------------------------------------------------

function makeToolUseResponse(toolInput: object) {
  return {
    id: "msg_test",
    type: "message",
    role: "assistant",
    content: [
      {
        type: "tool_use",
        id: "tu_test",
        name: "submit_vote_analysis",
        input: toolInput,
      },
    ],
    model: "claude-sonnet-4-6",
    stop_reason: "tool_use",
    stop_sequence: null,
    usage: { input_tokens: 100, output_tokens: 200 },
  };
}

const FOR_RESULT = {
  vote_choice: "For",
  final_reasoning: "Strong community benefit with acceptable risk profile.",
  dimensions: [
    { name: "Impact", rating: "Excellent", justification: "High ecosystem impact." },
    { name: "Feasibility & Alignment", rating: "Good", justification: "Technically sound." },
    { name: "Value & Sustainability", rating: "Good", justification: "Creates durable value." },
    { name: "Innovation & Differentiation", rating: "Adequate", justification: "Incremental improvement." },
    { name: "Risk & Mitigation", rating: "Good", justification: "Risks well-mitigated." },
  ],
};

const AGAINST_RESULT = {
  vote_choice: "Against",
  final_reasoning: "Insufficient risk mitigation for proposed changes.",
  dimensions: [
    { name: "Impact", rating: "Adequate", justification: "Limited positive impact." },
    { name: "Feasibility & Alignment", rating: "Poor", justification: "Misaligned with roadmap." },
    { name: "Value & Sustainability", rating: "Poor", justification: "Unsustainable incentives." },
    { name: "Innovation & Differentiation", rating: "Adequate", justification: "Minor differentiation." },
    { name: "Risk & Mitigation", rating: "Poor", justification: "High risk, weak mitigations." },
  ],
};

const ABSTAIN_RESULT = {
  vote_choice: "Abstain",
  final_reasoning: "Highly contested tradeoffs; insufficient information to decide.",
  dimensions: [
    { name: "Impact", rating: "Adequate", justification: "Uncertain impact." },
    { name: "Feasibility & Alignment", rating: "Adequate", justification: "Partially aligned." },
    { name: "Value & Sustainability", rating: "Adequate", justification: "Value unclear." },
    { name: "Innovation & Differentiation", rating: "Good", justification: "Novel approach." },
    { name: "Risk & Mitigation", rating: "Adequate", justification: "Moderate risk." },
  ],
};

// --------------------------------------------------------------------------
// analyzeProposal unit tests (engine.ts)
// --------------------------------------------------------------------------

describe("analyzeProposal", () => {
  beforeEach(() => {
    process.env.ANTHROPIC_API_KEY = "test-key";
    process.env.GOVERNANCE_MODEL = "claude-sonnet-4-6";
    mockMessagesCreate.mockReset();
  });

  afterEach(() => {
    vi.clearAllMocks();
  });

  // AC-1: weighted mode → For
  it("returns For result with preset weights", async () => {
    const { analyzeProposal } = await import("@/app/lib/governance-engine/engine");
    mockMessagesCreate.mockResolvedValueOnce(makeToolUseResponse(FOR_RESULT));

    const r = await analyzeProposal({
      Risk_Control: 80,
      Decentralization: 70,
      Sustainability: 60,
      Community_Impact: 90,
      Proposal_Content: "Proposal A: Increase protocol reserves by 5% to improve resilience.",
    });

    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.result.vote_choice).toBe("For");
      expect(r.result.dimensions).toHaveLength(5);
      expect(r.result.final_reasoning.length).toBeGreaterThan(0);
    }
  });

  // AC-1: customPrompt mode → Against
  it("returns Against result with customPrompt", async () => {
    const { analyzeProposal } = await import("@/app/lib/governance-engine/engine");
    mockMessagesCreate.mockResolvedValueOnce(makeToolUseResponse(AGAINST_RESULT));

    const r = await analyzeProposal({
      Proposal_Content: "Proposal B: Reduce quorum threshold from 10% to 2%.",
      customPrompt: "You are a risk-conservative governance analyst.",
    });

    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.result.vote_choice).toBe("Against");
      expect(r.result.dimensions).toHaveLength(5);
    }
  });

  // AC-2: Abstain case
  it("returns Abstain result", async () => {
    const { analyzeProposal } = await import("@/app/lib/governance-engine/engine");
    mockMessagesCreate.mockResolvedValueOnce(makeToolUseResponse(ABSTAIN_RESULT));

    const r = await analyzeProposal({
      Risk_Control: 50,
      Decentralization: 50,
      Sustainability: 50,
      Community_Impact: 50,
      Proposal_Content: "Proposal C: Highly controversial governance restructuring.",
    });

    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.result.vote_choice).toBe("Abstain");
      expect(r.result.dimensions).toHaveLength(5);
    }
  });

  // AC-2: Schema enforcement — all 5 dimensions present with correct field shapes
  it("result has exactly 5 dimensions with correct schema", async () => {
    const { analyzeProposal } = await import("@/app/lib/governance-engine/engine");
    mockMessagesCreate.mockResolvedValueOnce(makeToolUseResponse(FOR_RESULT));

    const r = await analyzeProposal({
      Risk_Control: 75,
      Decentralization: 75,
      Sustainability: 75,
      Community_Impact: 75,
      Proposal_Content: "Proposal: Add new chain support.",
    });

    expect(r.ok).toBe(true);
    if (r.ok) {
      const { dimensions, vote_choice, final_reasoning } = r.result;
      expect(["For", "Against", "Abstain"]).toContain(vote_choice);
      expect(typeof final_reasoning).toBe("string");
      expect(final_reasoning.length).toBeGreaterThan(0);
      expect(dimensions).toHaveLength(5);

      const expectedNames = [
        "Impact",
        "Feasibility & Alignment",
        "Value & Sustainability",
        "Innovation & Differentiation",
        "Risk & Mitigation",
      ];
      const gotNames = dimensions.map((d) => d.name);
      for (const name of expectedNames) {
        expect(gotNames).toContain(name);
      }
      for (const d of dimensions) {
        expect(["Poor", "Adequate", "Good", "Excellent"]).toContain(d.rating);
        expect(typeof d.justification).toBe("string");
        expect(d.justification.length).toBeGreaterThan(0);
      }
    }
  });

  // AC-4: LLM network failure → structured error, not fake success
  it("returns structured error on API network failure", async () => {
    const { analyzeProposal } = await import("@/app/lib/governance-engine/engine");
    mockMessagesCreate.mockRejectedValue(new Error("ECONNREFUSED"));

    const r = await analyzeProposal({
      Risk_Control: 50,
      Decentralization: 50,
      Sustainability: 50,
      Community_Impact: 50,
      Proposal_Content: "Proposal: Test failure handling.",
    });

    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.error.code).toBe("CLAUDE_UNAVAILABLE");
      expect(r.error.error.length).toBeGreaterThan(0);
      expect(r.status).toBeGreaterThanOrEqual(500);
      // Must not return a fake "high traffic" message
      expect(r.error.error).not.toMatch(/high traffic/i);
    }
  });

  // AC-4: Anthropic 503 → structured error with retry exhaustion
  it("returns structured error after retrying on 503", async () => {
    const { analyzeProposal } = await import("@/app/lib/governance-engine/engine");
    const Anthropic = (await import("@anthropic-ai/sdk")).default;
    const apiErr = new (Anthropic as unknown as { APIError: new (status: number, body: unknown, message: string) => Error }).APIError(
      503,
      {},
      "Service unavailable",
    );
    // @ts-expect-error mock status
    (apiErr as unknown as { status: number }).status = 503;
    mockMessagesCreate.mockRejectedValue(apiErr);

    const r = await analyzeProposal({
      Risk_Control: 50,
      Decentralization: 50,
      Sustainability: 50,
      Community_Impact: 50,
      Proposal_Content: "Proposal: Test 503 retry.",
    });

    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.error.code).toBe("CLAUDE_UNAVAILABLE");
      expect(r.status).toBeGreaterThanOrEqual(500);
    }
  });

  // AC-7: Missing API key → config error (not a fake success)
  it("returns config error when ANTHROPIC_API_KEY is missing", async () => {
    delete process.env.ANTHROPIC_API_KEY;
    const { analyzeProposal } = await import("@/app/lib/governance-engine/engine");

    const r = await analyzeProposal({
      Risk_Control: 50,
      Decentralization: 50,
      Sustainability: 50,
      Community_Impact: 50,
      Proposal_Content: "Proposal: Test missing key.",
    });

    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.error.code).toBe("CONFIG_ERROR");
    }
  });
});

// --------------------------------------------------------------------------
// Route handler tests (AC-1 validation via HTTP layer)
// --------------------------------------------------------------------------

describe("POST /api/governance/analyze — input validation", () => {
  beforeEach(() => {
    process.env.GOVERNANCE_API_KEY = "test-bearer-key";
    process.env.ANTHROPIC_API_KEY = "test-key";
    mockMessagesCreate.mockReset();
  });

  afterEach(() => {
    vi.clearAllMocks();
  });

  function makeRequest(body: object, auth = "Bearer test-bearer-key") {
    return new Request("http://localhost/api/governance/analyze", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: auth,
      },
      body: JSON.stringify(body),
    });
  }

  // AC-1: weights only → valid (200 after mock)
  it("accepts request with preset weights only", async () => {
    const { POST } = await import("@/app/api/governance/analyze/route");
    mockMessagesCreate.mockResolvedValueOnce(makeToolUseResponse(FOR_RESULT));

    const req = makeRequest({
      Risk_Control: 80,
      Decentralization: 70,
      Sustainability: 60,
      Community_Impact: 90,
      Proposal_Content: "Proposal: weights-only path.",
    });
    const res = await POST(req as unknown as Parameters<typeof POST>[0]);
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(["For", "Against", "Abstain"]).toContain(json.vote_choice);
  });

  // AC-1: customPrompt only → valid (200 after mock)
  it("accepts request with customPrompt only", async () => {
    const { POST } = await import("@/app/api/governance/analyze/route");
    mockMessagesCreate.mockResolvedValueOnce(makeToolUseResponse(AGAINST_RESULT));

    const req = makeRequest({
      Proposal_Content: "Proposal: custom prompt path.",
      customPrompt: "Analyze as a risk-first evaluator.",
    });
    const res = await POST(req as unknown as Parameters<typeof POST>[0]);
    expect(res.status).toBe(200);
  });

  // AC-1: both weights and customPrompt → 400
  it("rejects request with both weights and customPrompt", async () => {
    const { POST } = await import("@/app/api/governance/analyze/route");
    const req = makeRequest({
      Risk_Control: 50,
      Decentralization: 50,
      Sustainability: 50,
      Community_Impact: 50,
      Proposal_Content: "Proposal: conflict test.",
      customPrompt: "Should conflict.",
    });
    const res = await POST(req as unknown as Parameters<typeof POST>[0]);
    expect(res.status).toBe(400);
    const json = await res.json();
    expect(json.code).toBe("BAD_REQUEST");
    expect(json.error).toMatch(/mutually exclusive/i);
  });

  // AC-1: weight out of range (>100) → 400
  it("rejects request with weight out of range", async () => {
    const { POST } = await import("@/app/api/governance/analyze/route");
    const req = makeRequest({
      Risk_Control: 150,
      Decentralization: 50,
      Sustainability: 50,
      Community_Impact: 50,
      Proposal_Content: "Proposal: out-of-range weight.",
    });
    const res = await POST(req as unknown as Parameters<typeof POST>[0]);
    expect(res.status).toBe(400);
    const json = await res.json();
    expect(json.code).toBe("BAD_REQUEST");
  });

  // AC-1: missing weights (no customPrompt either) → 400
  it("rejects request with missing weights and no customPrompt", async () => {
    const { POST } = await import("@/app/api/governance/analyze/route");
    const req = makeRequest({
      Risk_Control: 50,
      Proposal_Content: "Proposal: missing weights.",
    });
    const res = await POST(req as unknown as Parameters<typeof POST>[0]);
    expect(res.status).toBe(400);
  });

  // Auth: missing bearer → 401
  it("rejects request with missing Authorization header", async () => {
    const { POST } = await import("@/app/api/governance/analyze/route");
    const req = new Request("http://localhost/api/governance/analyze", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ Proposal_Content: "test" }),
    });
    const res = await POST(req as unknown as Parameters<typeof POST>[0]);
    expect(res.status).toBe(401);
  });

  // Auth: wrong bearer → 401
  it("rejects request with wrong bearer token", async () => {
    const { POST } = await import("@/app/api/governance/analyze/route");
    const req = makeRequest(
      { Proposal_Content: "test" },
      "Bearer wrong-token",
    );
    const res = await POST(req as unknown as Parameters<typeof POST>[0]);
    expect(res.status).toBe(401);
  });
});
