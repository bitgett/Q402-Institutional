/**
 * Q402 Yield — Zircuit Finance (OVault) adapter (read surface + queue helpers).
 *
 * Zircuit Finance runs an omnichain ERC-4626 USDC vault whose hub is Base. It
 * allocates into institutional strategies (Monarq, Fidelity, WisdomTree, plus
 * Aave/Morpho for instant liquidity), charges a 20% performance fee, and settles
 * withdrawals through a QUEUE: a withdraw files a request, a Zircuit keeper later
 * processes it and USDC lands in the wallet. Zircuit (CEO, 2026-10-21): most
 * requests process within 24 hours (smaller ones from a liquidity buffer); the
 * stated maximum is 14 days on Base. Q402's referral share is 15% of that 20% fee,
 * paid by Zircuit, so users earn the same yield either way.
 *
 * Read: the vault share token IS the position token and the redeemable value is
 * `convertToAssets(shareBalanceOf(wallet))`, the same read surface as Morpho.
 * Shares sitting in a pending withdraw request are NOT in the wallet balance; the
 * CHAIN is the source of truth for them (composer queue scan, see
 * zircuitPendingRequests). KV only holds hints (scan start, request history).
 *
 * Write: deposit / redeem request / cancel go through the Zircuit VaultComposer
 * (the vault only accepts calls from it) via the EIP-7702 impl
 * contracts/yield/Q402PaymentImplementationBASEZircuit.sol, resolved from
 * YIELD_IMPL_BASE_ZIRCUIT (see yieldImplFor). Signing: ./zircuit-sign.ts.
 *
 * Base only, USDC only. The Zircuit USDT cluster's Base underlying is its own
 * zUSDT OFT (0x264D…5330), not the Base USDT Q402 wallets hold, so USDT is not
 * offered here.
 *
 * Gates (same model as Lista):
 *   ZIRCUIT_EXECUTION_WIRED  code constant. true since execute/relay (deposit,
 *                            withdraw request, cancel), the cancel route, the MCP
 *                            tools and the dashboard landed. Reads + withdraw/cancel
 *                            are then live on Base; NEW deposits still need the
 *                            flag below AND YIELD_IMPL_BASE_ZIRCUIT.
 *   ZIRCUIT_YIELD_ENABLED    env, gates NEW deposits + market advertising only.
 *                            Reads, withdraw requests and cancels do NOT depend on
 *                            it, so turning it off never hides or strands funds.
 *   zircuitExposureStrict    ungated: the GC key-delete guard counts Zircuit
 *                            whatever the gates say.
 */

import { createPublicClient, http, formatUnits, stringToHex, type Address, type Hex } from "viem";
import { kv } from "@vercel/kv";
import { getPrimaryRpc } from "@/app/lib/relayer";
import { yieldImplFor } from "./sign";
import type { YieldAdapter, YieldMarket, YieldPosition, YieldWithdrawalRequest } from "./types";

/**
 * Zircuit USDC cluster, Base hub. Values from the Zircuit OVault SDK registry
 * (@zircuit/ovault-evm CLUSTERS.usdc.chains.base) and verified on Base: vault and
 * composer are UUPS proxies with Sourcify-verified impls (Vault / VaultComposer),
 * vault.asset() == oft, composer pulls `token`. MUST equal the constants in
 * Q402PaymentImplementationBASEZircuit.sol (pinned by yield-base-zircuit-drift.test).
 */
export const ZIRCUIT_BASE_USDC = {
  vault: "0x03067bbD0d41E3Fe4A0bb6ca67c99e7352Da4CAE" as Address,
  composer: "0xBb801ED781dF31F660cC743bEf7Bb9D04B030923" as Address,
  oft: "0xd7aBC360dfcF1B6dD0a03138235e12A2bc1c1C8B" as Address,
  token: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913" as Address,
  decimals: 6,
} as const;

/** LayerZero V2 endpoint id of the hub (Base). Hub-local sends carry no LZ fee. */
export const ZIRCUIT_HUB_EID = 30184;

