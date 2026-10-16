#!/usr/bin/env node
/**
 * sim-zircuit-impl.mjs — mainnet-state simulation of
 * contracts/yield/Q402PaymentImplementationBASEZircuit.sol against the LIVE Zircuit
 * Finance VaultComposer on Base, via eth_simulateV1. No keys, no funds, no tx sent.
 *
 * The wallet's code is overridden with the compiled impl (what EIP-7702 delegation
 * does), its USDC balance is overridden, and a throwaway key signs the witnesses.
 * Compiler matches deploy-yield-impl.mjs: solc 0.8.20 / optimizer 200 / london.
 *
 * Scenarios:
 *   A  bad composer -> deposit -> request(max) -> cancel -> cancel replay
 *   B  deposit -> request(max) -> keeper processWithdrawals (WITHDRAWAL_MANAGER role
 *      granted to a throwaway keeper through a storage override)
 *
 *   node scripts/sim-zircuit-impl.mjs                # default build
 *   node scripts/sim-zircuit-impl.mjs --no-receive   # strips receive(): cancel must revert RefundFailed
 *
 * Exits non-zero when an expectation fails.
 */
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import {
  createPublicClient, http, encodeFunctionData, decodeFunctionResult, decodeErrorResult, decodeEventLog,
  keccak256, encodeAbiParameters, toHex, pad, parseAbi, stringToHex,
} from "viem";
import { privateKeyToAccount, generatePrivateKey } from "viem/accounts";

const solc = createRequire(import.meta.url)("solc");
const RPC = process.env.BASE_SIM_RPC || "https://mainnet.base.org"; // must serve eth_simulateV1
const NO_RECEIVE = process.argv.includes("--no-receive");

const USDC = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913";
const VAULT = "0x03067bbD0d41E3Fe4A0bb6ca67c99e7352Da4CAE";
const COMPOSER = "0xBb801ED781dF31F660cC743bEf7Bb9D04B030923";
const USDC_BALANCE_SLOT = 9n; // FiatTokenV2_2 balanceAndBlacklistStates
const ACCESS_CONTROL_BASE = "0x02dd7bc7dec4dceedda775e58dd541e08a116c6c53815c0bd028192f7b626800"; // OZ v5 namespaced

let src = readFileSync(new URL("../contracts/yield/Q402PaymentImplementationBASEZircuit.sol", import.meta.url), "utf8");
if (NO_RECEIVE) src = src.replace("receive() external payable {}", "");
const out = JSON.parse(solc.compile(JSON.stringify({
  language: "Solidity",
  sources: { "Z.sol": { content: src } },
  settings: { optimizer: { enabled: true, runs: 200 }, evmVersion: "london",
    outputSelection: { "*": { "*": ["abi", "evm.deployedBytecode.object"] } } },
})));
const compileErrors = (out.errors || []).filter((e) => e.severity === "error");
if (compileErrors.length) { for (const e of compileErrors) console.error(e.formattedMessage); process.exit(1); }
const C = out.contracts["Z.sol"].Q402PaymentImplementationBASEZircuit;
const IMPL_ABI = C.abi;
const RUNTIME = `0x${C.evm.deployedBytecode.object}`;

const ERC20 = parseAbi(["function balanceOf(address) view returns (uint256)", "function allowance(address,address) view returns (uint256)"]);
const V4626 = parseAbi(["function previewDeposit(uint256) view returns (uint256)", "function previewRedeem(uint256) view returns (uint256)"]);
const COMPOSER_ABI = parseAbi([
  "function processWithdrawals(uint256[] _ids, uint256[] _extraFees) payable",
  "function getWithdrawalQueueLength() view returns (uint256)",
  "event ReferralInfo(address indexed user, bytes32 indexed referralCode, uint256 amount)",
  "event WithdrawalRequest(uint256 indexed index, address indexed initiator, uint256 timestamp)",
  "event WithdrawalProcessed(uint256 indexed index, address indexed initiator, uint256 timestamp)",
  "event WithdrawalCanceled(uint256 indexed index, address indexed initiator, uint256 timestamp)",
  "error NotInitiatorRequest()", "error AlreadyCanceled()", "error AlreadyFulfilled()", "error RefundFailed()",
  "error FeeNonZero()", "error NoMsgValueExpected()", "error Paused()", "error SlippageExceeded(uint256,uint256)",
]);

