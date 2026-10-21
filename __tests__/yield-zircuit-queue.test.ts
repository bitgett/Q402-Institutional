/**
 * yield-zircuit-queue.test.ts
 *
 * Pending Zircuit withdrawals are funds the wallet still owns (the keeper pays USDC
 * to the wallet, most within 24 hours, up to 14 days after the request). These tests
 * pin that they are found from the CHAIN, that the cost is bounded by the wallet's
 * OWN unfinished requests, and that no read failure turns into a silent "none":
 *
 *  - request ids come from the log the impl keeps in the wallet's storage, read in one
 *    eth_call (ZircuitRequestLogReader via a state override), then each entry from
 *    the composer queue; junk entries others add to the shared queue are never read
 *  - every read of one view is pinned to ONE block
 *  - a per-wallet cursor skips what is known finished (positions below m, except its
 *    open ids); it only advances from the FINALIZED block, is ignored below that
 *    block, and catches a long log up in bounded steps instead of locking it out
 *  - the GC view adds wallet USDC at that block, so a keeper payout can never fall
 *    between reads
 *  - any failed or empty read THROWS; too many unfinished entries are refused; a
 *    logged id the wallet did not initiate is dropped; KV down never hides funds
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
  /** State as of the finalized block; null = same as latest. */
  finalizedQueue: null as Entry[] | null,
  finalizedLogs: null as Map<string, bigint[]> | null,
  failFinalized: false,
  failIds: new Set<bigint>(),
  failReader: false,
  /** The RPC ignores state overrides (the call hits the wallet's real code). */
  ignoreOverride: false,
  multicallIds: [] as bigint[][],
  readerFrom: [] as bigint[],
  /** blockNumber of every read, to check one-block consistency. */
  readBlocks: [] as (bigint | undefined)[],
  pricePpm: 1_050_000n, // 1 share = 1.05 USDC
  head: 1000n,
  /** Historical (past-block) share-price reads fail, as for the trailing APY. */
  failHistorical: false,
  /** previewRedeem price; null = same as convertToAssets. */
  previewPpm: null as bigint | null,
}));

const store = vi.hoisted(() => ({ map: new Map<string, unknown>(), fail: false }));

vi.mock("@vercel/kv", () => {
  const guard = () => { if (store.fail) throw new Error("KV down"); };
  return {
    kv: {
      get: vi.fn(async (k: string) => { guard(); return store.map.get(k) ?? null; }),
      set: vi.fn(async (k: string, v: unknown) => { guard(); store.map.set(k, v); return "OK"; }),
    },
  };
});