/** Withdrawal window shown to users, in days: [typical, stated maximum]. Zircuit
 *  (2026-10-21): most requests process within 24 hours; the maximum is 14 days on
 *  Base (21 on Ethereum, which Q402 does not use). */
export const ZIRCUIT_WITHDRAWAL_WINDOW_DAYS: [number, number] = [1, 14];

/**
 * true: protocol "zircuit" is routed through execute/relay (deposit, withdraw
 * request, cancel), /api/wallet/agentic/yield/cancel, the MCP tools and the
 * dashboard (queued-withdraw label + pending requests with cancel).
 */
export const ZIRCUIT_EXECUTION_WIRED = true;

let wiredOverride: boolean | null = null;
function executionWired(): boolean {
  return wiredOverride ?? ZIRCUIT_EXECUTION_WIRED;
}
/** Test hook: simulate the post-wiring state (null restores the constant). */
export function __setZircuitExecutionWiredForTests(v: boolean | null): void {
  wiredOverride = v;
}

/** Positions worth less than this are not listed (a 1-wei share gift must not make
 *  every Base withdraw ambiguous). They still count in exposure totals. */
const ZIRCUIT_DUST_ASSETS = 10_000n; // 0.01 USDC

const ZIRCUIT_CHAINS = ["base"] as const;

export function isZircuitChain(chain: string): boolean {
  return (ZIRCUIT_CHAINS as readonly string[]).includes(chain);
}

/** ZIRCUIT_YIELD_ENABLED: the deposit flag (env only). */
export function zircuitDepositFlag(): boolean {
  return (process.env.ZIRCUIT_YIELD_ENABLED ?? "").trim().toLowerCase() === "true";
}

/** Chains where Zircuit positions/requests are read and withdraw/cancel are wired.
 *  Flag-INDEPENDENT once execution is wired (rollback never hides funds). */
export function zircuitConfiguredChains(): string[] {
  return executionWired() ? [...ZIRCUIT_CHAINS] : [];
}

/** New deposits possible end to end: wired + flag on + the Zircuit impl deployed. */
export function zircuitDepositsEnabled(): boolean {
  return executionWired() && zircuitDepositFlag() && yieldImplFor("base", "zircuit") !== undefined;
}

/** Chains where the Zircuit market is advertised for deposits. */
export function zircuitDepositChains(): string[] {
  return zircuitDepositsEnabled() ? [...ZIRCUIT_CHAINS] : [];
}

/** The vault a (chain, asset) settles into, or null when not offered. */
export function zircuitVaultFor(chain: string, asset: "USDC" | "USDT" = "USDC"): Address | null {
  if (!isZircuitChain(chain) || asset !== "USDC") return null;
  return ZIRCUIT_BASE_USDC.vault;
}

/**
 * Q402's Zircuit referral code as the bytes32 the composer reads from
 * sendParam.oftCmd (it emits ReferralInfo(user, code, shares) per deposit).
 * ZIRCUIT_REFERRAL_CODE is the code Zircuit assigns us; unset -> zero (no
 * attribution, deposit still works). An over-long code is a config error and
 * fails closed rather than silently truncating attribution.
 */
export function zircuitReferralCode(): Hex {
  const raw = (process.env.ZIRCUIT_REFERRAL_CODE ?? "").trim();
  if (!raw) return `0x${"0".repeat(64)}`;
  if (new TextEncoder().encode(raw).length > 32) throw new Error("ZIRCUIT_REFERRAL_CODE_TOO_LONG");
  return stringToHex(raw, { size: 32 });
}

// ERC-4626 read surface (the vault) + the composer's withdrawal queue.
const VAULT_ABI = [
  { type: "function", name: "balanceOf", stateMutability: "view", inputs: [{ name: "a", type: "address" }], outputs: [{ type: "uint256" }] },
  { type: "function", name: "convertToAssets", stateMutability: "view", inputs: [{ name: "shares", type: "uint256" }], outputs: [{ type: "uint256" }] },
  { type: "function", name: "previewRedeem", stateMutability: "view", inputs: [{ name: "shares", type: "uint256" }], outputs: [{ type: "uint256" }] },
] as const;

