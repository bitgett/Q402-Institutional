/**
 * Q402 Yield — server-side EIP-712 + EIP-7702 signing for Zircuit Finance
 * deposit / redeem request / redeem cancel. Sibling of signYieldAction
 * (./sign.ts), which covers the synchronous Aave / ERC-4626 venues.
 *
 * The Agent Wallet (server-managed key) signs a Zircuit* witness + an EIP-7702
 * authorization delegating to Q402PaymentImplementationBASEZircuit, resolved
 * from YIELD_IMPL_BASE_ZIRCUIT (never the chain-default Morpho impl: that impl
 * has no Zircuit functions and no receive(), so a cancel through it reverts).
 * Witness field order MUST match the contract typehashes exactly (pinned by
 * __tests__/yield-base-zircuit-drift.test.ts).
 *
 * Slippage: deposits settle in the same tx, so they use the Q402 default 0.5%.
 * A redeem request is processed by Zircuit's keeper days later at the then-
 * current share price, and the composer enforces minAssetsOut at THAT moment.
 * It uses 1%, the Zircuit SDK default, so Q402 requests behave like ones filed
 * from Zircuit's own app; a request whose floor is breached cannot be processed
 * and has to be canceled. A request always names an exact share amount ("max"
 * resolves to the current share balance here), so the signed floor always matches
 * what is queued. A zero floor is never signed.
 *
 * Before signing, the Zircuit side is checked so a doomed tx never costs relayer
 * gas: the factory must not be paused (it blocks deposit, request AND cancel), and
 * for deposit/request the vault must still name our composer (a rotated composer
 * can no longer process requests; cancel still works through the old one).
 */

