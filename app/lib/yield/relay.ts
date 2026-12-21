/**
 * Q402 Yield — relayer-side settlement of Aave supply/withdraw.
 *
 * Mirrors relayer.ts settlePayment's EIP-7702 type-4 construction: the
 * relayer (facilitator + gas payer) sends a type-4 tx to the Agent Wallet
 * EOA with an authorizationList delegating the v2 impl, calling
 * supplyToAave/withdrawFromAave. The Agent Wallet never holds native gas.
 *
 * The signed `facilitator` in the witness MUST equal the relayer address
 * (the v2 contract enforces msg.sender == facilitator), so callers sign
 * with yieldFacilitator() and settle here with the same key.
 */

import {
  createWalletClient,
  createPublicClient,
  http,
  encodeFunctionData,
  decodeEventLog,
  formatEther,
  BaseError,
  ExecutionRevertedError,
  type Address,
  type Hex,
} from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { kv } from "@vercel/kv";
import { loadRelayerKey } from "@/app/lib/relayer-key";
import { AGENTIC_CHAINS } from "@/app/lib/agentic-wallet-sign";
import { rememberSigned, sendOnce, type Signed } from "@/app/lib/send-once";
import type { SignedYieldAction } from "./sign";
import type { SignedZircuitAction } from "./zircuit-sign";

// ── Per-owner daily yield-operation cap (gas-budget rail) ──────────────────
//
// Yield is intentionally fee-free — the relayer pays the Aave gas with NO
// per-op credit decrement. Without a ceiling, a valid-but-abusive caller
// (live trial/sub key, passes every gate) could fire yield ops in a loop and
// drain the relayer's gas wallet unbounded. This is the guard rail: a per
// (owner, UTC-day) operation COUNT, INCR'd before settle and refunded on a
// non-settlement. Same INCR + per-day-key + TTL idiom as agentic-wallet.ts's
// chargeAgainstDailyLimit, but counting operations (gas cost is roughly
// fixed per op) rather than USD notional.
//
// Override via YIELD_DAILY_OP_CAP env; default 50/owner/day comfortably
// exceeds any honest deposit/withdraw/rebalance pattern while capping the
// blast radius of a leaked key at ~50 × per-op gas.
const YIELD_OP_DAY_TTL_SEC = 48 * 60 * 60;

function yieldOpCountKey(owner: string, dateUtc: string): string {
  return `aw:yield:opcount:${owner.toLowerCase()}:${dateUtc}`;
}

function yieldDailyOpCap(): number {
  const raw = Number(process.env.YIELD_DAILY_OP_CAP);
  return Number.isFinite(raw) && raw > 0 ? Math.floor(raw) : 50;
}

/**
 * Atomically reserve one yield-op against the owner's daily cap. INCR the
 * per-day counter; if it overshoots, INCR back (-1) and deny. Mirrors
 * chargeAgainstDailyLimit's reserve-then-rollback shape. Caller MUST
 * `refundYieldOpBudget` on any non-settlement so a failed op doesn't burn a
 * cap slot.
 *
 * Fail-OPEN on a KV error: yield is fund-safe regardless of this counter
 * (the policy gate + locks guard funds), and the counter is purely a relayer
 * gas-abuse rail — a KV blip must not block an honest user's legitimate
 * deposit. The blast radius without it is one day's relayer gas, which the
 * relayer's own balance bounds.
 */
export async function chargeYieldOpBudget(
  owner: string,
): Promise<{ allowed: boolean; count: number; cap: number }> {
  const cap = yieldDailyOpCap();
  const dateUtc = new Date().toISOString().slice(0, 10);
  const key = yieldOpCountKey(owner, dateUtc);
  let count: number;
  try {
    count = await kv.incr(key);
  } catch {
    return { allowed: true, count: 0, cap }; // fail-open — see docstring
  }
  // Set the TTL on first write so the counter self-flushes daily.
  if (count === 1) {
    try { await kv.expire(key, YIELD_OP_DAY_TTL_SEC); } catch { /* best-effort */ }
  }
  if (count > cap) {
    // Roll back the reservation we just made (INCR overshot the cap).
    try { await kv.decr(key); } catch { /* best-effort */ }
    return { allowed: false, count: count - 1, cap };
  }
  return { allowed: true, count, cap };
}

