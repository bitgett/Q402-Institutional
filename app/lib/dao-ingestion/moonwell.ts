import { snapshotList, snapshotGet, mapState } from "./snapshot";
import type { ListResult, ProposalResult, ProposalSource } from "./types";

const SPACE = "moonwell-governance.eth";
const SNAPSHOT_BASE = "https://snapshot.org/#";
const SNAPSHOT_GQL = "https://hub.snapshot.org/graphql";

export async function moonwellList(limit: number): Promise<ListResult> {
  try {
    const proposals = await snapshotList(SPACE, limit);
    return { ok: true, proposals };
  } catch (e) {
    return {
      ok: false,
      dao: "moonwell",
      proposalId: null,
      sourceUrl: SNAPSHOT_GQL,
      reason: e instanceof Error ? e.message : String(e),
    };
  }
}

export async function moonwellGet(proposalId: string): Promise<ProposalResult> {
  const sourceUrl = `${SNAPSHOT_GQL}#${proposalId}`;
  try {
    const raw = await snapshotGet(proposalId);
    const fetchedAt = new Date().toISOString();
    const sources: ProposalSource[] = [
      { type: "snapshot", url: sourceUrl, fetchedAt },
    ];
    return {
      ok: true,
      proposal: {
        dao: "moonwell",
        proposalId: raw.id,
        title: raw.title,
        body: raw.body,
        state: mapState(raw.state),
        startTime: raw.start,
        endTime: raw.end,
        choices: raw.choices,
        url: `${SNAPSHOT_BASE}/${SPACE}/proposal/${raw.id}`,
        sources,
      },
    };
  } catch (e) {
    return {
      ok: false,
      dao: "moonwell",
      proposalId,
      sourceUrl,
      reason: e instanceof Error ? e.message : String(e),
    };
  }
}
