import Anthropic from "@anthropic-ai/sdk";
import type {
  AnalysisInput,
  GovernanceAnalysisResult,
  GovernanceError,
  AnalysisDimension,
  DimensionName,
  DimensionRating,
  VoteChoice,
} from "./types";
import { GOVERNANCE_SYSTEM_PROMPT, CUSTOM_PROMPT_SYSTEM_PROMPT, } from "./prompts";
import { DIMENSION_NAMES } from "./types";

const TOOL_NAME = "submit_vote_analysis";

/** Tool schema for forced structured output — no free-text regex extraction. */
const ANALYSIS_TOOL: Anthropic.Tool = {
  name: TOOL_NAME,
  description: "Submit the structured governance proposal analysis result.",
  input_schema: {
    type: "object" as const,
    properties: {
      vote_choice: {
        type: "string",
        enum: ["For", "Against", "Abstain"],
        description: "Final voting recommendation.",
      },
      final_reasoning: {
        type: "string",
        description: "Concise overall reasoning for the vote choice, referencing dimension ratings.",
      },
      dimensions: {
        type: "array",
        description: "Exactly 5 dimension assessments.",
        minItems: 5,
        maxItems: 5,
        items: {
          type: "object",
          properties: {
            name: {
              type: "string",
              enum: DIMENSION_NAMES as unknown as string[],
            },
            rating: {
              type: "string",
              enum: ["Poor", "Adequate", "Good", "Excellent"],
            },
            justification: {
              type: "string",
              description: "Concise justification for this dimension's rating.",
            },
          },
          required: ["name", "rating", "justification"],
        },
      },
    },
    required: ["vote_choice", "final_reasoning", "dimensions"],
  },
};

function buildSystemPrompt(input: AnalysisInput): string {
  if (input.customPrompt) {
    return CUSTOM_PROMPT_SYSTEM_PROMPT + input.customPrompt;
  }
  return GOVERNANCE_SYSTEM_PROMPT;
}

function buildUserMessage(input: AnalysisInput): string {
  if (input.customPrompt) {
    return `Proposal to analyze:\n\n${input.Proposal_Content}`;
  }
  const { Risk_Control, Decentralization, Sustainability, Community_Impact, Proposal_Content } = input;
  return `Dimension weights (0–100 scale, higher = more influential in vote decision):
- Risk Control: ${Risk_Control}
- Decentralization: ${Decentralization}
- Sustainability: ${Sustainability}
- Community Impact: ${Community_Impact}

Proposal to analyze:

${Proposal_Content}`;
}

function parseToolResult(raw: unknown): GovernanceAnalysisResult {
  const r = raw as Record<string, unknown>;

  const vote_choice = r["vote_choice"] as VoteChoice;
  const final_reasoning = r["final_reasoning"] as string;
  const dims = r["dimensions"] as Array<{
    name: string;
    rating: string;
    justification: string;
  }>;

  const dimensions: AnalysisDimension[] = dims.map((d) => ({
    name: d.name as DimensionName,
    rating: d.rating as DimensionRating,
    justification: d.justification,
  }));

  return { vote_choice, final_reasoning, dimensions };
}

export type EngineResult =
  | { ok: true; result: GovernanceAnalysisResult }
  | { ok: false; error: GovernanceError; status: number };

const MAX_RETRIES = 2;
const RETRY_DELAY_MS = 1000;

function sleep(ms: number): Promise<void> {
  return new Promise((res) => setTimeout(res, ms));
}

function isRetryable(err: unknown): boolean {
  if (err instanceof Anthropic.APIError) {
    return err.status === 429 || err.status >= 500;
  }
  return false;
}

export async function analyzeProposal(input: AnalysisInput): Promise<EngineResult> {
  const apiKey = process.env.ANTHROPIC_API_KEY;
  if (!apiKey) {
    return {
      ok: false,
      error: { error: "Anthropic API key not configured", code: "CONFIG_ERROR" },
      status: 503,
    };
  }

  const model = process.env.GOVERNANCE_MODEL ?? "claude-sonnet-4-6";
  const client = new Anthropic({ apiKey });

  const systemPrompt = buildSystemPrompt(input);
  const userMessage = buildUserMessage(input);

  let lastErr: unknown;
  for (let attempt = 0; attempt <= MAX_RETRIES; attempt++) {
    if (attempt > 0) {
      await sleep(RETRY_DELAY_MS * attempt);
    }
    try {
      const response = await client.messages.create({
        model,
        max_tokens: 2048,
        system: systemPrompt,
        tools: [ANALYSIS_TOOL],
        tool_choice: { type: "tool", name: TOOL_NAME },
        messages: [{ role: "user", content: userMessage }],
      });

      const toolUse = response.content.find((b) => b.type === "tool_use");
      if (!toolUse || toolUse.type !== "tool_use") {
        return {
          ok: false,
          error: { error: "Model did not return tool_use block", code: "ENGINE_PARSE_ERROR" },
          status: 500,
        };
      }

      const result = parseToolResult(toolUse.input);
      return { ok: true, result };
    } catch (err) {
      lastErr = err;
      if (!isRetryable(err)) break;
    }
  }

  const message =
    lastErr instanceof Error ? lastErr.message : "Unexpected error from Anthropic API";
  return {
    ok: false,
    error: { error: message, code: "CLAUDE_UNAVAILABLE" },
    status: 503,
  };
}
