/**
 * deploy-fixed-impl.mjs — compile + deploy the guarded Q402 implementation to a
 * held chain, then prove the owner-binding check on the freshly-deployed address
 * BEFORE you wire it in.
 *
 * The key never enters anyone else's hands: it's read from the DEPLOYER_PRIVATE_KEY
 * environment variable in YOUR shell and used only to sign the deploy tx locally.
 *
 *   npm i -D solc@0.8.20
 *   DEPLOYER_PRIVATE_KEY=0x<key> node scripts/deploy-fixed-impl.mjs --chain arbitrum
 *
 * Dry-run (no private key required — only compiles, never broadcasts):
 *   node scripts/deploy-fixed-impl.mjs --chain base --dry-run
 *
 * The deployer wallet needs native gas on the target chain. After a green run,
 * follow contracts/IMPL_REFRESH_RUNBOOK.md steps 3-5 (wire address, re-delegate,
 * re-enable). Re-run scripts/verify-contracts.mjs once the manifest points at the
 * new address.
 */
import { createRequire } from "node:module";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { ethers } from "ethers";

const require = createRequire(import.meta.url);
const __dirname = dirname(fileURLToPath(import.meta.url));
const root = resolve(__dirname, "..");

const RPCS = {
  mantle:    "https://rpc.mantle.xyz",
  injective: "https://sentry.evm-rpc.injective.network/",
  monad:     "https://rpc.monad.xyz",
  scroll:    "https://rpc.scroll.io",
  arbitrum:  "https://arb1.arbitrum.io/rpc",
  base:      "https://mainnet.base.org",
};

// Per-chain source configuration.
// Base has a dedicated contract with ERC-1271 that must be deployed directly —
// NOT derived from the BNB template, which lacks isValidSignature.
// All other chains continue to use the BNB template with a NAME constant swap.
const CHAIN_SOURCE = {
  base: {
    relPath:      "contracts/deployed/base/Q402PaymentImplementationBASE.sol",
    contractName: "Q402PaymentImplementationBASE",
    // No NAME replacement: the Base contract has NAME="Q402 Base" hardcoded.
    nameDecl:     null,
    // ERC-1271 (selector 1626ba7e) must be present in bytecode before broadcast.
    requireERC1271: true,
  },
};

// BNB template default (mantle / injective / monad / scroll / arbitrum).
const DEFAULT_SOURCE = {
  relPath:      "contracts/deployed/bnb/Q402PaymentImplementationBNB.sol",
  contractName: "Q402PaymentImplementationBNB",
  nameDecl:     'constant NAME    = "Q402 BNB Chain"',
  requireERC1271: false,
};

const ERC1271_SELECTOR = "1626ba7e";

/** Returns true when the 4-byte selector appears in the runtime hex bytecode. */
function bytecodeContainsSelector(runtimeHex, selector) {
  // runtimeHex may start with "0x"; strip it for a plain string search.
  return runtimeHex.replace(/^0x/i, "").toLowerCase().includes(selector.toLowerCase());
}

const chain = (() => {
  const i = process.argv.indexOf("--chain");
  return i >= 0 ? process.argv[i + 1] : null;
})();
const isDryRun = process.argv.includes("--dry-run");

if (!chain || !RPCS[chain]) {
  console.error(`Usage: DEPLOYER_PRIVATE_KEY=0x... node scripts/deploy-fixed-impl.mjs --chain <${Object.keys(RPCS).join("|")}> [--dry-run]`);
  process.exit(2);
}

const pk = process.env.DEPLOYER_PRIVATE_KEY;
if (!isDryRun && (!pk || !/^0x[0-9a-fA-F]{64}$/.test(pk))) {
  console.error("Set DEPLOYER_PRIVATE_KEY=0x<64-hex> in your environment (it is never logged).");
  process.exit(2);
}
const rpc = process.env[`${chain.toUpperCase()}_RPC_URL`] || RPCS[chain];

const manifest = JSON.parse(readFileSync(resolve(root, "contracts.manifest.json"), "utf8"));
const domainName = manifest.chains?.[chain]?.witness?.domainName;
const chainId = manifest.chains?.[chain]?.chainId;
if (!domainName || !chainId) { console.error(`manifest has no domainName/chainId for ${chain}`); process.exit(1); }

// ── Resolve per-chain source
const chainSrc = CHAIN_SOURCE[chain] || DEFAULT_SOURCE;
const refPath = resolve(root, chainSrc.relPath);
let source = readFileSync(refPath, "utf8");