const SEND_PARAM_COMPONENTS = [
  { name: "dstEid", type: "uint32" },
  { name: "to", type: "bytes32" },
  { name: "amountLD", type: "uint256" },
  { name: "minAmountLD", type: "uint256" },
  { name: "extraOptions", type: "bytes" },
  { name: "composeMsg", type: "bytes" },
  { name: "oftCmd", type: "bytes" },
] as const;

const COMPOSER_ABI = [
  { type: "function", name: "getWithdrawalQueueLength", stateMutability: "view", inputs: [], outputs: [{ type: "uint256" }] },
  {
    type: "function", name: "getWithdrawalQueueEntry", stateMutability: "view",
    inputs: [{ name: "_index", type: "uint256" }],
    outputs: [{
      type: "tuple",
      components: [
        { name: "initiator", type: "address" },
        { name: "shareAmount", type: "uint256" },
        { name: "sendParam", type: "tuple", components: SEND_PARAM_COMPONENTS },
        { name: "fee", type: "uint256" },
        { name: "txFee", type: "uint256" },
        { name: "refundAddress", type: "address" },
        { name: "fulfilled", type: "bool" },
        { name: "canceled", type: "bool" },
      ],
    }],
  },
] as const;

const MULTICALL3 = "0xcA11bde05977b3631167028862bE2a173976CA11" as Address;
const QUEUE_BATCH = 100n;

function client(chain: string) {
  return createPublicClient({ transport: http(getPrimaryRpc(chain)) });
}
type Client = ReturnType<typeof client>;

/** `{ blockNumber }` when pinned, `{}` for latest. */
const at = (blockNumber?: bigint) => (blockNumber !== undefined ? { blockNumber } : {});

async function readShares(c: Client, wallet: Address, blockNumber?: bigint): Promise<bigint> {
  return (await c.readContract({
    address: ZIRCUIT_BASE_USDC.vault, abi: VAULT_ABI, functionName: "balanceOf", args: [wallet], ...at(blockNumber),
  })) as bigint;
}

/** The wallet's USDC (the token the keeper pays out in). */
async function readUsdc(c: Client, wallet: Address, blockNumber?: bigint): Promise<bigint> {
  return (await c.readContract({
    address: ZIRCUIT_BASE_USDC.token, abi: VAULT_ABI, functionName: "balanceOf", args: [wallet], ...at(blockNumber),
  })) as bigint;
}

async function sharesToAssets(c: Client, shares: bigint, blockNumber?: bigint): Promise<bigint> {
  if (shares === 0n) return 0n;
  return (await c.readContract({
    address: ZIRCUIT_BASE_USDC.vault, abi: VAULT_ABI, functionName: "convertToAssets", args: [shares],
    ...(blockNumber !== undefined ? { blockNumber } : {}),
  })) as bigint;
}

// ── APY: trailing share-price growth ────────────────────────────────────────
//
// Zircuit publishes no APY getter and the vault's NAV moves when strategies
// report, so the rate is the vault's own trailing 30-day share-price growth,
// annualized simply. That matches the "net 30-day trailing APY" the Zircuit app
// shows (net of the performance fee, since fees are taken out of NAV). It needs a
// historical eth_call; the default Base RPC (mainnet.base.org) serves one. Any
// read error yields 0 ("unknown") and the market still lists, like Morpho's
// API-on-error, but flagged apyUnavailable so it isn't shown as a real 0%.
// Successful reads are cached in-process for 10 minutes.

const APY_WINDOW_DAYS = 30;
const BASE_BLOCKS_PER_DAY = 43_200n; // 2s blocks
const PRICE_PROBE = 10n ** 12n;      // shares probed for price precision
const APY_TTL_MS = 10 * 60 * 1000;
const apyCache = new Map<string, { at: number; apy: number }>();

export function annualizedFromPrices(now: bigint, then: bigint, days: number): number {
  if (now <= 0n || then <= 0n || days <= 0) return 0;
  const growth = Number(now - then) / Number(then);
  const apy = (growth * 365) / days;
  return Number.isFinite(apy) && apy > 0 ? apy : 0;
}

