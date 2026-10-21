#!/usr/bin/env node
/**
 * sim-zircuit-impl.mjs — mainnet-state simulation of
 * contracts/yield/Q402PaymentImplementationBASEZircuit.sol against the LIVE Zircuit
 * Finance VaultComposer on Base, via eth_simulateV1. No keys, no funds, no tx sent.
 *
 * The wallet's code is overridden with the compiled impl (what EIP-7702 delegation
 * does), its USDC balance is overridden, and a throwaway key signs the witnesses.
 * Compiler matches deploy-yield-impl.mjs exactly (solc 0.8.20 / optimizer 200 / london
 * / viaIR), so the simulated runtime is the bytecode that gets deployed. The runtime
 * codehash is printed; deploy-yield-impl.mjs prints and checks the same value.
 *
 * Scenarios:
 *   A  bad composer -> deposit -> request(exact shares) -> cancel -> cancel replay
 *   B  deposit -> request -> keeper processWithdrawals (WITHDRAWAL_MANAGER role granted
 *      to a throwaway keeper through a storage override)
 *   C  guards: "max" sentinel, zero floors, floor above previewRedeem (an unprocessable
 *      request must never be queued)
 *   D  ERC-1271: Base USDC EIP-3009 transferWithAuthorization signed by the wallet
 *      settles while the wallet is delegated to this impl
 *   E  request-log reads: ZircuitRequestLogReader (embedded in app/lib/yield/zircuit.ts,
 *      compiled here and compared) run at the wallet through a state override reads
 *      the ids the impl wrote in A, and agrees with zircuitRequestIds() on a set log
 *   F  the relay RPC (BASE_RPC_URL, else the sim RPC) applies a 7702 authorizationList
 *      in eth_estimateGas. settleZircuitAction treats an estimate revert as "would
 *      revert, don't send"; on an RPC that ignored the list, the estimate would run the
 *      wallet's CURRENT delegation and could refuse a valid request or cancel.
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
  keccak256, encodeAbiParameters, toHex, pad, parseAbi, stringToHex, parseSignature, BaseError, ExecutionRevertedError,
} from "viem";
import { privateKeyToAccount, generatePrivateKey } from "viem/accounts";

const solc = createRequire(import.meta.url)("solc");
if (!solc.version().startsWith("0.8.20")) {
  console.error(`solc ${solc.version()} loaded; the deploy build is 0.8.20 (npm i -D solc@0.8.20)`);
  process.exit(1);
}
const RPC = process.env.BASE_SIM_RPC || "https://mainnet.base.org"; // must serve eth_simulateV1
const NO_RECEIVE = process.argv.includes("--no-receive");

const USDC = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913";
const VAULT = "0x03067bbD0d41E3Fe4A0bb6ca67c99e7352Da4CAE";
const COMPOSER = "0xBb801ED781dF31F660cC743bEf7Bb9D04B030923";
const USDC_BALANCE_SLOT = 9n; // FiatTokenV2_2 balanceAndBlacklistStates
const ACCESS_CONTROL_BASE = "0x02dd7bc7dec4dceedda775e58dd541e08a116c6c53815c0bd028192f7b626800"; // OZ v5 namespaced

let src = readFileSync(new URL("../contracts/yield/Q402PaymentImplementationBASEZircuit.sol", import.meta.url), "utf8")
  .replace(/\r\n/g, "\n"); // LF-normalized, same bytes as the deploy build
if (NO_RECEIVE) src = src.replace("receive() external payable {}", "");
const out = JSON.parse(solc.compile(JSON.stringify({
  language: "Solidity",
  sources: { "Q402.sol": { content: src } }, // same unit name as the deploy build (it is in the metadata hash)
  settings: { optimizer: { enabled: true, runs: 200 }, evmVersion: "london", viaIR: true,
    outputSelection: { "*": { "*": ["abi", "evm.deployedBytecode.object"] } } },
})));
const compileErrors = (out.errors || []).filter((e) => e.severity === "error");
if (compileErrors.length) { for (const e of compileErrors) console.error(e.formattedMessage); process.exit(1); }
const C = out.contracts["Q402.sol"].Q402PaymentImplementationBASEZircuit;
const IMPL_ABI = C.abi;
const RUNTIME = `0x${C.evm.deployedBytecode.object}`;
// Request log (ERC-7201): length at the slot, ids at keccak256(slot) + i. Same values
// as ZIRCUIT_REQUESTS_SLOT in app/lib/yield/zircuit.ts (pinned by the drift test).
const REQUESTS_SLOT = "0x7d40f453dc13f44d97e9b17ba69e79984fd064f37a81123239ddd99368848b00";
const requestIdSlot = (i) => toHex(BigInt(keccak256(REQUESTS_SLOT)) + BigInt(i), { size: 32 });

// The off-chain log reader: compiled from source and required to equal the runtime the
// app embeds, so what is simulated here is what production runs.
const readerOut = JSON.parse(solc.compile(JSON.stringify({
  language: "Solidity",
  sources: { "ZircuitRequestLogReader.sol": { content: readFileSync(new URL("../contracts/yield/ZircuitRequestLogReader.sol", import.meta.url), "utf8").replace(/\r\n/g, "\n") } },
  settings: { optimizer: { enabled: true, runs: 200 }, evmVersion: "london", metadata: { bytecodeHash: "none" },
    outputSelection: { "*": { "*": ["evm.deployedBytecode.object"] } } },
})));
const READER = `0x${readerOut.contracts["ZircuitRequestLogReader.sol"].ZircuitRequestLogReader.evm.deployedBytecode.object}`;
const embedded = readFileSync(new URL("../app/lib/yield/zircuit.ts", import.meta.url), "utf8").match(/ZIRCUIT_LOG_READER_RUNTIME: Hex = "(0x[0-9a-f]+)"/)?.[1];
if (embedded !== READER) { console.error("app/lib/yield/zircuit.ts ZIRCUIT_LOG_READER_RUNTIME != compiled reader"); process.exit(1); }
const READER_ABI = parseAbi(["function read(uint256 from, uint256 limit) view returns (uint256 length, uint256[] ids)"]);
const readerCall = (to, from = 0n, limit = 500n) => ({ from: facilitator, to, data: encodeFunctionData({ abi: READER_ABI, functionName: "read", args: [from, limit] }) });
const readerOutput = (cr) => String(decodeFunctionResult({ abi: READER_ABI, functionName: "read", data: cr.returnData }));

const ERC20 = parseAbi(["function balanceOf(address) view returns (uint256)", "function allowance(address,address) view returns (uint256)"]);
const V4626 = parseAbi(["function previewDeposit(uint256) view returns (uint256)", "function previewRedeem(uint256) view returns (uint256)"]);
const USDC_ABI = parseAbi([
  "function transferWithAuthorization(address from, address to, uint256 value, uint256 validAfter, uint256 validBefore, bytes32 nonce, uint8 v, bytes32 r, bytes32 s)",
]);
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
const START_USDC = 100_000_000n;
const REFERRAL = stringToHex("Q402", { size: 32 });
const MAX = (1n << 256n) - 1n;
const addr = { type: "address" };
const u256 = { type: "uint256" };

const domain = { name: "Q402 Base", version: "1", chainId: 8453, verifyingContract: W };
const addrFields = (...names) => names.map((name) => ({ name, type: "address" }));
const uFields = (...names) => names.map((name) => ({ name, type: "uint256" }));
const T = {
  supply: { ZircuitSupplyAuthorization: [...addrFields("owner", "facilitator", "composer", "vault", "asset"),
    ...uFields("amount", "minSharesOut"), { name: "referralCode", type: "bytes32" }, ...uFields("nonce", "deadline")] },
  request: { ZircuitRedeemRequestAuthorization: [...addrFields("owner", "facilitator", "composer", "vault", "asset"),
    ...uFields("shares", "minAssetsOut", "nonce", "deadline")] },
  cancel: { ZircuitRedeemCancelAuthorization: [...addrFields("owner", "facilitator", "composer"),
    ...uFields("requestId", "nonce", "deadline")] },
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
  return j.result.map((b) => b.calls[0]);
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
console.log(`build=${NO_RECEIVE ? "no-receive" : "default"} runtime=${(RUNTIME.length - 2) / 2}B codehash=${keccak256(RUNTIME)}`);
console.log(`wallet=${W} queueLen=${qLen} shares=${expShares}`);

const sign = (types, primaryType, message) => owner.signTypedData({ domain, types, primaryType, message });
const call = (functionName, args) => ({ from: facilitator, to: W, data: encodeFunctionData({ abi: IMPL_ABI, functionName, args }) });
async function supplyCall(nonce, minShares, composer = COMPOSER) {
  const sig = await sign(T.supply, "ZircuitSupplyAuthorization",
    { owner: W, facilitator, composer, vault: VAULT, asset: USDC, amount: AMOUNT, minSharesOut: minShares, referralCode: REFERRAL, nonce, deadline });
  return call("supplyToZircuit", [W, facilitator, composer, VAULT, USDC, AMOUNT, minShares, REFERRAL, nonce, deadline, sig]);
}
async function requestCall(nonce, shares, minAssets) {
  const sig = await sign(T.request, "ZircuitRedeemRequestAuthorization",
    { owner: W, facilitator, composer: COMPOSER, vault: VAULT, asset: USDC, shares, minAssetsOut: minAssets, nonce, deadline });
  return call("requestZircuitRedeem", [W, facilitator, COMPOSER, VAULT, USDC, shares, minAssets, nonce, deadline, sig]);
}
async function cancelCall(nonce, requestId) {
  const sig = await sign(T.cancel, "ZircuitRedeemCancelAuthorization", { owner: W, facilitator, composer: COMPOSER, requestId, nonce, deadline });
  return call("cancelZircuitRedeem", [W, facilitator, COMPOSER, requestId, nonce, deadline, sig]);
}
const bal = (token) => ({ from: facilitator, to: token, data: encodeFunctionData({ abi: ERC20, functionName: "balanceOf", args: [W] }) });
const requestIds = (to = W) => ({ from: facilitator, to, data: encodeFunctionData({ abi: IMPL_ABI, functionName: "zircuitRequestIds", args: [] }) });
const ids = (cr) => String(decodeFunctionResult({ abi: IMPL_ABI, functionName: "zircuitRequestIds", data: cr.returnData }));
const allowance = (token) => ({ from: facilitator, to: token, data: encodeFunctionData({ abi: ERC20, functionName: "allowance", args: [W, COMPOSER] }) });
const processW = { from: keeper, to: COMPOSER, data: encodeFunctionData({ abi: COMPOSER_ABI, functionName: "processWithdrawals", args: [[qLen], [0n]] }) };

const walletOverride = { [W]: { code: RUNTIME }, [USDC]: { stateDiff: { [usdcSlot(W)]: pad(toHex(START_USDC)) } } };
const keeperOverride = { [COMPOSER]: { stateDiff: { [hasRoleSlot(keccak256(toHex("WITHDRAWAL_MANAGER")), keeper)]: pad("0x1") } } };
const blocks = (calls) => calls.map((c, i) => ({
  ...(i === 0 ? { stateOverrides: walletOverride } : {}),
  ...(c === processW ? { stateOverrides: keeperOverride } : {}),
  calls: [c],
}));
const num = (cr) => BigInt(cr.returnData);

const supply = await supplyCall(1n, minSharesOut);
const request = await requestCall(2n, expShares, minAssetsOut);
const cancel = await cancelCall(3n, qLen);

console.log("\nA: bad composer -> deposit -> request -> cancel -> replay");
const a = await simulate([
  ...blocks([await supplyCall(9n, minSharesOut, VAULT), supply, bal(VAULT), allowance(USDC), request, bal(VAULT), allowance(VAULT), cancel, bal(VAULT), cancel, requestIds()]),
  // what production does: the reader's code at the wallet (code only), its real storage
  { stateOverrides: { [W]: { code: READER } }, calls: [readerCall(W)] },
]);
expect("bad composer", outcome(a[0]), "ComposerNotAllowed");
expect("deposit", outcome(a[1]), "OK");
expect("deposit shares", String(decodeFunctionResult({ abi: IMPL_ABI, functionName: "supplyToZircuit", data: a[1].returnData })), String(expShares));
expect("deposit emits ReferralInfo", events(a[1]).includes("ReferralInfo"), true);
expect("wallet shares after deposit", String(num(a[2])), String(expShares));
expect("USDC allowance reset", String(num(a[3])), "0");
expect("request", outcome(a[4]), "OK");
expect("request id", String(decodeFunctionResult({ abi: IMPL_ABI, functionName: "requestZircuitRedeem", data: a[4].returnData })), String(qLen));
expect("wallet shares after request", String(num(a[5])), "0");
expect("share allowance reset", String(num(a[6])), "0");
expect("cancel", outcome(a[7]), NO_RECEIVE ? "RefundFailed" : "OK");
if (!NO_RECEIVE) {
  expect("shares back after cancel", String(num(a[8])), String(expShares));
  expect("cancel replay", outcome(a[9]), "NonceAlreadyUsed");
}
expect("request log holds the filed id (kept after cancel)", ids(a[10]), String(qLen));
expect("the off-chain reader reads that log (length, ids)", readerOutput(a[11]), `1,${qLen}`);

if (!NO_RECEIVE) {
  console.log("\nB: deposit -> request -> keeper processWithdrawals");
  const b = await simulate(blocks([supply, request, processW, bal(USDC), bal(VAULT)]));
  expect("deposit", outcome(b[0]), "OK");
  expect("request", outcome(b[1]), "OK");
  expect("keeper process", outcome(b[2]), "OK");
  const usdcBack = num(b[3]) - (START_USDC - AMOUNT);
  expect("USDC paid to wallet >= minAssetsOut", usdcBack >= minAssetsOut, true);
  console.log(`       USDC returned ${usdcBack} for ${AMOUNT} deposited`);
  expect("wallet shares after process", String(num(b[4])), "0");

  console.log("\nC: guards (no unprocessable request is ever queued)");
  const c = await simulate(blocks([
    supply,
    await supplyCall(20n, 0n),                       // zero deposit floor
    await requestCall(21n, MAX, minAssetsOut),       // "max" sentinel
    await requestCall(22n, expShares, 0n),           // zero request floor
    await requestCall(23n, expShares, expAssets + 1n), // floor above today's value
    bal(VAULT),
  ]));
  expect("deposit", outcome(c[0]), "OK");
  expect("deposit with zero floor", outcome(c[1]), "BadAmount");
  expect("request with max sentinel", outcome(c[2]), "BadAmount");
  expect("request with zero floor", outcome(c[3]), "BadAmount");
  expect("request with floor > previewRedeem", outcome(c[4]), "SlippageExceeded");
  expect("shares untouched by rejected requests", String(num(c[5])), String(expShares));

  console.log("\nD: ERC-1271, USDC EIP-3009 from the delegated wallet");
  const to = privateKeyToAccount(generatePrivateKey()).address;
  const n3009 = keccak256(toHex("q402-sim-3009"));
  const sig3009 = await owner.signTypedData({
    domain: { name: "USD Coin", version: "2", chainId: 8453, verifyingContract: USDC },
    types: { TransferWithAuthorization: [...addrFields("from", "to"), ...uFields("value", "validAfter", "validBefore"), { name: "nonce", type: "bytes32" }] },
    primaryType: "TransferWithAuthorization",
    message: { from: W, to, value: 1_000_000n, validAfter: 0n, validBefore: deadline, nonce: n3009 },
  });
  const { r, s, v } = parseSignature(sig3009);
  const d = await simulate(blocks([{ from: facilitator, to: USDC, data: encodeFunctionData({ abi: USDC_ABI, functionName: "transferWithAuthorization",
    args: [W, to, 1_000_000n, 0n, deadline, n3009, Number(v), r, s] }) }]));
  expect("EIP-3009 transfer while delegated", outcome(d[0]), "OK");
}

console.log("\nE: request-log storage layout");
{
  const probe = privateKeyToAccount(generatePrivateKey()).address;
  const e = await simulate([{
    stateOverrides: { [probe]: { code: RUNTIME, stateDiff: {
      [REQUESTS_SLOT]: pad(toHex(2n)), [requestIdSlot(0)]: pad(toHex(7n)), [requestIdSlot(1)]: pad(toHex(1234n)),
    } } },
    calls: [requestIds(probe)],
  }, {
    stateOverrides: { [probe]: { code: READER } },
    calls: [readerCall(probe, 1n)],
  }, {
    stateOverrides: { [probe]: { code: READER } },
    calls: [readerCall(probe, 0n, 1n)],
  }]);
  expect("ids at the off-chain slots", ids(e[0]), "7,1234");
  expect("reader from position 1", readerOutput(e[1]), "2,1234");
  expect("reader page of 1 from position 0", readerOutput(e[2]), "2,7");
}

console.log("\nF: relay RPC applies the authorization list in eth_estimateGas");
{
  // A fresh EOA delegated (in the estimate only) to the deployed Q402 Base payment impl,
  // called with a transfer the impl rejects (facilitator != msg.sender): it must revert
  // with the list and succeed without it (plain call to a codeless EOA).
  const relayRpc = process.env.BASE_RPC_URL || RPC;
  const rc = createPublicClient({ transport: http(relayRpc) });
  const BASE_PAYMENT_IMPL = "0xcb1C912D3849857754A0aE8CAA11b72f5a96142E";
  const probe = privateKeyToAccount(generatePrivateKey());
  const auth = await probe.signAuthorization({ chainId: 8453, address: BASE_PAYMENT_IMPL, nonce: 0 });
  const data = encodeFunctionData({ abi: IMPL_ABI, functionName: "transferWithAuthorization",
    args: [probe.address, probe.address, USDC, facilitator, 1n, 1n, deadline, "0x"] });
  const est = async (extra) => {
    try { await rc.estimateGas({ account: facilitator, to: probe.address, data, ...extra }); return "OK"; }
    catch (e) { return e instanceof BaseError && e.walk((x) => x instanceof ExecutionRevertedError) instanceof ExecutionRevertedError ? "REVERT" : `ERROR ${e.shortMessage ?? e.message}`; }
  };
  console.log(`       rpc=${relayRpc.replace(/\/\/([^/]+).*/, "//$1")}`);
  expect("estimate with the authorization reverts", await est({ authorizationList: [auth] }), "REVERT");
  expect("estimate without it succeeds", await est({}), "OK");
}

console.log(failures ? `\n${failures} expectation(s) FAILED` : "\nall expectations met");
process.exit(failures ? 1 : 0);