const pub = createPublicClient({ transport: http(RPC) });
const owner = privateKeyToAccount(generatePrivateKey());
const facilitator = privateKeyToAccount(generatePrivateKey()).address;
const keeper = privateKeyToAccount(generatePrivateKey()).address;
const W = owner.address;
const AMOUNT = 10_000_000n; // 10 USDC
const REFERRAL = stringToHex("Q402", { size: 32 });
const MAX = (1n << 256n) - 1n;
const addr = { type: "address" };
const u256 = { type: "uint256" };

const domain = { name: "Q402 Base", version: "1", chainId: 8453, verifyingContract: W };
const T = {
  supply: { ZircuitSupplyAuthorization: ["owner", "facilitator", "composer", "vault", "asset"].map((name) => ({ name, type: "address" }))
    .concat([{ name: "amount", type: "uint256" }, { name: "minSharesOut", type: "uint256" }, { name: "referralCode", type: "bytes32" },
      { name: "nonce", type: "uint256" }, { name: "deadline", type: "uint256" }]) },
  request: { ZircuitRedeemRequestAuthorization: ["owner", "facilitator", "composer", "vault", "asset"].map((name) => ({ name, type: "address" }))
    .concat([{ name: "shares", type: "uint256" }, { name: "minAssetsOut", type: "uint256" },
      { name: "nonce", type: "uint256" }, { name: "deadline", type: "uint256" }]) },
  cancel: { ZircuitRedeemCancelAuthorization: ["owner", "facilitator", "composer"].map((name) => ({ name, type: "address" }))
    .concat([{ name: "requestId", type: "uint256" }, { name: "nonce", type: "uint256" }, { name: "deadline", type: "uint256" }]) },
};

const usdcSlot = (a) => keccak256(encodeAbiParameters([addr, u256], [a, USDC_BALANCE_SLOT]));
function hasRoleSlot(role, account) {
  const roleData = keccak256(encodeAbiParameters([{ type: "bytes32" }, { type: "bytes32" }], [role, ACCESS_CONTROL_BASE]));
  return keccak256(encodeAbiParameters([addr, { type: "bytes32" }], [account, roleData]));
}

async function simulate(blocks) {
  const r = await fetch(RPC, { method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "eth_simulateV1", params: [{ blockStateCalls: blocks, validation: false }, "latest"] }) });
  const j = await r.json();
  if (j.error) throw new Error(JSON.stringify(j.error));
  return j.result;
}

function outcome(cr) {
  if (cr.status === "0x1") return "OK";
  const data = cr.error?.data || cr.returnData;
  for (const abi of [IMPL_ABI, COMPOSER_ABI]) {
    try { return decodeErrorResult({ abi, data }).errorName; } catch { /* next */ }
  }
  return `REVERT ${data}`;
}

function events(cr) {
  const names = [];
  for (const l of cr.logs || []) {
    for (const abi of [COMPOSER_ABI, IMPL_ABI]) {
      try { names.push(decodeEventLog({ abi, data: l.data, topics: l.topics }).eventName); break; } catch { /* next */ }
    }
  }
  return names;
}

let failures = 0;
function expect(label, got, want) {
  const ok = got === want;
  if (!ok) failures++;
  console.log(`${ok ? "  ok  " : "  FAIL"} ${label}: ${got}${ok ? "" : ` (want ${want})`}`);
}

const deadline = BigInt(Math.floor(Date.now() / 1000) + 3600);
const qLen = await pub.readContract({ address: COMPOSER, abi: COMPOSER_ABI, functionName: "getWithdrawalQueueLength" });
const expShares = await pub.readContract({ address: VAULT, abi: V4626, functionName: "previewDeposit", args: [AMOUNT] });
const minSharesOut = (expShares * 9950n) / 10000n;
const expAssets = await pub.readContract({ address: VAULT, abi: V4626, functionName: "previewRedeem", args: [expShares] });
const minAssetsOut = (expAssets * 9900n) / 10000n;
console.log(`build=${NO_RECEIVE ? "no-receive" : "default"} runtime=${(RUNTIME.length - 2) / 2}B wallet=${W} queueLen=${qLen} shares=${expShares}`);

const sign = (types, primaryType, message) => owner.signTypedData({ domain, types, primaryType, message });
const sSupply = await sign(T.supply, "ZircuitSupplyAuthorization",
  { owner: W, facilitator, composer: COMPOSER, vault: VAULT, asset: USDC, amount: AMOUNT, minSharesOut, referralCode: REFERRAL, nonce: 1n, deadline });
const sReq = await sign(T.request, "ZircuitRedeemRequestAuthorization",
  { owner: W, facilitator, composer: COMPOSER, vault: VAULT, asset: USDC, shares: MAX, minAssetsOut, nonce: 2n, deadline });