/** Release a reserved yield-op slot (failed/rejected before settlement). */
export async function refundYieldOpBudget(owner: string): Promise<void> {
  const dateUtc = new Date().toISOString().slice(0, 10);
  const key = yieldOpCountKey(owner, dateUtc);
  try { await kv.decr(key); } catch { /* best-effort — TTL flushes anyway */ }
}

const YIELD_IMPL_ABI = [
  {
    type: "function",
    name: "supplyToAave",
    stateMutability: "nonpayable",
    inputs: [
      { name: "owner", type: "address" },
      { name: "facilitator", type: "address" },
      { name: "pool", type: "address" },
      { name: "asset", type: "address" },
      { name: "amount", type: "uint256" },
      { name: "nonce", type: "uint256" },
      { name: "deadline", type: "uint256" },
      { name: "witnessSignature", type: "bytes" },
    ],
    outputs: [],
  },
  {
    type: "function",
    name: "withdrawFromAave",
    stateMutability: "nonpayable",
    inputs: [
      { name: "owner", type: "address" },
      { name: "facilitator", type: "address" },
      { name: "pool", type: "address" },
      { name: "asset", type: "address" },
      { name: "amount", type: "uint256" },
      { name: "nonce", type: "uint256" },
      { name: "deadline", type: "uint256" },
      { name: "witnessSignature", type: "bytes" },
    ],
    outputs: [{ name: "withdrawn", type: "uint256" }],
  },
] as const;

// ERC-4626 (Morpho) yield impl ABI — function names match the BASE v2 contract.
const YIELD_ERC4626_ABI = [
  {
    type: "function", name: "supplyToErc4626", stateMutability: "nonpayable",
    inputs: [
      { name: "owner", type: "address" }, { name: "facilitator", type: "address" },
      { name: "vault", type: "address" }, { name: "asset", type: "address" },
      { name: "amount", type: "uint256" }, { name: "minSharesOut", type: "uint256" },
      { name: "nonce", type: "uint256" },
      { name: "deadline", type: "uint256" }, { name: "witnessSignature", type: "bytes" },
    ],
    outputs: [{ name: "shares", type: "uint256" }],
  },
  {
    type: "function", name: "withdrawFromErc4626", stateMutability: "nonpayable",
    inputs: [
      { name: "owner", type: "address" }, { name: "facilitator", type: "address" },
      { name: "vault", type: "address" }, { name: "asset", type: "address" },
      { name: "amount", type: "uint256" }, { name: "minAssetsOut", type: "uint256" },
      { name: "maxSharesBurned", type: "uint256" }, { name: "nonce", type: "uint256" },
      { name: "deadline", type: "uint256" }, { name: "witnessSignature", type: "bytes" },
    ],
    outputs: [{ name: "assetsOut", type: "uint256" }],
  },
] as const;

export interface YieldSettleResult {
  success: boolean;
  txHash?: string;
  blockNumber?: bigint;
  gasCostNative?: number;
  error?: string;
  /** true when the tx WAS broadcast but the receipt couldn't be confirmed
   *  (RPC timeout). The caller MUST NOT release idempotency on this — the
   *  action may have settled; a retry would double it. */
  uncertain?: boolean;
  /** true when gas estimation reverted with revert data and nothing was broadcast (no gas spent). */
  preflightReverted?: boolean;
}

/** Relayer/facilitator address, or null if the key is unset/mismatched. */
export function yieldFacilitator(): Address | null {
  const k = loadRelayerKey();
  if (!k.ok) return null;
  return privateKeyToAccount(k.privateKey).address;
}

