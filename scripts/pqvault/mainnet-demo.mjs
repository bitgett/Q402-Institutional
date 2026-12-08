// Q402PQVault on BNB Chain mainnet: deploy the factory, create a demo vault,
// fund it with a little BNB, and make one hybrid (ECDSA + hash-based)
// withdrawal. Every step is opt-in; with no flags it only prints the plan.
//
//   node scripts/pqvault/mainnet-demo.mjs <secretsDir> [--deploy-factory] [--create-vault]
//        [--fund <bnb>] [--withdraw <bnb>]
//
// Secrets (created on first use, never printed, kept OUTSIDE this public repo):
//   <secretsDir>/q402-pqvault-demo-ecdsa.txt   vault ECDSA signer key
//   <secretsDir>/q402-pqvault-demo-sk.txt      hash-based secret seed (this vault only)
//   <secretsDir>/q402-pqvault-demo-ledger.json one-time keys already reserved (never reuse)
// Gas payer: RELAYER_PRIVATE_KEY from the repo's .env.local (asserted to be
// the canonical relayer address). Public state goes to
//   <secretsDir>/q402-pqvault-demo-state.json
import { existsSync, readFileSync, writeFileSync, realpathSync, openSync, closeSync, unlinkSync, writeSync, fsyncSync, renameSync } from "node:fs";
import { resolve, relative, isAbsolute, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { randomBytes } from "node:crypto";
import { ethers } from "ethers";
import { artifact, vaultTree, openLedger, withdraw } from "./vault-lib.mjs";
import { newPkSeed } from "./wots.mjs";

const RELAYER = "0xfc77ff29178b7286a8ba703d7a70895ca74ff466";
const RPC = process.env.BNB_RPC_URL || "https://bsc-dataseed.bnbchain.org";
const repoRoot = realpathSync(resolve(dirname(fileURLToPath(import.meta.url)), "..", ".."));

const args = process.argv.slice(2);
const dir = args[0];
if (!dir || dir.startsWith("--")) { console.error("usage: mainnet-demo.mjs <secretsDir> [flags]"); process.exit(1); }
const secretsDir = realpathSync(resolve(dir));
const relToRepo = relative(repoRoot, secretsDir);
if (!relToRepo.startsWith("..") && !isAbsolute(relToRepo)) { console.error("secretsDir must be outside the repository"); process.exit(1); }
const flag = (n) => args.includes(n);
const flagVal = (n) => { const i = args.indexOf(n); return i >= 0 ? args[i + 1] : undefined; };

const file = (n) => resolve(secretsDir, n);

// One run at a time: funding and signing are serialized across processes.
const runLock = file("q402-pqvault-demo.lock");
let runLockFd;
try { runLockFd = openSync(runLock, "wx"); } catch (e) {
  if (e.code === "EEXIST") { console.error(`another demo run holds ${runLock}; if none is running, inspect and remove it by hand`); process.exit(1); }
  throw e;
}
process.on("exit", () => { try { closeSync(runLockFd); unlinkSync(runLock); } catch { /* already gone */ } });
function secret(name, gen) {
  const p = file(name);
  if (!existsSync(p)) writeFileSync(p, gen() + "\n", { mode: 0o600 });
  return readFileSync(p, "utf8").trim();
}
const statePath = file("q402-pqvault-demo-state.json");
const state = existsSync(statePath) ? JSON.parse(readFileSync(statePath, "utf8")) : {};
const save = () => {
  // Durable: fsync a temp file, then atomically replace the state file.
  const tmp = statePath + ".tmp";
  const fd = openSync(tmp, "w");
  try { writeSync(fd, JSON.stringify(state, null, 2)); fsyncSync(fd); } finally { closeSync(fd); }
  renameSync(tmp, statePath);
  try { const d = openSync(secretsDir, "r"); try { fsyncSync(d); } finally { closeSync(d); } } catch { /* not supported on Windows */ }
};

function relayerKey() {
  // .env.local lives in the main checkout; worktrees sit three levels below it.
  const candidates = [resolve(repoRoot, ".env.local"), resolve(repoRoot, "..", "..", "..", ".env.local")];
  const envPath = candidates.find((p) => existsSync(p));
  if (!envPath) throw new Error(".env.local not found");
  const env = readFileSync(envPath, "utf8");
  const m = env.match(/^RELAYER_PRIVATE_KEY=(?:"|')?(0x)?([0-9a-fA-F]{64})/m);
  if (!m) throw new Error("RELAYER_PRIVATE_KEY not found in .env.local");
  return "0x" + m[2];
}

const provider = new ethers.JsonRpcProvider(RPC, undefined, { cacheTimeout: -1 });
const { chainId } = await provider.getNetwork();
if (chainId !== 56n) throw new Error(`expected BNB Chain mainnet (56), got ${chainId}`);

const sender = new ethers.Wallet(relayerKey(), provider);
if (sender.address.toLowerCase() !== RELAYER) throw new Error("relayer key does not match the canonical relayer address");
const ecdsaWallet = new ethers.Wallet(secret("q402-pqvault-demo-ecdsa.txt", () => "0x" + randomBytes(32).toString("hex")));
const skSeed = secret("q402-pqvault-demo-sk.txt", () => "0x" + randomBytes(32).toString("hex"));

const F = artifact("Q402PQVault.sol", "Q402PQVaultFactory");
const V = artifact("Q402PQVault.sol", "Q402PQVault");
const scan = (h) => `https://bscscan.com/tx/${h}`;

console.log(`relayer (gas payer) ${sender.address}  BNB ${ethers.formatEther(await provider.getBalance(sender.address))}`);
console.log(`vault ECDSA signer  ${ecdsaWallet.address}`);

if (flag("--deploy-factory") && !state.factory) {
  const f = await new ethers.ContractFactory(F.abi, F.bytecode, sender).deploy();
  const rc = await f.deploymentTransaction().wait();
  state.factory = await f.getAddress();
  state.factoryTx = rc.hash;
  save();
  console.log(`factory deployed ${state.factory}  gas ${rc.gasUsed}  ${scan(rc.hash)}`);
}
console.log(`factory ${state.factory ?? "(not deployed)"}`);

// Fresh random public seed per vault, recorded before the vault exists.
if (!state.pkSeed) { state.pkSeed = newPkSeed(); save(); }
const ctx = { skSeed, pkSeed: state.pkSeed, chainId: 56, epoch: state.epoch ?? 0 };
const ledger = openLedger(file("q402-pqvault-demo-ledger.json"));
let tree;
if (flag("--create-vault") || flagVal("--withdraw") || flagVal("--fund")) {
  console.log("building one-time key tree (1,024 keys)...");
  tree = vaultTree(ctx);
}

if (flag("--create-vault") && !state.vault) {
  if (!state.factory) throw new Error("deploy the factory first");
  const factory = new ethers.Contract(state.factory, F.abi, sender);
  const salt = ethers.id("q402-pqvault-demo-1");
  const predicted = await factory.predict(ecdsaWallet.address, ctx.pkSeed, tree.root, salt);
  const rc = await (await factory.createVault(ecdsaWallet.address, ctx.pkSeed, tree.root, salt)).wait();
  if ((await provider.getCode(predicted)) === "0x") throw new Error("vault not found at predicted address");
  // Confirm the deployed vault carries exactly our parameters before any funds go in.
  const created = new ethers.Contract(predicted, V.abi, provider);
  if ((await created.ecdsaSigner()) !== ecdsaWallet.address || (await created.pkSeed()) !== ctx.pkSeed || (await created.pqRoot()) !== tree.root) {
    throw new Error("deployed vault parameters do not match");
  }
  Object.assign(state, { vault: predicted, vaultTx: rc.hash, root: tree.root, epoch: 0 });
  save();
  console.log(`vault created ${predicted}  gas ${rc.gasUsed}  ${scan(rc.hash)}`);
}
console.log(`vault ${state.vault ?? "(not created)"}`);

// Before any funding or signing: the vault at the saved address must be our
// vault (expected code) and its on-chain parameters must match the local keys.
// Fails closed: any error or mismatch stops the run.
async function verifyVault() {
  if (!tree) throw new Error("internal: key tree not built");
  const code = await provider.getCode(state.vault);
  // Runtime code the creation code produces with our constructor arguments (immutables included).
  const expected = await provider.call({
    data: ethers.concat([V.bytecode, ethers.AbiCoder.defaultAbiCoder().encode(["address", "bytes32", "bytes32"], [ecdsaWallet.address, ctx.pkSeed, state.root])]),
  });
  if (code === "0x" || code !== expected) throw new Error("code at the saved vault address is not the expected Q402PQVault");
  const v = new ethers.Contract(state.vault, V.abi, provider);
  const [signerOnchain, pkOnchain, epochOnchain, rootOnchain] = await Promise.all([v.ecdsaSigner(), v.pkSeed(), v.epoch(), v.pqRoot()]);
  if (signerOnchain !== ecdsaWallet.address || pkOnchain !== ctx.pkSeed) throw new Error("vault parameters do not match the local keys; refusing to continue");
  if (Number(epochOnchain) !== (state.epoch ?? 0)) throw new Error(`vault epoch ${epochOnchain} differs from saved epoch ${state.epoch ?? 0}; refusing to continue`);
  if (rootOnchain !== state.root || rootOnchain !== tree.root) throw new Error("vault root does not match the local key tree");
}

if (flagVal("--fund") && state.vault) {
  await verifyVault();
  const amt = ethers.parseEther(flagVal("--fund"));
  const TOTAL_CAP = ethers.parseEther("0.01");
  const fundedSoFar = (state.funding ?? []).reduce((a, f) => a + ethers.parseEther(f.amount), 0n);
  if (fundedSoFar + amt > TOTAL_CAP) throw new Error("lifetime demo funding would exceed the 0.01 BNB cap");
  if ((await provider.getBalance(state.vault)) + amt > TOTAL_CAP) throw new Error("demo vault balance would exceed the 0.01 BNB cap");
  // Record the deposit BEFORE broadcasting so an interrupted run still counts
  // it toward the lifetime cap; then attach the hash, then mark it confirmed.
  const entry = { amount: flagVal("--fund"), status: "pending", at: new Date().toISOString() };
  (state.funding ??= []).push(entry);
  save();
  const sent = await sender.sendTransaction({ to: state.vault, value: amt });
  entry.tx = sent.hash;
  save();
  const rc = await sent.wait();
  entry.status = rc.status === 1 ? "confirmed" : "failed";
  save();
  if (rc.status !== 1) throw new Error("funding transaction failed");
  console.log(`funded vault with ${flagVal("--fund")} BNB  ${scan(rc.hash)}`);
}

if (flagVal("--withdraw") && state.vault) {
  await verifyVault();
  const vault = new ethers.Contract(state.vault, V.abi, sender);
  const amount = ethers.parseEther(flagVal("--withdraw"));
  const deadline = BigInt(Math.floor(Date.now() / 1000) + 600);
  const before = await provider.getBalance(state.vault);
  const { rc, leaf } = await withdraw({ vault, sender, ecdsaWallet, ctx, tree, ledger, token: ethers.ZeroAddress, to: sender.address, amount, deadline, chainId });
  const after = await provider.getBalance(state.vault);
  if (before - after !== amount) throw new Error("vault balance did not drop by the withdrawn amount");
  (state.withdrawals ??= []).push({ amount: flagVal("--withdraw"), leaf, tx: rc.hash, gas: rc.gasUsed.toString() });
  save();
  console.log(`hybrid withdrawal ${flagVal("--withdraw")} BNB with one-time key #${leaf}  gas ${rc.gasUsed}  ${scan(rc.hash)}`);
}

if (state.vault) console.log(`vault balance ${ethers.formatEther(await provider.getBalance(state.vault))} BNB  nextLeaf ${state.vault ? await new ethers.Contract(state.vault, V.abi, provider).nextLeaf() : "-"}`);
