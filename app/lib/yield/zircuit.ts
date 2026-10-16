/**
 * Q402 Yield — Zircuit Finance (OVault) adapter (read surface + queue helpers).
 *
 * Zircuit Finance runs an omnichain ERC-4626 USDC vault whose hub is Base. It
 * allocates into institutional strategies (Monarq, Fidelity, WisdomTree, plus
 * Aave/Morpho for instant liquidity), charges a 20% performance fee, and settles
 * withdrawals through a QUEUE: a withdraw files a request, a Zircuit keeper later
 * processes it (Zircuit states 14-21 days) and USDC lands in the wallet.
 *
 * Read: the vault share token IS the position token and the redeemable value is
 * `convertToAssets(shareBalanceOf(wallet))`, the same read surface as Morpho.
 * Shares that sit in a pending withdraw request are NOT in the wallet balance;
 * they are surfaced separately by {@link zircuitWithdrawalRequests}.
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
 * Gate: ZIRCUIT_YIELD_MODE = "off" (default) | "withdraw-only" | "on".
 *   off           adapter is inert; every read returns [] (zero behavior change).
 *   withdraw-only positions + requests readable, withdraw/cancel allowed, no new
 *                 deposits and no market advertised (the rollback state, so funds
 *                 already in Zircuit stay visible and recoverable).
 *   on            market advertised and deposits allowed.
 */

import { createPublicClient, http, formatUnits, stringToHex, type Address, type Hex } from "viem";
import { kv } from "@vercel/kv";
import { getPrimaryRpc } from "@/app/lib/relayer";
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

/** Zircuit's stated withdrawal window (docs: "14-21 Day Withdrawal"). */
export const ZIRCUIT_WITHDRAWAL_WINDOW_DAYS: [number, number] = [14, 21];

const ZIRCUIT_CHAINS = ["base"] as const;

export type ZircuitMode = "off" | "withdraw-only" | "on";

export function zircuitMode(): ZircuitMode {
  const v = (process.env.ZIRCUIT_YIELD_MODE ?? "").trim().toLowerCase();
  return v === "on" || v === "withdraw-only" ? v : "off";
}

/** New deposits into Zircuit allowed (and the market advertised). */
export function zircuitDepositsEnabled(): boolean {
  return zircuitMode() === "on";
}

/** Chains where Zircuit reads / withdraws / cancels are live (mode != off). */
export function zircuitConfiguredChains(): string[] {
  return zircuitMode() === "off" ? [] : [...ZIRCUIT_CHAINS];
}

/** Chains where Zircuit deposits are live (mode == on). */
export function zircuitDepositChains(): string[] {
  return zircuitDepositsEnabled() ? [...ZIRCUIT_CHAINS] : [];
}