/**
 * Submit a signed Aave supply/withdraw as an EIP-7702 type-4 tx. The
 * relayer pays gas; the Agent Wallet (a.fromAddr) executes the v2 impl.
 */
export async function settleYieldAction(a: SignedYieldAction): Promise<YieldSettleResult> {
  const k = loadRelayerKey();
  if (!k.ok) {
    return { success: false, error: k.reason === "mismatch" ? "Relayer key/address mismatch" : "RELAYER_PRIVATE_KEY not set" };
  }

  const cfg = AGENTIC_CHAINS[a.chain];
  if (!cfg) return { success: false, error: `UNSUPPORTED_CHAIN:${a.chain}` };

  const signed: Signed = {};
  const account = rememberSigned(privateKeyToAccount(k.privateKey), signed);
  // The witness is bound to a specific facilitator and the v2 contract
  // enforces msg.sender == facilitator. Refuse to submit with a relayer
  // other than the one signed for — fail BEFORE spending gas on a tx the
  // contract would revert.
  if (account.address.toLowerCase() !== a.signedFacilitator.toLowerCase()) {
    return { success: false, error: "facilitator_mismatch" };
  }

  const walletClient = createWalletClient({ account, transport: http(cfg.rpc) });
  const publicClient = createPublicClient({ transport: http(cfg.rpc) });

  // Submit exactly the asset/target that was SIGNED (never re-resolve from
  // config — a divergence would mismatch the witness and revert). Branch the
  // ABI + function by protocol (Aave Pool vs ERC-4626 vault); args are identical.
  let callData: `0x${string}`;
  if (a.protocol === "aave") {
    callData = encodeFunctionData({
      abi: YIELD_IMPL_ABI,
      functionName: a.action === "supply" ? "supplyToAave" : "withdrawFromAave",
      args: [a.fromAddr, account.address, a.pool, a.assetAddress, a.amountRaw, a.nonceUint, a.deadline, a.witnessSig],
    });
  } else if (a.action === "supply") {
    // ERC-4626 supply binds minSharesOut (MD-01) between amount and nonce.
    callData = encodeFunctionData({
      abi: YIELD_ERC4626_ABI,
      functionName: "supplyToErc4626",
      args: [a.fromAddr, account.address, a.pool, a.assetAddress, a.amountRaw, a.minSharesOut, a.nonceUint, a.deadline, a.witnessSig],
    });
  } else {
    // ERC-4626 withdraw binds minAssetsOut + maxSharesBurned (MD-01 / L-01).
    callData = encodeFunctionData({
      abi: YIELD_ERC4626_ABI,
      functionName: "withdrawFromErc4626",
      args: [a.fromAddr, account.address, a.pool, a.assetAddress, a.amountRaw, a.minAssetsOut, a.maxSharesBurned, a.nonceUint, a.deadline, a.witnessSig],
    });
  }

  const authorizationList = [
    {
      chainId: a.authorization.chainId,
      address: a.authorization.address, // v2 impl
      nonce: a.authorization.nonce,
      yParity: a.authorization.yParity,
      r: a.authorization.r,
      s: a.authorization.s,
    },
  ];

  // Gas: estimate with a buffer; fall back to a generous fixed cap.
  // supply does approve(+reset) + Pool.supply (first supply of an asset is
  // costly on Aave); withdraw is lighter.
  const fallbackGas = a.action === "supply" ? 700_000n : 450_000n;
  let gas = fallbackGas;
  try {
    const est = await publicClient.estimateGas({
      account, to: a.fromAddr, data: callData, authorizationList,
    });
    const buffered = (est * 13n) / 10n; // +30%
    gas = buffered > fallbackGas ? buffered : fallbackGas;
  } catch {
    // estimate can fail before delegation is set; use the fixed cap.
  }

  // Phase 1: broadcast. A failure here means the tx never went out.
  let txHash: `0x${string}`;
  try {
    txHash = await sendOnce(signed, () => walletClient.sendTransaction({
      chain: null,
      to: a.fromAddr, // the Agent Wallet EOA (runs v2 impl code under 7702)
      data: callData,
      gas,
      authorizationList,
    }), raw => publicClient.request({ method: "eth_sendRawTransaction", params: [raw] }, { retryCount: 0 }));
  } catch (e) {
    return { success: false, error: e instanceof Error ? e.message : String(e) };
  }

  // Phase 2: confirm. The tx IS broadcast now — a receipt-read failure is
  // UNCERTAIN, not failed. Surface txHash + uncertain so the caller keeps
  // idempotency (a retry could double the action).
  try {
    const receipt = await publicClient.waitForTransactionReceipt({ hash: txHash });
    const gasCostNative = parseFloat(
      formatEther((receipt.gasUsed ?? 0n) * (receipt.effectiveGasPrice ?? 0n)),
    );
    return {
      success: receipt.status === "success",
      txHash,
      blockNumber: receipt.blockNumber,
      gasCostNative,
      error: receipt.status !== "success" ? "Transaction reverted" : undefined,
    };
  } catch (e) {
    return { success: false, uncertain: true, txHash, error: e instanceof Error ? e.message : String(e) };
  }
}