async function fetchZircuitApy(chain: string): Promise<number | null> {
  const hit = apyCache.get(chain);
  if (hit && Date.now() - hit.at < APY_TTL_MS) return hit.apy;
  try {
    const c = client(chain);
    const head = await c.getBlockNumber();
    const past = head - BASE_BLOCKS_PER_DAY * BigInt(APY_WINDOW_DAYS);
    const [now, then] = await Promise.all([sharesToAssets(c, PRICE_PROBE, head), sharesToAssets(c, PRICE_PROBE, past)]);
    const apy = annualizedFromPrices(now, then, APY_WINDOW_DAYS);
    apyCache.set(chain, { at: Date.now(), apy });
    return apy;
  } catch {
    return null; // unknown, never cached
  }
}

/** Test hook: drop the in-process APY cache. */
export function __resetZircuitApyCache(): void {
  apyCache.clear();
}

function marketRow(chain: string, apy: number | null): YieldMarket {
  return {
    protocol: "zircuit",
    chain,
    asset: "USDC",
    assetAddress: ZIRCUIT_BASE_USDC.token, // what the wallet deposits (the vault's asset() is the OFT wrapper)
    positionToken: ZIRCUIT_BASE_USDC.vault,
    marketAddress: ZIRCUIT_BASE_USDC.vault,
    supplyApy: apy ?? 0,
    ...(apy === null ? { apyUnavailable: true } : {}),
    label: "Zircuit Finance USDC vault",
    withdrawal: { mode: "queued", windowDays: ZIRCUIT_WITHDRAWAL_WINDOW_DAYS },
  };
}

/** Off-chain principal mirror (shared aw:yield:{wallet} layout). Best-effort. */
async function readPrincipalMap(walletAddress: string): Promise<Record<string, number>> {
  try {
    return (await kv.get<Record<string, number>>(`aw:yield:${walletAddress.toLowerCase()}`)) ?? {};
  } catch {
    return {};
  }
}

function positionRow(chain: string, assetsRaw: bigint, sharesRaw: bigint, principalHuman: number | undefined, apy: number | null): YieldPosition {
  const balance = formatUnits(assetsRaw, ZIRCUIT_BASE_USDC.decimals);
  let principal: string | null = null;
  let accrued: string | null = null;
  // Same rule as Morpho/Aave: only a POSITIVE tracked principal is "known".
  if (principalHuman != null && Number.isFinite(principalHuman) && principalHuman > 0) {
    principal = String(principalHuman);
    accrued = String(Math.max(0, Number(balance) - principalHuman));
  }
  return {
    protocol: "zircuit",
    chain,
    asset: "USDC",
    marketAddress: ZIRCUIT_BASE_USDC.vault,
    positionToken: ZIRCUIT_BASE_USDC.vault,
    balance,
    balanceRaw: sharesRaw.toString(),
    principal,
    accrued,
    supplyApy: apy ?? 0,
    ...(apy === null ? { apyUnavailable: true } : {}),
    withdrawal: { mode: "queued", windowDays: ZIRCUIT_WITHDRAWAL_WINDOW_DAYS },
  };
}

async function positions(chain: string, walletAddress: string, strict: boolean): Promise<YieldPosition[]> {
  if (!zircuitConfiguredChains().includes(chain)) return [];
  const c = client(chain);
  const wallet = walletAddress as Address;
  let shares: bigint;
  let assets: bigint;
  try {
    shares = await readShares(c, wallet);
    if (shares === 0n) return [];
    assets = await sharesToAssets(c, shares);
  } catch (e) {
    if (strict) throw e;
    return [];
  }
  if (assets < ZIRCUIT_DUST_ASSETS) return []; // dust (e.g. a gifted wei) is not a position
  const [principals, apy] = await Promise.all([readPrincipalMap(walletAddress), fetchZircuitApy(chain)]);
  return [positionRow(chain, assets, shares, principals[`${chain}:zircuit:USDC`], apy)];
}

