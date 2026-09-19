/**
 * POST /api/x402/governance/analyze
 *
 * x402 paid seller endpoint for governance proposal analysis.
 * Payment: $0.05 USDC on Base (eip155:8453), x402 v2 exact scheme, CDP facilitator.
 *
 * Positioning: Paid API that reads a full DAO proposal and returns a structured
 * voting recommendation with reasons.
 *
 * Boundary: Works with any Snapshot space; DAOs without text proposals
 * (e.g. gauge-vote-only systems like Aerodrome) are not supported.
 *
 * Disclaimer: Output is an analysis, not financial or voting advice; the vote
 * is always yours (or your agent's).
 *
 * Payment flow:
 *   1. No payment header → HTTP 402 with challenge (AC-1).
 *   2. Payment header present → validate ALL inputs before settle (AC-7).
 *   3. Invalid inputs → 4xx, no settle called (AC-7).
 *   4. Valid inputs → CDP facilitator verify + settle (AC-2, AC-3).
 *   5. Settle failure → re-issue 402; never return 200 on failure (AC-3).
 *   6. Settle success → check cache → (cache hit: return cached + cached:true) → run engine → cache → 200.
 *   7. Cache hit also charges (settle happens before cache check, AC-8).
 *   8. Engine failure after settle → 503 with paid:true + receipt for support (AC-14).
 */

import { NextRequest, NextResponse } from "next/server";
import { analyzeProposal } from "@/app/lib/governance-engine/engine";
import type { AnalysisInput } from "@/app/lib/governance-engine/types";
import {
  hasX402Payment,
  buildGovernanceChallenge,
  settleViaFacilitator,
  logGovernanceAnalysisCall,
  logGovernanceEngineFailure,
  newGovernanceReceiptId,
  X402_GOVERNANCE_PRICE_USDC,
  BAZAAR_INFO_GOVERNANCE,
} from "@/app/lib/x402-agent-trust";
import {
  computeInputFingerprint,
  governanceCacheGetOpen,
  governanceCacheSetOpen,
} from "@/app/lib/governance-cache";
import { getProposal } from "@/app/lib/dao-ingestion";
import { isIntegerInRange } from "@/app/lib/governance-validation";
import type { GovernanceAnalysisResult } from "@/app/lib/governance-engine/types";

export const runtime = "nodejs";

