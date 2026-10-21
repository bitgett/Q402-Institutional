/**
 * yield-zircuit-relay.test.ts
 *
 * The relay's Zircuit calldata and request-id extraction:
 *   - each signed action encodes the matching impl entry point with the SIGNED
 *     values and the relayer as facilitator (arg order = the contract's)
 *   - the request id is read only from a ZircuitRedeemRequested log emitted BY the
 *     Agent Wallet (7702: impl code runs at the wallet) for that owner
 *   - a gas estimate that reverts WITH revert data (delegation applied) is never
 *     broadcast; a data-less revert (unknown selector: the node did not apply the
 *     authorization) and an RPC error still fall back to the fixed gas cap
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import {
  BaseError, ExecutionRevertedError, HttpRequestError, RpcRequestError,
  decodeFunctionData, encodeAbiParameters, encodeEventTopics, getAddress, parseAbi, type Address, type Hex,
} from "viem";
import { privateKeyToAccount } from "viem/accounts";

const net = vi.hoisted(() => ({
  estimate: null as null | (() => Promise<bigint>),
  sent: [] as { gas: bigint }[],
}));
vi.mock("viem", async (importOriginal) => {
  const actual = await importOriginal<typeof import("viem")>();
  return {
    ...actual,
    createPublicClient: () => ({
      estimateGas: () => (net.estimate ? net.estimate() : Promise.resolve(100_000n)),
      waitForTransactionReceipt: async () => ({ status: "success", blockNumber: 9n, gasUsed: 1n, effectiveGasPrice: 1n, logs: [] }),
    }),
    createWalletClient: () => ({
      sendTransaction: async (tx: { gas: bigint }) => { net.sent.push(tx); return "0xsent"; },
    }),
  };
});
const RELAYER_KEY = ("0x" + "22".repeat(32)) as Hex;
vi.mock("@/app/lib/relayer-key", () => ({ loadRelayerKey: () => ({ ok: true, privateKey: "0x" + "22".repeat(32) }) }));
vi.mock("@/app/lib/agentic-wallet-sign", () => ({ AGENTIC_CHAINS: { base: { rpc: "http://rpc.invalid" } } }));

import { encodeZircuitCall, isAuthoritativeRevert, isExecutionRevert, settleZircuitAction, zircuitRequestIdFromLogs } from "@/app/lib/yield/relay";
import type { SignedZircuitAction } from "@/app/lib/yield/zircuit-sign";

const WALLET = getAddress("0x00000000000000000000000000000000000000aa");
const RELAYER = getAddress("0x00000000000000000000000000000000000000fa");
const COMPOSER = "0xBb801ED781dF31F660cC743bEf7Bb9D04B030923" as Address;
const VAULT = "0x03067bbD0d41E3Fe4A0bb6ca67c99e7352Da4CAE" as Address;
const USDC = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913" as Address;

const ABI = parseAbi([
  "function supplyToZircuit(address owner,address facilitator,address composer,address vault,address asset,uint256 amount,uint256 minSharesOut,bytes32 referralCode,uint256 nonce,uint256 deadline,bytes witnessSignature)",
  "function requestZircuitRedeem(address owner,address facilitator,address composer,address vault,address asset,uint256 shares,uint256 minAssetsOut,uint256 nonce,uint256 deadline,bytes witnessSignature)",
  "function cancelZircuitRedeem(address owner,address facilitator,address composer,uint256 requestId,uint256 nonce,uint256 deadline,bytes witnessSignature)",
  "event ZircuitRedeemRequested(address indexed owner,address indexed vault,uint256 indexed requestId,uint256 shares,uint256 minAssetsOut,uint256 nonce)",
]);

function signedAction(action: SignedZircuitAction["action"]): SignedZircuitAction {
  return {
    chain: "base", protocol: "zircuit", action, asset: "USDC", assetAddress: USDC, composer: COMPOSER, vault: VAULT,
    fromAddr: WALLET, signedFacilitator: RELAYER, amount: "10", amountRaw: 10_000_000n, minSharesOut: 9n, minAssetsOut: 8n,
    referralCode: ("0x" + "515541434b41".padEnd(64, "0")) as Hex, requestId: 7n, nonceUint: 99n, deadline: 1234n,
    witnessSig: "0xabcd", authorization: { chainId: 8453, address: WALLET, nonce: 0, yParity: 0, r: "0x01", s: "0x02" },
  } as SignedZircuitAction;
}

describe("encodeZircuitCall", () => {
  it("supply -> supplyToZircuit with the signed amount, floor and referral code", () => {
    const d = decodeFunctionData({ abi: ABI, data: encodeZircuitCall(signedAction("supply"), RELAYER) });
    expect(d.functionName).toBe("supplyToZircuit");
    expect(d.args).toEqual([WALLET, RELAYER, COMPOSER, VAULT, USDC, 10_000_000n, 9n, signedAction("supply").referralCode, 99n, 1234n, "0xabcd"]);
  });

  it("request -> requestZircuitRedeem with the signed shares and minAssetsOut", () => {
    const d = decodeFunctionData({ abi: ABI, data: encodeZircuitCall(signedAction("request"), RELAYER) });
    expect(d.functionName).toBe("requestZircuitRedeem");
    expect(d.args).toEqual([WALLET, RELAYER, COMPOSER, VAULT, USDC, 10_000_000n, 8n, 99n, 1234n, "0xabcd"]);
  });

  it("cancel -> cancelZircuitRedeem with the request id", () => {
    const d = decodeFunctionData({ abi: ABI, data: encodeZircuitCall(signedAction("cancel"), RELAYER) });
    expect(d.functionName).toBe("cancelZircuitRedeem");
    expect(d.args).toEqual([WALLET, RELAYER, COMPOSER, 7n, 99n, 1234n, "0xabcd"]);
  });
});

describe("zircuitRequestIdFromLogs", () => {
  const ev = ABI.find((x) => x.type === "event" && x.name === "ZircuitRedeemRequested")!;
  const logFor = (emitter: string, owner: Address, id: bigint) => ({
    address: emitter,
    topics: encodeEventTopics({ abi: [ev], eventName: "ZircuitRedeemRequested", args: { owner, vault: VAULT, requestId: id } }) as Hex[],
    data: encodeAbiParameters([{ type: "uint256" }, { type: "uint256" }, { type: "uint256" }], [5n, 4n, 99n]),
  });

  it("reads the id from the wallet-emitted event", () => {
    expect(zircuitRequestIdFromLogs([logFor(WALLET, WALLET, 81n)], WALLET)).toBe("81");
  });

  it("ignores the same event from another emitter or for another owner", () => {
    const other = getAddress("0x00000000000000000000000000000000000000cc");
    expect(zircuitRequestIdFromLogs([logFor(COMPOSER, WALLET, 81n)], WALLET)).toBeUndefined();
    expect(zircuitRequestIdFromLogs([logFor(WALLET, other, 81n)], WALLET)).toBeUndefined();
  });

  it("skips unrelated logs and finds the event among them", () => {
    const junk = { address: WALLET, topics: ["0x" + "00".repeat(32)] as Hex[], data: "0x" as Hex };
    expect(zircuitRequestIdFromLogs([junk, logFor(WALLET, WALLET, 3n)], WALLET)).toBe("3");
  });
});

describe("preflight: an estimate revert is not broadcast", () => {
  const relayerAddr = privateKeyToAccount(RELAYER_KEY).address;
  const action = () => ({ ...signedAction("cancel"), signedFacilitator: relayerAddr });
  beforeEach(() => {
    net.estimate = null;
    net.sent = [];
  });

  // The shape viem 2 produces for an estimate revert: EstimateGasExecutionError >
  // ExecutionRevertedError > RpcRequestError(code 3, data = revert data).
  const revert = (data?: string) => new BaseError("estimate failed", {
    cause: new ExecutionRevertedError({
      cause: new RpcRequestError({ body: {}, url: "http://rpc", error: { code: 3, message: "execution reverted", ...(data ? { data } : {}) } }),
      message: "execution reverted",
    }),
  });

  it("classifies viem's wrapped execution revert, not transport errors", () => {
    expect(isExecutionRevert(revert("0x0f6fae87"))).toBe(true);
    expect(isExecutionRevert(new HttpRequestError({ url: "http://rpc", status: 429 }))).toBe(false);
    expect(isExecutionRevert(new Error("execution reverted"))).toBe(false); // not a viem error: fall back, don't guess
  });

  it("trusts a revert only when it carries revert data", () => {
    expect(isAuthoritativeRevert(revert("0x0f6fae87"))).toBe(true); // custom error selector
    expect(isAuthoritativeRevert(revert())).toBe(false);            // unknown selector: no data
    expect(isAuthoritativeRevert(revert("0x"))).toBe(false);
    expect(isAuthoritativeRevert(new HttpRequestError({ url: "http://rpc", status: 429 }))).toBe(false);
  });

  it("a data-less revert (authorization not applied) still broadcasts with the fixed cap", async () => {
    net.estimate = async () => { throw revert(); };
    const r = await settleZircuitAction(action());
    expect(r.success).toBe(true);
    expect(net.sent.map((t) => t.gas)).toEqual([450_000n]);
  });

  it("a reverting estimate returns preflightReverted and sends nothing", async () => {
    net.estimate = async () => { throw revert("0x0f6fae87"); };
    const r = await settleZircuitAction(action());
    expect(r).toMatchObject({ success: false, preflightReverted: true });
    expect(r.txHash).toBeUndefined();
    expect(net.sent).toEqual([]);
  });

  it("an RPC error on the estimate still broadcasts with the fixed cap", async () => {
    net.estimate = async () => { throw new HttpRequestError({ url: "http://rpc", status: 429 }); };
    const r = await settleZircuitAction(action());
    expect(r.success).toBe(true);
    expect(net.sent.map((t) => t.gas)).toEqual([450_000n]);
  });
});