import { createPublicClient, createWalletClient, http, type Address, type Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import {
  AGENTIC_CHAINS,
  randomUint256Nonce,
  type AgenticChainKey,
  type SignedAuthorization,
} from "@/app/lib/agentic-wallet-sign";
import { yieldImplFor } from "./sign";
import { ZIRCUIT_BASE_USDC, isZircuitChain, zircuitDepositFlag, zircuitReferralCode } from "./zircuit";

export type ZircuitAction = "supply" | "request" | "cancel";

// Field order is normative — keeps the off-chain witness byte-identical to the
// on-chain ZIRCUIT_*_AUTHORIZATION_TYPEHASH.
const ZIRCUIT_SUPPLY_AUTH_TYPES = {
  ZircuitSupplyAuthorization: [
    { name: "owner", type: "address" },
    { name: "facilitator", type: "address" },
    { name: "composer", type: "address" },
    { name: "vault", type: "address" },
    { name: "asset", type: "address" },
    { name: "amount", type: "uint256" },
    { name: "minSharesOut", type: "uint256" },
    { name: "referralCode", type: "bytes32" },
    { name: "nonce", type: "uint256" },
    { name: "deadline", type: "uint256" },
  ],
} as const;

const ZIRCUIT_REDEEM_REQUEST_AUTH_TYPES = {
  ZircuitRedeemRequestAuthorization: [
    { name: "owner", type: "address" },
    { name: "facilitator", type: "address" },
    { name: "composer", type: "address" },
    { name: "vault", type: "address" },
    { name: "asset", type: "address" },
    { name: "shares", type: "uint256" },
    { name: "minAssetsOut", type: "uint256" },
    { name: "nonce", type: "uint256" },
    { name: "deadline", type: "uint256" },
  ],
} as const;

const ZIRCUIT_REDEEM_CANCEL_AUTH_TYPES = {
  ZircuitRedeemCancelAuthorization: [
    { name: "owner", type: "address" },
    { name: "facilitator", type: "address" },
    { name: "composer", type: "address" },
    { name: "requestId", type: "uint256" },
    { name: "nonce", type: "uint256" },
    { name: "deadline", type: "uint256" },
  ],
} as const;

// Zircuit internals read for the pre-checks (ERC-7201 namespaced storage, from the
// Sourcify-verified Vault / FactoryClient sources). A storage-layout change on
// Zircuit's side makes these mismatch and fail CLOSED, which is the intent.
const VAULT_STORAGE_VAULT_COMPOSER_SLOT = "0x6aeb924f0a50d745d4f32e67839b2ae193de1bf17354f79c03583f2046345801" as const; // VaultStorage.vaultComposer
const FACTORY_CLIENT_FACTORY_SLOT = "0x8966bd06582120daaa799b40d38db4a297fbd3a3fa513ac4922e8ed389049e00" as const;     // FactoryClientStorage.factory
const FACTORY_PAUSED_ABI = [
  { type: "function", name: "paused", stateMutability: "view", inputs: [], outputs: [{ type: "bool" }] },
] as const;

const VAULT_PREVIEW_ABI = [
  { type: "function", name: "previewDeposit", stateMutability: "view", inputs: [{ name: "assets", type: "uint256" }], outputs: [{ type: "uint256" }] },
  { type: "function", name: "previewWithdraw", stateMutability: "view", inputs: [{ name: "assets", type: "uint256" }], outputs: [{ type: "uint256" }] },
  { type: "function", name: "previewRedeem", stateMutability: "view", inputs: [{ name: "shares", type: "uint256" }], outputs: [{ type: "uint256" }] },
  { type: "function", name: "balanceOf", stateMutability: "view", inputs: [{ name: "a", type: "address" }], outputs: [{ type: "uint256" }] },
] as const;

const QUEUE_ENTRY_ABI = [
  {
    type: "function", name: "getWithdrawalQueueEntry", stateMutability: "view",
    inputs: [{ name: "_index", type: "uint256" }],
    outputs: [{
      type: "tuple",
      components: [
        { name: "initiator", type: "address" },
        { name: "shareAmount", type: "uint256" },
        {
          name: "sendParam", type: "tuple", components: [
            { name: "dstEid", type: "uint32" }, { name: "to", type: "bytes32" }, { name: "amountLD", type: "uint256" },
            { name: "minAmountLD", type: "uint256" }, { name: "extraOptions", type: "bytes" },
            { name: "composeMsg", type: "bytes" }, { name: "oftCmd", type: "bytes" },
          ],
        },
        { name: "fee", type: "uint256" },
        { name: "txFee", type: "uint256" },
        { name: "refundAddress", type: "address" },
        { name: "fulfilled", type: "bool" },
        { name: "canceled", type: "bool" },
      ],
    }],
  },
] as const;

const SUPPLY_SLIPPAGE_BPS = 50n;   // same-tx deposit (Q402 default)
const REQUEST_SLIPPAGE_BPS = 100n; // keeper-processed later (Zircuit SDK default)
const BPS = 10000n;
const MAX_UINT256 = (1n << 256n) - 1n;
const DEFAULT_DEADLINE_AHEAD = 600;

export interface SignedZircuitAction {
  chain: AgenticChainKey;
  protocol: "zircuit";
  action: ZircuitAction;
  asset: "USDC";
  assetAddress: Address;
  composer: Address;
  vault: Address;
  fromAddr: Address;
  signedFacilitator: Address;
  /** supply: USDC (human). request: USDC (human) or "max". cancel: "" */
  amount: string;
  /** supply: USDC raw. request: exact shares raw ("max" = the balance at signing). cancel: 0. */
  amountRaw: bigint;
  minSharesOut: bigint;
  minAssetsOut: bigint;
  referralCode: Hex;
  /** cancel only: the composer queue index. */
  requestId: bigint;
  nonceUint: bigint;
  deadline: bigint;
  witnessSig: Hex;
  authorization: SignedAuthorization;
}

interface SignZircuitParams {
  privateKey: Hex;
  /** Wallet RECORD address; the derived signer must equal it (a swapped key blob can't sign for another record). */
  expectedOwner: Address;
  chain: AgenticChainKey;
  action: ZircuitAction;
  /** supply / request: human USDC string; request also accepts "max". Ignored for cancel. */
  amount?: string;
  /** cancel: the request to cancel. */
  requestId?: bigint | string;
  facilitator: Address;
  deadlineSeconds?: number;
  authorizationNonce?: number;
}

export async function signZircuitAction(p: SignZircuitParams): Promise<SignedZircuitAction> {
  const cfg = AGENTIC_CHAINS[p.chain];
  if (!cfg) throw new Error(`UNSUPPORTED_CHAIN:${p.chain}`);
  if (!isZircuitChain(p.chain)) throw new Error(`YIELD_ZIRCUIT_UNSUPPORTED_CHAIN:${p.chain}`);
  // Only NEW deposits are flag-gated; request/cancel always work so funds stay recoverable.
  if (p.action === "supply" && !zircuitDepositFlag()) throw new Error("YIELD_ZIRCUIT_DEPOSITS_DISABLED");
  const impl = yieldImplFor(p.chain, "zircuit");
  if (!impl) throw new Error(`YIELD_IMPL_NOT_DEPLOYED:${p.chain}:zircuit`);

  const tokenCfg = cfg.tokens.USDC;
  if (!tokenCfg || tokenCfg.address.toLowerCase() !== ZIRCUIT_BASE_USDC.token.toLowerCase()) {
    throw new Error(`UNSUPPORTED_TOKEN:USDC@${p.chain}`);
  }

  const account = privateKeyToAccount(p.privateKey);
  const fromAddr = account.address as Address;
  if (fromAddr.toLowerCase() !== p.expectedOwner.toLowerCase()) throw new Error("KEY_RECORD_MISMATCH");

  const viemChain = {
    id: cfg.id,
    name: cfg.name,
    nativeCurrency: { name: cfg.name, symbol: cfg.name, decimals: 18 },
    rpcUrls: { default: { http: [cfg.rpc] } },
  } as const;
  const pub = createPublicClient({ chain: viemChain, transport: http(cfg.rpc) });
  const vault = ZIRCUIT_BASE_USDC.vault;
  const composer = ZIRCUIT_BASE_USDC.composer;
  const rd = (fn: "previewDeposit" | "previewWithdraw" | "previewRedeem" | "balanceOf", arg: bigint | Address) =>
    pub.readContract({ address: vault, abi: VAULT_PREVIEW_ABI, functionName: fn, args: [arg] } as never) as Promise<bigint>;

  // Zircuit health pre-checks. A deposit fails CLOSED on a read error too. A withdraw
  // request or cancel goes ahead when the reads fail (fund recovery must not hang on
  // Zircuit's private storage layout): the impl's allowlist and the relay's revert
  // preflight still stop a call that would fail.
  let health: { paused: boolean; vaultComposer: string } | null = null;
  try {
    const factoryWord = await pub.getStorageAt({ address: composer, slot: FACTORY_CLIENT_FACTORY_SLOT });
    const composerWord = await pub.getStorageAt({ address: vault, slot: VAULT_STORAGE_VAULT_COMPOSER_SLOT });
    const factory = `0x${(factoryWord ?? "0x").slice(-40)}` as Address;
    const paused = (await pub.readContract({ address: factory, abi: FACTORY_PAUSED_ABI, functionName: "paused", args: [] })) as boolean;
    const vaultComposer = `0x${(composerWord ?? "0x").slice(-40)}`;
    // A zero word means the slot moved (layout change), not the composer: unreadable.
    if (/^0x0{40}$/.test(vaultComposer)) throw new Error("composer slot empty");
    health = { paused, vaultComposer };
  } catch {
    if (p.action === "supply") throw new Error("YIELD_ZIRCUIT_PRECHECK_FAILED");
  }
  if (health?.paused) throw new Error("YIELD_ZIRCUIT_PAUSED");
  if (health && p.action !== "cancel" && health.vaultComposer.toLowerCase() !== composer.toLowerCase()) {
    // A deposit stops on any mismatch. A request stops only for a REAL rotation (a
    // contract at the new address); a word that is not a contract means the layout
    // moved, and the request goes ahead like an unreadable check.
    let rotated = true;
    if (p.action === "request") {
      const code = await pub.getCode({ address: health.vaultComposer as Address }).catch(() => undefined);
      rotated = code !== undefined && code !== "0x";
    }
    if (rotated) throw new Error("YIELD_ZIRCUIT_COMPOSER_CHANGED");
  }

  let amount = "";
  let amountRaw = 0n;
  let minSharesOut = 0n;
  let minAssetsOut = 0n;
  let referralCode: Hex = `0x${"0".repeat(64)}`;
  let requestId = 0n;

  if (p.action === "supply") {
    amount = (p.amount ?? "").trim();
    try {
      amountRaw = parseUnitsStrict(amount, tokenCfg.decimals);
    } catch {
      throw new Error("AMOUNT_PRECISION_TOO_HIGH");
    }
    if (amountRaw <= 0n || amountRaw === MAX_UINT256) throw new Error("INVALID_AMOUNT");
    referralCode = zircuitReferralCode();
    try {
      minSharesOut = ((await rd("previewDeposit", amountRaw)) * (BPS - SUPPLY_SLIPPAGE_BPS)) / BPS;
    } catch {
      throw new Error("YIELD_SLIPPAGE_PRECHECK_FAILED");
    }
    if (minSharesOut === 0n) throw new Error("YIELD_AMOUNT_TOO_SMALL");
  } else if (p.action === "request") {
    amount = (p.amount ?? "").trim();
    const isMax = amount.toLowerCase() === "max";
    let shares: bigint;
    let balance: bigint;
    try {
      balance = await rd("balanceOf", fromAddr);
    } catch {
      throw new Error("YIELD_SLIPPAGE_PRECHECK_FAILED");
    }
    if (isMax) {
      if (balance === 0n) throw new Error("YIELD_NOTHING_TO_WITHDRAW");
      shares = balance; // exact: the contract has no "max" sentinel
      amount = "max";
      amountRaw = balance;
    } else {
      let assetsRaw: bigint;
      try {
        assetsRaw = parseUnitsStrict(amount, tokenCfg.decimals);
      } catch {
        throw new Error("AMOUNT_PRECISION_TOO_HIGH");
      }
      if (assetsRaw <= 0n) throw new Error("INVALID_AMOUNT");
      try {
        shares = await rd("previewWithdraw", assetsRaw); // rounds UP: at least `amount` at today's price
      } catch {
        throw new Error("YIELD_SLIPPAGE_PRECHECK_FAILED");
      }
      if (shares > balance) throw new Error(`YIELD_INSUFFICIENT_POSITION:${balance}`);
      amountRaw = shares;
    }
    try {
      minAssetsOut = ((await rd("previewRedeem", shares)) * (BPS - REQUEST_SLIPPAGE_BPS)) / BPS;
    } catch {
      throw new Error("YIELD_SLIPPAGE_PRECHECK_FAILED");
    }
    if (minAssetsOut === 0n) throw new Error("YIELD_AMOUNT_TOO_SMALL");
  } else {
    if (p.requestId === undefined) throw new Error("YIELD_ZIRCUIT_REQUEST_ID_REQUIRED");
    requestId = BigInt(p.requestId);
    // Pre-check ownership + state so a stale id fails here, not on-chain after gas.
    let entry: { initiator: Address; fulfilled: boolean; canceled: boolean };
    try {
      entry = (await pub.readContract({ address: composer, abi: QUEUE_ENTRY_ABI, functionName: "getWithdrawalQueueEntry", args: [requestId] })) as typeof entry;
    } catch {
      throw new Error(`YIELD_ZIRCUIT_REQUEST_NOT_FOUND:${requestId}`);
    }
    if (entry.initiator.toLowerCase() !== fromAddr.toLowerCase()) throw new Error(`YIELD_ZIRCUIT_REQUEST_NOT_OWNED:${requestId}`);
    if (entry.fulfilled) throw new Error(`YIELD_ZIRCUIT_REQUEST_PROCESSED:${requestId}`);
    if (entry.canceled) throw new Error(`YIELD_ZIRCUIT_REQUEST_CANCELED:${requestId}`);
  }

  const nonceUint = randomUint256Nonce();
  const deadline = BigInt(Math.floor(Date.now() / 1000) + (p.deadlineSeconds ?? DEFAULT_DEADLINE_AHEAD));
  const walletClient = createWalletClient({ account, chain: viemChain, transport: http(cfg.rpc) });
  const domain = {
    name: cfg.domainName,
    version: cfg.domainVersion,
    chainId: cfg.id,
    verifyingContract: fromAddr, // == address(this) under 7702
  };
  const base = { owner: fromAddr, facilitator: p.facilitator, composer };

  let witnessSig: Hex;
  if (p.action === "supply") {
    witnessSig = (await walletClient.signTypedData({
      domain, types: ZIRCUIT_SUPPLY_AUTH_TYPES, primaryType: "ZircuitSupplyAuthorization",
      message: { ...base, vault, asset: tokenCfg.address, amount: amountRaw, minSharesOut, referralCode, nonce: nonceUint, deadline },
    })) as Hex;
  } else if (p.action === "request") {
    witnessSig = (await walletClient.signTypedData({
      domain, types: ZIRCUIT_REDEEM_REQUEST_AUTH_TYPES, primaryType: "ZircuitRedeemRequestAuthorization",
      message: { ...base, vault, asset: tokenCfg.address, shares: amountRaw, minAssetsOut, nonce: nonceUint, deadline },
    })) as Hex;
  } else {
    witnessSig = (await walletClient.signTypedData({
      domain, types: ZIRCUIT_REDEEM_CANCEL_AUTH_TYPES, primaryType: "ZircuitRedeemCancelAuthorization",
      message: { ...base, requestId, nonce: nonceUint, deadline },
    })) as Hex;
  }

  let txNonce = p.authorizationNonce;
  if (txNonce === undefined) txNonce = await pub.getTransactionCount({ address: fromAddr });
  const auth = await account.signAuthorization({ chainId: cfg.id, address: impl, nonce: txNonce });
  if (auth.yParity === undefined || auth.r === undefined || auth.s === undefined) {
    throw new Error("signAuthorization returned an incomplete signature");
  }

  return {
    chain: p.chain,
    protocol: "zircuit",
    action: p.action,
    asset: "USDC",
    assetAddress: tokenCfg.address,
    composer,
    vault,
    fromAddr,
    signedFacilitator: p.facilitator,
    amount,
    amountRaw,
    minSharesOut,
    minAssetsOut,
    referralCode,
    requestId,
    nonceUint,
    deadline,
    witnessSig,
    authorization: {
      chainId: cfg.id,
      address: impl,
      nonce: txNonce,
      yParity: auth.yParity,
      r: auth.r as Hex,
      s: auth.s as Hex,
    },
  };
}

/** parseUnits that rejects extra precision (mirrors sign.ts). */
function parseUnitsStrict(value: string, decimals: number): bigint {
  const [whole, frac = ""] = value.trim().split(".");
  if (!/^\d+$/.test(whole) || (frac !== "" && !/^\d+$/.test(frac))) throw new Error("bad number");
  if (frac.length > decimals) throw new Error("too many decimals");
  return BigInt(whole) * 10n ** BigInt(decimals) + BigInt((frac + "0".repeat(decimals)).slice(0, decimals) || "0");
}
