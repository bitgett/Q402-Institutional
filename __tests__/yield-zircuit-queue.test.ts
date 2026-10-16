/**
 * yield-zircuit-queue.test.ts
 *
 * Pending Zircuit withdrawals are funds the wallet still owns (the keeper pays USDC
 * to the wallet 14-21 days after the request). These tests pin that they are found
 * from the CHAIN, not from KV, and that no read failure turns into a silent "none":
 *
 *  - pending requests + exposure come from a composer queue scan (KV empty is fine)
 *  - the scan low-water mark only ever skips finished entries; a corrupt mark rescans
 *  - any failed entry read THROWS (no silent gaps)
 *  - KV history ids are hints: verified on-chain, foreign/stale ids dropped
 *  - request ids are recorded with an atomic set add (no lost update)
 *  - GC exposure is ungated; the policy view is 0 until execution is wired
 *  - a dust share gift is not listed as a position but still counts as exposure
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";

interface Entry { initiator: string; shareAmount: bigint; fulfilled: boolean; canceled: boolean; minAmountLD: bigint }

const chain = vi.hoisted(() => ({
  shares: new Map<string, bigint>(),
  queue: [] as Entry[],
  failIds: new Set<bigint>(),
  multicallIds: [] as bigint[][],
  pricePpm: 1_050_000n, // 1 share = 1.05 USDC
}));

const store = vi.hoisted(() => ({
  map: new Map<string, unknown>(),
  sets: new Map<string, Set<string>>(),
  fail: false,
}));

vi.mock("@vercel/kv", () => {
  const guard = () => { if (store.fail) throw new Error("KV down"); };
  return {
    kv: {
      get: vi.fn(async (k: string) => { guard(); return store.map.get(k) ?? null; }),
      set: vi.fn(async (k: string, v: unknown) => { guard(); store.map.set(k, v); return "OK"; }),
      sadd: vi.fn(async (k: string, ...m: string[]) => {
        guard();
        // Yield between read and write, like a real network round trip.
        await new Promise((r) => setTimeout(r, 1));
        const set = store.sets.get(k) ?? new Set<string>();
        for (const x of m) set.add(x);
        store.sets.set(k, set);
        return m.length;
      }),
      smembers: vi.fn(async (k: string) => { guard(); return [...(store.sets.get(k) ?? [])]; }),
    },
  };
});

vi.mock("viem", async (importOriginal) => {
  const actual = await importOriginal<typeof import("viem")>();
  const fake = {
    getBlockNumber: async () => 1_000_000n,
    readContract: async ({ functionName, args }: { functionName: string; args: unknown[] }) => {
      if (functionName === "balanceOf") return chain.shares.get(String(args[0]).toLowerCase()) ?? 0n;
      if (functionName === "convertToAssets") return ((args[0] as bigint) * chain.pricePpm) / 1_000_000n;
      if (functionName === "getWithdrawalQueueLength") return BigInt(chain.queue.length);
      throw new Error(`unexpected read ${functionName}`);
    },
    multicall: async ({ contracts }: { contracts: { args: [bigint] }[] }) => {
      const ids = contracts.map((c) => c.args[0]);
      chain.multicallIds.push(ids);
      return ids.map((id) => {
        if (chain.failIds.has(id) || id >= BigInt(chain.queue.length)) throw new Error(`entry ${id} read failed`);
        const e = chain.queue[Number(id)];
        return { initiator: e.initiator, shareAmount: e.shareAmount, sendParam: { minAmountLD: e.minAmountLD }, fulfilled: e.fulfilled, canceled: e.canceled };
      });
    },
  };
  return { ...actual, createPublicClient: () => fake };
});

import {
  __setZircuitExecutionWiredForTests,
  zircuitPendingRequests,
  zircuitWithdrawalRequests,
  zircuitExposureStrict,
  zircuitTotalPositionValueStrict,
  recordZircuitRequest,
  zircuitAdapter,
} from "@/app/lib/yield/zircuit";

const W = "0x1111111111111111111111111111111111111111";
const OTHER = "0x2222222222222222222222222222222222222222";
const LWM_KEY = "aw:yield:zircuit:queue-lwm";
const entry = (initiator: string, shareAmount: bigint, state: "pending" | "processed" | "canceled" = "pending"): Entry => ({
  initiator, shareAmount, fulfilled: state === "processed", canceled: state === "canceled", minAmountLD: (shareAmount * 99n) / 100n,
});

beforeEach(() => {
  chain.shares.clear();
  chain.queue = [];
  chain.failIds.clear();
  chain.multicallIds = [];
  store.map.clear();
  store.sets.clear();
  store.fail = false;
  __setZircuitExecutionWiredForTests(true);
});
afterEach(() => __setZircuitExecutionWiredForTests(null));

describe("pending requests come from the chain", () => {
  it("finds the wallet's pending request with KV empty, ignoring others' and finished ones", async () => {
    chain.queue = [entry(W, 5_000_000n, "processed"), entry(OTHER, 7_000_000n), entry(W, 3_000_000n), entry(W, 1_000_000n, "canceled")];
    const rows = await zircuitPendingRequests("base", W);
    expect(rows.map((r) => [r.requestId, r.status])).toEqual([["2", "pending"]]);
    expect(rows[0].estimatedAssets).toBe("3.15");
  });

  it("exposure = wallet shares + pending queued shares (a fully-queued wallet is not $0)", async () => {
    chain.queue = [entry(W, 4_000_000n)];
    expect(await zircuitExposureStrict("base", W)).toBeCloseTo(4.2, 6);
    chain.shares.set(W, 6_000_000n);
    expect(await zircuitExposureStrict("base", W)).toBeCloseTo(10.5, 6);
  });
});

describe("scan low-water mark", () => {
  it("advances to the first pending entry and skips finished ones next time", async () => {
    chain.queue = [entry(OTHER, 1n, "processed"), entry(OTHER, 1n, "canceled"), entry(W, 2_000_000n), entry(OTHER, 1n, "processed")];
    await zircuitPendingRequests("base", W);
    expect(store.map.get(LWM_KEY)).toBe("2");
    chain.multicallIds = [];
    await zircuitPendingRequests("base", W);
    expect(chain.multicallIds.flat()).toEqual([2n, 3n]);
  });

  it("a mark past the queue end (corrupt) falls back to a full scan", async () => {
    chain.queue = [entry(W, 2_000_000n)];
    store.map.set(LWM_KEY, "999");
    const rows = await zircuitPendingRequests("base", W);
    expect(rows.map((r) => r.requestId)).toEqual(["0"]);
  });

  it("an unreadable mark (KV down) still finds pending funds", async () => {
    chain.queue = [entry(W, 2_000_000n)];
    store.fail = true;
    expect(await zircuitExposureStrict("base", W)).toBeCloseTo(2.1, 6);
  });
});

describe("no silent gaps", () => {
  it("a failed entry read throws instead of dropping the entry", async () => {
    chain.queue = [entry(W, 2_000_000n), entry(W, 3_000_000n)];
    chain.failIds.add(1n);
    await expect(zircuitPendingRequests("base", W)).rejects.toThrow("entry 1 read failed");
    await expect(zircuitExposureStrict("base", W)).rejects.toThrow();
  });

  it("history read throws on a KV failure (the pending part alone stays available)", async () => {
    chain.queue = [entry(W, 2_000_000n)];
    await recordZircuitRequest(W, 0);
    store.fail = true;
    await expect(zircuitWithdrawalRequests("base", W)).rejects.toThrow("KV down");
    expect((await zircuitPendingRequests("base", W)).length).toBe(1);
  });
});

describe("KV history hints", () => {
  it("are verified on-chain: foreign and stale ids are dropped, pending is not duplicated", async () => {
    chain.queue = [entry(W, 5_000_000n, "processed"), entry(OTHER, 7_000_000n), entry(W, 3_000_000n)];
    for (const id of [0, 1, 2, 99]) await recordZircuitRequest(W, id);
    const rows = await zircuitWithdrawalRequests("base", W);
    expect(rows.map((r) => [r.requestId, r.status])).toEqual([["2", "pending"], ["0", "processed"]]);
  });

  it("concurrent records keep every id (atomic set add, no lost update)", async () => {
    await Promise.all([recordZircuitRequest(W, 5), recordZircuitRequest(W, 6), recordZircuitRequest(W, 7)]);
    expect([...(store.sets.get(`aw:yield:zircuit:requests:${W}`) ?? [])].sort()).toEqual(["5", "6", "7"]);
  });
});

describe("gating of the totals", () => {
  it("GC exposure is ungated; the policy view is 0 until execution is wired", async () => {
    __setZircuitExecutionWiredForTests(false);
    chain.shares.set(W, 10_000_000n);
    expect(await zircuitExposureStrict("base", W)).toBeCloseTo(10.5, 6);
    expect(await zircuitTotalPositionValueStrict("base", W)).toBe(0);
    __setZircuitExecutionWiredForTests(true);
    expect(await zircuitTotalPositionValueStrict("base", W)).toBeCloseTo(10.5, 6);
  });

  it("non-Base chains are never read", async () => {
    expect(await zircuitExposureStrict("bnb", W)).toBe(0);
  });
});

describe("dust", () => {
  it("a 1-wei share gift is not listed as a position, but counts as exposure", async () => {
    chain.shares.set(W, 1n);
    expect(await zircuitAdapter.getPositionsStrict("base", W)).toEqual([]);
    expect(await zircuitExposureStrict("base", W)).toBeGreaterThan(0);
  });

  it("a real position is listed with the queued-withdrawal mode", async () => {
    chain.shares.set(W, 100_000_000n);
    const [p] = await zircuitAdapter.getPositionsStrict("base", W);
    expect(p.protocol).toBe("zircuit");
    expect(p.balance).toBe("105");
    expect(p.withdrawal).toEqual({ mode: "queued", windowDays: [14, 21] });
  });
});