export const zircuitAdapter: YieldAdapter = {
  protocol: "zircuit",

  async listMarkets(chain: string): Promise<YieldMarket[]> {
    if (!zircuitDepositChains().includes(chain)) return [];
    return [marketRow(chain, await fetchZircuitApy(chain))];
  },

  async listMarketsStrict(chain: string): Promise<YieldMarket[]> {
    if (!zircuitDepositChains().includes(chain)) return [];
    // Strict = the market must be readable; APY stays best-effort like Morpho.
    await sharesToAssets(client(chain), PRICE_PROBE);
    return [marketRow(chain, await fetchZircuitApy(chain))];
  },

  getPositions(chain: string, walletAddress: string): Promise<YieldPosition[]> {
    return positions(chain, walletAddress, false);
  },

  getPositionsStrict(chain: string, walletAddress: string): Promise<YieldPosition[]> {
    return positions(chain, walletAddress, true);
  },
};

// ── Withdrawal queue (chain = source of truth) ──────────────────────────────
//
// Pending requests are found by scanning the composer queue from a low-water mark
// (LWM). The mark is advanced ONLY from FINALIZED-block reads: every index below it
// was processed or canceled by finalized block F, so (a) a reorg cannot bring an
// entry below the mark back to pending, and (b) the entry is also finished in every
// block >= F. The mark is stored WITH F, and a scan pinned to a block below F (a
// lagging load-balanced RPC node) ignores it and scans from 0: at such a block an
// entry below the mark can still be pending, and skipping it could let the GC see 0
// exposure. A missing/unreadable/legacy mark also means scanning from 0 (the whole
// queue is ~80 entries today, one multicall). Per-wallet request ids are kept in a KV SET (atomic SADD)
// only as history hints for processed/canceled rows; every row's status is re-read
// on-chain.

const LWM_KEY = "aw:yield:zircuit:queue-lwm";

function requestsKey(walletAddress: string): string {
  return `aw:yield:zircuit:requests:${walletAddress.toLowerCase()}`;
}

/** Record a settled request id for the wallet's history (atomic). The relay must
 *  take the id from the ZircuitRedeemRequested receipt log, never predict it. */
export async function recordZircuitRequest(walletAddress: string, requestId: bigint | number | string): Promise<void> {
  await kv.sadd(requestsKey(walletAddress), String(requestId));
}

interface QueueEntry {
  initiator: Address;
  shareAmount: bigint;
  sendParam: { minAmountLD: bigint };
  fulfilled: boolean;
  canceled: boolean;
}

async function readQueueLength(c: Client, blockNumber?: bigint): Promise<bigint> {
  return (await c.readContract({
    address: ZIRCUIT_BASE_USDC.composer, abi: COMPOSER_ABI, functionName: "getWithdrawalQueueLength", args: [], ...at(blockNumber),
  })) as bigint;
}

export async function zircuitQueueLength(chain = "base"): Promise<bigint> {
  return readQueueLength(client(chain));
}

/** Read queue entries; THROWS if any read fails (no silent gaps). */
async function readEntries(c: Client, ids: bigint[], blockNumber?: bigint): Promise<QueueEntry[]> {
  const out: QueueEntry[] = [];
  for (let i = 0; i < ids.length; i += Number(QUEUE_BATCH)) {
    const batch = ids.slice(i, i + Number(QUEUE_BATCH));
    const res = await c.multicall({
      multicallAddress: MULTICALL3,
      allowFailure: false,
      contracts: batch.map((id) => ({
        address: ZIRCUIT_BASE_USDC.composer, abi: COMPOSER_ABI, functionName: "getWithdrawalQueueEntry", args: [id],
      } as const)),
      ...at(blockNumber),
    });
    out.push(...(res as unknown as QueueEntry[]));
  }
  return out;
}

/** The mark and the finalized block it was read at; null block = no usable mark. */
async function readLwm(): Promise<{ index: bigint; block: bigint | null }> {
  try {
    const v = await kv.get<unknown>(LWM_KEY);
    if (v && typeof v === "object" && "i" in v && "b" in v) {
      const o = v as { i: string | number; b: string | number };
      return { index: BigInt(o.i), block: BigInt(o.b) };
    }
  } catch {
    /* a KV miss only makes the scan longer, never wrong */
  }
  return { index: 0n, block: null };
}

