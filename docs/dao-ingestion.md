# DAO Proposal Ingestion — Data Source Reconnaissance (v1)

Internal module reconnaissance report. Updated: 2026-08-28.

## Moonwell

**Data source**: Snapshot GraphQL (`hub.snapshot.org/graphql`), space `moonwell-governance.eth`, network 8453 (Base).

**Findings**:
- Active Snapshot space with proposals dating back to Moonwell's Base launch.
- Proposal bodies are full text in markdown (verified 3.7 KB – 12 KB range).
- No secondary Discourse fetch needed; Snapshot is the canonical source.
- No API key required.

**Rate limits**: Snapshot public GraphQL endpoint — no documented hard limit, but subject to fair-use throttling. Use conservatively (1 req/s).

**Auth**: None.

**Stability risk**: Low. Snapshot is the authoritative governance record for Moonwell. If Moonwell migrates off Snapshot, ingestion will return an empty list gracefully.

**Proposal URL format**: `https://snapshot.org/#/moonwell-governance.eth/proposal/<id>`

---

## Morpho

**Data sources**:
1. Snapshot GraphQL (`hub.snapshot.org/graphql`), space `morpho.eth`, network 1 (Ethereum mainnet) — used for list and proposal metadata.
2. Discourse forum (`forum.morpho.org`) — used for full proposal body via `search.json?q=MIP+<N>` → `t/<id>.json` → first post `cooked` HTML (stripped to plain text).

**Findings**:
- Morpho's Snapshot proposal bodies are intentionally brief (48–1839 chars); they summarize the proposal, not reproduce it.
- Full proposal text lives in the Discourse forum. The forum's public JSON API (`/t/<id>.json`) returns `cooked` HTML for the first post without authentication.
- Discourse search reliably finds topics by MIP number (`MIP 133` → topic `mip-133-...`).
- Non-MIP proposals (no MIP number in title) fall back to Snapshot body only.
- Discourse forum does not return the `raw` markdown field for unauthenticated users; `cooked` HTML is used and stripped of tags.

**Rate limits**: Snapshot — same as Moonwell. Discourse (`forum.morpho.org`) — public Discourse instance, rate limits undocumented; ~1 req/s is safe.

**Auth**: None required for read-only access to either API.

**Stability risk**: Medium. Discourse slug format could change if Morpho migrates forum software. The search API fallback mitigates brittle URL construction. If Discourse is unavailable, `getProposal` gracefully falls back to the Snapshot body.

**Proposal URL format**: `https://snapshot.org/#/morpho.eth/proposal/<id>`

---

## Aerodrome — AC-4 Confirmed Downgrade

**Finding**: Aerodrome uses a **ve(3,3)** model where governance consists entirely of on-chain gauge-weight voting (which liquidity pools receive AERO token emissions each epoch). There is no text-proposal system:

- No Snapshot space found (searched `aerodrome.eth`, `aero.eth`, `aerodromefinance.eth`, and broad "aerodrome" search — all returned unrelated spaces).
- No on-chain Governor contract with proposal text (ve(3,3) voting is weight-based, not proposal-based).
- No public Discourse or governance forum found (`gov.aerodrome.finance` returned a static SPA with no JSON API).
- Tally API requires an API key and did not return Aerodrome results in unauthenticated probe.

**Conclusion**: Aerodrome has no ingestible text proposals. `listProposals("aerodrome")` and `getProposal("aerodrome", ...)` return a structured error with a clear explanation.

**Alternative for future consideration**: On-chain epoch gauge weight allocations from `Voter.sol` on Base (`0x16613524e02ad97eDfeF371bC883F2F5d6C480A`) are publicly queryable via `eth_call`. These are numeric votes, not governance text proposals, and are out of scope for v1. If Aerodrome introduces a formal proposal system in the future (e.g., via Agora or a custom Governor), this module should be revisited.

---

## Caching Strategy

Deployed on Vercel serverless (no persistent disk). Two options considered:

1. **In-memory cache** (implemented as module-level `Map`): Zero infrastructure cost. Cache is per-instance and lost on cold starts. Suitable for burst deduplication within a single request wave. Not implemented in v1 to keep the module simple; easy to add.

2. **`@vercel/kv` (Redis)**:  Already a project dependency. Allows cross-instance cache sharing with configurable TTL. Recommended for production use if proposal list fetching becomes a hot path. Requires `KV_REST_API_URL` and `KV_REST_API_TOKEN` env vars (already configured for other features in this repo).

**Decision for v1**: No cache implemented. The module is internal-only (no public route exposes it), so call frequency will be low. Add KV caching when a consumer surfaces latency concerns.
