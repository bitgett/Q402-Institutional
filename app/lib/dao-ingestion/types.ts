export type ProposalState = "active" | "closed" | "pending";

export interface ProposalSource {
  type: string;
  url: string;
  fetchedAt: string;
}

export interface DaoProposal {
  dao: string;
  proposalId: string;
  title: string;
  body: string;
  state: ProposalState;
  startTime: number;
  endTime: number;
  choices: string[];
  url: string;
  sources: ProposalSource[];
}

export interface ProposalSummary {
  id: string;
  title: string;
  state: ProposalState;
}

export interface DaoIngestionError {
  ok: false;
  dao: string;
  proposalId: string | null;
  sourceUrl: string;
  reason: string;
}

export type ProposalResult =
  | { ok: true; proposal: DaoProposal }
  | DaoIngestionError;

export type ListResult =
  | { ok: true; proposals: ProposalSummary[] }
  | DaoIngestionError;