const isPending = (e: QueueEntry) => !e.fulfilled && !e.canceled;
const isOwnedBy = (e: QueueEntry, wallet: string) => e.initiator.toLowerCase() === wallet.toLowerCase();

const range = (from: bigint, to: bigint) => {
  const ids: bigint[] = [];
  for (let i = from; i < to; i++) ids.push(i);
  return ids;
};

/**
 * Advance the LWM from the FINALIZED block only (see the section comment). Best
 * effort: it is a scan-start hint, so any failure just leaves the mark where it is.
 */
async function advanceLwmFromFinalized(c: Client, start: bigint): Promise<void> {
  try {
    const fin = (await c.getBlock({ blockTag: "finalized" })).number;
    if (fin === null) return;
    const lenF = await readQueueLength(c, fin);
    if (lenF <= start) return;
    const ids = range(start, lenF);
    const entries = await readEntries(c, ids, fin);
    const firstPendingF = ids.find((_, i) => isPending(entries[i])) ?? lenF;
    if (firstPendingF > start) await kv.set(LWM_KEY, { i: firstPendingF.toString(), b: fin.toString() });
  } catch {
    /* hint only */
  }
}

/** Scan [lwm, len) at `blockNumber` (latest when omitted). */
async function scanFromLwm(c: Client, blockNumber?: bigint): Promise<{ id: bigint; e: QueueEntry }[]> {
  const len = await readQueueLength(c, blockNumber);
  const mark = await readLwm();
  // Use the mark only at a block at or after the finalized block it came from.
  const usable = mark.block !== null && blockNumber !== undefined && blockNumber >= mark.block;
  let start = usable ? mark.index : 0n;
  if (start > len) start = 0n; // a corrupt mark falls back to a full scan
  const ids = range(start, len);
  const entries = await readEntries(c, ids, blockNumber);
  const rows = ids.map((id, i) => ({ id, e: entries[i] }));
  // Only worth a finalized read when the head of the scan is already finished: an
  // entry pending now was also pending at the (earlier) finalized block.
  if (rows.length > 0 && !isPending(rows[0].e)) await advanceLwmFromFinalized(c, start);
  return rows;
}

function requestRow(chain: string, id: bigint, e: QueueEntry, estimatedAssets: bigint, processable?: boolean): YieldWithdrawalRequest {
  return {
    protocol: "zircuit",
    chain,
    asset: "USDC",
    marketAddress: ZIRCUIT_BASE_USDC.vault,
    requestId: id.toString(),
    sharesRaw: e.shareAmount.toString(),
    minAssetsOut: formatUnits(e.sendParam.minAmountLD, ZIRCUIT_BASE_USDC.decimals),
    estimatedAssets: formatUnits(estimatedAssets, ZIRCUIT_BASE_USDC.decimals),
    status: e.fulfilled ? "processed" : e.canceled ? "canceled" : "pending",
    ...(processable !== undefined ? { processable } : {}),
  };
}

async function pendingEntries(c: Client, walletAddress: string, blockNumber?: bigint): Promise<{ id: bigint; e: QueueEntry }[]> {
  return (await scanFromLwm(c, blockNumber)).filter((r) => isOwnedBy(r.e, walletAddress) && isPending(r.e));
}

/**
 * The wallet's pending Zircuit withdraw requests, from the chain (KV-independent).
 * THROWS on RPC failure.
 */
export async function zircuitPendingRequests(chain: string, walletAddress: string): Promise<YieldWithdrawalRequest[]> {
  if (!zircuitConfiguredChains().includes(chain)) return [];
  const c = client(chain);
  const block = await c.getBlockNumber();
  const out: YieldWithdrawalRequest[] = [];
  for (const { id, e } of await pendingEntries(c, walletAddress, block)) {
    const [value, redeemable] = await Promise.all([
      sharesToAssets(c, e.shareAmount, block),
      c.readContract({
        address: ZIRCUIT_BASE_USDC.vault, abi: VAULT_ABI, functionName: "previewRedeem", args: [e.shareAmount], blockNumber: block,
      }) as Promise<bigint>,
    ]);
    // The composer enforces the floor at processing time against previewRedeem.
    out.push(requestRow(chain, id, e, value, redeemable >= e.sendParam.minAmountLD));
  }
  return out;
}

