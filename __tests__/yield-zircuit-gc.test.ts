/**
 * yield-zircuit-gc.test.ts
 *
 * Regression for the keeper-payout race in the agentic-wallet GC: every Zircuit
 * fund sits in a pending withdrawal, the GC reads the wallet's token balances
 * ($0), the keeper then pays the request (queued shares -> USDC in the wallet, one
 * tx), and only after that does the GC read Zircuit. Reading shares + queue alone
 * would now see $0 too, and the key would be destroyed with USDC in the wallet.
 * The GC's Zircuit view reads the wallet USDC at the SAME block as the queue, so
 * the payout is counted and the delete is deferred.
 *
 * Runs the real GC route and the real Zircuit module against a fake chain. The
 * wallet's request ids come from the log the impl keeps in its storage; junk entries
 * other addresses add to the shared queue are never read.
 */
import { it, expect, vi, beforeEach } from "vitest";

const W = "0x2222222222222222222222222222222222222222";
const OWNER = "0x1111111111111111111111111111111111111111";

const h = vi.hoisted(() => ({
  del: vi.fn(),
  alert: vi.fn(async (..._a: unknown[]) => {}),
  multicallIds: [] as bigint[],
  record: {} as Record<string, unknown>,
  shares: 0n,
  usdc: 0n,
  queue: [] as { initiator: string; shareAmount: bigint; fulfilled: boolean; canceled: boolean }[],
  kvStore: new Map<string, unknown>(),
}));

vi.mock("@vercel/kv", () => ({
  kv: {
    scan: vi.fn(async () => [0, [`aw:${OWNER}:${W}`]]),
    get: vi.fn(async (k: string) => (k.startsWith("aw:0x") ? h.record : h.kvStore.get(k) ?? null)),
    set: vi.fn(async (k: string, v: unknown) => { h.kvStore.set(k, v); return "OK"; }),
  },
}));
vi.mock("@/app/lib/agentic-wallet", () => ({ hardDeleteAgenticWallet: (...a: unknown[]) => h.del(...a), SOFT_DELETE_GRACE_MS: 7 * 86_400_000 }));
vi.mock("@/app/lib/agentic-wallet-balance", () => ({
  // Block N: the wallet holds no tokens yet. Right after this read the keeper pays.
  fetchAgenticBalances: vi.fn(async () => {
    const result = { totalUsd: 0, unreachableChains: [], quackTotal: 0 };
    h.queue = h.queue.map((e) => ({ ...e, fulfilled: true }));
    h.usdc = 105_000_000n;
    return result;
  }),
}));
vi.mock("@/app/lib/escrow", () => ({ hasActiveEscrowFundedBy: vi.fn(async () => false) }));
vi.mock("@/app/lib/yield/aave", () => ({ aaveSupportedChains: () => ["bnb"], aaveTotalPositionValueStrict: vi.fn(async () => 0) }));
vi.mock("@/app/lib/yield/morpho", () => ({ morphoSupportedChains: () => ["base"], morphoTotalPositionValueStrict: vi.fn(async () => 0) }));
vi.mock("@/app/lib/yield/lista", () => ({ listaConfiguredChains: () => ["bnb"], listaTotalPositionValueStrict: vi.fn(async () => 0) }));
vi.mock("@/app/lib/ops-alerts", () => ({ sendOpsAlert: (...a: unknown[]) => h.alert(...a) }));
vi.mock("@/app/lib/cron-auth", () => ({ requireCronAuth: () => null }));

