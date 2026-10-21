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
 * CHAIN is the source of truth for them: the request log the impl keeps in the
 * wallet's own storage, then each entry from the composer queue (see
 * zircuitPendingRequests). KV only holds a scan cursor that skips finished requests.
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

import { createPublicClient, http, formatUnits, decodeFunctionResult, encodeFunctionData, stringToHex, type Address, type Hex } from "viem";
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

// ── Withdrawal requests (chain = source of truth) ───────────────────────────
//
// The impl appends every request id it files to a log in the wallet's OWN storage
// (ERC-7201 slot ZIRCUIT_REQUESTS_SLOT, see the contract). It is read a page per
// eth_call by running ZircuitRequestLogReader at the wallet's address through a
// code-only state override (so it sees the wallet's real storage, whatever impl the
// wallet is delegated to), and each logged entry is then read from the composer queue
// at the SAME block. The shared queue, which anyone can grow with junk entries, is
// never scanned. A request whose receipt was lost needs no reconciliation: if it
// landed, its id is in the log.
//
// The log is append-only, so a per-wallet cursor in KV skips what is already known
// finished: every log position below `m` was processed or canceled at FINALIZED block
// `b`, except the request ids in `open` (still pending there, re-checked every read).
// So an old stuck request does not make every later finished one re-read. The cursor
// is only written from finalized-block reads and only used by reads pinned at or after
// `b` (a lagging RPC node below `b` reads from 0), so a reorg or a lagging node can
// never skip a pending request. A missing or unreadable cursor only makes the read
// longer; a log too long to read in one go is caught up from the finalized block in
// bounded steps, one per read, until it fits.

/** ERC-7201 slot of the impl's request log: length here, ids at keccak256(slot) + i.
 *  MUST equal ZIRCUIT_REQUESTS_SLOT in the contract (pinned by the drift test). */
export const ZIRCUIT_REQUESTS_SLOT: Hex = "0x7d40f453dc13f44d97e9b17ba69e79984fd064f37a81123239ddd99368848b00";

/** Runtime of contracts/yield/ZircuitRequestLogReader.sol (solc 0.8.20, optimizer 200,
 *  london, bytecodeHash none). Never deployed; pinned to the source by the drift test. */
export const ZIRCUIT_LOG_READER_RUNTIME: Hex = "0x608060405234801561001057600080fd5b506004361061002b5760003560e01c80637508099714610030575b600080fd5b61004361003e36600461017f565b61005a565b6040516100519291906101a1565b60405180910390f35b7f7d40f453dc13f44d97e9b17ba69e79984fd064f37a81123239ddd99368848b008054906060908285111561008d578294505b60008461009a8786610205565b116100a557836100af565b6100af858761021e565b90506100bb8682610205565b67ffffffffffffffff8111156100d3576100d3610231565b6040519080825280602002602001820160405280156100fc578160200160208202803683370190505b50925060008260405160200161011491815260200190565b60408051601f1981840301815291905280516020909101209050865b82811015610174578181015480866101488b85610205565b8151811061015857610158610247565b60209081029190910101525061016d8161025d565b9050610130565b505050509250929050565b6000806040838503121561019257600080fd5b50508035926020909101359150565b6000604082018483526020604081850152818551808452606086019150828701935060005b818110156101e2578451835293830193918301916001016101c6565b5090979650505050505050565b634e487b7160e01b600052601160045260246000fd5b81810381811115610218576102186101ef565b92915050565b80820180821115610218576102186101ef565b634e487b7160e01b600052604160045260246000fd5b634e487b7160e01b600052603260045260246000fd5b60006001820161026f5761026f6101ef565b506001019056fea164736f6c6343000814000a";

const LOG_READER_ABI = [
  {
    type: "function", name: "read", stateMutability: "view",
    inputs: [{ name: "from", type: "uint256" }, { name: "limit", type: "uint256" }],
    outputs: [{ name: "length", type: "uint256" }, { name: "ids", type: "uint256[]" }],
  },
] as const;

/** Log ids per reader call. */
const LOG_PAGE = 500n;
/** Pages one read may take past the cursor; a longer suffix is caught up first. */
const MAX_READ_PAGES = 4;
/** Pages one catch-up step may take (from the finalized block). */
const CATCH_UP_PAGES = 4;
/** More PENDING requests than this are refused (fail closed) rather than read. */
const MAX_UNFINISHED = 1_000;
/** Finished rows before the cursor still shown as history. */
const HISTORY_ROWS = 10n;

