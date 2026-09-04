import { moonwellList, moonwellGet } from "./moonwell";
import { morphoList, morphoGet } from "./morpho";
import { aerodromeList, aerodromeGet } from "./aerodrome";
import type { ListResult, ProposalResult } from "./types";

export type { DaoProposal, ProposalSummary, ProposalState, ProposalSource, DaoIngestionError, ListResult, ProposalResult } from "./types";

const SUPPORTED_DAOS = ["moonwell", "morpho", "aerodrome"] as const;
export type SupportedDao = (typeof SUPPORTED_DAOS)[number];

export async function listProposals(dao: string, limit = 10): Promise<ListResult> {
  switch (dao.toLowerCase()) {
    case "moonwell":
      return moonwellList(limit);
    case "morpho":
      return morphoList(limit);
    case "aerodrome":
      return aerodromeList(limit);
    default:
      return {
        ok: false,
        dao,
        proposalId: null,
        sourceUrl: "",
        reason: `Unknown DAO "${dao}". Supported: ${SUPPORTED_DAOS.join(", ")}`,
      };
  }
}

export async function getProposal(dao: string, proposalId: string): Promise<ProposalResult> {
  switch (dao.toLowerCase()) {
    case "moonwell":
      return moonwellGet(proposalId);
    case "morpho":
      return morphoGet(proposalId);
    case "aerodrome":
      return aerodromeGet(proposalId);
    default:
      return {
        ok: false,
        dao,
        proposalId,
        sourceUrl: "",
        reason: `Unknown DAO "${dao}". Supported: ${SUPPORTED_DAOS.join(", ")}`,
      };
  }
}
