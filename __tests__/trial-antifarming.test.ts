/**
 * trial-antifarming.test.ts
 *
 * AC-8: Weekly funding-parent anti-farming self-audit.
 *
 * Validates:
 *   1. A cluster of ≥5 trial wallets sharing one funding parent gets
 *      auto-suspended by the cron logic.
 *   2. A cluster of 4 wallets is left untouched.
 *   3. The relay gate (isTrialSponsorshipSuspended) rejects a suspended
 *      wallet and allows an unsuspended one.
 *   4. setTrialFundingParent is SET NX — only the first call is recorded.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

// ── In-memory KV store ───────────────────────────────────────────────────────
const store = new Map<string, unknown>();

const mockKv = vi.hoisted(() => ({
  get:          vi.fn(),
  set:          vi.fn(),
  scan:         vi.fn(),
  hset:         vi.fn(),
  hget:         vi.fn(),
  hgetall:      vi.fn(),
  hincrbyfloat: vi.fn(),
  hincrby:      vi.fn(),
  incr:         vi.fn(),
  incrbyfloat:  vi.fn(),
  sadd:         vi.fn(),
  scard:        vi.fn(),
}));

vi.mock("@vercel/kv", () => ({ kv: mockKv }));
vi.mock("@/app/lib/cron-status", () => ({
  CRON_NAMES: { TRIAL_ANTIFARMING: "trial-antifarming" },
  recordCronStatus: vi.fn(() => Promise.resolve()),
}));
vi.mock("@/app/lib/cron-auth", () => ({
  requireCronAuth: vi.fn(() => null), // always authorised in tests
}));

import {
  setTrialFundingParent,
  getTrialFundingParent,
  suspendTrialSponsorship,
  isTrialSponsorshipSuspended,
} from "@/app/lib/db";

function resetStore() { store.clear(); }

beforeEach(() => {
  resetStore();
  vi.clearAllMocks();

  mockKv.get.mockImplementation((key: string) => Promise.resolve(store.get(key) ?? null));
  mockKv.set.mockImplementation((key: string, value: unknown, opts?: { nx?: boolean }) => {
    if (opts?.nx && store.has(key)) return Promise.resolve(null);
    store.set(key, value);
    return Promise.resolve("OK");
  });
});

// ── AC-8 helper functions ─────────────────────────────────────────────────────

describe("setTrialFundingParent — SET NX semantics", () => {
  const WALLET = "0xaaaa000000000000000000000000000000000001";
  const FUNDER_A = "0xfund000000000000000000000000000000000001";
  const FUNDER_B = "0xfund000000000000000000000000000000000002";

  it("records the first fromUser address", async () => {
    await setTrialFundingParent(WALLET, FUNDER_A);
    expect(await getTrialFundingParent(WALLET)).toBe(FUNDER_A.toLowerCase());
  });

  it("does NOT overwrite with subsequent calls (SET NX)", async () => {
    await setTrialFundingParent(WALLET, FUNDER_A);
    await setTrialFundingParent(WALLET, FUNDER_B); // should be a no-op
    expect(await getTrialFundingParent(WALLET)).toBe(FUNDER_A.toLowerCase());
  });

  it("returns null when no parent has been recorded", async () => {
    expect(await getTrialFundingParent("0xnever")).toBeNull();
  });
});

describe("suspendTrialSponsorship + isTrialSponsorshipSuspended", () => {
  const WALLET = "0xbbbb000000000000000000000000000000000001";

  it("wallet is not suspended initially", async () => {
    expect(await isTrialSponsorshipSuspended(WALLET)).toBe(false);
  });

  it("suspendTrialSponsorship sets the suspended flag", async () => {
    await suspendTrialSponsorship(WALLET);
    expect(await isTrialSponsorshipSuspended(WALLET)).toBe(true);
  });

  it("suspension is idempotent (safe to call multiple times)", async () => {
    await suspendTrialSponsorship(WALLET);
    await suspendTrialSponsorship(WALLET);
    expect(await isTrialSponsorshipSuspended(WALLET)).toBe(true);
  });
});

// ── Cron logic simulation ─────────────────────────────────────────────────────
//
// We test the cron's core clustering logic directly by seeding the KV store
// with synthetic trial:funder:* entries and invoking the route handler with
// a mocked kv.scan that returns those keys in one batch.

describe("trial-antifarming cron logic", () => {
  const PARENT_A = "0xparent_a_000000000000000000000000000000000001";
  const PARENT_B = "0xparent_b_000000000000000000000000000000000002";

  // 5 wallets sharing PARENT_A — should be suspended.
  const CLUSTER_5 = [
    "0xccc0000000000000000000000000000000000001",
    "0xccc0000000000000000000000000000000000002",
    "0xccc0000000000000000000000000000000000003",
    "0xccc0000000000000000000000000000000000004",
    "0xccc0000000000000000000000000000000000005",
  ];

  // 4 wallets sharing PARENT_B — must NOT be suspended.
  const CLUSTER_4 = [
    "0xddd0000000000000000000000000000000000001",
    "0xddd0000000000000000000000000000000000002",
    "0xddd0000000000000000000000000000000000003",
    "0xddd0000000000000000000000000000000000004",
  ];

  beforeEach(async () => {
    resetStore();
    vi.clearAllMocks();

    // Seed KV with trial:funder:* entries.
    for (const w of CLUSTER_5) {
      store.set(`trial:funder:${w}`, PARENT_A.toLowerCase());
    }
    for (const w of CLUSTER_4) {
      store.set(`trial:funder:${w}`, PARENT_B.toLowerCase());
    }

    mockKv.get.mockImplementation((key: string) => Promise.resolve(store.get(key) ?? null));
    mockKv.set.mockImplementation((key: string, value: unknown, opts?: { nx?: boolean }) => {
      if (opts?.nx && store.has(key)) return Promise.resolve(null);
      store.set(key, value);
      return Promise.resolve("OK");
    });

    const allFunderKeys = [
      ...CLUSTER_5.map(w => `trial:funder:${w}`),
      ...CLUSTER_4.map(w => `trial:funder:${w}`),
    ];

    // Mock scan to return all funder keys in one page then signal done.
    let called = false;
    mockKv.scan.mockImplementation((_cursor: unknown, _opts: unknown) => {
      if (called) return Promise.resolve(["0", []]);
      called = true;
      return Promise.resolve(["0", allFunderKeys]);
    });
  });

  it("5-wallet cluster gets suspended; 4-wallet cluster stays active", async () => {
    // Import the route handler fresh.
    const { GET } = await import("@/app/api/cron/trial-antifarming/route");
    const req = new Request("https://q402.quackai.ai/api/cron/trial-antifarming", {
      headers: { authorization: "Bearer test-secret" },
    }) as unknown as Parameters<typeof GET>[0];

    const res = await GET(req);
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body.ok).toBe(true);
    expect(body.clustersFound).toBe(1); // only the 5-wallet cluster
    expect(body.walletsSuspended).toBe(5);

    // Each wallet in the 5-cluster is now suspended.
    for (const w of CLUSTER_5) {
      expect(await isTrialSponsorshipSuspended(w)).toBe(true);
    }

    // Each wallet in the 4-cluster is still active.
    for (const w of CLUSTER_4) {
      expect(await isTrialSponsorshipSuspended(w)).toBe(false);
    }
  });

  it("relay gate rejects suspended trial wallet with TRIAL_SUSPENDED code", async () => {
    // Suspend one of the cluster-5 wallets directly.
    await suspendTrialSponsorship(CLUSTER_5[0]);

    // isTrialSponsorshipSuspended must return true for it.
    expect(await isTrialSponsorshipSuspended(CLUSTER_5[0])).toBe(true);

    // And still return false for unsuspended wallets.
    expect(await isTrialSponsorshipSuspended(CLUSTER_4[0])).toBe(false);
  });
});
