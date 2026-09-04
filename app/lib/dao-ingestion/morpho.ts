import { snapshotList, snapshotGet, mapState } from "./snapshot";
import type { ListResult, ProposalResult, ProposalSource } from "./types";

const SPACE = "morpho.eth";
const SNAPSHOT_BASE = "https://snapshot.org/#";
const SNAPSHOT_GQL = "https://hub.snapshot.org/graphql";
const DISCOURSE_BASE = "https://forum.morpho.org";
const TIMEOUT_MS = 10_000;

// Strip HTML tags from Discourse cooked HTML to produce plain-text body.
function stripHtml(html: string): string {
  return html.replace(/<[^>]+>/g, "").replace(/\n{3,}/g, "\n\n").trim();
}

// Extract the MIP number from a Snapshot title, e.g. "MIP 133 - ..." → "MIP 133"
function extractMipNumber(title: string): string | null {
  const m = title.match(/\bMIP\s+(\d+)\b/i);
  return m ? `MIP ${m[1]}` : null;
}

interface DiscourseSearchResult {
  topics?: Array<{ id: number; slug: string; title: string }>;
}

interface DiscourseTopicResponse {
  post_stream?: {
    posts?: Array<{ cooked?: string }>;
  };
}

async function fetchDiscourseBody(title: string): Promise<{ body: string; url: string } | null> {
  const mip = extractMipNumber(title);
  if (!mip) return null;

  const searchUrl = `${DISCOURSE_BASE}/search.json?q=${encodeURIComponent(mip)}`;
  let searchRes: Response;
  try {
    searchRes = await fetch(searchUrl, { signal: AbortSignal.timeout(TIMEOUT_MS) });
  } catch {
    return null;
  }
  if (!searchRes.ok) return null;

  const searchData = (await searchRes.json()) as DiscourseSearchResult;
  const topics = searchData.topics ?? [];
  if (!topics.length) return null;

  // Pick the topic whose title most closely matches (contains the MIP number)
  const match = topics.find((t) => t.title.toLowerCase().includes(mip.toLowerCase())) ?? topics[0];
  const topicUrl = `${DISCOURSE_BASE}/t/${match.id}.json`;

  let topicRes: Response;
  try {
    topicRes = await fetch(topicUrl, { signal: AbortSignal.timeout(TIMEOUT_MS) });
  } catch {
    return null;
  }
  if (!topicRes.ok) return null;

  const topicData = (await topicRes.json()) as DiscourseTopicResponse;
  const posts = topicData.post_stream?.posts ?? [];
  const cooked = posts[0]?.cooked ?? "";
  if (!cooked) return null;

  return {
    body: stripHtml(cooked),
    url: `${DISCOURSE_BASE}/t/${match.slug}/${match.id}`,
  };
}

export async function morphoList(limit: number): Promise<ListResult> {
  try {
    const proposals = await snapshotList(SPACE, limit);
    return { ok: true, proposals };
  } catch (e) {
    return {
      ok: false,
      dao: "morpho",
      proposalId: null,
      sourceUrl: SNAPSHOT_GQL,
      reason: e instanceof Error ? e.message : String(e),
    };
  }
}

export async function morphoGet(proposalId: string): Promise<ProposalResult> {
  const snapshotUrl = `${SNAPSHOT_GQL}#${proposalId}`;
  try {
    const raw = await snapshotGet(proposalId);
    const fetchedAt = new Date().toISOString();
    const sources: ProposalSource[] = [
      { type: "snapshot", url: snapshotUrl, fetchedAt },
    ];

    let body = raw.body;

    // Attempt to enrich body from Discourse forum (full proposal text)
    const discourse = await fetchDiscourseBody(raw.title);
    if (discourse) {
      body = discourse.body;
      sources.push({ type: "discourse", url: discourse.url, fetchedAt });
    }

    return {
      ok: true,
      proposal: {
        dao: "morpho",
        proposalId: raw.id,
        title: raw.title,
        body,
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
      dao: "morpho",
      proposalId,
      sourceUrl: snapshotUrl,
      reason: e instanceof Error ? e.message : String(e),
    };
  }
}
