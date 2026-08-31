import type { ListResult, ProposalResult, DaoIngestionError } from "./types";

// AC-4: Aerodrome uses a ve(3,3) model where governance is purely on-chain
// gauge-weight voting (which pool receives AERO emissions each epoch). There
// is no text-proposal system — no Snapshot space, no on-chain Governor with
// proposal text, no public Discourse forum. Ingestion of text proposals is
// not possible; this is the confirmed downgrade exit per AC-4.
//
// Alternative that could be tracked: on-chain gauge weight allocations from
// Voter.sol on Base (0x16613524e02ad97eDfeF371bC883F2F5d6C480A). These are
// epoch-level numeric votes, not governance text, and are out of scope for v1.

const BASE_ERROR: DaoIngestionError = {
  ok: false,
  dao: "aerodrome",
  proposalId: null,
  sourceUrl: "https://aerodrome.finance/governance",
  reason:
    "Aerodrome uses a ve(3,3) gauge-weight voting model with no text proposal system. " +
    "No Snapshot space, on-chain Governor text, or Discourse forum exists. " +
    "Ingestion is not possible (AC-4 confirmed downgrade).",
};

export function aerodromeList(_limit: number): ListResult {
  return BASE_ERROR;
}

export function aerodromeGet(proposalId: string): ProposalResult {
  return { ...BASE_ERROR, proposalId };
}