/**
 * Pending requests (from the chain) plus processed/canceled history (ids from KV,
 * status from the chain). Ids at or past the queue end are stale hints and are
 * skipped. THROWS on RPC failure; a KV failure only drops the history part.
 */
export async function zircuitWithdrawalRequests(chain: string, walletAddress: string): Promise<YieldWithdrawalRequest[]> {
  if (!zircuitConfiguredChains().includes(chain)) return [];
  const c = client(chain);
  const pending = await zircuitPendingRequests(chain, walletAddress);
  const seen = new Set(pending.map((r) => r.requestId));
  const len = await zircuitQueueLength(chain);
  // History ids are hints only; a KV failure must not hide the on-chain pending rows.
  let hints: string[] = [];
  try {
    hints = (await kv.smembers(requestsKey(walletAddress))) ?? [];
  } catch {
    hints = [];
  }
  const hinted = hints
    .map((x) => BigInt(x))
    .filter((id) => id < len && !seen.has(id.toString()));
  const entries = await readEntries(c, hinted);
  const history = hinted
    .map((id, i) => ({ id, e: entries[i] }))
    .filter((r) => isOwnedBy(r.e, walletAddress))
    .map((r) => requestRow(chain, r.id, r.e, 0n));
  return [...pending, ...history].sort((a, b) => Number(BigInt(b.requestId) - BigInt(a.requestId)));
}

/** Shares in the wallet + shares in its pending requests, all read at ONE block. */
async function exposureSharesAt(c: Client, walletAddress: string, block: bigint): Promise<bigint> {
  const [shares, pending] = await Promise.all([
    readShares(c, walletAddress as Address, block),
    pendingEntries(c, walletAddress, block),
  ]);
  return pending.reduce((s, r) => s + r.e.shareAmount, shares);
}

/**
 * Total Zircuit exposure of the wallet in USDC (human units): shares in the wallet
 * PLUS shares in its pending withdraw requests (they stay in the vault until the
 * keeper pays out), read at a single block so a cancel (queue -> wallet shares)
 * cannot fall between two reads. UNGATED and KV-independent. THROWS on RPC failure.
 */
export async function zircuitExposureStrict(chain: string, walletAddress: string): Promise<number> {
  if (!isZircuitChain(chain)) return 0;
  const c = client(chain);
  const block = await c.getBlockNumber();
  const assets = await sharesToAssets(c, await exposureSharesAt(c, walletAddress, block), block);
  return Number(formatUnits(assets, ZIRCUIT_BASE_USDC.decimals));
}

/**
 * The GC key-delete guard's view: {@link zircuitExposureStrict} PLUS the wallet's
 * USDC, all at the SAME block. The keeper pays a request by moving queued shares to
 * USDC in the wallet in one tx, so at any single block the funds are in shares, in
 * the queue or in wallet USDC, and this sum cannot drop to 0 while a payout lands
 * between the GC's separate token-balance read and this one. The USDC may also be
 * counted by the GC's own balance check; over-counting only defers a delete.
 * UNGATED, KV-independent. THROWS on RPC failure.
 */
export async function zircuitGcExposureStrict(chain: string, walletAddress: string): Promise<number> {
  if (!isZircuitChain(chain)) return 0;
  const c = client(chain);
  const block = await c.getBlockNumber();
  const [shares, usdc] = await Promise.all([
    exposureSharesAt(c, walletAddress, block),
    readUsdc(c, walletAddress as Address, block),
  ]);
  const assets = await sharesToAssets(c, shares, block);
  return Number(formatUnits(assets + usdc, ZIRCUIT_BASE_USDC.decimals));
}

/** Policy (max-allocation) view of {@link zircuitExposureStrict}: 0 until execution
 *  is wired (no Q402 path can have put funds there), flag-independent after. */
export async function zircuitTotalPositionValueStrict(chain: string, walletAddress: string): Promise<number> {
  if (!zircuitConfiguredChains().includes(chain)) return 0;
  return zircuitExposureStrict(chain, walletAddress);
}
