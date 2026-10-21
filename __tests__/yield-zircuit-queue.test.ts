/**
 * yield-zircuit-queue.test.ts
 *
 * Pending Zircuit withdrawals are funds the wallet still owns (the keeper pays USDC
 * to the wallet 14-21 days after the request). These tests pin that they are found
 * from the CHAIN, not from KV, and that no read failure turns into a silent "none":
 *
 *  - pending requests + exposure come from a composer queue scan (KV empty is fine)
 *  - the scan low-water mark only advances over entries finished at the FINALIZED
 *    block (reorg-safe, and safe for any later pinned block); a corrupt mark rescans
 *  - the GC view reads shares + queue + wallet USDC at ONE block, so a keeper payout
 *    can never fall between reads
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
  usdc: new Map<string, bigint>(),
  queue: [] as Entry[],
  /** Queue as of the finalized block; null = same as latest. */
  finalizedQueue: null as Entry[] | null,
  failFinalized: false,
  failIds: new Set<bigint>(),
  multicallIds: [] as bigint[][],
  pricePpm: 1_050_000n, // 1 share = 1.05 USDC
  /** Block the (load-balanced) RPC reports as latest. */
  head: 1000n,
  /** Historical (past-block) share-price reads fail, as for the trailing APY. */
  failHistorical: false,
  /** previewRedeem price; null = same as convertToAssets. */
  previewPpm: null as bigint | null,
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
  const USDC = "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913";
  const queueAt = (b?: bigint) => (b === 900n && chain.finalizedQueue ? chain.finalizedQueue : chain.queue);
  const fake = {
    getBlockNumber: async () => chain.head,
    getBlock: async ({ blockTag }: { blockTag: string }) => {
      if (blockTag === "finalized" && chain.failFinalized) throw new Error("finalized unavailable");
      return { number: blockTag === "finalized" ? 900n : 1000n };
    },
    readContract: async ({ address, functionName, args, blockNumber }: { address: string; functionName: string; args: unknown[]; blockNumber?: bigint }) => {
      if (functionName === "balanceOf") {
        const book = address.toLowerCase() === USDC ? chain.usdc : chain.shares;
        return book.get(String(args[0]).toLowerCase()) ?? 0n;
      }
      if (functionName === "convertToAssets") {
        if (chain.failHistorical && blockNumber !== undefined && blockNumber < chain.head) throw new Error("historical read failed");
        return ((args[0] as bigint) * chain.pricePpm) / 1_000_000n;
      }
      if (functionName === "previewRedeem") return ((args[0] as bigint) * (chain.previewPpm ?? chain.pricePpm)) / 1_000_000n;
      if (functionName === "getWithdrawalQueueLength") return BigInt(queueAt(blockNumber).length);
      throw new Error(`unexpected read ${functionName}`);
    },
    multicall: async ({ contracts, blockNumber }: { contracts: { args: [bigint] }[]; blockNumber?: bigint }) => {
      const q = queueAt(blockNumber);
      const ids = contracts.map((c) => c.args[0]);
      chain.multicallIds.push(ids);
      return ids.map((id) => {
        if (chain.failIds.has(id) || id >= BigInt(q.length)) throw new Error(`entry ${id} read failed`);
        const e = q[Number(id)];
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
  zircuitGcExposureStrict,
  zircuitTotalPositionValueStrict,
  recordZircuitRequest,
  zircuitAdapter,
  __resetZircuitApyCache,
} from "@/app/lib/yield/zircuit";

const W = "0x1111111111111111111111111111111111111111";
const OTHER = "0x2222222222222222222222222222222222222222";
const LWM_KEY = "aw:yield:zircuit:queue-lwm";
const entry = (initiator: string, shareAmount: bigint, state: "pending" | "processed" | "canceled" = "pending"): Entry => ({
  initiator, shareAmount, fulfilled: state === "processed", canceled: state === "canceled", minAmountLD: (shareAmount * 99n) / 100n,
});

beforeEach(() => {
  chain.shares.clear();
  chain.usdc.clear();
  chain.queue = [];
  chain.finalizedQueue = null;
  chain.failFinalized = false;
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
    expect(rows[0].processable).toBe(true);
  });

  it("flags a pending request whose floor is above today's previewRedeem as not processable", async () => {
    chain.queue = [entry(W, 3_000_000n)]; // floor = 99% of shares = 2.97 USDC
    chain.previewPpm = 900_000n;          // previewRedeem now 2.70 USDC
    try {
      const rows = await zircuitPendingRequests("base", W);
      expect(rows[0].status).toBe("pending");
      expect(rows[0].processable).toBe(false);
    } finally {
      chain.previewPpm = null;
    }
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
    expect(store.map.get(LWM_KEY)).toEqual({ i: "2", b: "900" });
    chain.multicallIds = [];
    await zircuitPendingRequests("base", W);
    expect(chain.multicallIds.flat()).toEqual([2n, 3n]);
  });

  it("only advances over entries finished at the FINALIZED block (reorg-safe)", async () => {
    // latest: 0..2 finished, 3 pending. finalized: entry 1 was still pending there
    // (its processing tx is not final yet and could be reorged out).
    chain.queue = [entry(OTHER, 1n, "processed"), entry(W, 2_000_000n, "processed"), entry(OTHER, 1n, "canceled"), entry(W, 3_000_000n)];
    chain.finalizedQueue = [entry(OTHER, 1n, "processed"), entry(W, 2_000_000n), entry(OTHER, 1n, "canceled")];
    await zircuitPendingRequests("base", W);
    expect(store.map.get(LWM_KEY)).toEqual({ i: "1", b: "900" });
  });

  it("never advances past the finalized queue length (newer entries are not final)", async () => {
    chain.queue = [entry(OTHER, 1n, "processed"), entry(OTHER, 1n, "processed"), entry(OTHER, 1n, "processed"), entry(W, 1n, "processed")];
    chain.finalizedQueue = [entry(OTHER, 1n, "processed"), entry(OTHER, 1n, "processed")];
    await zircuitPendingRequests("base", W);
    expect(store.map.get(LWM_KEY)).toEqual({ i: "2", b: "900" });
  });

  it("a failing finalized read leaves the mark alone and still returns the scan", async () => {
    chain.queue = [entry(OTHER, 1n, "processed"), entry(W, 2_000_000n)];
    chain.failFinalized = true;
    expect((await zircuitPendingRequests("base", W)).map((r) => r.requestId)).toEqual(["1"]);
    expect(store.map.has(LWM_KEY)).toBe(false);
  });

  it("a scan pinned below the mark's finalized block ignores the mark (lagging RPC node)", async () => {
    // Mark says "0..1 finished by finalized block 900". A node lagging at 850 still
    // has entry 1 pending there; skipping it would hide exposure from the GC.
    store.map.set(LWM_KEY, { i: "2", b: "900" });
    chain.queue = [entry(OTHER, 1n, "processed"), entry(W, 2_000_000n), entry(OTHER, 1n)];
    chain.head = 850n;
    chain.multicallIds = [];
    try {
      const rows = await zircuitPendingRequests("base", W);
      expect(rows.map((r) => r.requestId)).toEqual(["1"]);
      expect(chain.multicallIds.flat()[0]).toBe(0n); // scanned from 0, not from the mark
    } finally {
      chain.head = 1000n;
    }
  });

  it("a legacy (pre-block) mark is ignored and the scan starts at 0", async () => {
    store.map.set(LWM_KEY, "2");
    chain.queue = [entry(W, 2_000_000n), entry(OTHER, 1n, "processed")];
    expect((await zircuitPendingRequests("base", W)).map((r) => r.requestId)).toEqual(["0"]);
  });

  it("a mark past the queue end (corrupt) falls back to a full scan", async () => {
    chain.queue = [entry(W, 2_000_000n)];
    store.map.set(LWM_KEY, { i: "999", b: "900" });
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

  it("a KV failure drops only the history hints; on-chain pending rows stay", async () => {
    chain.queue = [entry(W, 2_000_000n)];
    await recordZircuitRequest(W, 0);
    store.fail = true;
    const rows = await zircuitWithdrawalRequests("base", W);
    expect(rows.map((r) => [r.requestId, r.status])).toEqual([["0", "pending"]]);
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

describe("GC view: one-block snapshot incl. wallet USDC", () => {
  it("counts queued shares while pending and the USDC once the keeper has paid", async () => {
    chain.queue = [entry(W, 100_000_000n)];
    expect(await zircuitGcExposureStrict("base", W)).toBeCloseTo(105, 6);
    // keeper processes the request: queued shares -> USDC in the wallet, one tx
    chain.queue = [entry(W, 100_000_000n, "processed")];
    chain.usdc.set(W, 105_000_000n);
    expect(await zircuitGcExposureStrict("base", W)).toBeCloseTo(105, 6);
  });

  it("is ungated (counts before execution is wired)", async () => {
    __setZircuitExecutionWiredForTests(false);
    chain.usdc.set(W, 1_000_000n);
    expect(await zircuitGcExposureStrict("base", W)).toBeCloseTo(1, 6);
    expect(await zircuitGcExposureStrict("bnb", W)).toBe(0);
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
    expect(p.withdrawal).toEqual({ mode: "queued", windowDays: [1, 14] });
  });
});

describe("APY", () => {
  it("an unreadable trailing APY is flagged apyUnavailable, not shown as a real 0%", async () => {
    process.env.ZIRCUIT_YIELD_ENABLED = "true";
    process.env.YIELD_IMPL_BASE_ZIRCUIT = "0x2222222222222222222222222222222222222222";
    __resetZircuitApyCache();
    chain.failHistorical = true;
    try {
      const [m] = await zircuitAdapter.listMarkets("base");
      expect(m.apyUnavailable).toBe(true);
      expect(m.supplyApy).toBe(0);
      chain.failHistorical = false; // the failure was not cached
      const [m2] = await zircuitAdapter.listMarkets("base");
      expect(m2.apyUnavailable).toBeUndefined();
    } finally {
      chain.failHistorical = false;
      delete process.env.ZIRCUIT_YIELD_ENABLED;
      delete process.env.YIELD_IMPL_BASE_ZIRCUIT;
      __resetZircuitApyCache();
    }
  });
});
