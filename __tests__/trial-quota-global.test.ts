/**
 * trial-quota-global.test.ts
 *
 * AC-3: Proves that the 500-tx trial cap is a SINGLE global counter per
 * wallet address — no per-chain segment. A wallet that burns N credits on
 * chain "bnb" has exactly 500 - N remaining when it relays on a second
 * chain (e.g. "avax"), because both chains decrement the same
 * `quota:trial:{addr}` key.
 *
 * Source-grep proof: db.ts exposes `scopedQuotaKey` = `quota:${scope}:${addr}`
 * with NO chainId component — confirmed at db.ts:1011-1012.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

// ── In-memory KV store ───────────────────────────────────────────────────────
const store = new Map<string, unknown>();

const mockKv = vi.hoisted(() => ({
  get:      vi.fn(),
  set:      vi.fn(),
  del:      vi.fn(),
  incrby:   vi.fn(),
  decrby:   vi.fn(),
  sadd:     vi.fn(),
  srem:     vi.fn(),
  smembers: vi.fn(),
  hset:     vi.fn(),
  hget:     vi.fn(),
  hgetall:  vi.fn(),
  hincrbyfloat: vi.fn(),
  eval:     vi.fn(),
}));

vi.mock("@vercel/kv", () => ({ kv: mockKv }));
vi.mock("@/app/lib/ops-alert", () => ({ sendOpsAlert: vi.fn(() => Promise.resolve()) }));

import {
  addScopedCredits,
  decrementScopedCredit,
  getScopedCredits,
  initScopedQuotaIfNeeded,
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
  mockKv.del.mockImplementation((key: string) => {
    const had = store.has(key);
    store.delete(key);
    return Promise.resolve(had ? 1 : 0);
  });
  mockKv.incrby.mockImplementation((key: string, n: number) => {
    const cur = (store.get(key) as number | undefined) ?? 0;
    const next = cur + n;
    store.set(key, next);
    return Promise.resolve(next);
  });
  mockKv.decrby.mockImplementation((key: string, n: number) => {
    const cur = (store.get(key) as number | undefined) ?? 0;
    const next = cur - n;
    store.set(key, next);
    return Promise.resolve(next);
  });
  // Simulates decrementScopedCredit Lua: DECRBY 1, floor at 0 (returns -1 on underflow).
  mockKv.eval.mockImplementation((_script: string, keys: string[]) => {
    const key = keys[0];
    const cur = (store.get(key) as number | undefined) ?? 0;
    const next = cur - 1;
    if (next < 0) return Promise.resolve(-1);
    store.set(key, next);
    return Promise.resolve(next);
  });
});

const ADDR = "0xdead000000000000000000000000000000000001";
const TRIAL_CAP = 500;

describe("AC-3: trial quota key has no chain component (global counter)", () => {
  it("quota:trial:{addr} key contains no chain segment", () => {
    // Source-grep proof: the scoped key builder at db.ts ~L1011-1012 is:
    //   `quota:${scope}:${addr.toLowerCase()}`
    // There is no chain variable in the key — any chain's trial relay
    // decrements the same Redis key.
    const dbSource = readFileSync(
      resolve(__dirname, "..", "app", "lib", "db.ts"),
      "utf8",
    );
    // The key template must include scope and addr — but NOT a chain placeholder.
    expect(dbSource).toMatch(/quota:\$\{scope\}:\$\{addr/);
    // Confirm there is no chainId or chain variable interpolated into the quota key.
    expect(dbSource).not.toMatch(/quota:\$\{scope\}:\$\{.*chain.*\}/);
  });

  it("N trial decrements on chain 'bnb' leave 500-N credits for a relay on chain 'avax'", async () => {
    // Seed the wallet with the full 500-tx trial cap.
    await addScopedCredits(ADDR, "trial", TRIAL_CAP);
    expect(await getScopedCredits(ADDR, "trial")).toBe(TRIAL_CAP);

    // Simulate 7 trial relay decrements (e.g., on chain "bnb").
    // The decrementScopedCredit function doesn't take a chain parameter —
    // it always operates on quota:trial:{addr}, which is the global proof.
    const N = 7;
    for (let i = 0; i < N; i++) {
      const dec = await decrementScopedCredit(ADDR, "trial");
      expect(dec.ok).toBe(true);
    }

    // The remaining credits must be exactly 500 - N regardless of which
    // chain the next relay would be on, because the counter is global.
    const remaining = await getScopedCredits(ADDR, "trial");
    expect(remaining).toBe(TRIAL_CAP - N);
  });

  it("initScopedQuotaIfNeeded on a different chain does not reset the shared counter", async () => {
    // Seed and burn some credits.
    await addScopedCredits(ADDR, "trial", TRIAL_CAP);
    await decrementScopedCredit(ADDR, "trial");
    await decrementScopedCredit(ADDR, "trial");
    const before = await getScopedCredits(ADDR, "trial");
    expect(before).toBe(TRIAL_CAP - 2);

    // Calling initScopedQuotaIfNeeded (SET NX — the relay does this before
    // decrement) must NOT overwrite the existing counter even if called for
    // a "different chain" context — because the key is chain-agnostic.
    await initScopedQuotaIfNeeded(ADDR, "trial", 500);
    const after = await getScopedCredits(ADDR, "trial");
    expect(after).toBe(TRIAL_CAP - 2); // unchanged — SET NX is a no-op when key exists
  });

  it("trial and paid pools are independent (cross-check)", async () => {
    // Confirm trial decrements never touch the paid pool.
    await addScopedCredits(ADDR, "trial", TRIAL_CAP);
    await addScopedCredits(ADDR, "paid", 1000);

    for (let i = 0; i < 50; i++) {
      await decrementScopedCredit(ADDR, "trial");
    }

    expect(await getScopedCredits(ADDR, "trial")).toBe(TRIAL_CAP - 50);
    expect(await getScopedCredits(ADDR, "paid")).toBe(1000); // untouched
  });
});