// ── Zircuit Finance (composer-based, queued withdrawals) ────────────────────
//
// Same EIP-7702 type-4 shape as settleYieldAction, but the Agent Wallet runs
// Q402PaymentImplementationBASEZircuit (YIELD_IMPL_BASE_ZIRCUIT), whose entry
// points are supplyToZircuit / requestZircuitRedeem / cancelZircuitRedeem. A
// redeem request does not pay out: it files a queue entry and the impl emits
// ZircuitRedeemRequested(owner, vault, requestId, ...). The request id is read
// from that receipt log (never predicted from the queue length) so the caller
// can record it.

const ZIRCUIT_IMPL_ABI = [
  {
    type: "function", name: "supplyToZircuit", stateMutability: "nonpayable",
    inputs: [
      { name: "owner", type: "address" }, { name: "facilitator", type: "address" },
      { name: "composer", type: "address" }, { name: "vault", type: "address" },
      { name: "asset", type: "address" }, { name: "amount", type: "uint256" },
      { name: "minSharesOut", type: "uint256" }, { name: "referralCode", type: "bytes32" },
      { name: "nonce", type: "uint256" }, { name: "deadline", type: "uint256" },
      { name: "witnessSignature", type: "bytes" },
    ],
    outputs: [{ name: "shares", type: "uint256" }],
  },
  {
    type: "function", name: "requestZircuitRedeem", stateMutability: "nonpayable",
    inputs: [
      { name: "owner", type: "address" }, { name: "facilitator", type: "address" },
      { name: "composer", type: "address" }, { name: "vault", type: "address" },
      { name: "asset", type: "address" }, { name: "shares", type: "uint256" },
      { name: "minAssetsOut", type: "uint256" }, { name: "nonce", type: "uint256" },
      { name: "deadline", type: "uint256" }, { name: "witnessSignature", type: "bytes" },
    ],
    outputs: [{ name: "requestId", type: "uint256" }],
  },
  {
    type: "function", name: "cancelZircuitRedeem", stateMutability: "nonpayable",
    inputs: [
      { name: "owner", type: "address" }, { name: "facilitator", type: "address" },
      { name: "composer", type: "address" }, { name: "requestId", type: "uint256" },
      { name: "nonce", type: "uint256" }, { name: "deadline", type: "uint256" },
      { name: "witnessSignature", type: "bytes" },
    ],
    outputs: [],
  },
  {
    type: "event", name: "ZircuitRedeemRequested",
    inputs: [
      { name: "owner", type: "address", indexed: true },
      { name: "vault", type: "address", indexed: true },
      { name: "requestId", type: "uint256", indexed: true },
      { name: "shares", type: "uint256", indexed: false },
      { name: "minAssetsOut", type: "uint256", indexed: false },
      { name: "nonce", type: "uint256", indexed: false },
    ],
  },
] as const;

