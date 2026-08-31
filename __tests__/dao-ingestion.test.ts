import { describe, it, expect, vi, beforeEach } from "vitest";
import { listProposals, getProposal } from "@/app/lib/dao-ingestion/index";
import { mapState } from "@/app/lib/dao-ingestion/snapshot";
import { aerodromeList, aerodromeGet } from "@/app/lib/dao-ingestion/aerodrome";

// ---------------------------------------------------------------------------
// Real-fetched fixtures (captured from live APIs 2026-08-28)
// ---------------------------------------------------------------------------

const MOONWELL_PROPOSAL_RAW = {
  id: "0x880559f33ba9235b22eab4ea5e9506afa1327a1f5693927cd748aa39d087b833",
  title: "Remediation of Bad Debt From 10/10 Using Reserves",
  body: "### **Summary**\n\nThis proposal seeks to use protocol reserves on Base to cover approximately $1.7M in bad debt resulting from the October 10th flash-crash event caused by extreme market dislocation and oracle mispricing.\n\nThe goal is to restore full solvency and maintain the overall health of the protocol.\n\n### **Background**\n\nOn October 10th, extreme cross-venue price dislocations allowed an attacker to:\n\n-   Flash-loan cbBTC/USDC\n    \n-   Use these as collateral\n    \n-   Borrow VIRTUAL, MORPHO, and AERO at depressed oracle valuations\n    \n-   Sell those borrowed assets into deeper liquidity at higher prices\n    \n-   Repay loans and withdraw collateral",
  state: "closed",
  start: 1762806093,
  end: 1763065293,
  choices: ["Yes: use reserves", "No: leave bad debt as is", "Abstain"],
};

const MOONWELL_LIST_RAW = {
  proposals: [
    {
      id: "0x880559f33ba9235b22eab4ea5e9506afa1327a1f5693927cd748aa39d087b833",
      title: "Remediation of Bad Debt From 10/10 Using Reserves",
      state: "closed",
    },
    {
      id: "0x61a0278313f4637a45f1018e6ca37d05ac3c2f2ac4715d6b1b94bd6fbe25e92c",
      title: "Upgrade Moonwell's Liquidation Incentive Recapture on Optimism's ETH/USD Market",
      state: "closed",
    },
  ],
};

const MORPHO_PROPOSAL_RAW = {
  id: "0xa9fcf1d33d68f3b978e8e572e98825842bf9acebf055f680fa38507bcfb8ddfc",
  title: "MIP 133 - Add Spearbit as DAO Multisig Signer and Update Threshold to 6",
  body: "This proposal asks the Morpho DAO to approve the addition of Spearbit as a trusted signer on the DAO multisig and to increase the multisig signing threshold to 6-of-10 on Ethereum.\n\nThe objective is to strengthen the DAO’s operational security by adding a professional, independent signing party with dedicated secure signing procedures, while preserving the DAO’s ability to execute routine governance and operational transactions.",
  state: "closed",
  start: 1787090372,
  end: 1787349572,
  choices: ["For", "Against", "Abstain"],
};

const MORPHO_LIST_RAW = {
  proposals: [
    {
      id: "0xa9fcf1d33d68f3b978e8e572e98825842bf9acebf055f680fa38507bcfb8ddfc",
      title: "MIP 133 - Add Spearbit as DAO Multisig Signer and Update Threshold to 6",
      state: "closed",
    },
    {
      id: "0x83443370986177da725526ef2f3bdab380ee831d14e697b9cae21cc4bf7eb848",
      title: "MIP 131 - Allocation of a Grant for the Morpho Association’s Strategic Support Program (2026-2030)",
      state: "closed",
    },
  ],
};

// Discourse fixtures (captured from forum.morpho.org/search.json?q=MIP+133 and t/2383.json)
const MORPHO_DISCOURSE_SEARCH = {
  topics: [
    {
      id: 2383,
      slug: "mip-133-add-spearbit-as-a-dao-multisig-signer-and-update-threshold-to-6-10",
      title: "MIP 133 - Add Spearbit as a DAO multisig signer and update threshold to 6/10",
    },
  ],
};

const MORPHO_DISCOURSE_TOPIC = {
  post_stream: {
    posts: [
      {
        cooked:
          "<h1>MIP 133 - Add Spearbit as a DAO multisig signer and update threshold to 6/10</h1>" +
          "<h2>Summary</h2><p>This proposal asks the Morpho DAO to approve the addition of Spearbit " +
          "as a trusted signer on the DAO multisig and to increase the multisig signing threshold " +
          "to 6-of-10 on Ethereum.</p><h2>Objective</h2><p>Strengthen the DAO's operational security " +
          "by adding a professional, independent signing party with dedicated secure signing procedures, " +
          "while preserving the DAO's ability to execute routine governance and operational transactions.</p>",
      },
    ],
  },
};

// ---------------------------------------------------------------------------
// mapState unit tests (pure, no network)
// ---------------------------------------------------------------------------