const cursorKey = (walletAddress: string) => `aw:yield:zircuit:done:${walletAddress.toLowerCase()}`;

interface QueueEntry {
  initiator: Address;
  shareAmount: bigint;
  sendParam: { minAmountLD: bigint };
  fulfilled: boolean;
  canceled: boolean;
}

interface WalletRequest {
  id: bigint;
  e: QueueEntry;
}

/** Every log position below `m` finished at finalized block `b`, except the ids in `open`. */
interface Cursor {
  m: bigint;
  b: bigint;
  open: bigint[];
}

const NO_CURSOR: Cursor = { m: 0n, b: 0n, open: [] };

const isPending = (e: QueueEntry) => !e.fulfilled && !e.canceled;
const isOwnedBy = (e: QueueEntry, wallet: string) => e.initiator.toLowerCase() === wallet.toLowerCase();

class RequestLogTooLong extends Error {
  constructor(n: bigint | number) {
    super(`ZIRCUIT_REQUEST_LOG_TOO_LONG:${n}`);
  }
}

/** Log ids at positions [from, from + limit) at `blockNumber`, in one call. THROWS on
 *  RPC failure, and on an empty or malformed result (never "no requests"). */
async function readRequestLog(
  c: Client, wallet: Address, blockNumber: bigint, from: bigint, limit: bigint,
): Promise<{ length: bigint; ids: bigint[] }> {
  const { data } = await c.call({
    to: wallet,
    data: encodeFunctionData({ abi: LOG_READER_ABI, functionName: "read", args: [from, limit] }),
    blockNumber,
    stateOverride: [{ address: wallet, code: ZIRCUIT_LOG_READER_RUNTIME }],
  });
  if (!data || data === "0x") throw new Error("ZIRCUIT_REQUEST_LOG_UNREADABLE");
  const [length, ids] = decodeFunctionResult({ abi: LOG_READER_ABI, functionName: "read", data });
  const start = from < length ? from : length;
  const end = length - start > limit ? start + limit : length;
  if (BigInt(ids.length) !== end - start) throw new Error("ZIRCUIT_REQUEST_LOG_UNREADABLE");
  return { length, ids: [...ids] };
}

const CURSOR_CORRUPT = "ZIRCUIT_REQUEST_CURSOR_CORRUPT";

/**
 * The cursor's open ids plus the log suffix from position `m`, at `blockNumber`, in at
 * most `maxPages` pages; `end` is the position read up to. A longer suffix THROWS
 * RequestLogTooLong, or with `partial` returns what fit. THROWS CURSOR_CORRUPT when
 * `m` is past the log end.
 */
async function collectIds(
  c: Client, wallet: Address, blockNumber: bigint, cur: Cursor, maxPages: number, partial = false,
): Promise<{ ids: bigint[]; end: bigint }> {
  const ids = [...cur.open];
  let from = cur.m;
  let length: bigint | null = null;
  for (let page = 0; length === null || from < length; page++) {
    if (page >= maxPages) {
      if (partial) break;
      throw new RequestLogTooLong((length ?? 0n) - cur.m);
    }
    const r = await readRequestLog(c, wallet, blockNumber, from, LOG_PAGE);
    if (length === null && cur.m > r.length) throw new Error(CURSOR_CORRUPT);
    length = r.length;
    ids.push(...r.ids);
    from += BigInt(r.ids.length);
    if (r.ids.length === 0) break;
  }
  return { ids: [...new Set(ids)], end: from };
}

/** Read queue entries; THROWS if any read fails (no silent gaps). */
async function readEntries(c: Client, ids: bigint[], blockNumber: bigint): Promise<QueueEntry[]> {
  const out: QueueEntry[] = [];
  for (let i = 0; i < ids.length; i += Number(QUEUE_BATCH)) {
    const batch = ids.slice(i, i + Number(QUEUE_BATCH));
    const res = await c.multicall({
      multicallAddress: MULTICALL3,
      allowFailure: false,
      contracts: batch.map((id) => ({
        address: ZIRCUIT_BASE_USDC.composer, abi: COMPOSER_ABI, functionName: "getWithdrawalQueueEntry", args: [id],
      } as const)),
      blockNumber,
    });
    out.push(...(res as unknown as QueueEntry[]));
  }
  return out;
}

