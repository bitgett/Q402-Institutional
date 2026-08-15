/**
 * relay-tier-settlement.test.ts
 *
 * AC-9: RelayedTx gains a `tier` field, set at write time from keyRecord.plan.
 *   - A trial relay writes tier="trial"
 *   - A paid relay writes tier="paid"
 *
 * AC-10: /api/stats/public exposes a tier-split (trial vs paid) in its response.
 *   - incrStatsCounters accepts an optional `tier` and increments
 *     stats:hash:tierSplit accordingly
 *   - getStatsCounters returns `tierSplit: { trial: {...}, paid: {...} }`
 *   - A trial settlement increments the trial counter; a paid one the paid counter
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

// ── In-memory KV ─────────────────────────────────────────────────────────────
const store = new Map<string, unknown>();
const hstore = new Map<string, Map<string, number>>();

const mockKv = vi.hoisted(() => ({
  get:          vi.fn(),
  set:          vi.fn(),
  incr:         vi.fn(),
  incrbyfloat:  vi.fn(),
  sadd:         vi.fn(),
  scard:        vi.fn(),
  hincrby:      vi.fn(),
  hincrbyfloat: vi.fn(),
  hgetall:      vi.fn(),
  rpush:        vi.fn(),
  ltrim:        vi.fn(),
  hincrbyfloatmulti: vi.fn(),
  lrange:       vi.fn(),
  eval:         vi.fn(),
  del:          vi.fn(),
  decrby:       vi.fn(),
  incrby:       vi.fn(),
}));

vi.mock("@vercel/kv", () => ({ kv: mockKv }));

function resetStores() {
  store.clear();
  hstore.clear();
}

beforeEach(() => {
  resetStores();
  vi.clearAllMocks();

  mockKv.get.mockImplementation((key: string) => Promise.resolve(store.get(key) ?? null));
  mockKv.set.mockImplementation((key: string, val: unknown) => {
    store.set(key, val);
    return Promise.resolve("OK");
  });
  mockKv.incr.mockImplementation((key: string) => {
    const cur = (store.get(key) as number | undefined) ?? 0;
    store.set(key, cur + 1);
    return Promise.resolve(cur + 1);
  });
  mockKv.incrbyfloat.mockImplementation((key: string, by: number) => {
    const cur = (store.get(key) as number | undefined) ?? 0;
    store.set(key, cur + by);
    return Promise.resolve(cur + by);
  });
  mockKv.sadd.mockImplementation(() => Promise.resolve(1));
  mockKv.scard.mockImplementation(() => Promise.resolve(0));
  mockKv.hincrby.mockImplementation((hkey: string, field: string, by: number) => {
    let h = hstore.get(hkey);
    if (!h) { h = new Map(); hstore.set(hkey, h); }
    const cur = h.get(field) ?? 0;
    h.set(field, cur + by);
    return Promise.resolve(cur + by);
  });
  mockKv.hincrbyfloat.mockImplementation((hkey: string, field: string, by: number) => {
    let h = hstore.get(hkey);
    if (!h) { h = new Map(); hstore.set(hkey, h); }
    const cur = h.get(field) ?? 0;
    h.set(field, cur + by);
    return Promise.resolve(cur + by);
  });
  mockKv.hgetall.mockImplementation((hkey: string) => {
    const h = hstore.get(hkey);
    if (!h) return Promise.resolve(null);
    return Promise.resolve(Object.fromEntries(h));
  });
  mockKv.rpush.mockImplementation((_key: string, _val: unknown) => Promise.resolve(1));
  mockKv.ltrim.mockResolvedValue("OK");
  mockKv.lrange.mockResolvedValue([]);
  mockKv.eval.mockImplementation((_script: string, keys: string[]) => {
    const key = keys[0];
    const cur = (store.get(key) as number | undefined) ?? 0;
    const next = cur - 1;
    if (next < 0) return Promise.resolve(-1);
    store.set(key, next);
    return Promise.resolve(next);
  });
  mockKv.del.mockResolvedValue(1);
  mockKv.incrby.mockImplementation((key: string, n: number) => {
    const cur = (store.get(key) as number | undefined) ?? 0;
    store.set(key, cur + n);
    return Promise.resolve(cur + n);
  });
  mockKv.decrby.mockImplementation((key: string, n: number) => {
    const cur = (store.get(key) as number | undefined) ?? 0;
    store.set(key, cur - n);
    return Promise.resolve(cur - n);
  });
});

import { incrStatsCounters, getStatsCounters } from "@/app/lib/db";

// ── AC-9 source guard ─────────────────────────────────────────────────────────

describe("AC-9: RelayedTx.tier field exists in the type definition", () => {
  it("db.ts defines tier?: 'trial' | 'paid' on RelayedTx", () => {
    const src = readFileSync(resolve(__dirname, "..", "app", "lib", "db.ts"), "utf8");
    expect(src).toMatch(/tier\??\s*:\s*["']trial["']\s*\|\s*["']paid["']/);
  });

  it("relay route sets tier from isTrialScopedKey at recordRelayedTx call site", () => {
    const src = readFileSync(
      resolve(__dirname, "..", "app", "api", "relay", "route.ts"),
      "utf8",
    );
    // The relay route must pass tier to recordRelayedTx.
    expect(src).toMatch(/tier\s*:\s*isTrialScopedKey\s*\?\s*["']trial["']\s*:\s*["']paid["']/);
  });
});

// ── AC-10: incrStatsCounters tier-split ──────────────────────────────────────

describe("AC-10: incrStatsCounters increments tier-split counters", () => {
  it("a trial settlement increments stats:hash:tierSplit trial:settlements", async () => {
    await incrStatsCounters({
      payer: "0xpayer1", recipient: "0xrec1", chain: "bnb", amountUsd: 10, tier: "trial",
    });

    const counters = await getStatsCounters();
    expect(counters.tierSplit.trial.settlements).toBe(1);
    expect(counters.tierSplit.trial.volumeUsd).toBe(10);
    expect(counters.tierSplit.paid.settlements).toBe(0);
  });

  it("a paid settlement increments stats:hash:tierSplit paid:settlements", async () => {
    await incrStatsCounters({
      payer: "0xpayer2", recipient: "0xrec2", chain: "eth", amountUsd: 50, tier: "paid",
    });

    const counters = await getStatsCounters();
    expect(counters.tierSplit.paid.settlements).toBe(1);
    expect(counters.tierSplit.paid.volumeUsd).toBe(50);
    expect(counters.tierSplit.trial.settlements).toBe(0);
  });

  it("trial and paid settle independently; totalSettlements is their sum", async () => {
    await incrStatsCounters({
      payer: "0xp1", recipient: "0xr1", chain: "bnb", amountUsd: 5, tier: "trial",
    });
    await incrStatsCounters({
      payer: "0xp2", recipient: "0xr2", chain: "eth", amountUsd: 20, tier: "paid",
    });
    await incrStatsCounters({
      payer: "0xp3", recipient: "0xr3", chain: "bnb", amountUsd: 3, tier: "trial",
    });

    const counters = await getStatsCounters();
    expect(counters.totalSettlements).toBe(3);
    expect(counters.tierSplit.trial.settlements).toBe(2);
    expect(counters.tierSplit.trial.volumeUsd).toBeCloseTo(8, 2);
    expect(counters.tierSplit.paid.settlements).toBe(1);
    expect(counters.tierSplit.paid.volumeUsd).toBeCloseTo(20, 2);
  });

  it("missing tier param does not write to tier-split (backward-compat)", async () => {
    await incrStatsCounters({
      payer: "0xp1", recipient: "0xr1", chain: "bnb", amountUsd: 5,
      // no tier field
    });

    const counters = await getStatsCounters();
    expect(counters.totalSettlements).toBe(1);
    expect(counters.tierSplit.trial.settlements).toBe(0);
    expect(counters.tierSplit.paid.settlements).toBe(0);
  });
});

// ── AC-10: getStatsCounters returns tierSplit with correct structure ──────────

describe("AC-10: getStatsCounters returns tierSplit field", () => {
  it("returns zero tierSplit when no tier counters have been written", async () => {
    const c = await getStatsCounters();
    expect(c.tierSplit).toEqual({
      trial: { settlements: 0, volumeUsd: 0 },
      paid:  { settlements: 0, volumeUsd: 0 },
    });
  });
});

// ── AC-10: /api/stats/public exposes tierSplit ────────────────────────────────

describe("AC-10: /api/stats/public route exposes tierSplit field", () => {
  it("route source includes tierSplit in the response shape", () => {
    const src = readFileSync(
      resolve(__dirname, "..", "app", "api", "stats", "public", "route.ts"),
      "utf8",
    );
    expect(src).toMatch(/tierSplit/);
  });
});
