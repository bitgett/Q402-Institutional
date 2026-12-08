// End-to-end check against a local chain (anvil): the off-chain JS signer and
// the on-chain verifier must agree byte for byte.
//
//   anvil --port 8545          (in another shell)
//   node scripts/pqvault/e2e-local.mjs [rpcUrl]
//
// Uses anvil's public test accounts only. Never point this at a real network.
import { ethers } from "ethers";
import { artifact, vaultTree, openLedger, withdraw } from "./vault-lib.mjs";
import { newPkSeed, wotsSign, authPath } from "./wots.mjs";

const RPC = process.argv[2] || "http://127.0.0.1:8545";
const provider = new ethers.JsonRpcProvider(RPC, undefined, { cacheTimeout: -1 });
const { chainId } = await provider.getNetwork();
if (chainId !== 31337n) throw new Error(`refusing to run on chain ${chainId}; local anvil only`);

// anvil default accounts #0 (relayer/deployer) and #1 (vault ECDSA signer)
const sender = new ethers.Wallet("0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80", provider);
const ecdsaWallet = new ethers.Wallet("0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d");
const ctx = { skSeed: ethers.hexlify(ethers.randomBytes(32)), pkSeed: newPkSeed(), chainId: Number(chainId), epoch: 0 };
const ledger = openLedger(null);

const ok = (c, msg) => { if (!c) { console.error("FAIL:", msg); process.exit(1); } console.log("ok:", msg); };

console.log("building one-time key tree (1,024 keys)...");
const tree = vaultTree(ctx);

const F = artifact("Q402PQVault.sol", "Q402PQVaultFactory");
const V = artifact("Q402PQVault.sol", "Q402PQVault");
const T = artifact("Q402PQVault.t.sol", "StdToken");

const factory = await new ethers.ContractFactory(F.abi, F.bytecode, sender).deploy();
await factory.waitForDeployment();
const salt = ethers.id("e2e-" + Date.now());
const predicted = await factory.predict(ecdsaWallet.address, ctx.pkSeed, tree.root, salt);
const rc = await (await factory.createVault(ecdsaWallet.address, ctx.pkSeed, tree.root, salt)).wait();
const vault = new ethers.Contract(predicted, V.abi, sender);
ok((await provider.getCode(predicted)) !== "0x", `vault deployed at predicted address (gas ${rc.gasUsed})`);

const token = await new ethers.ContractFactory(T.abi, T.bytecode, sender).deploy();
await token.waitForDeployment();
const tokenAddr = await token.getAddress();
await (await token.mint(predicted, ethers.parseUnits("10", 18))).wait();
await (await sender.sendTransaction({ to: predicted, value: ethers.parseEther("1") })).wait();

const to = ethers.Wallet.createRandom().address;
const deadline = BigInt(Math.floor(Date.now() / 1000) + 3600);
const common = { vault, sender, ecdsaWallet, ctx, tree, ledger, deadline, chainId };

const w1 = await withdraw({ ...common, token: tokenAddr, to, amount: ethers.parseUnits("3", 18) });
ok((await token.balanceOf(to)) === ethers.parseUnits("3", 18), `ERC-20 withdraw with JS-made signatures, leaf ${w1.leaf}, gas ${w1.rc.gasUsed}`);

const w2 = await withdraw({ ...common, token: ethers.ZeroAddress, to, amount: ethers.parseEther("0.25") });
ok((await provider.getBalance(to)) === ethers.parseEther("0.25"), `native withdraw, leaf ${w2.leaf}, gas ${w2.rc.gasUsed}`);

// Replay of leaf 0 must fail (already used)
let replayed = false;
try {
  await vault.withdraw.staticCall(tokenAddr, to, ethers.parseUnits("3", 18), 0, deadline,
    await ecdsaWallet.signMessage(ethers.getBytes(w1.m)), wotsSign(ctx, 0, w1.m), authPath(tree, 0));
  replayed = true;
} catch { /* expected */ }
ok(!replayed, "replaying the first withdrawal is rejected");

// Skip ahead: the ledger hands out leaf 2 next; simulate an exposed-but-unsent leaf by reserving it, then use the following one
const exposedLeaf = ledger.reserve(predicted, 0, await vault.nextLeaf());
const w3 = await withdraw({ ...common, token: ethers.ZeroAddress, to, amount: ethers.parseEther("0.1") });
ok(w3.leaf === exposedLeaf + 1 && (await vault.nextLeaf()) === BigInt(exposedLeaf + 2), `exposed leaf ${exposedLeaf} skipped, next withdrawal used leaf ${w3.leaf}`);

// ECDSA alone (forged PQ part) must fail
let forged = false;
try {
  const leaf = Number(await vault.nextLeaf());
  const m = await vault.operationHash(await vault.OP_WITHDRAW(), tokenAddr, to, 1n, ethers.ZeroHash, 0, leaf, deadline);
  const fake = Array.from({ length: 67 }, (_, i) => ethers.id("fake" + i));
  await vault.withdraw.staticCall(tokenAddr, to, 1n, leaf, deadline, await ecdsaWallet.signMessage(ethers.getBytes(m)), fake, authPath(tree, leaf));
  forged = true;
} catch { /* expected */ }
ok(!forged, "a valid ECDSA signature with a forged hash-based signature is rejected");

console.log("E2E PASS");