/** The wallet's cursor, or null (none, unreadable, or malformed). */
async function readCursor(walletAddress: string): Promise<Cursor | null> {
  try {
    const v = await kv.get<unknown>(cursorKey(walletAddress));
    if (v && typeof v === "object" && "m" in v && "b" in v && "open" in v && Array.isArray((v as { open: unknown }).open)) {
      const o = v as { m: string | number; b: string | number; open: (string | number)[] };
      return { m: BigInt(o.m), b: BigInt(o.b), open: o.open.map((x) => BigInt(x)) };
    }
  } catch {
    /* a KV miss only makes the read longer, never wrong */
  }
  return null;
}

/**
 * One catch-up step from the FINALIZED block: re-check the open ids, scan up to
 * CATCH_UP_PAGES of the log past `m`, and keep only the still-pending ids open.
 * `cur` must be valid at the finalized block (its `b` at or below it). Returns the
 * new cursor, or null when nothing moved or anything failed (best effort).
 */
async function advanceCursor(c: Client, walletAddress: string, cur: Cursor): Promise<Cursor | null> {
  try {
    const fin = (await c.getBlock({ blockTag: "finalized" })).number;
    if (fin === null || fin < cur.b) return null; // the cursor in use is not known at `fin`
    const read = await collectIds(c, walletAddress as Address, fin, cur, CATCH_UP_PAGES, true);
    const entries = await readEntries(c, read.ids, fin);
    // A row the wallet did not initiate is not its funds: dropped like a finished one.
    const open = read.ids.filter((_, i) => isPending(entries[i]) && isOwnedBy(entries[i], walletAddress));
    if (read.end === cur.m && open.length === cur.open.length) return null;
    const next: Cursor = { m: read.end, b: fin, open };
    await kv.set(cursorKey(walletAddress), { m: next.m.toString(), b: next.b.toString(), open: open.map(String) });
    return next;
  } catch {
    return null; // hint only
  }
}

/**
 * The wallet's not-yet-finished logged requests (the cursor's open ids plus the log
 * past it), each with its queue entry, all read at `blockNumber`, plus up to
 * `historyBack` finished rows just before the cursor for display. A row the wallet did
 * not initiate is dropped (defense in depth: the impl logs an id only after reading
 * its entry back). THROWS on RPC failure, and while a long log is still being caught
 * up (each such read moves the cursor one step).
 */
