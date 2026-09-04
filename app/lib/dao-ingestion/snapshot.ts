import type { ProposalState, ProposalSummary } from "./types";

const SNAPSHOT_URL = "https://hub.snapshot.org/graphql";
const TIMEOUT_MS = 10_000;

export interface SnapshotProposal {
  id: string;
  title: string;
  body: string;
  state: string;
  start: number;
  end: number;
  choices: string[];
}

function mapState(raw: string): ProposalState {
  if (raw === "active") return "active";
  if (raw === "pending") return "pending";
  return "closed";
}

async function gql<T>(
  query: string,
  variables: Record<string, unknown>,
  sourceUrl: string,
): Promise<T> {
  const res = await fetch(SNAPSHOT_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ query, variables }),
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status} from ${sourceUrl}`);
  const json = (await res.json()) as { data?: T; errors?: { message: string }[] };
  if (json.errors?.length) throw new Error(json.errors[0].message);
  if (!json.data) throw new Error("empty data from Snapshot");
  return json.data;
}

export async function snapshotList(
  space: string,
  limit: number,
): Promise<ProposalSummary[]> {
  const query = `
    query ($space: String!, $limit: Int!) {
      proposals(
        first: $limit
        where: { space: $space }
        orderBy: "created"
        orderDirection: desc
      ) { id title state }
    }
  `;
  const data = await gql<{ proposals: Array<{ id: string; title: string; state: string }> }>(
    query,
    { space, limit },
    SNAPSHOT_URL,
  );
  return data.proposals.map((p) => ({ id: p.id, title: p.title, state: mapState(p.state) }));
}

export async function snapshotGet(proposalId: string): Promise<SnapshotProposal> {
  const query = `
    query ($id: String!) {
      proposal(id: $id) { id title body state start end choices }
    }
  `;
  const data = await gql<{ proposal: SnapshotProposal | null }>(
    query,
    { id: proposalId },
    `${SNAPSHOT_URL}#${proposalId}`,
  );
  if (!data.proposal) throw new Error(`proposal ${proposalId} not found on Snapshot`);
  return data.proposal;
}

export { mapState };