describe("mapState", () => {
  it("maps 'active' to active", () => expect(mapState("active")).toBe("active"));
  it("maps 'pending' to pending", () => expect(mapState("pending")).toBe("pending"));
  it("maps 'closed' to closed", () => expect(mapState("closed")).toBe("closed"));
  it("maps unknown to closed", () => expect(mapState("cancelled")).toBe("closed"));
});

// ---------------------------------------------------------------------------
// Aerodrome — AC-4 confirmed downgrade (no network, no fetch)
// ---------------------------------------------------------------------------

describe("aerodrome (AC-4 downgrade)", () => {
  it("listProposals returns structured error", () => {
    const r = aerodromeList(10);
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.dao).toBe("aerodrome");
      expect(r.reason).toMatch(/ve\(3,3\)/i);
    }
  });

  it("getProposal returns structured error with proposalId", () => {
    const r = aerodromeGet("test-id");
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.dao).toBe("aerodrome");
      expect(r.proposalId).toBe("test-id");
      expect(r.reason).toMatch(/no text proposal/i);
    }
  });
});

// ---------------------------------------------------------------------------
// Unknown DAO — structured error
// ---------------------------------------------------------------------------

describe("unknown DAO", () => {
  it("listProposals returns structured error", async () => {
    const r = await listProposals("unknowndao");
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.dao).toBe("unknowndao");
      expect(r.reason).toMatch(/unknown dao/i);
    }
  });

  it("getProposal returns structured error", async () => {
    const r = await getProposal("unknowndao", "abc");
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.dao).toBe("unknowndao");
      expect(r.proposalId).toBe("abc");
    }
  });
});

// ---------------------------------------------------------------------------
// Moonwell — with mocked fetch
// ---------------------------------------------------------------------------

describe("moonwell with mocked fetch", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it("listProposals returns normalized summaries", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({
        ok: true,
        json: async () => ({ data: MOONWELL_LIST_RAW }),
      }),
    );

    const r = await listProposals("moonwell", 10);
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.proposals).toHaveLength(2);
      expect(r.proposals[0]).toMatchObject({
        id: MOONWELL_PROPOSAL_RAW.id,
        title: MOONWELL_PROPOSAL_RAW.title,
        state: "closed",
      });
    }
  });

  it("getProposal returns full normalized object with required fields", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({
        ok: true,
        json: async () => ({ data: { proposal: MOONWELL_PROPOSAL_RAW } }),
      }),
    );

    const r = await getProposal("moonwell", MOONWELL_PROPOSAL_RAW.id);
    expect(r.ok).toBe(true);
    if (r.ok) {
      const p = r.proposal;
      expect(p.dao).toBe("moonwell");
      expect(p.proposalId).toBe(MOONWELL_PROPOSAL_RAW.id);
      expect(p.title).toBe(MOONWELL_PROPOSAL_RAW.title);
      expect(p.body.length).toBeGreaterThan(100);
      expect(p.state).toBe("closed");
      expect(p.startTime).toBe(1762806093);
      expect(p.endTime).toBe(1763065293);
      expect(p.choices).toEqual(MOONWELL_PROPOSAL_RAW.choices);
      expect(p.url).toContain("moonwell-governance.eth");
      expect(p.sources).toHaveLength(1);
      expect(p.sources[0].type).toBe("snapshot");
    }
  });

  it("getProposal returns structured error on fetch failure", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockRejectedValue(new Error("network error")),
    );

    const r = await getProposal("moonwell", MOONWELL_PROPOSAL_RAW.id);
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.dao).toBe("moonwell");
      expect(r.proposalId).toBe(MOONWELL_PROPOSAL_RAW.id);
      expect(typeof r.sourceUrl).toBe("string");
      expect(typeof r.reason).toBe("string");
      expect(r.reason.length).toBeGreaterThan(0);
    }
  });

  it("getProposal returns structured error on HTTP failure", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({ ok: false, status: 503, json: async () => ({}) }),
    );

    const r = await getProposal("moonwell", MOONWELL_PROPOSAL_RAW.id);
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.reason).toMatch(/503|HTTP/i);
    }
  });

  it("listProposals returns structured error on fetch failure", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockRejectedValue(new Error("timeout")),
    );

    const r = await listProposals("moonwell", 10);
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.dao).toBe("moonwell");
      expect(r.proposalId).toBeNull();
      expect(r.reason).toContain("timeout");
    }
  });
});

// ---------------------------------------------------------------------------
// Morpho — with mocked fetch (Snapshot + Discourse enrichment)
// ---------------------------------------------------------------------------