export interface ZircuitSettleResult extends YieldSettleResult {
  /** request only: the composer queue index from the ZircuitRedeemRequested log. */
  requestId?: string;
}

/** Calldata for a signed Zircuit action; the relayer address is the facilitator. */
export function encodeZircuitCall(a: SignedZircuitAction, facilitator: Address): Hex {
  if (a.action === "supply") {
    return encodeFunctionData({
      abi: ZIRCUIT_IMPL_ABI, functionName: "supplyToZircuit",
      args: [a.fromAddr, facilitator, a.composer, a.vault, a.assetAddress, a.amountRaw, a.minSharesOut, a.referralCode, a.nonceUint, a.deadline, a.witnessSig],
    });
  }
  if (a.action === "request") {
    return encodeFunctionData({
      abi: ZIRCUIT_IMPL_ABI, functionName: "requestZircuitRedeem",
      args: [a.fromAddr, facilitator, a.composer, a.vault, a.assetAddress, a.amountRaw, a.minAssetsOut, a.nonceUint, a.deadline, a.witnessSig],
    });
  }
  return encodeFunctionData({
    abi: ZIRCUIT_IMPL_ABI, functionName: "cancelZircuitRedeem",
    args: [a.fromAddr, facilitator, a.composer, a.requestId, a.nonceUint, a.deadline, a.witnessSig],
  });
}

/**
 * The request id from a receipt's ZircuitRedeemRequested log. Under 7702 the impl
 * code runs AT the Agent Wallet address, so the log is emitted by the wallet itself;
 * logs from any other address (the composer, the vault, a token) are ignored, and so
 * is a log for a different owner. undefined when absent.
 */
export function zircuitRequestIdFromLogs(
  logs: ReadonlyArray<{ address: string; topics: readonly Hex[]; data: Hex }>,
  wallet: string,
): string | undefined {
  for (const log of logs) {
    if (log.address.toLowerCase() !== wallet.toLowerCase()) continue;
    try {
      const ev = decodeEventLog({ abi: ZIRCUIT_IMPL_ABI, topics: log.topics as [Hex, ...Hex[]], data: log.data });
      if (ev.eventName === "ZircuitRedeemRequested" && ev.args.owner.toLowerCase() === wallet.toLowerCase()) {
        return ev.args.requestId.toString();
      }
    } catch {
      /* not our event */
    }
  }
  return undefined;
}

/** viem wraps a node's "execution reverted" in its estimate error; transport errors don't carry it. */
export function isExecutionRevert(e: unknown): boolean {
  return e instanceof BaseError && e.walk((x) => x instanceof ExecutionRevertedError) instanceof ExecutionRevertedError;
}

/**
 * A revert worth trusting enough not to broadcast: an execution revert WITH revert
 * data (a custom error, a reason string or a panic from the impl, the composer or the
 * vault). A revert with no data is what an unknown selector looks like, which is what
 * an estimate shows when the node did not apply the authorization (an RPC that ignores
 * authorizationList, or a lagging node whose nonce makes the authorization invalid):
 * it then ran the wallet's CURRENT delegation. That case still broadcasts.
 */
export function isAuthoritativeRevert(e: unknown): boolean {
  if (!isExecutionRevert(e)) return false;
  const withData = (e as BaseError).walk((x) => typeof (x as { data?: unknown }).data === "string");
  const data = (withData as { data?: string } | null)?.data ?? "";
  return /^0x[0-9a-fA-F]{8,}$/.test(data);
}