vi.mock("viem", async (importOriginal) => {
  const actual = await importOriginal<typeof import("viem")>();
  const USDC = "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913";
  const READER_ABI = actual.parseAbi(["function read(uint256 from, uint256 limit) view returns (uint256 length, uint256[] ids)"]);
  // The impl's log: every queue index this wallet initiated.
  const log = (wallet: string) => h.queue.flatMap((e, i) => (e.initiator.toLowerCase() === wallet.toLowerCase() ? [BigInt(i)] : []));
  const fake = {
    getBlockNumber: async () => 1000n,
    getBlock: async () => ({ number: 900n }),
    // ZircuitRequestLogReader run at the wallet through a state override
    call: async ({ to, data }: { to: string; data: `0x${string}` }) => {
      const [from, limit] = actual.decodeFunctionData({ abi: READER_ABI, data }).args as [bigint, bigint];
      const ids = log(to);
      const page = ids.slice(Number(from), Number(from) + Number(limit));
      return { data: actual.encodeFunctionResult({ abi: READER_ABI, functionName: "read", result: [BigInt(ids.length), page] }) };
    },
    readContract: async ({ address, functionName, args }: { address: string; functionName: string; args: unknown[] }) => {
      if (functionName === "balanceOf") {
        if (String(args[0]).toLowerCase() !== W) return 0n;
        return address.toLowerCase() === USDC ? h.usdc : h.shares;
      }
      if (functionName === "convertToAssets") return ((args[0] as bigint) * 105n) / 100n;
      if (functionName === "getWithdrawalQueueLength") return BigInt(h.queue.length);
      throw new Error(`unexpected read ${functionName}`);
    },
    multicall: async ({ contracts }: { contracts: { args: [bigint] }[] }) =>
      contracts.map(({ args: [id] }) => {
        h.multicallIds.push(id);
        const e = h.queue[Number(id)];
        return { ...e, sendParam: { minAmountLD: 0n } };
      }),
  };
  return { ...actual, createPublicClient: () => fake };
});

import { GET } from "@/app/api/cron/agentic-wallet-gc/route";
import { NextRequest } from "next/server";

beforeEach(() => {
  vi.clearAllMocks();
  h.kvStore.clear();
  h.record = { ownerAddr: OWNER, address: W, deletedAt: Date.now() - 8 * 86_400_000 };
  h.shares = 0n;
  h.usdc = 0n;
  h.queue = [{ initiator: W, shareAmount: 100_000_000n, fulfilled: false, canceled: false }];
  h.multicallIds = [];
});

const alerts = () => h.alert.mock.calls.map((c) => String(c[0]));

it("a keeper payout between the GC's balance read and its Zircuit read does not destroy the key", async () => {
  const r = await GET(new NextRequest("http://localhost/api/cron/agentic-wallet-gc"));
  expect(r.status).toBe(200);
  expect(h.usdc).toBe(105_000_000n); // the payout did land mid-run
  expect(h.del).not.toHaveBeenCalled();
  // held because the funds were counted, not because a read failed
  expect(alerts().some((m) => m.includes("HOLDING WALLET"))).toBe(true);
  expect(alerts().some((m) => m.includes("could not verify"))).toBe(false);
});

it("a fully-queued wallet is held even with thousands of junk queue entries, reading only its own id", async () => {
  const junk = { initiator: "0x3333333333333333333333333333333333333333", shareAmount: 0n, fulfilled: false, canceled: false };
  h.queue = [...Array.from({ length: 3_000 }, () => junk), { initiator: W, shareAmount: 100_000_000n, fulfilled: false, canceled: false }];
  const { fetchAgenticBalances } = await import("@/app/lib/agentic-wallet-balance");
  vi.mocked(fetchAgenticBalances).mockResolvedValueOnce({ totalUsd: 0, unreachableChains: [], quackTotal: 0 } as never);
  await GET(new NextRequest("http://localhost/api/cron/agentic-wallet-gc"));
  expect(h.del).not.toHaveBeenCalled();
  expect(h.multicallIds).toEqual([3_000n]);
  expect(alerts().some((m) => m.includes("HOLDING WALLET"))).toBe(true);
});

it("control: with nothing anywhere the GC still deletes", async () => {
  h.queue = [];
  const { fetchAgenticBalances } = await import("@/app/lib/agentic-wallet-balance");
  vi.mocked(fetchAgenticBalances).mockResolvedValueOnce({ totalUsd: 0, unreachableChains: [], quackTotal: 0 } as never);
  await GET(new NextRequest("http://localhost/api/cron/agentic-wallet-gc"));
  expect(h.del).toHaveBeenCalledTimes(1);
});
