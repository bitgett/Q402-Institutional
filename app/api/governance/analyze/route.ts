/**
 * POST /api/governance/analyze
 *
 * Internal governance analysis endpoint. Accepts a DAO proposal and
 * dimension weights (or a custom persona prompt), calls the Claude-powered
 * engine, and returns a structured voting analysis.
 *
 * Auth: Bearer token via Authorization header (GOVERNANCE_API_KEY env var).
 * Shape is intentionally compatible with quackai-be createChatRequest callers
 * so WEB_AI_URL can be switched to this endpoint without changes upstream.
 */

import { NextRequest, NextResponse } from "next/server";
import { timingSafeEqual } from "node:crypto";
import { analyzeProposal } from "@/app/lib/governance-engine/engine";
import type { AnalysisInput } from "@/app/lib/governance-engine/types";
import { isIntegerInRange } from "@/app/lib/governance-validation";

export const runtime = "nodejs";

function requireBearerAuth(req: NextRequest): NextResponse | null {
  const apiKey = process.env.GOVERNANCE_API_KEY;
  if (!apiKey || apiKey.length === 0) {
    return NextResponse.json(
      { error: "GOVERNANCE_API_KEY not configured", code: "CONFIG_ERROR" },
      { status: 503 },
    );
  }
  const header = req.headers.get("authorization") ?? "";
  const expected = `Bearer ${apiKey}`;
  if (header.length !== expected.length) {
    return NextResponse.json({ error: "Unauthorized", code: "AUTH_ERROR" }, { status: 401 });
  }
  if (!timingSafeEqual(Buffer.from(header), Buffer.from(expected))) {
    return NextResponse.json({ error: "Unauthorized", code: "AUTH_ERROR" }, { status: 401 });
  }
  return null;
}

export async function POST(req: NextRequest): Promise<NextResponse> {
  const authErr = requireBearerAuth(req);
  if (authErr) return authErr;

  let body: Record<string, unknown>;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON", code: "BAD_REQUEST" }, { status: 400 });
  }

  const proposalContent = typeof body["Proposal_Content"] === "string"
    ? body["Proposal_Content"].trim()
    : null;
  if (!proposalContent) {
    return NextResponse.json(
      { error: "Proposal_Content is required and must be a non-empty string", code: "BAD_REQUEST" },
      { status: 400 },
    );
  }

  const customPrompt = typeof body["customPrompt"] === "string" ? body["customPrompt"] : null;
  const hasWeights =
    body["Risk_Control"] !== undefined ||
    body["Decentralization"] !== undefined ||
    body["Sustainability"] !== undefined ||
    body["Community_Impact"] !== undefined;

  // AC-1: customPrompt and preset weights are mutually exclusive
  if (customPrompt !== null && hasWeights) {
    return NextResponse.json(
      {
        error: "customPrompt and preset dimension weights (Risk_Control, Decentralization, Sustainability, Community_Impact) are mutually exclusive",
        code: "BAD_REQUEST",
      },
      { status: 400 },
    );
  }

  // Validate optional language parameter.
  const rawLanguage = body["language"];
  let language: string | undefined;
  if (rawLanguage !== undefined) {
    if (typeof rawLanguage !== "string") {
      return NextResponse.json({ error: "language must be a string", code: "BAD_REQUEST" }, { status: 400 });
    }
    if (rawLanguage.length > 16) {
      return NextResponse.json({ error: "language must be at most 16 characters", code: "BAD_REQUEST" }, { status: 400 });
    }
    language = rawLanguage;
  }

  let input: AnalysisInput;

  if (customPrompt !== null) {
    input = {
      Proposal_Content: proposalContent,
      customPrompt,
      ...(language !== undefined ? { language } : {}),
    };
  } else {
    // Require all four weights when in weighted mode
    const { Risk_Control, Decentralization, Sustainability, Community_Impact } = body;
    if (
      !isIntegerInRange(Risk_Control) ||
      !isIntegerInRange(Decentralization) ||
      !isIntegerInRange(Sustainability) ||
      !isIntegerInRange(Community_Impact)
    ) {
      return NextResponse.json(
        {
          error: "Risk_Control, Decentralization, Sustainability, and Community_Impact must each be integers in [0, 100]",
          code: "BAD_REQUEST",
        },
        { status: 400 },
      );
    }
    input = {
      Risk_Control,
      Decentralization,
      Sustainability,
      Community_Impact,
      Proposal_Content: proposalContent,
      ...(language !== undefined ? { language } : {}),
    };
  }

  const engineResult = await analyzeProposal(input);

  if (!engineResult.ok) {
    return NextResponse.json(engineResult.error, { status: engineResult.status });
  }

  return NextResponse.json(engineResult.result, { status: 200 });
}