/** Fallback gas when estimation fails for a non-revert reason (RPC error). */
const ZIRCUIT_FALLBACK_GAS: Record<SignedZircuitAction["action"], bigint> = {
  supply: 900_000n,  // approve + composer deposit + vault mint
  request: 700_000n, // share approve + composer queue write
  cancel: 450_000n,  // queue update + share return + fee refund call
};

/**
 * Submit a signed Zircuit deposit / redeem request / cancel as an EIP-7702 type-4
 * tx. Same broadcast/confirm split as settleYieldAction: a broadcast failure is a
 * plain failure, a receipt-read failure after broadcast is `uncertain`.
 */
export async function settleZircuitAction(a: SignedZircuitAction): Promise<ZircuitSettleResult> {
  const k = loadRelayerKey();
  if (!k.ok) {
    return { success: false, error: k.reason === "mismatch" ? "Relayer key/address mismatch" : "RELAYER_PRIVATE_KEY not set" };
  }
  const cfg = AGENTIC_CHAINS[a.chain];
  if (!cfg) return { success: false, error: `UNSUPPORTED_CHAIN:${a.chain}` };

  const signed: Signed = {};
  const account = rememberSigned(privateKeyToAccount(k.privateKey), signed);
  if (account.address.toLowerCase() !== a.signedFacilitator.toLowerCase()) {
    return { success: false, error: "facilitator_mismatch" };
  }
  const walletClient = createWalletClient({ account, transport: http(cfg.rpc) });
  const publicClient = createPublicClient({ transport: http(cfg.rpc) });

  const callData = encodeZircuitCall(a, account.address);
  const authorizationList = [{
    chainId: a.authorization.chainId,
    address: a.authorization.address, // the Zircuit impl
    nonce: a.authorization.nonce,
    yParity: a.authorization.yParity,
    r: a.authorization.r,
    s: a.authorization.s,
  }];

  // The estimate runs WITH the authorization list, so the delegation is applied: a
  // revert with revert data there means the call would revert on-chain too (paused,
  // request already processed, slippage), and it is NOT broadcast. Any other estimate
  // error (a data-less revert, RPC, rate limit) falls back to the fixed cap.
  const fallbackGas = ZIRCUIT_FALLBACK_GAS[a.action];
  let gas = fallbackGas;
  try {
    const est = await publicClient.estimateGas({ account, to: a.fromAddr, data: callData, authorizationList });
    const buffered = (est * 13n) / 10n;
    gas = buffered > fallbackGas ? buffered : fallbackGas;
  } catch (e) {
    if (isAuthoritativeRevert(e)) {
      return { success: false, preflightReverted: true, error: `Simulation reverted, not sent: ${e instanceof BaseError ? e.shortMessage : String(e)}` };
    }
  }

  let txHash: `0x${string}`;
  try {
    txHash = await sendOnce(signed, () => walletClient.sendTransaction({ chain: null, to: a.fromAddr, data: callData, gas, authorizationList }),
      raw => publicClient.request({ method: "eth_sendRawTransaction", params: [raw] }, { retryCount: 0 }));
  } catch (e) {
    return { success: false, error: e instanceof Error ? e.message : String(e) };
  }

  try {
    const receipt = await publicClient.waitForTransactionReceipt({ hash: txHash });
    const gasCostNative = parseFloat(formatEther((receipt.gasUsed ?? 0n) * (receipt.effectiveGasPrice ?? 0n)));
    const ok = receipt.status === "success";
    return {
      success: ok,
      txHash,
      blockNumber: receipt.blockNumber,
      gasCostNative,
      error: ok ? undefined : "Transaction reverted",
      requestId: ok && a.action === "request" ? zircuitRequestIdFromLogs(receipt.logs, a.fromAddr) : undefined,
    };
  } catch (e) {
    return { success: false, uncertain: true, txHash, error: e instanceof Error ? e.message : String(e) };
  }
}