const sCancel = await sign(T.cancel, "ZircuitRedeemCancelAuthorization",
  { owner: W, facilitator, composer: COMPOSER, requestId: qLen, nonce: 3n, deadline });

const call = (functionName, args) => ({ from: facilitator, to: W, data: encodeFunctionData({ abi: IMPL_ABI, functionName, args }) });
const bal = (token) => ({ from: facilitator, to: token, data: encodeFunctionData({ abi: ERC20, functionName: "balanceOf", args: [W] }) });
const allowance = (token) => ({ from: facilitator, to: token, data: encodeFunctionData({ abi: ERC20, functionName: "allowance", args: [W, COMPOSER] }) });

const badComposer = call("supplyToZircuit", [W, facilitator, VAULT, VAULT, USDC, AMOUNT, minSharesOut, REFERRAL, 9n, deadline, sSupply]);
const supply = call("supplyToZircuit", [W, facilitator, COMPOSER, VAULT, USDC, AMOUNT, minSharesOut, REFERRAL, 1n, deadline, sSupply]);
const request = call("requestZircuitRedeem", [W, facilitator, COMPOSER, VAULT, USDC, MAX, minAssetsOut, 2n, deadline, sReq]);
const cancel = call("cancelZircuitRedeem", [W, facilitator, COMPOSER, qLen, 3n, deadline, sCancel]);
const processW = { from: keeper, to: COMPOSER, data: encodeFunctionData({ abi: COMPOSER_ABI, functionName: "processWithdrawals", args: [[qLen], [0n]] }) };

const walletOverride = { [W]: { code: RUNTIME }, [USDC]: { stateDiff: { [usdcSlot(W)]: pad(toHex(100_000_000n)) } } };
const keeperOverride = { [COMPOSER]: { stateDiff: { [hasRoleSlot(keccak256(toHex("WITHDRAWAL_MANAGER")), keeper)]: pad("0x1") } } };
const blocks = (calls) => calls.map((c, i) => ({
  ...(i === 0 ? { stateOverrides: walletOverride } : {}),
  ...(c === processW ? { stateOverrides: keeperOverride } : {}),
  calls: [c],
}));
const num = (cr) => BigInt(cr.returnData);

console.log("\nA: bad composer -> deposit -> request(max) -> cancel -> replay");
const a = (await simulate(blocks([badComposer, supply, bal(VAULT), allowance(USDC), request, bal(VAULT), allowance(VAULT), cancel, bal(VAULT), cancel]))).map((b) => b.calls[0]);
expect("bad composer", outcome(a[0]), "ComposerNotAllowed");
expect("deposit", outcome(a[1]), "OK");
expect("deposit shares", String(decodeFunctionResult({ abi: IMPL_ABI, functionName: "supplyToZircuit", data: a[1].returnData })), String(expShares));
expect("deposit emits ReferralInfo", events(a[1]).includes("ReferralInfo"), true);
expect("wallet shares after deposit", String(num(a[2])), String(expShares));
expect("USDC allowance reset", String(num(a[3])), "0");
expect("request(max)", outcome(a[4]), "OK");
expect("request id", String(decodeFunctionResult({ abi: IMPL_ABI, functionName: "requestZircuitRedeem", data: a[4].returnData })), String(qLen));
expect("wallet shares after request", String(num(a[5])), "0");
expect("share allowance reset", String(num(a[6])), "0");
expect("cancel", outcome(a[7]), NO_RECEIVE ? "RefundFailed" : "OK");
if (!NO_RECEIVE) {
  expect("shares back after cancel", String(num(a[8])), String(expShares));
  expect("cancel replay", outcome(a[9]), "NonceAlreadyUsed");
}

if (!NO_RECEIVE) {
  console.log("\nB: deposit -> request(max) -> keeper processWithdrawals");
  const b = (await simulate(blocks([supply, request, processW, bal(USDC), bal(VAULT)]))).map((x) => x.calls[0]);
  expect("deposit", outcome(b[0]), "OK");
  expect("request(max)", outcome(b[1]), "OK");
  expect("keeper process", outcome(b[2]), "OK");
  const usdcBack = num(b[3]) - (100_000_000n - AMOUNT);
  expect("USDC paid to wallet >= minAssetsOut", usdcBack >= minAssetsOut, true);
  console.log(`       USDC returned ${usdcBack} for ${AMOUNT} deposited`);
  expect("wallet shares after process", String(num(b[4])), "0");
}

console.log(failures ? `\n${failures} expectation(s) FAILED` : "\nall expectations met");
process.exit(failures ? 1 : 0);
