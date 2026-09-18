/**
 * Governance Analysis Engine — unit tests
 *
 * AC-1: Input validation (weights, customPrompt, mutual exclusion)
 * AC-2: Output schema enforcement
 * AC-3: No regex JSON extraction (structural — grep guard in PR description)
 * AC-4: Failure semantics — structured error on LLM failure, no fake success
 * AC-A4: language parameter — buildSystemPrompt behaviour and route validation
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

// --------------------------------------------------------------------------
// OpenRouter provider helpers
// --------------------------------------------------------------------------

function makeOpenRouterFetchResponse(toolInput: object) {
  return {
    ok: true,
    status: 200,
    json: async () => ({
      choices: [
        {
          message: {
            tool_calls: [
              {
                function: {
                  arguments: JSON.stringify(toolInput),
                },
              },
            ],
          },
        },
      ],
    }),
  };
}

// --------------------------------------------------------------------------
// AC-1: Provider selection — assert each branch is entered
// --------------------------------------------------------------------------

describe("analyzeProposal — provider selection (AC-1)", () => {
  const mockFetchProvider = vi.fn();

  beforeEach(() => {
    mockMessagesCreate.mockReset();
    mockFetchProvider.mockReset();
  });

  afterEach(() => {
    delete process.env.GOVERNANCE_PROVIDER;
    delete process.env.GOVERNANCE_OPENROUTER_KEY;
    vi.unstubAllGlobals();
    vi.clearAllMocks();
  });

  it("routes to Anthropic path when GOVERNANCE_PROVIDER is unset", async () => {
    delete process.env.GOVERNANCE_PROVIDER;
    process.env.ANTHROPIC_API_KEY = "test-key";
    const { analyzeProposal } = await import("@/app/lib/governance-engine/engine");
    mockMessagesCreate.mockResolvedValueOnce(makeToolUseResponse(FOR_RESULT));

    const r = await analyzeProposal({
      Risk_Control: 50,
      Decentralization: 50,
      Sustainability: 50,
      Community_Impact: 50,
      Proposal_Content: "Provider selection test — Anthropic (unset).",
    });

    expect(r.ok).toBe(true);
    expect(mockMessagesCreate).toHaveBeenCalledOnce();
    expect(mockFetchProvider).not.toHaveBeenCalled();
  });

  it("routes to Anthropic path when GOVERNANCE_PROVIDER is 'anthropic'", async () => {
    process.env.GOVERNANCE_PROVIDER = "anthropic";
    process.env.ANTHROPIC_API_KEY = "test-key";
    const { analyzeProposal } = await import("@/app/lib/governance-engine/engine");
    mockMessagesCreate.mockResolvedValueOnce(makeToolUseResponse(FOR_RESULT));

    const r = await analyzeProposal({
      Risk_Control: 50,
      Decentralization: 50,
      Sustainability: 50,
      Community_Impact: 50,
      Proposal_Content: "Provider selection test — Anthropic (explicit).",
    });

    expect(r.ok).toBe(true);
    expect(mockMessagesCreate).toHaveBeenCalledOnce();
    expect(mockFetchProvider).not.toHaveBeenCalled();
  });

  it("routes to OpenRouter path when GOVERNANCE_PROVIDER is 'openrouter'", async () => {
    process.env.GOVERNANCE_PROVIDER = "openrouter";
    process.env.GOVERNANCE_OPENROUTER_KEY = "test-openrouter-key";
    vi.stubGlobal("fetch", mockFetchProvider);
    mockFetchProvider.mockResolvedValueOnce(makeOpenRouterFetchResponse(FOR_RESULT));
    const { analyzeProposal } = await import("@/app/lib/governance-engine/engine");

    const r = await analyzeProposal({
      Risk_Control: 50,
      Decentralization: 50,
      Sustainability: 50,
      Community_Impact: 50,
      Proposal_Content: "Provider selection test — OpenRouter.",
    });

    expect(r.ok).toBe(true);
    expect(mockFetchProvider).toHaveBeenCalledOnce();
    expect(mockMessagesCreate).not.toHaveBeenCalled();
  });
});

// --------------------------------------------------------------------------
// OpenRouter path tests (AC-3, AC-4, AC-5, AC-6)
// --------------------------------------------------------------------------

describe("analyzeProposal (OpenRouter provider)", () => {
  const mockFetch = vi.fn();

  beforeEach(() => {
    process.env.GOVERNANCE_PROVIDER = "openrouter";
    process.env.GOVERNANCE_OPENROUTER_KEY = "test-openrouter-key";
    delete process.env.GOVERNANCE_MODEL;
    mockFetch.mockReset();
    vi.stubGlobal("fetch", mockFetch);
  });

  afterEach(() => {
    delete process.env.GOVERNANCE_PROVIDER;
    delete process.env.GOVERNANCE_OPENROUTER_KEY;
    vi.unstubAllGlobals();
    vi.clearAllMocks();
  });

  // AC-3: happy path — correct fetch call and valid result
  it("returns ok result for valid OpenRouter response (AC-3)", async () => {
    const { analyzeProposal } = await import("@/app/lib/governance-engine/engine");
    mockFetch.mockResolvedValueOnce(makeOpenRouterFetchResponse(FOR_RESULT));

    const r = await analyzeProposal({
      Risk_Control: 80,
      Decentralization: 70,
      Sustainability: 60,
      Community_Impact: 90,
      Proposal_Content: "Proposal: OpenRouter happy path test.",
    });

    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.result.vote_choice).toBe("For");
      expect(r.result.dimensions).toHaveLength(5);
      expect(r.result.final_reasoning.length).toBeGreaterThan(0);
    }
    expect(mockFetch).toHaveBeenCalledOnce();
    const [url, init] = mockFetch.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("https://openrouter.ai/api/v1/chat/completions");
    expect((init.headers as Record<string, string>)["Authorization"]).toBe(
      "Bearer test-openrouter-key",
    );
    expect((init.headers as Record<string, string>)["Content-Type"]).toBe(
      "application/json",
    );
    const sentBody = JSON.parse(init.body as string);
    expect(sentBody.model).toBe("deepseek/deepseek-chat");
    expect(sentBody.tools[0].type).toBe("function");
    expect(sentBody.tools[0].function.name).toBe("submit_vote_analysis");
    expect(sentBody.tool_choice).toEqual({ type: "function", function: { name: "submit_vote_analysis" } });
  });

  // AC-3: GOVERNANCE_MODEL env var respected in OpenRouter path
  it("uses GOVERNANCE_MODEL when set in OpenRouter path (AC-3)", async () => {
    process.env.GOVERNANCE_MODEL = "openai/gpt-4o";
    const { analyzeProposal } = await import("@/app/lib/governance-engine/engine");
    mockFetch.mockResolvedValueOnce(makeOpenRouterFetchResponse(FOR_RESULT));

    await analyzeProposal({
      Risk_Control: 50,
      Decentralization: 50,
      Sustainability: 50,
      Community_Impact: 50,
      Proposal_Content: "Model override test.",
    });

    const [, init] = mockFetch.mock.calls[0] as [string, RequestInit];
    expect(JSON.parse(init.body as string).model).toBe("openai/gpt-4o");
  });

  // AC-4: missing tool_calls → ENGINE_PARSE_ERROR
  it("returns ENGINE_PARSE_ERROR when tool_calls is absent (AC-4)", async () => {
    const { analyzeProposal } = await import("@/app/lib/governance-engine/engine");
    mockFetch.mockResolvedValueOnce({
      ok: true,
      status: 200,
      json: async () => ({ choices: [{ message: {} }] }),
    });

    const r = await analyzeProposal({
      Risk_Control: 50,
      Decentralization: 50,
      Sustainability: 50,
      Community_Impact: 50,
      Proposal_Content: "Missing tool_calls test.",
    });

    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.error.code).toBe("ENGINE_PARSE_ERROR");
      expect(r.status).toBe(500);
    }
  });

  // AC-4: invalid JSON in tool_call arguments → ENGINE_PARSE_ERROR
  it("returns ENGINE_PARSE_ERROR when tool_call arguments are not valid JSON (AC-4)", async () => {
    const { analyzeProposal } = await import("@/app/lib/governance-engine/engine");
    mockFetch.mockResolvedValueOnce({
      ok: true,
      status: 200,
      json: async () => ({
        choices: [
          {
            message: {
              tool_calls: [{ function: { arguments: "not valid json {{" } }],
            },
          },
        ],
      }),
    });

    const r = await analyzeProposal({
      Risk_Control: 50,
      Decentralization: 50,
      Sustainability: 50,
      Community_Impact: 50,
      Proposal_Content: "Bad JSON arguments test.",
    });

    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.error.code).toBe("ENGINE_PARSE_ERROR");
      expect(r.status).toBe(500);
    }
  });

  // AC-5: 429 → retry → 200 success
  it("retries on 429 and succeeds on second attempt (AC-5)", async () => {
    vi.useFakeTimers();
    try {
      const { analyzeProposal } = await import("@/app/lib/governance-engine/engine");
      mockFetch
        .mockResolvedValueOnce({ ok: false, status: 429, json: async () => ({}) })
        .mockResolvedValueOnce(makeOpenRouterFetchResponse(FOR_RESULT));

      const promise = analyzeProposal({
        Risk_Control: 50,
        Decentralization: 50,
        Sustainability: 50,
        Community_Impact: 50,
        Proposal_Content: "Retry 429 test.",
      });
      await vi.runAllTimersAsync();
      const r = await promise;

      expect(r.ok).toBe(true);
      if (r.ok) {
        expect(r.result.vote_choice).toBe("For");
      }
      expect(mockFetch).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });

  // AC-5: persistent 5xx → CLAUDE_UNAVAILABLE after retries exhausted
  it("returns CLAUDE_UNAVAILABLE after exhausting retries on persistent 5xx (AC-5)", async () => {
    vi.useFakeTimers();
    try {
      const { analyzeProposal } = await import("@/app/lib/governance-engine/engine");
      mockFetch.mockResolvedValue({ ok: false, status: 503, json: async () => ({}) });

      const promise = analyzeProposal({
        Risk_Control: 50,
        Decentralization: 50,
        Sustainability: 50,
        Community_Impact: 50,
        Proposal_Content: "Persistent 5xx test.",
      });
      await vi.runAllTimersAsync();
      const r = await promise;

      expect(r.ok).toBe(false);
      if (!r.ok) {
        expect(r.error.code).toBe("CLAUDE_UNAVAILABLE");
        expect(r.status).toBe(503);
      }
      expect(mockFetch).toHaveBeenCalledTimes(3); // initial + 2 retries
    } finally {
      vi.useRealTimers();
    }
  });

  // AC-5: fetch rejects (network error) → CLAUDE_UNAVAILABLE, no retry
  it("returns CLAUDE_UNAVAILABLE immediately on network error, no retry (AC-5)", async () => {
    const { analyzeProposal } = await import("@/app/lib/governance-engine/engine");
    mockFetch.mockRejectedValue(new Error("ECONNREFUSED"));

    const r = await analyzeProposal({
      Risk_Control: 50,
      Decentralization: 50,
      Sustainability: 50,
      Community_Impact: 50,
      Proposal_Content: "Network error test.",
    });

    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.error.code).toBe("CLAUDE_UNAVAILABLE");
      expect(r.status).toBe(503);
    }
    expect(mockFetch).toHaveBeenCalledTimes(1); // no retry on network error
  });

  // AC-6: missing GOVERNANCE_OPENROUTER_KEY → CONFIG_ERROR
  it("returns CONFIG_ERROR when GOVERNANCE_OPENROUTER_KEY is missing (AC-6)", async () => {
    delete process.env.GOVERNANCE_OPENROUTER_KEY;
    const { analyzeProposal } = await import("@/app/lib/governance-engine/engine");

    const r = await analyzeProposal({
      Risk_Control: 50,
      Decentralization: 50,
      Sustainability: 50,
      Community_Impact: 50,
      Proposal_Content: "Missing OpenRouter key test.",
    });

    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.error.code).toBe("CONFIG_ERROR");
      expect(r.status).toBe(503);
    }
    expect(mockFetch).not.toHaveBeenCalled();
  });
});

// --------------------------------------------------------------------------
// AC-A4: language parameter — buildSystemPrompt and route validation
// --------------------------------------------------------------------------

describe("AC-A4: language parameter", () => {
  beforeEach(() => {
    process.env.ANTHROPIC_API_KEY = "test-key";
    process.env.GOVERNANCE_API_KEY = "test-bearer-key";
    mockMessagesCreate.mockReset();
  });

  afterEach(() => {
    vi.clearAllMocks();
  });

  // AC-A4.1: language="zh" → buildSystemPrompt contains Chinese writing instruction
  it("AC-A4.1: language=zh causes buildSystemPrompt to contain zh writing instruction", async () => {
    const { buildSystemPrompt } = await import("@/app/lib/governance-engine/engine");
    const prompt = buildSystemPrompt({
      Risk_Control: 50,
      Decentralization: 50,
      Sustainability: 50,
      Community_Impact: 50,
      Proposal_Content: "test",
      language: "zh",
    });
    expect(prompt).toContain("in zh");
    expect(prompt).toContain("final_reasoning");
    expect(prompt).toContain("justification");
    expect(prompt).toContain("remain in English");
  });

  // AC-A4.2: language="ko" → buildSystemPrompt contains Korean writing instruction
  it("AC-A4.2: language=ko causes buildSystemPrompt to contain ko writing instruction", async () => {
    const { buildSystemPrompt } = await import("@/app/lib/governance-engine/engine");
    const prompt = buildSystemPrompt({
      Risk_Control: 50,
      Decentralization: 50,
      Sustainability: 50,
      Community_Impact: 50,
      Proposal_Content: "test",
      language: "ko",
    });
    expect(prompt).toContain("in ko");
    expect(prompt).toContain("final_reasoning");
    expect(prompt).toContain("justification");
    expect(prompt).toContain("remain in English");
  });

  // AC-A4.3: enum schema (vote_choice / dimensions[].name / rating) values remain English
  it("AC-A4.3: enum schema English values unchanged (vote_choice, dimension names, rating)", async () => {
    const { ANALYSIS_SCHEMA } = await import("@/app/lib/governance-engine/engine");
    const { DIMENSION_NAMES } = await import("@/app/lib/governance-engine/types");

    const props = ANALYSIS_SCHEMA.properties;
    expect(props.vote_choice.enum).toEqual(["For", "Against", "Abstain"]);
    expect((props.dimensions.items as { properties: { rating: { enum: string[] } } }).properties.rating.enum).toEqual(
      ["Poor", "Adequate", "Good", "Excellent"],
    );
    const dimNameEnum = (
      props.dimensions.items as { properties: { name: { enum: string[] } } }
    ).properties.name.enum;
    for (const name of DIMENSION_NAMES) {
      expect(dimNameEnum).toContain(name);
    }
  });

  // AC-A4.4: default (no language) → buildSystemPrompt word-for-word identical to GOVERNANCE_SYSTEM_PROMPT
  it("AC-A4.4: omitting language keeps buildSystemPrompt identical to GOVERNANCE_SYSTEM_PROMPT", async () => {
    const { buildSystemPrompt } = await import("@/app/lib/governance-engine/engine");
    const { GOVERNANCE_SYSTEM_PROMPT } = await import("@/app/lib/governance-engine/prompts");
    const prompt = buildSystemPrompt({
      Risk_Control: 50,
      Decentralization: 50,
      Sustainability: 50,
      Community_Impact: 50,
      Proposal_Content: "test",
    });
    expect(prompt).toBe(GOVERNANCE_SYSTEM_PROMPT);
  });

  // AC-A4.5: invalid language → 400, settle not called (pre-settle guard)
  it("AC-A4.5: invalid language returns 400 before settle (non-string)", async () => {
    // Dynamic import after mock setup — use the x402 route to verify pre-settle behaviour.
    // We need to mock the x402 dependencies for this test.
    const { NextRequest } = await import("next/server");

    // Inline mocks for x402 route dependencies are already set up globally via vi.mock hoisting
    // in x402-governance-analyze.test.ts; here we test via the internal route which is simpler.
    const { POST } = await import("@/app/api/governance/analyze/route");
    mockMessagesCreate.mockResolvedValueOnce({ content: [] }); // should not be reached

    const req = new Request("http://localhost/api/governance/analyze", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: "Bearer test-bearer-key",
      },
      body: JSON.stringify({
        Risk_Control: 50,
        Decentralization: 50,
        Sustainability: 50,
        Community_Impact: 50,
        Proposal_Content: "A proposal.",
        language: 12345, // non-string → invalid
      }),
    });
    const res = await POST(req as unknown as Parameters<typeof POST>[0]);
    expect(res.status).toBe(400);
    const data = await res.json() as Record<string, unknown>;
    expect(data["code"]).toBe("BAD_REQUEST");
    // Engine must not have been called
    expect(mockMessagesCreate).not.toHaveBeenCalled();
  });
});