if (chainSrc.nameDecl) {
  // Template-based chains: swap the NAME constant.
  if (!source.includes(chainSrc.nameDecl)) {
    console.error("reference NAME constant declaration not found — source changed?");
    process.exit(1);
  }
  source = source.replace(chainSrc.nameDecl, `constant NAME    = "${domainName}"`);
  if (!source.includes(`constant NAME    = "${domainName}"`)) {
    console.error("NAME constant replacement failed");
    process.exit(1);
  }
} else {
  // Chain has a dedicated contract; validate the hardcoded NAME matches the manifest.
  if (!source.includes(`constant NAME    = "${domainName}"`)) {
    console.error(`source NAME constant does not match manifest domainName "${domainName}" — mismatch?`);
    process.exit(1);
  }
}

// ── Compile (solc 0.8.20, optimizer 200, london — matches the verified metadata)
const solc = require("solc");
if (!solc.version().startsWith("0.8.20")) {
  console.error(`solc ${solc.version()} loaded; install the matching compiler: npm i -D solc@0.8.20`);
  process.exit(1);
}
const input = {
  language: "Solidity",
  sources: { "Q402.sol": { content: source } },
  settings: {
    optimizer: { enabled: true, runs: 200 },
    evmVersion: "london",
    outputSelection: { "*": { "*": ["abi", "evm.bytecode.object", "evm.deployedBytecode.object"] } },
  },
};
const out = JSON.parse(solc.compile(JSON.stringify(input)));
const errs = (out.errors || []).filter((e) => e.severity === "error");
if (errs.length) { console.error("compile errors:\n" + errs.map((e) => e.formattedMessage).join("\n")); process.exit(1); }
const c = out.contracts["Q402.sol"][chainSrc.contractName];
const abi = c.abi;
const bytecode = "0x" + c.evm.bytecode.object;
const runtimeBytecode = c.evm.deployedBytecode.object;

// Sanity: the guarded ABI must declare the owner-binding error.
if (!abi.some((x) => x.type === "error" && x.name === "OwnerMismatch")) {
  console.error("compiled ABI lacks OwnerMismatch() — refusing to deploy a non-guarded build."); process.exit(1);
}

// ── AC-2: ERC-1271 guard — abort before broadcast if the selector is absent.
// This is a hard stop: a missing 1626ba7e means USDC EIP-3009 settlement will
// revert for every EIP-7702-delegated EOA on Base, which is the exact bug we
// are deploying to fix. Broadcasting without this selector would silently
// re-create the broken state.
if (chainSrc.requireERC1271 && !bytecodeContainsSelector(runtimeBytecode, ERC1271_SELECTOR)) {
  console.error(
    `\n! ABORT: compiled runtime bytecode for ${chain} does NOT contain ERC-1271 selector ${ERC1271_SELECTOR}.\n` +
    `  This means isValidSignature is missing from the compiled contract.\n` +
    `  Check that the source path resolves to the ERC-1271-capable contract: ${chainSrc.relPath}\n` +
    `  Refusing to broadcast — deploying this build would silently reproduce the bug.`
  );
  process.exit(1);
}

const runtimeLen = runtimeBytecode.length / 2;
const runtimeKeccak = "0x" + createHash("sha256").update(Buffer.from(runtimeBytecode, "hex")).digest("hex");
const erc1271Present = bytecodeContainsSelector(runtimeBytecode, ERC1271_SELECTOR);

// ── Dry-run: print compile artefact summary, no broadcast
if (isDryRun) {
  const provider = new ethers.JsonRpcProvider(rpc);
  const factory = new ethers.ContractFactory(abi, bytecode);
  const deployTx = factory.getDeployTransaction();

  let estGas = "N/A";
  let deployerInfo = "N/A (no DEPLOYER_PRIVATE_KEY provided)";
  let balance = "N/A";

  try {
    estGas = String(await provider.estimateGas({ data: deployTx.data }));
  } catch (e) {
    estGas = `estimate failed: ${e.message}`;
  }

  if (pk && /^0x[0-9a-fA-F]{64}$/.test(pk)) {
    const wallet = new ethers.Wallet(pk);
    deployerInfo = wallet.address;
    try {
      const bal = await provider.getBalance(wallet.address);
      balance = ethers.formatEther(bal) + " ETH";
    } catch { /* ignore */ }
  }

  console.log(JSON.stringify({
    dryRun:          true,
    chain,
    chainId,
    domainName,
    sourceFile:      chainSrc.relPath,
    contractName:    chainSrc.contractName,
    solcVersion:     solc.version(),
    optimizer:       { enabled: true, runs: 200 },
    evmVersion:      "london",
    runtimeBytecodeLength: runtimeLen,
    runtimeKeccak256: runtimeKeccak,
    [`selector_${ERC1271_SELECTOR}_present`]: erc1271Present,
    estimatedDeployGas: estGas,
    deployer:        deployerInfo,
    deployerBalance: balance,
  }, null, 2));

  if (!erc1271Present && chainSrc.requireERC1271) {
    // Should never reach here due to the earlier hard-stop, but be explicit.
    console.error(`\n! WARNING: ${ERC1271_SELECTOR} selector is absent — this build must not be deployed.`);
    process.exit(1);
  }
  console.error(`\n✓ Dry-run complete. ${chain}: ${ERC1271_SELECTOR} present=${erc1271Present}. Re-run with DEPLOYER_PRIVATE_KEY to deploy.`);
  process.exit(0);
}