async function walletRequestsAt(c: Client, walletAddress: string, blockNumber: bigint, historyBack = 0n): Promise<WalletRequest[]> {
  const wallet = walletAddress as Address;
  const stored = await readCursor(walletAddress);
  // Use the cursor only at a block at or after the finalized block it came from. A read
  // pinned below it (lagging node) reads from 0 and never writes the cursor back.
  const lagging = stored !== null && blockNumber < stored.b;
  let caughtUp = false;
  const attempt = async (from: Cursor) => {
    try {
      return { cur: from, read: await collectIds(c, wallet, blockNumber, from, MAX_READ_PAGES) };
    } catch (e) {
      if (!(e instanceof RequestLogTooLong) || lagging) throw e;
      // Too long to read in one go: one finalized catch-up step, then read again.
      const moved = await advanceCursor(c, walletAddress, from);
      if (!moved || blockNumber < moved.b) throw e;
      caughtUp = true;
      return { cur: moved, read: await collectIds(c, wallet, blockNumber, moved, MAX_READ_PAGES) };
    }
  };
  let got: { cur: Cursor; read: { ids: bigint[]; end: bigint } };
  try {
    got = await attempt(stored && !lagging ? stored : NO_CURSOR);
  } catch (e) {
    if (!(e instanceof Error && e.message === CURSOR_CORRUPT)) throw e;
    got = await attempt(NO_CURSOR); // a cursor past the log end is corrupt: start over
  }
  const { cur, read } = got;
  const entries = read.ids.length ? await readEntries(c, read.ids, blockNumber) : [];
  const rows = read.ids.map((id, i) => ({ id, e: entries[i] }));
  const owned = rows.filter((r) => isOwnedBy(r.e, walletAddress));
  const unfinished = owned.filter((r) => isPending(r.e)).length;
  if (unfinished > MAX_UNFINISHED) throw new RequestLogTooLong(unfinished);
  // Something finished since the cursor was written: worth a finalized step. A row
  // pending now was also pending at the (earlier) finalized block.
  if (!caughtUp && !lagging && rows.some((r) => !isPending(r.e) || !isOwnedBy(r.e, walletAddress))) {
    await advanceCursor(c, walletAddress, cur);
  }
  let history: WalletRequest[] = [];
  // Open ids below the cursor are already in `read`; reach back far enough that
  // `historyBack` FINISHED rows remain after dropping them.
  const back = historyBack + BigInt(cur.open.length);
  const histStart = cur.m > back ? cur.m - back : 0n;
  if (historyBack > 0n && cur.m > histStart) {
    const { ids } = await readRequestLog(c, wallet, blockNumber, histStart, cur.m - histStart);
    const done = ids.filter((id) => !read.ids.includes(id));
    const hEntries = done.length ? await readEntries(c, done, blockNumber) : [];
    history = done.map((id, i) => ({ id, e: hEntries[i] })).filter((r) => isOwnedBy(r.e, walletAddress));
  }
  return [...owned, ...history];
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

/** Pending rows valued at `blockNumber`, flagged processable when the keeper can pay
 *  them (the composer checks previewRedeem against the floor at processing time). */
async function pendingRows(c: Client, chain: string, reqs: WalletRequest[], blockNumber: bigint): Promise<YieldWithdrawalRequest[]> {
  return Promise.all(reqs.filter((r) => isPending(r.e)).map(async ({ id, e }) => {
    const [value, redeemable] = await Promise.all([
      sharesToAssets(c, e.shareAmount, blockNumber),
      c.readContract({
        address: ZIRCUIT_BASE_USDC.vault, abi: VAULT_ABI, functionName: "previewRedeem", args: [e.shareAmount], blockNumber,
      }) as Promise<bigint>,
    ]);
    return requestRow(chain, id, e, value, redeemable >= e.sendParam.minAmountLD);
  }));
}

/**
 * The wallet's pending Zircuit withdraw requests, from the chain (KV only holds the
 * scan cursor). THROWS on RPC failure.
 */
export async function zircuitPendingRequests(chain: string, walletAddress: string): Promise<YieldWithdrawalRequest[]> {
  if (!zircuitConfiguredChains().includes(chain)) return [];
  const c = client(chain);
  const block = await c.getBlockNumber();
  return pendingRows(c, chain, await walletRequestsAt(c, walletAddress, block), block);
}

/**
 * Pending requests plus the most recent processed/canceled ones, newest first, all
 * from the chain at one block. THROWS on RPC failure.
 */
export async function zircuitWithdrawalRequests(chain: string, walletAddress: string): Promise<YieldWithdrawalRequest[]> {
  if (!zircuitConfiguredChains().includes(chain)) return [];
  const c = client(chain);
  const block = await c.getBlockNumber();
  const reqs = await walletRequestsAt(c, walletAddress, block, HISTORY_ROWS);
  const pending = await pendingRows(c, chain, reqs, block);
  const history = reqs
    .filter((r) => !isPending(r.e))
    .sort((a, b) => Number(b.id - a.id))
    .slice(0, Number(HISTORY_ROWS))
    .map((r) => requestRow(chain, r.id, r.e, 0n));
  return [...pending, ...history].sort((a, b) => Number(BigInt(b.requestId) - BigInt(a.requestId)));
}

/** Shares in the wallet + shares in its pending requests, all read at ONE block. */
async function exposureSharesAt(c: Client, walletAddress: string, block: bigint): Promise<bigint> {
  const [shares, reqs] = await Promise.all([
    readShares(c, walletAddress as Address, block),
    walletRequestsAt(c, walletAddress, block),
  ]);
  return reqs.filter((r) => isPending(r.e)).reduce((s, r) => s + r.e.shareAmount, shares);
}

/**
 * Total Zircuit exposure of the wallet in USDC (human units): shares in the wallet
 * PLUS shares in its pending withdraw requests (they stay in the vault until the
 * keeper pays out), read at a single block so a cancel (queue -> wallet shares)
 * cannot fall between two reads. UNGATED; KV failure never hides funds. THROWS on
 * RPC failure.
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
 * UNGATED; KV failure never hides funds. THROWS on RPC failure.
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