export async function POST(req: NextRequest): Promise<NextResponse> {
  // Step 1: no payment header → 402 challenge (before any input validation per x402 spec).
  // Discovery probes with no payment header get 402 even with no/empty body.
  if (!hasX402Payment(req)) {
    return buildGovernanceChallenge(req);
  }

  // Step 2: parse body; invalid JSON → 400 before settle (AC-7).
  let body: Record<string, unknown>;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON body", code: "BAD_REQUEST" }, { status: 400 });
  }

  // Step 3: determine input mode and validate shape (AC-7).
  const dao = typeof body["dao"] === "string" ? body["dao"].trim() : null;
  const proposalId = typeof body["proposalId"] === "string" ? body["proposalId"].trim() : null;
  const proposalContent =
    typeof body["Proposal_Content"] === "string" ? body["Proposal_Content"].trim() : null;

  const hasProposalRef = !!dao && !!proposalId;
  const hasDirectContent = !!proposalContent;

  if (!hasProposalRef && !hasDirectContent) {
    return NextResponse.json(
      {
        error:
          "Either (dao + proposalId) or Proposal_Content is required",
        code: "BAD_REQUEST",
      },
      { status: 400 },
    );
  }

  // Validate customPrompt XOR weights (mirrors /api/governance/analyze, AC-7).
  const customPrompt =
    typeof body["customPrompt"] === "string" ? body["customPrompt"] : null;
  const hasWeights =
    body["Risk_Control"] !== undefined ||
    body["Decentralization"] !== undefined ||
    body["Sustainability"] !== undefined ||
    body["Community_Impact"] !== undefined;

  if (customPrompt !== null && hasWeights) {
    return NextResponse.json(
      {
        error:
          "customPrompt and preset dimension weights (Risk_Control, Decentralization, Sustainability, Community_Impact) are mutually exclusive",
        code: "BAD_REQUEST",
      },
      { status: 400 },
    );
  }

  // Validate optional language parameter (AC-7, before settle).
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

  // Build partial analysis input (Proposal_Content filled after fetch below).
  let baseInput: Omit<AnalysisInput, "Proposal_Content">;

  if (customPrompt !== null) {
    baseInput = { customPrompt, ...(language !== undefined ? { language } : {}) } as Omit<AnalysisInput, "Proposal_Content">;
  } else {
    const { Risk_Control, Decentralization, Sustainability, Community_Impact } = body;
    if (
      !isIntegerInRange(Risk_Control) ||
      !isIntegerInRange(Decentralization) ||
      !isIntegerInRange(Sustainability) ||
      !isIntegerInRange(Community_Impact)
    ) {
      return NextResponse.json(
        {
          error:
            "Risk_Control, Decentralization, Sustainability, and Community_Impact must each be integers in [0, 100]",
          code: "BAD_REQUEST",
        },
        { status: 400 },
      );
    }
    baseInput = {
      Risk_Control,
      Decentralization,
      Sustainability,
      Community_Impact,
      ...(language !== undefined ? { language } : {}),
    } as Omit<AnalysisInput, "Proposal_Content">;
  }

  // Compute input fingerprint for cache keying (prevents different weight buyers sharing a result).
  const cacheFingerprint = computeInputFingerprint(
    baseInput as Parameters<typeof computeInputFingerprint>[0],
  );

  // Step 4: fetch proposal from DAO ingestion before settling (AC-7).
  // This validates proposal existence and retrieves content + state.
  let finalContent: string;
  let proposalState: "active" | "pending" | "closed" | null = null;
  let resolvedDao = dao;
  let resolvedProposalId = proposalId;

  if (hasProposalRef) {
    const fetched = await getProposal(dao!, proposalId!);
    if (!fetched.ok) {
      const isUnsupported = dao!.toLowerCase() === "aerodrome";
      return NextResponse.json(
        {
          error: isUnsupported
            ? `${fetched.reason} Works with any Snapshot space; DAOs without text proposals (e.g. gauge-vote-only systems like Aerodrome) are not supported.`
            : fetched.reason,
          code: isUnsupported ? "DAO_NOT_SUPPORTED" : "PROPOSAL_NOT_FOUND",
        },
        { status: 422 },
      );
    }
    finalContent = fetched.proposal.body;
    proposalState = fetched.proposal.state;
    resolvedDao = fetched.proposal.dao;
    resolvedProposalId = fetched.proposal.proposalId;
  } else {
    finalContent = proposalContent!;
  }

  const analysisInput: AnalysisInput = {
    ...(baseInput as object),
    Proposal_Content: finalContent,
  } as AnalysisInput;

  // Step 5: settle via CDP Facilitator (AC-2, AC-3).
  const settle = await settleViaFacilitator(req, "governance", "50000", X402_GOVERNANCE_PRICE_USDC, {
    description: BAZAAR_INFO_GOVERNANCE.info.input.description,
    discoverable: true,
    bazaar: BAZAAR_INFO_GOVERNANCE,
  });
  if (!settle.ok) {
    return buildGovernanceChallenge(req, settle.error);
  }

  // Step 6: log to stats/audit pipeline (AC-9).
  void logGovernanceAnalysisCall(settle.payer, settle.txHash);

  const receiptId = newGovernanceReceiptId();
  const paymentResponseB64 = Buffer.from(
    JSON.stringify({
      success: true,
      transaction: settle.txHash,
      network: "eip155:8453",
      payer: settle.payer,
    }),
  ).toString("base64");
  const paymentResponseHeaders = {
    "PAYMENT-RESPONSE": paymentResponseB64,
    "X-PAYMENT-RESPONSE": paymentResponseB64,
  };

  // Step 7: check cache; settle already happened so cache hit still charges (AC-8).
  if (resolvedDao && resolvedProposalId) {
    const cached = await governanceCacheGetOpen<GovernanceAnalysisResult>(
      resolvedDao,
      resolvedProposalId,
      cacheFingerprint,
    );
    if (cached !== null) {
      return NextResponse.json(
        {
          ...cached,
          cached: true,
          cacheFingerprint,
          receipt: receiptId,
          paidAt: new Date().toISOString(),
          priceUsdc: X402_GOVERNANCE_PRICE_USDC,
        },
        { status: 200, headers: paymentResponseHeaders },
      );
    }
  }

  // Step 8: run governance engine.
  const engineResult = await analyzeProposal(analysisInput);
  if (!engineResult.ok) {
    // Payment already settled: include receipt so payer can request remediation.
    void logGovernanceEngineFailure(settle.payer, settle.txHash, receiptId);
    return NextResponse.json(
      {
        ...engineResult.error,
        paid: true,
        receipt: receiptId,
        txHash: settle.txHash,
        priceUsdc: X402_GOVERNANCE_PRICE_USDC,
        message: "Payment settled but analysis failed; contact support with this receipt for remediation",
      },
      { status: engineResult.status },
    );
  }

  const analysisResult = engineResult.result;

  // Step 9: persist to cache for closed proposals (AC-8).
  if (resolvedDao && resolvedProposalId && proposalState) {
    void governanceCacheSetOpen(resolvedDao, resolvedProposalId, analysisResult, proposalState, cacheFingerprint);
  }

  return NextResponse.json(
    {
      ...analysisResult,
      cached: false,
      receipt: receiptId,
      paidAt: new Date().toISOString(),
      priceUsdc: X402_GOVERNANCE_PRICE_USDC,
    },
    { status: 200, headers: paymentResponseHeaders },
  );
}