// ── Deploy
const provider = new ethers.JsonRpcProvider(rpc);
const wallet = new ethers.Wallet(pk, provider);
console.error(`Deploying guarded impl to ${chain} (chainId ${chainId}, NAME="${domainName}") from ${wallet.address} …`);
const factory = new ethers.ContractFactory(abi, bytecode, wallet);

// ── Gas preflight: estimate deploy cost and confirm the wallet can cover it
// (avoids a half-spent / failed tx on a thin balance like Scroll/Arbitrum).
const deployTx = await factory.getDeployTransaction();
const [estGas, feeData, balance] = await Promise.all([
  provider.estimateGas({ from: wallet.address, data: deployTx.data }),
  provider.getFeeData(),
  provider.getBalance(wallet.address),
]);
const gasPrice = feeData.maxFeePerGas ?? feeData.gasPrice ?? 0n;
const estCost = (estGas * gasPrice * 12n) / 10n; // +20% headroom
console.error(`Preflight: estGas=${estGas} gasPrice=${ethers.formatUnits(gasPrice, "gwei")}gwei estCost≈${ethers.formatEther(estCost)} balance=${ethers.formatEther(balance)}`);
if (balance < estCost) {
  console.error(`\n! insufficient balance on ${chain}: need ≈${ethers.formatEther(estCost)}, have ${ethers.formatEther(balance)} — fund ${wallet.address} and re-run.`);
  process.exit(1);
}

const contract = await factory.deploy();
await contract.waitForDeployment();
const address = await contract.getAddress();
console.error(`Deployed at ${address}`);

// ── Prove the owner-binding check on the new address (same probe as verify-contracts)
const PROBE = "0x000000000000000000000000000000000000dEaD";
const SEL_OWNER_MISMATCH = ethers.id("OwnerMismatch()").slice(0, 10).toLowerCase();
const iface = new ethers.Interface([
  "function transferWithAuthorization(address owner,address facilitator,address token,address recipient,uint256 amount,uint256 nonce,uint256 deadline,bytes witnessSignature)",
]);
const data = iface.encodeFunctionData("transferWithAuthorization", [PROBE, PROBE, PROBE, PROBE, 0n, 0n, 2n ** 48n, "0x" + "00".repeat(65)]);
let ownerGuardOk = false;
try {
  await provider.send("eth_call", [{ to: address, from: PROBE, data }, "latest"]);
} catch (e) {
  const d = e?.data || e?.error?.data || e?.info?.error?.data || "";
  ownerGuardOk = typeof d === "string" && d.slice(0, 10).toLowerCase() === SEL_OWNER_MISMATCH;
}

// ── Verify the on-chain EIP-712 domain identity. The domain separator derives
// from NAME, so a wrong NAME means every real signature fails to verify. Assert
// NAME() == domainName and VERSION() == "1" before reporting success.
const idc = new ethers.Contract(address, [
  "function NAME() view returns (string)",
  "function VERSION() view returns (string)",
], provider);
const onchainName = await idc.NAME();
const onchainVersion = await idc.VERSION();
const nameOk = onchainName === domainName;
const versionOk = onchainVersion === "1";

console.log(JSON.stringify({
  chain, chainId, address, deployer: wallet.address,
  onchainName, onchainVersion, nameOk, versionOk, ownerGuardConfirmed: ownerGuardOk,
  erc1271SelectorPresent: erc1271Present,
}, null, 2));
if (!nameOk || !versionOk || !ownerGuardOk) {
  console.error(`\n! deploy verification FAILED (nameOk=${nameOk} versionOk=${versionOk} ownerGuard=${ownerGuardOk}) — do NOT wire it in.`);
  process.exit(1);
}
console.error(`\n✓ ${chain}: NAME()="${onchainName}" + owner-binding confirmed. Next: wire ${address} into Q402_IMPL_PER_CHAIN + manifest + relayer + SDK + agentic-sign + MCP, re-delegate, then remove "${chain}" from DISABLED_CHAINS. Run scripts/verify-contracts.mjs to confirm.`);