describe("morpho with mocked fetch", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it("listProposals returns normalized summaries", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({
        ok: true,
        json: async () => ({ data: MORPHO_LIST_RAW }),
      }),
    );

    const r = await listProposals("morpho", 10);
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.proposals.length).toBeGreaterThanOrEqual(2);
      expect(r.proposals[0].state).toBe("closed");
    }
  });

  it("getProposal enriches body from Discourse when available", async () => {
    const mockFetch = vi
      .fn()
      // 1st call: Snapshot GraphQL
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({ data: { proposal: MORPHO_PROPOSAL_RAW } }),
      })
      // 2nd call: Discourse search
      .mockResolvedValueOnce({
        ok: true,
        json: async () => MORPHO_DISCOURSE_SEARCH,
      })
      // 3rd call: Discourse topic
      .mockResolvedValueOnce({
        ok: true,
        json: async () => MORPHO_DISCOURSE_TOPIC,
      });

    vi.stubGlobal("fetch", mockFetch);

    const r = await getProposal("morpho", MORPHO_PROPOSAL_RAW.id);
    expect(r.ok).toBe(true);
    if (r.ok) {
      const p = r.proposal;
      expect(p.dao).toBe("morpho");
      expect(p.title).toBe(MORPHO_PROPOSAL_RAW.title);
      // Body should come from Discourse (HTML stripped) and contain substantive text
      expect(p.body).toMatch(/Spearbit/i);
      expect(p.body).not.toContain("<h1>");
      expect(p.body).not.toContain("<p>");
      // Should have both snapshot and discourse sources
      expect(p.sources.some((s) => s.type === "snapshot")).toBe(true);
      expect(p.sources.some((s) => s.type === "discourse")).toBe(true);
    }
  });

  it("getProposal falls back to Snapshot body when Discourse fails", async () => {
    const mockFetch = vi
      .fn()
      // 1st call: Snapshot GraphQL
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({ data: { proposal: MORPHO_PROPOSAL_RAW } }),
      })
      // 2nd call: Discourse search fails
      .mockRejectedValueOnce(new Error("Discourse down"));

    vi.stubGlobal("fetch", mockFetch);

    const r = await getProposal("morpho", MORPHO_PROPOSAL_RAW.id);
    expect(r.ok).toBe(true);
    if (r.ok) {
      // Falls back to Snapshot body
      expect(r.proposal.body).toBe(MORPHO_PROPOSAL_RAW.body);
      // Only one source (snapshot), no discourse
      expect(r.proposal.sources).toHaveLength(1);
      expect(r.proposal.sources[0].type).toBe("snapshot");
    }
  });

  it("getProposal returns structured error on Snapshot fetch failure", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockRejectedValue(new Error("connection refused")),
    );

    const r = await getProposal("morpho", MORPHO_PROPOSAL_RAW.id);
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.dao).toBe("morpho");
      expect(r.proposalId).toBe(MORPHO_PROPOSAL_RAW.id);
      expect(r.sourceUrl).toContain("snapshot");
      expect(r.reason).toContain("connection refused");
    }
  });

  it("getProposal returns object with all required v1 contract fields", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn()
        .mockResolvedValueOnce({
          ok: true,
          json: async () => ({ data: { proposal: MORPHO_PROPOSAL_RAW } }),
        })
        // Discourse search: no results (fallback to snapshot body)
        .mockResolvedValueOnce({
          ok: true,
          json: async () => ({ topics: [] }),
        }),
    );

    const r = await getProposal("morpho", MORPHO_PROPOSAL_RAW.id);
    expect(r.ok).toBe(true);
    if (r.ok) {
      const p = r.proposal;
      // Validate v1 contract field presence
      expect(typeof p.dao).toBe("string");
      expect(typeof p.proposalId).toBe("string");
      expect(typeof p.title).toBe("string");
      expect(typeof p.body).toBe("string");
      expect(["active", "closed", "pending"]).toContain(p.state);
      expect(typeof p.startTime).toBe("number");
      expect(typeof p.endTime).toBe("number");
      expect(Array.isArray(p.choices)).toBe(true);
      expect(typeof p.url).toBe("string");
      expect(Array.isArray(p.sources)).toBe(true);
      expect(p.sources.every((s) => s.type && s.url && s.fetchedAt)).toBe(true);
    }
  });
});

// ---------------------------------------------------------------------------
// HTML stripping (via Morpho Discourse path)
// ---------------------------------------------------------------------------

describe("Discourse HTML stripping", () => {
  it("strips HTML tags from Discourse cooked content", async () => {
    const htmlFixture =
      "<h1>Title</h1><p>Paragraph <strong>bold</strong> text.</p><ul><li>item</li></ul>";
    const discourse_topic = {
      post_stream: { posts: [{ cooked: htmlFixture }] },
    };

    const mockFetch = vi
      .fn()
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({ data: { proposal: MORPHO_PROPOSAL_RAW } }),
      })
      .mockResolvedValueOnce({
        ok: true,
        json: async () => MORPHO_DISCOURSE_SEARCH,
      })
      .mockResolvedValueOnce({
        ok: true,
        json: async () => discourse_topic,
      });

    vi.stubGlobal("fetch", mockFetch);

    const r = await getProposal("morpho", MORPHO_PROPOSAL_RAW.id);
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.proposal.body).not.toMatch(/<[^>]+>/);
      expect(r.proposal.body).toContain("Title");
      expect(r.proposal.body).toContain("bold");
    }
  });
});
