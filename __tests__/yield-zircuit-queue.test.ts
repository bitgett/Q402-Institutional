/**
 * yield-zircuit-queue.test.ts
 *
 * Pending Zircuit withdrawals are funds the wallet still owns (the keeper pays USDC
 * to the wallet, most within 24 hours, up to 14 days after the request). These tests
 * pin that they are found from the CHAIN, not from KV, that the cost is bounded by
 * the wallet's OWN requests, and that no read failure turns into a silent "none":
 *
 *  - request ids come from the log the impl keeps in the wallet's storage
 *    (ZIRCUIT_REQUESTS_SLOT), then each entry from the composer queue; KV is unused
 *  - junk entries anyone can add to the shared queue are never read (no scan)
 *  - every read of one view is pinned to ONE block, including the storage reads
 *  - the GC view adds wallet USDC at that block, so a keeper payout can never fall
 *    between reads
 *  - any failed storage or entry read THROWS (no silent gaps); an over-long log is
 *    refused; a logged id the wallet did not initiate is dropped
 *  - GC exposure is ungated; the policy view is 0 until execution is wired
 *  - a dust share gift is not listed as a position but still counts as exposure
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";

interface Entry { initiator: string; shareAmount: bigint; fulfilled: boolean; canceled: boolean; minAmountLD: bigint }

const SLOT = vi.hoisted(() => "0x7d40f453dc13f44d97e9b17ba69e79984fd064f37a81123239ddd99368848b00");

const chain = vi.hoisted(() => ({
  shares: new Map<string, bigint>(),
  usdc: new Map<string, bigint>(),
  queue: [] as Entry[],
  /** The impl's request log per wallet (wallet storage). */
  logs: new Map<string, bigint[]>(),
  failIds: new Set<bigint>(),
  failStorage: false,
  multicallIds: [] as bigint[][],
  /** blockNumber of every read, to check one-block consistency. */
  readBlocks: [] as (bigint | undefined)[],
  storageReads: 0,
  pricePpm: 1_050_000n, // 1 share = 1.05 USDC
  head: 1000n,
  /** Historical (past-block) share-price reads fail, as for the trailing APY. */
  failHistorical: false,
  /** previewRedeem price; null = same as convertToAssets. */
  previewPpm: null as bigint | null,
}));

const store = vi.hoisted(() => ({ map: new Map<string, unknown>(), fail: false, calls: 0 }));

vi.mock("@vercel/kv", () => {
  const guard = () => { store.calls++; if (store.fail) throw new Error("KV down"); };
  return {
    kv: {
      get: vi.fn(async (k: string) => { guard(); return store.map.get(k) ?? null; }),
      set: vi.fn(async (k: string, v: unknown) => { guard(); store.map.set(k, v); return "OK"; }),
      sadd: vi.fn(async () => { guard(); return 1; }),
      smembers: vi.fn(async () => { guard(); return []; }),
    },
  };
});

