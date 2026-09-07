import { moonwellList, moonwellGet } from "./moonwell";
import { morphoList, morphoGet } from "./morpho";
import { aerodromeList, aerodromeGet } from "./aerodrome";
import { snapshotGet, mapState } from "./snapshot";
import type { ListResult, ProposalResult } from "./types";

export type { DaoProposal, ProposalSummary, ProposalState, ProposalSource, DaoIngestionError, ListResult, ProposalResult } from "./types";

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
        reason: `Unknown DAO "${dao}". Use getProposal with a Snapshot proposal ID for any Snapshot space.`,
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
      try {
        const p = await snapshotGet(proposalId);
        return {
          ok: true,
          proposal: {
            dao,
            proposalId,
            title: p.title,
            body: p.body,
            state: mapState(p.state),
            startTime: p.start,
            endTime: p.end,
            choices: p.choices,
            url: `https://snapshot.org/#/${proposalId}`,
            sources: [
              {
                type: "snapshot",
                url: "https://hub.snapshot.org/graphql",
                fetchedAt: new Date().toISOString(),
              },
            ],
          },
        };
      } catch (err) {
        return {
          ok: false,
          dao,
          proposalId,
          sourceUrl: `https://snapshot.org/#/${proposalId}`,
          reason: `Snapshot proposal not found or could not be fetched: ${err instanceof Error ? err.message : String(err)}`,
        };
      }
  }
}