/** The vault a (chain, asset) settles into, or null when not offered. */
export function zircuitVaultFor(chain: string, asset: "USDC" | "USDT" = "USDC"): Address | null {
  if (!zircuitConfiguredChains().includes(chain) || asset !== "USDC") return null;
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

function client(chain: string) {
  return createPublicClient({ transport: http(getPrimaryRpc(chain)) });
}

async function readShares(c: ReturnType<typeof client>, wallet: Address): Promise<bigint> {
  return (await c.readContract({ address: ZIRCUIT_BASE_USDC.vault, abi: VAULT_ABI, functionName: "balanceOf", args: [wallet] })) as bigint;
}

async function sharesToAssets(c: ReturnType<typeof client>, shares: bigint, blockNumber?: bigint): Promise<bigint> {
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
// API-on-error. Cached in-process for 10 minutes: the inputs move at most daily.

const APY_WINDOW_DAYS = 30;
const BASE_BLOCKS_PER_DAY = 43_200n; // 2s blocks
const PRICE_PROBE = 10n ** 12n;      // shares probed for price precision
const APY_TTL_MS = 10 * 60 * 1000;
let apyCache: { at: number; apy: number } | null = null;

export function annualizedFromPrices(now: bigint, then: bigint, days: number): number {
  if (now <= 0n || then <= 0n || days <= 0) return 0;
  const growth = Number(now - then) / Number(then);
  const apy = (growth * 365) / days;
  return Number.isFinite(apy) && apy > 0 ? apy : 0;
}

async function fetchZircuitApy(chain: string): Promise<number> {
  if (apyCache && Date.now() - apyCache.at < APY_TTL_MS) return apyCache.apy;
  try {
    const c = client(chain);
    const head = await c.getBlockNumber();
    const past = head - BASE_BLOCKS_PER_DAY * BigInt(APY_WINDOW_DAYS);
    const [now, then] = await Promise.all([sharesToAssets(c, PRICE_PROBE, head), sharesToAssets(c, PRICE_PROBE, past)]);
    const apy = annualizedFromPrices(now, then, APY_WINDOW_DAYS);
    apyCache = { at: Date.now(), apy };
    return apy;
  } catch {
    return 0;
  }
}

/** Test hook: drop the in-process APY cache. */
export function __resetZircuitApyCache(): void {
  apyCache = null;
}

function marketRow(chain: string, supplyApy: number): YieldMarket {
  return {
    protocol: "zircuit",
    chain,
    asset: "USDC",
    assetAddress: ZIRCUIT_BASE_USDC.token, // what the wallet deposits (the vault's asset() is the OFT wrapper)
    positionToken: ZIRCUIT_BASE_USDC.vault,
    marketAddress: ZIRCUIT_BASE_USDC.vault,
    supplyApy,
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

function positionRow(chain: string, assetsRaw: bigint, sharesRaw: bigint, principalHuman: number | undefined, apy: number): YieldPosition {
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
    supplyApy: apy,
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

/**
 * Total Zircuit exposure of the wallet in human units: shares in the wallet PLUS
 * shares sitting in its still-pending withdraw requests (they stay in the vault
 * until the keeper pays out, so they count against the max-allocation cap).
 * THROWS on an RPC or KV failure so policy can fail closed.
 */
export async function zircuitTotalPositionValueStrict(chain: string, walletAddress: string): Promise<number> {
  if (!zircuitConfiguredChains().includes(chain)) return 0;
  const c = client(chain);
  const ids = ((await kv.get<string[]>(requestsKey(walletAddress))) ?? []).map((x) => BigInt(x));
  const [shares, entries] = await Promise.all([readShares(c, walletAddress as Address), readEntries(c, ids)]);
  let total = shares;
  for (const e of entries) {
    if (e === null) throw new Error("ZIRCUIT_QUEUE_READ_FAILED");
    if (e.initiator.toLowerCase() === walletAddress.toLowerCase() && !e.fulfilled && !e.canceled) total += e.shareAmount;
  }
  const assets = await sharesToAssets(c, total);
  return Number(formatUnits(assets, ZIRCUIT_BASE_USDC.decimals));
}

// ── Withdrawal queue ────────────────────────────────────────────────────────
//
// Request ids are recorded per wallet at request time (recordZircuitRequest,
// called by the relay after a settled requestZircuitRedeem) and their status is
// always re-read on-chain, so KV only says WHICH entries to look at, never what
// state they are in. scanZircuitRequests is the KV-independent recovery path.

function requestsKey(walletAddress: string): string {
  return `aw:yield:zircuit:requests:${walletAddress.toLowerCase()}`;
}

export async function recordZircuitRequest(walletAddress: string, requestId: bigint | number | string): Promise<void> {
  const key = requestsKey(walletAddress);
  const cur = (await kv.get<string[]>(key)) ?? [];
  const id = String(requestId);
  if (!cur.includes(id)) await kv.set(key, [...cur, id]);
}

export async function recordedZircuitRequestIds(walletAddress: string): Promise<string[]> {
  try {
    return (await kv.get<string[]>(requestsKey(walletAddress))) ?? [];
  } catch {
    return [];
  }
}

interface QueueEntry {
  initiator: Address;
  shareAmount: bigint;
  sendParam: { minAmountLD: bigint };
  fulfilled: boolean;
  canceled: boolean;
}

export async function zircuitQueueLength(chain = "base"): Promise<bigint> {
  return (await client(chain).readContract({
    address: ZIRCUIT_BASE_USDC.composer, abi: COMPOSER_ABI, functionName: "getWithdrawalQueueLength", args: [],
  })) as bigint;
}

async function readEntries(c: ReturnType<typeof client>, ids: bigint[]): Promise<(QueueEntry | null)[]> {
  if (ids.length === 0) return [];
  const res = await c.multicall({
    multicallAddress: MULTICALL3,
    allowFailure: true,
    contracts: ids.map((id) => ({
      address: ZIRCUIT_BASE_USDC.composer, abi: COMPOSER_ABI, functionName: "getWithdrawalQueueEntry", args: [id],
    } as const)),
  });
  return res.map((r) => (r.status === "success" ? (r.result as unknown as QueueEntry) : null));
}

function requestRow(chain: string, id: bigint, e: QueueEntry, estimatedAssets: bigint): YieldWithdrawalRequest {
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
  };
}

async function toRows(chain: string, c: ReturnType<typeof client>, wallet: string, ids: bigint[]): Promise<YieldWithdrawalRequest[]> {
  const entries = await readEntries(c, ids);
  const out: YieldWithdrawalRequest[] = [];
  for (let i = 0; i < ids.length; i++) {
    const e = entries[i];
    // Only entries this wallet filed: a tampered/stale KV id can't surface someone else's request.
    if (!e || e.initiator.toLowerCase() !== wallet.toLowerCase()) continue;
    const est = e.fulfilled || e.canceled ? 0n : await sharesToAssets(c, e.shareAmount);
    out.push(requestRow(chain, ids[i], e, est));
  }
  return out;
}

/**
 * The wallet's Zircuit withdraw requests, status read on-chain. `ids` defaults to
 * the ids recorded in KV for the wallet. Entries filed by another address are
 * dropped. THROWS on RPC failure (callers decide whether to degrade).
 */
export async function zircuitWithdrawalRequests(chain: string, walletAddress: string, ids?: (bigint | string)[]): Promise<YieldWithdrawalRequest[]> {
  if (!zircuitConfiguredChains().includes(chain)) return [];
  const list = (ids ?? (await recordedZircuitRequestIds(walletAddress))).map((x) => BigInt(x));
  return toRows(chain, client(chain), walletAddress, list);
}

/**
 * KV-independent recovery: scan queue indexes [from, to) for entries filed by the
 * wallet (multicall, 100 per batch). For reconciliation crons and support, not
 * for hot read paths.
 */
export async function scanZircuitRequests(chain: string, walletAddress: string, from = 0n, to?: bigint): Promise<YieldWithdrawalRequest[]> {
  if (!zircuitConfiguredChains().includes(chain)) return [];
  const c = client(chain);
  const end = to ?? (await zircuitQueueLength(chain));
  const out: YieldWithdrawalRequest[] = [];
  for (let start = from; start < end; start += 100n) {
    const ids: bigint[] = [];
    for (let i = start; i < end && i < start + 100n; i++) ids.push(i);
    out.push(...(await toRows(chain, c, walletAddress, ids)));
  }
  return out;
}