vi.mock("viem", async (importOriginal) => {
  const actual = await importOriginal<typeof import("viem")>();
  const USDC = "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913";
  const base = BigInt(actual.keccak256(SLOT as `0x${string}`));
  const word = (v: bigint) => actual.toHex(v, { size: 32 });
  const fake = {
    getBlockNumber: async () => chain.head,
    getStorageAt: async ({ address, slot, blockNumber }: { address: string; slot: string; blockNumber?: bigint }) => {
      chain.readBlocks.push(blockNumber);
      chain.storageReads++;
      if (chain.failStorage) throw new Error("storage read failed");
      const log = chain.logs.get(address.toLowerCase()) ?? [];
      if (slot.toLowerCase() === SLOT) return word(BigInt(log.length));
      const i = BigInt(slot) - base;
      return i >= 0n && i < BigInt(log.length) ? word(log[Number(i)]) : word(0n);
    },
    readContract: async ({ address, functionName, args, blockNumber }: { address: string; functionName: string; args: unknown[]; blockNumber?: bigint }) => {
      chain.readBlocks.push(blockNumber);
      if (functionName === "balanceOf") {
        const book = address.toLowerCase() === USDC ? chain.usdc : chain.shares;
        return book.get(String(args[0]).toLowerCase()) ?? 0n;
      }
      if (functionName === "convertToAssets") {
        if (chain.failHistorical && blockNumber !== undefined && blockNumber < chain.head) throw new Error("historical read failed");
        return ((args[0] as bigint) * chain.pricePpm) / 1_000_000n;
      }
      if (functionName === "previewRedeem") return ((args[0] as bigint) * (chain.previewPpm ?? chain.pricePpm)) / 1_000_000n;
      throw new Error(`unexpected read ${functionName}`);
    },
    multicall: async ({ contracts, blockNumber }: { contracts: { args: [bigint] }[]; blockNumber?: bigint }) => {
      chain.readBlocks.push(blockNumber);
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
  zircuitGcExposureStrict,
  zircuitTotalPositionValueStrict,
  zircuitAdapter,
  __resetZircuitApyCache,
  ZIRCUIT_REQUESTS_SLOT,
} from "@/app/lib/yield/zircuit";

const W = "0x1111111111111111111111111111111111111111";
const OTHER = "0x2222222222222222222222222222222222222222";
const entry = (initiator: string, shareAmount: bigint, state: "pending" | "processed" | "canceled" = "pending"): Entry => ({
  initiator, shareAmount, fulfilled: state === "processed", canceled: state === "canceled", minAmountLD: (shareAmount * 99n) / 100n,
});
/** Append entries to the queue; those initiated by a wallet go into its log (what the impl does). */
function file(...entries: Entry[]): void {
  for (const e of entries) {
    const id = BigInt(chain.queue.length);
    chain.queue.push(e);
    if (e.initiator === W) chain.logs.set(W, [...(chain.logs.get(W) ?? []), id]);
  }
}

beforeEach(() => {
  chain.shares.clear();
  chain.usdc.clear();
  chain.queue = [];
  chain.logs.clear();
  chain.failIds.clear();
  chain.failStorage = false;
  chain.multicallIds = [];
  chain.readBlocks = [];
  chain.storageReads = 0;
  chain.head = 1000n;
  store.map.clear();
  store.fail = false;
  store.calls = 0;
  __setZircuitExecutionWiredForTests(true);
});
afterEach(() => __setZircuitExecutionWiredForTests(null));

describe("requests come from the wallet's own log + the queue", () => {
  it("the off-chain slot is the contract's", () => {
    expect(ZIRCUIT_REQUESTS_SLOT).toBe(SLOT);
  });

  it("finds the wallet's pending request, ignoring others' and finished ones", async () => {
    file(entry(W, 5_000_000n, "processed"), entry(OTHER, 7_000_000n), entry(W, 3_000_000n), entry(W, 1_000_000n, "canceled"));
    const rows = await zircuitPendingRequests("base", W);
    expect(rows.map((r) => [r.requestId, r.status])).toEqual([["2", "pending"]]);
    expect(rows[0].estimatedAssets).toBe("3.15");
    expect(rows[0].processable).toBe(true);
  });

  it("history lists processed and canceled rows, newest first, pending valued", async () => {
    file(entry(W, 5_000_000n, "processed"), entry(OTHER, 7_000_000n), entry(W, 3_000_000n), entry(W, 1_000_000n, "canceled"));
    const rows = await zircuitWithdrawalRequests("base", W);
    expect(rows.map((r) => [r.requestId, r.status])).toEqual([["3", "canceled"], ["2", "pending"], ["0", "processed"]]);
    expect(rows.find((r) => r.requestId === "2")?.estimatedAssets).toBe("3.15");
  });

  it("flags a pending request whose floor is above today's previewRedeem as not processable", async () => {
    file(entry(W, 3_000_000n)); // floor = 99% of shares = 2.97 USDC
    chain.previewPpm = 900_000n; // previewRedeem now 2.70 USDC
    try {
      const rows = await zircuitPendingRequests("base", W);
      expect(rows[0].status).toBe("pending");
      expect(rows[0].processable).toBe(false);
    } finally {
      chain.previewPpm = null;
    }
  });

  it("exposure = wallet shares + pending queued shares (a fully-queued wallet is not $0)", async () => {
    file(entry(W, 4_000_000n));
    expect(await zircuitExposureStrict("base", W)).toBeCloseTo(4.2, 6);
    chain.shares.set(W, 6_000_000n);
    expect(await zircuitExposureStrict("base", W)).toBeCloseTo(10.5, 6);
  });

  it("a wallet with no log reads no queue entries at all", async () => {
    file(entry(OTHER, 1n), entry(OTHER, 1n));
    expect(await zircuitPendingRequests("base", W)).toEqual([]);
    expect(chain.multicallIds).toEqual([]);
  });

  it("a request whose receipt was lost is found with no reconciliation (it is in the log)", async () => {
    file(entry(W, 2_000_000n)); // filed on-chain; nothing was written to KV
    expect((await zircuitPendingRequests("base", W)).map((r) => r.requestId)).toEqual(["0"]);
  });
});

describe("the shared queue is never scanned", () => {
  it("thousands of junk entries cost nothing: only the wallet's ids are read", async () => {
    for (let i = 0; i < 5_000; i++) chain.queue.push(entry(OTHER, 0n)); // never processable, pending forever
    file(entry(W, 2_000_000n));
    for (let i = 0; i < 5_000; i++) chain.queue.push(entry(OTHER, 0n));
    expect(await zircuitExposureStrict("base", W)).toBeCloseTo(2.1, 6);
    expect(chain.multicallIds.flat()).toEqual([5_000n]);
    expect(chain.storageReads).toBe(2); // log length + one id
  });
});

describe("one block", () => {
  it("storage, entry and balance reads of a view are all pinned to the same block", async () => {
    file(entry(W, 2_000_000n), entry(W, 1_000_000n, "processed"));
    chain.shares.set(W, 1_000_000n);
    chain.head = 1234n;
    await zircuitGcExposureStrict("base", W);
    expect(chain.readBlocks.length).toBeGreaterThan(3);
    expect(new Set(chain.readBlocks)).toEqual(new Set([1234n]));
  });
});

describe("no silent gaps", () => {
  it("a failed entry read throws instead of dropping the entry", async () => {
    file(entry(W, 2_000_000n), entry(W, 3_000_000n));
    chain.failIds.add(1n);
    await expect(zircuitPendingRequests("base", W)).rejects.toThrow("entry 1 read failed");
    await expect(zircuitExposureStrict("base", W)).rejects.toThrow();
    await expect(zircuitGcExposureStrict("base", W)).rejects.toThrow();
  });

  it("a failed storage read throws (never 'no requests')", async () => {
    file(entry(W, 2_000_000n));
    chain.failStorage = true;
    await expect(zircuitPendingRequests("base", W)).rejects.toThrow("storage read failed");
    await expect(zircuitGcExposureStrict("base", W)).rejects.toThrow("storage read failed");
  });

  it("an over-long log is refused (fail closed) instead of read slot by slot", async () => {
    chain.logs.set(W, Array.from({ length: 2_001 }, (_, i) => BigInt(i)));
    await expect(zircuitGcExposureStrict("base", W)).rejects.toThrow("ZIRCUIT_REQUEST_LOG_TOO_LONG");
  });

  it("a logged id the wallet did not initiate is dropped", async () => {
    file(entry(OTHER, 9_000_000n));
    chain.logs.set(W, [0n]);
    expect(await zircuitPendingRequests("base", W)).toEqual([]);
    expect(await zircuitExposureStrict("base", W)).toBe(0);
  });

  it("KV down changes nothing: requests and exposure never touch KV", async () => {
    file(entry(W, 2_000_000n));
    store.fail = true;
    expect(await zircuitExposureStrict("base", W)).toBeCloseTo(2.1, 6);
    expect(await zircuitGcExposureStrict("base", W)).toBeCloseTo(2.1, 6);
    expect((await zircuitWithdrawalRequests("base", W)).map((r) => r.requestId)).toEqual(["0"]);
    expect(store.calls).toBe(0);
  });
});

describe("GC view: one-block snapshot incl. wallet USDC", () => {
  it("counts queued shares while pending and the USDC once the keeper has paid", async () => {
    file(entry(W, 100_000_000n));
    expect(await zircuitGcExposureStrict("base", W)).toBeCloseTo(105, 6);
    // keeper processes the request: queued shares -> USDC in the wallet, one tx
    chain.queue[0] = entry(W, 100_000_000n, "processed");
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