vi.mock("viem", async (importOriginal) => {
  const actual = await importOriginal<typeof import("viem")>();
  const USDC = "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913";
  const READER_ABI = actual.parseAbi(["function read(uint256 from, uint256 limit) view returns (uint256 length, uint256[] ids)"]);
  const queueAt = (b?: bigint) => (b === 900n && chain.finalizedQueue ? chain.finalizedQueue : chain.queue);
  const logsAt = (b?: bigint) => (b === 900n && chain.finalizedLogs ? chain.finalizedLogs : chain.logs);
  const fake = {
    getBlockNumber: async () => chain.head,
    getBlock: async ({ blockTag }: { blockTag: string }) => {
      if (blockTag === "finalized" && chain.failFinalized) throw new Error("finalized unavailable");
      return { number: blockTag === "finalized" ? 900n : chain.head };
    },
    call: async ({ to, data, blockNumber, stateOverride }: { to: string; data: `0x${string}`; blockNumber?: bigint; stateOverride?: { address: string; code?: string }[] }) => {
      chain.readBlocks.push(blockNumber);
      if (chain.failReader) throw new Error("reader call failed");
      const overridden = stateOverride?.some((o) => o.address.toLowerCase() === to.toLowerCase() && o.code && o.code.length > 2);
      if (!overridden || chain.ignoreOverride) return { data: undefined };
      const { args } = actual.decodeFunctionData({ abi: READER_ABI, data });
      const [from, limit] = args as [bigint, bigint];
      chain.readerFrom.push(from);
      const log = logsAt(blockNumber).get(to.toLowerCase()) ?? [];
      const start = from < BigInt(log.length) ? Number(from) : log.length;
      const end = Math.min(log.length, start + Number(limit));
      return { data: actual.encodeFunctionResult({ abi: READER_ABI, functionName: "read", result: [BigInt(log.length), log.slice(start, end)] }) };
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
  zircuitAdapter,
  __resetZircuitApyCache,
  ZIRCUIT_REQUESTS_SLOT,
} from "@/app/lib/yield/zircuit";

const W = "0x1111111111111111111111111111111111111111";
const OTHER = "0x2222222222222222222222222222222222222222";
const CURSOR = `aw:yield:zircuit:done:${W}`;
const entry = (initiator: string, shareAmount: bigint, state: "pending" | "processed" | "canceled" = "pending"): Entry => ({
  initiator, shareAmount, fulfilled: state === "processed", canceled: state === "canceled", minAmountLD: (shareAmount * 99n) / 100n,
});
/** Append entries to the queue; those initiated by W go into its log (what the impl does). */
function file(...entries: Entry[]): void {
  for (const e of entries) {
    const id = BigInt(chain.queue.length);
    chain.queue.push(e);
    if (e.initiator === W) chain.logs.set(W, [...(chain.logs.get(W) ?? []), id]);
  }
}
const snapshotFinalized = () => {
  chain.finalizedQueue = chain.queue.map((e) => ({ ...e }));
  chain.finalizedLogs = new Map([...chain.logs].map(([k, v]) => [k, [...v]]));
};

beforeEach(() => {
  chain.shares.clear();
  chain.usdc.clear();
  chain.queue = [];
  chain.logs.clear();
  chain.finalizedQueue = null;
  chain.finalizedLogs = null;
  chain.failFinalized = false;
  chain.failIds.clear();
  chain.failReader = false;
  chain.ignoreOverride = false;
  chain.multicallIds = [];
  chain.readerFrom = [];
  chain.readBlocks = [];
  chain.head = 1000n;
  store.map.clear();
  store.fail = false;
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
  it("thousands of junk entries cost nothing: one log read, only the wallet's ids", async () => {
    for (let i = 0; i < 5_000; i++) chain.queue.push(entry(OTHER, 0n)); // never processable, pending forever
    file(entry(W, 2_000_000n));
    for (let i = 0; i < 5_000; i++) chain.queue.push(entry(OTHER, 0n));
    expect(await zircuitExposureStrict("base", W)).toBeCloseTo(2.1, 6);
    expect(chain.multicallIds.flat()).toEqual([5_000n]);
    expect(chain.readerFrom).toEqual([0n]);
  });
});

describe("one block", () => {
  it("log, entry and balance reads of a view are all pinned to the same block", async () => {
    file(entry(W, 2_000_000n), entry(W, 1_000_000n, "processed"));
    chain.shares.set(W, 1_000_000n);
    chain.head = 1234n;
    await zircuitGcExposureStrict("base", W);
    // Block 900 reads are the cursor's own finalized step (entry 1 is finished), not the view.
    const viewReads = chain.readBlocks.filter((b) => b !== 900n);
    expect(viewReads.length).toBeGreaterThan(3);
    expect(new Set(viewReads)).toEqual(new Set([1234n]));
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

  it("a failed log read throws (never 'no requests')", async () => {
    file(entry(W, 2_000_000n));
    chain.failReader = true;
    await expect(zircuitPendingRequests("base", W)).rejects.toThrow("reader call failed");
    await expect(zircuitGcExposureStrict("base", W)).rejects.toThrow("reader call failed");
  });

  it("an RPC that ignores the state override (empty result) throws, never reads as 0", async () => {
    file(entry(W, 2_000_000n));
    chain.ignoreOverride = true;
    await expect(zircuitGcExposureStrict("base", W)).rejects.toThrow("ZIRCUIT_REQUEST_LOG_UNREADABLE");
  });

  it("more than 1000 PENDING requests are refused (fail closed)", async () => {
    for (let i = 0; i < 1_001; i++) file(entry(W, 1n));
    await expect(zircuitGcExposureStrict("base", W)).rejects.toThrow("ZIRCUIT_REQUEST_LOG_TOO_LONG");
  });

  it("a logged id the wallet did not initiate is dropped", async () => {
    file(entry(OTHER, 9_000_000n));
    chain.logs.set(W, [0n]);
    expect(await zircuitPendingRequests("base", W)).toEqual([]);
    expect(await zircuitExposureStrict("base", W)).toBe(0);
  });

  it("KV down changes nothing but the read length: requests and exposure still come back", async () => {
    file(entry(W, 1_000_000n, "processed"), entry(W, 2_000_000n));
    store.map.set(CURSOR, { m: "1", b: "900", open: [] });
    store.fail = true;
    expect(await zircuitExposureStrict("base", W)).toBeCloseTo(2.1, 6);
    expect(await zircuitGcExposureStrict("base", W)).toBeCloseTo(2.1, 6);
    expect((await zircuitWithdrawalRequests("base", W)).map((r) => r.requestId)).toEqual(["1", "0"]);
    expect(chain.readerFrom.every((f) => f === 0n)).toBe(true); // cursor unreadable -> from 0
  });
});

describe("per-wallet cursor", () => {
  const cursor = () => store.map.get(CURSOR);

  it("moves past finished rows and keeps the pending ones open; the next read starts there", async () => {
    file(entry(W, 1n, "processed"), entry(W, 1n, "canceled"), entry(W, 2_000_000n), entry(W, 1n, "processed"));
    await zircuitPendingRequests("base", W);
    expect(cursor()).toEqual({ m: "4", b: "900", open: ["2"] });
    chain.multicallIds = [];
    chain.readerFrom = [];
    expect((await zircuitPendingRequests("base", W)).map((r) => r.requestId)).toEqual(["2"]);
    expect(chain.readerFrom).toEqual([4n]);
    expect(chain.multicallIds.flat()).toEqual([2n]); // only the open id is re-read
  });

  it("only moves over entries finished at the FINALIZED block (reorg-safe)", async () => {
    file(entry(W, 1n, "processed"), entry(W, 2_000_000n), entry(W, 3_000_000n));
    snapshotFinalized();
    chain.queue[1] = entry(W, 2_000_000n, "processed"); // processed after the finalized block
    await zircuitPendingRequests("base", W);
    expect(cursor()).toEqual({ m: "3", b: "900", open: ["1", "2"] });
  });

  it("never moves past the finalized log (newer requests are not final)", async () => {
    file(entry(W, 1n, "processed"), entry(W, 1n, "processed"));
    snapshotFinalized();
    file(entry(W, 1n, "processed"));
    await zircuitPendingRequests("base", W);
    expect(cursor()).toEqual({ m: "2", b: "900", open: [] });
  });

  it("a read pinned below the cursor's finalized block ignores it and never writes it", async () => {
    file(entry(W, 1n, "processed"), entry(W, 2_000_000n));
    store.map.set(CURSOR, { m: "2", b: "900", open: [] });
    chain.head = 850n;
    expect((await zircuitPendingRequests("base", W)).map((r) => r.requestId)).toEqual(["1"]);
    expect(chain.readerFrom[0]).toBe(0n);
    expect(cursor()).toEqual({ m: "2", b: "900", open: [] });
  });

  it("a cursor past the log end (corrupt) falls back to the whole log", async () => {
    file(entry(W, 2_000_000n));
    store.map.set(CURSOR, { m: "999", b: "900", open: [] });
    expect((await zircuitPendingRequests("base", W)).map((r) => r.requestId)).toEqual(["0"]);
  });

  it("a malformed or old-format cursor is ignored", async () => {
    file(entry(W, 2_000_000n));
    store.map.set(CURSOR, { n: "2", b: "900" });
    expect((await zircuitPendingRequests("base", W)).map((r) => r.requestId)).toEqual(["0"]);
  });

  it("an old stuck request stays open while the finished rows after it are skipped", async () => {
    file(entry(W, 1n, "processed"), entry(W, 3_000_000n), entry(W, 1n, "processed"), entry(W, 1n, "canceled"));
    await zircuitPendingRequests("base", W);
    expect(cursor()).toEqual({ m: "4", b: "900", open: ["1"] });
    chain.multicallIds = [];
    expect(await zircuitExposureStrict("base", W)).toBeCloseTo(3.15, 6);
    expect(chain.multicallIds.flat()).toEqual([1n]);
  });

  it("a failing finalized read leaves the cursor alone and still returns the read", async () => {
    file(entry(W, 1n, "processed"), entry(W, 2_000_000n));
    chain.failFinalized = true;
    expect((await zircuitPendingRequests("base", W)).map((r) => r.requestId)).toEqual(["1"]);
    expect(store.map.has(CURSOR)).toBe(false);
  });

  it("history still shows the most recent finished rows before the cursor", async () => {
    for (let i = 0; i < 15; i++) file(entry(W, 1n, "processed"));
    file(entry(W, 2_000_000n));
    await zircuitPendingRequests("base", W);
    expect(cursor()).toEqual({ m: "16", b: "900", open: ["15"] });
    const rows = await zircuitWithdrawalRequests("base", W);
    expect(rows[0]).toMatchObject({ requestId: "15", status: "pending" });
    expect(rows.slice(1).map((r) => r.requestId)).toEqual(["14", "13", "12", "11", "10", "9", "8", "7", "6", "5"]);
  });

  it("finished rows don't count against the cap once the cursor is past them", async () => {
    for (let i = 0; i < 1_200; i++) file(entry(W, 1n, "processed"));
    file(entry(W, 2_000_000n));
    store.map.set(CURSOR, { m: "1200", b: "900", open: [] });
    expect(await zircuitGcExposureStrict("base", W)).toBeCloseTo(2.1, 6);
  });
});

describe("long logs recover instead of locking out (Codex 10-21)", () => {
  const cursor = () => store.map.get(CURSOR);

  it("1200 finished + 1 pending with NO cursor reads fine and builds the cursor", async () => {
    for (let i = 0; i < 1_200; i++) file(entry(W, 1n, "processed"));
    file(entry(W, 2_000_000n));
    expect((await zircuitPendingRequests("base", W)).map((r) => r.requestId)).toEqual(["1200"]);
    expect(cursor()).toEqual({ m: "1201", b: "900", open: ["1200"] });
    chain.multicallIds = [];
    await zircuitPendingRequests("base", W);
    expect(chain.multicallIds.flat()).toEqual([1200n]);
  });

  it("a pending request followed by 1000 finished: canceling it clears the cursor's open list", async () => {
    file(entry(W, 2_000_000n));
    for (let i = 0; i < 1_000; i++) file(entry(W, 1n, "processed"));
    expect((await zircuitPendingRequests("base", W)).map((r) => r.requestId)).toEqual(["0"]);
    expect(cursor()).toEqual({ m: "1001", b: "900", open: ["0"] });
    chain.queue[0] = entry(W, 2_000_000n, "canceled");
    expect(await zircuitPendingRequests("base", W)).toEqual([]);
    expect(cursor()).toEqual({ m: "1001", b: "900", open: [] });
  });

  it("a log too long for one read is caught up in bounded steps until it reads", async () => {
    for (let i = 0; i < 5_000; i++) file(entry(W, 1n, "processed"));
    file(entry(W, 2_000_000n));
    // first read: one catch-up step (2000 rows), still too long, so it throws and keeps the progress
    await expect(zircuitPendingRequests("base", W)).rejects.toThrow("ZIRCUIT_REQUEST_LOG_TOO_LONG");
    expect(cursor()).toMatchObject({ m: "2000", open: [] });
    // second read: another step, then the rest fits
    expect((await zircuitPendingRequests("base", W)).map((r) => r.requestId)).toEqual(["5000"]);
    expect(await zircuitExposureStrict("base", W)).toBeCloseTo(2.1, 6);
  });

  it("no finalized block (catch-up impossible) keeps failing closed, never reads as empty", async () => {
    for (let i = 0; i < 2_500; i++) file(entry(W, 1n, "processed"));
    file(entry(W, 2_000_000n));
    chain.failFinalized = true;
    await expect(zircuitGcExposureStrict("base", W)).rejects.toThrow("ZIRCUIT_REQUEST_LOG_TOO_LONG");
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
