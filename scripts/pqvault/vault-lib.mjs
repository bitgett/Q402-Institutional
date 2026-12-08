// Shared helpers for Q402PQVault scripts (local e2e and mainnet).
import { existsSync, readFileSync, renameSync, openSync, writeSync, fsyncSync, closeSync, unlinkSync } from "node:fs";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { ethers, getBytes } from "ethers";
import { buildTree, authPath, wotsSign, LEAVES, ROTATION_RESERVE } from "./wots.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");

// Assets a demo vault may move. Anything else is refused before signing
// (fee-on-transfer or fake-success tokens could consume a leaf without
// delivering what was signed).
export const ALLOWED_TOKENS = {
  56: new Set([ethers.ZeroAddress]), // BNB Chain mainnet: native BNB only for now
};

export function artifact(file, name) {
  const j = JSON.parse(readFileSync(resolve(root, "contracts/out", file, `${name}.json`), "utf8"));
  return { abi: j.abi, bytecode: j.bytecode.object };
}

/** ctx = { skSeed, pkSeed, chainId, epoch } */
export function vaultTree(ctx, onProgress) {
  return buildTree(ctx, onProgress);
}

/**
 * Durable one-time-key ledger. A leaf is reserved and flushed to disk BEFORE
 * any signature for it exists, so a crash, a failed transaction, a withheld
 * submission or a second signer process can never lead to signing a second
 * message with the same leaf.
 *   - an exclusive lock file serializes reservations across processes
 *   - the ledger is re-read inside the lock (never trusts a stale copy)
 *   - the new state is fsync'ed, atomically renamed into place, and the
 *     directory entry is fsync'ed where the OS allows it
 * path = null keeps it in memory (local tests only).
 */
export function openLedger(path) {
  const mem = {};
  const sleep = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

  function withLock(fn) {
    if (!path) return fn(mem, () => {});
    const lock = path + ".lock";
    const started = Date.now();
    let fd;
    for (;;) {
      try { fd = openSync(lock, "wx"); break; } catch (e) {
        if (e.code !== "EEXIST") throw e;
        if (Date.now() - started > 30_000) {
          throw new Error(`ledger lock ${lock} held for 30s; if no signer is running, inspect and remove it by hand`);
        }
        sleep(50);
      }
    }
    try {
      const data = existsSync(path) ? JSON.parse(readFileSync(path, "utf8")) : {};
      const commit = (next) => {
        const tmp = path + ".tmp";
        const t = openSync(tmp, "w");
        try { writeSync(t, JSON.stringify(next, null, 2)); fsyncSync(t); } finally { closeSync(t); }
        renameSync(tmp, path);
        try { const d = openSync(dirname(path), "r"); try { fsyncSync(d); } finally { closeSync(d); } } catch { /* not supported on Windows */ }
      };
      return fn(data, commit);
    } finally {
      closeSync(fd);
      unlinkSync(lock);
    }
  }

  return {
    reserve(vault, epoch, onchainNext, { forRotation = false } = {}) {
      return withLock((data, commit) => {
        const key = `${vault.toLowerCase()}:${epoch}`;
        const leaf = Math.max(Number(onchainNext), data[key] ?? 0);
        const limit = forRotation ? LEAVES : LEAVES - ROTATION_RESERVE;
        if (leaf >= limit) throw new Error(`no ${forRotation ? "" : "non-reserved "}one-time keys left in epoch ${epoch}; rotate the root`);
        data[key] = leaf + 1;
        commit(data);
        return leaf;
      });
    },
  };
}

/**
 * Reserve a leaf, sign, simulate, then submit a withdraw. `ecdsaWallet` signs
 * the operation hash (EIP-191), the WOTS key for the reserved leaf signs the
 * same hash, and `sender` (the relayer) submits and pays gas.
 */
export async function withdraw({ vault, sender, ecdsaWallet, ctx, tree, ledger, token, to, amount, deadline, chainId }) {
  const allowed = ALLOWED_TOKENS[Number(chainId)];
  if (allowed && !allowed.has(token)) throw new Error(`token ${token} is not on the allowlist for chain ${chainId}`);
  const v = vault.connect(sender);
  const [epoch, onchainNext] = await Promise.all([v.epoch(), v.nextLeaf()]);
  if (Number(epoch) !== ctx.epoch || tree.epoch !== ctx.epoch) throw new Error(`key epoch ${ctx.epoch} != vault epoch ${epoch}`);
  const leaf = ledger.reserve(await v.getAddress(), Number(epoch), onchainNext);
  const m = await v.operationHash(await v.OP_WITHDRAW(), token, to, amount, ethers.ZeroHash, epoch, leaf, deadline);
  const ecdsaSig = await ecdsaWallet.signMessage(getBytes(m));
  const wots = wotsSign(ctx, leaf, m);
  const path = authPath(tree, leaf);
  // Simulate first: a reverting call is never broadcast.
  await v.withdraw.staticCall(token, to, amount, leaf, deadline, ecdsaSig, wots, path);
  const tx = await v.withdraw(token, to, amount, leaf, deadline, ecdsaSig, wots, path);
  const rc = await tx.wait();
  return { tx, rc, leaf, m };
}
