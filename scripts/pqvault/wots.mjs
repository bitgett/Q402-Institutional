// Off-chain signer for Q402PQVault (contracts/pqvault/Q402PQVault.sol).
//
// Mirrors the contract byte for byte:
//   F(x)  = keccak256(0x00 || pkSeed || epoch(u64) || leaf(u64) || chain(u8) || step(u8) || x)
//   leaf  = keccak256(0x01 || pkSeed || epoch(u64) || leaf(u64) || pk[0..66])
//   node  = keccak256(0x02 || left || right)
// Secret chain starts (never on chain), bound to this vault and chain so that a
// reused skSeed can never produce the same one-time key twice:
//   sk[i] = keccak256(0x03 || skSeed || pkSeed || chainId(u64) || epoch(u64) || leaf(u64) || i(u8))
//
// RULES (one-time signatures are stateful):
//   - pkSeed must be a fresh random value for every vault (newPkSeed()).
//   - Never sign two different messages with the same (vault, epoch, leaf).
//     Use a durable ledger (vault-lib.mjs) and reserve the leaf BEFORE signing.
//
// WOTS: n = 32, w = 16, 64 message digits + 3 checksum digits = 67 chains.

import { keccak256, getBytes, hexlify, concat } from "ethers";
import { randomBytes } from "node:crypto";

export const TREE_HEIGHT = 10;
export const LEAVES = 1 << TREE_HEIGHT;
export const ROTATION_RESERVE = 16;
export const WOTS_LEN = 67;
const W_MAX = 15;

const u64 = (v) => {
  const b = new Uint8Array(8);
  let x = BigInt(v);
  for (let i = 7; i >= 0; i--) { b[i] = Number(x & 0xffn); x >>= 8n; }
  return b;
};
const u8 = (v) => Uint8Array.of(v);
const k = (...parts) => getBytes(keccak256(concat(parts)));

/** Fresh public seed for a new vault. */
export const newPkSeed = () => hexlify(randomBytes(32));

function F(pkSeedB, epoch, leaf, chain, step, x) {
  return k(u8(0x00), pkSeedB, u64(epoch), u64(leaf), u8(chain), u8(step), x);
}

function skChain(ctx, leaf, i) {
  return k(u8(0x03), getBytes(ctx.skSeed), getBytes(ctx.pkSeed), u64(ctx.chainId), u64(ctx.epoch), u64(leaf), u8(i));
}

/** 64 base-16 digits of m (MSB first) + 3 checksum digits, as in the contract. */
export function digits(mHex) {
  const m = getBytes(mHex);
  const d = [];
  let csum = 0;
  for (let i = 0; i < 32; i++) d.push(m[i] >> 4, m[i] & 0xf);
  for (const x of d) csum += W_MAX - x;
  d.push((csum >> 8) & 0xf, (csum >> 4) & 0xf, csum & 0xf);
  return d;
}

function chainFrom(pkSeedB, epoch, leaf, i, x, fromStep, toStep) {
  let v = x;
  for (let s = fromStep; s < toStep; s++) v = F(pkSeedB, epoch, leaf, i, s, v);
  return v;
}

/**
 * ctx = { skSeed, pkSeed, chainId, epoch }  (hex strings / numbers)
 */
export function leafHash(ctx, leaf) {
  const pkSeedB = getBytes(ctx.pkSeed);
  const pk = [];
  for (let i = 0; i < WOTS_LEN; i++) {
    pk.push(chainFrom(pkSeedB, ctx.epoch, leaf, i, skChain(ctx, leaf, i), 0, W_MAX));
  }
  return k(u8(0x01), pkSeedB, u64(ctx.epoch), u64(leaf), ...pk);
}

/** Full tree for ctx.epoch: levels[0] = leaves, levels[TREE_HEIGHT] = [root]. */
export function buildTree(ctx, onProgress) {
  const levels = [[]];
  for (let l = 0; l < LEAVES; l++) {
    levels[0].push(leafHash(ctx, l));
    if (onProgress && (l + 1) % 128 === 0) onProgress(l + 1);
  }
  for (let h = 0; h < TREE_HEIGHT; h++) {
    const prev = levels[h];
    const next = [];
    for (let j = 0; j < prev.length; j += 2) next.push(k(u8(0x02), prev[j], prev[j + 1]));
    levels.push(next);
  }
  return { epoch: ctx.epoch, levels, root: hexlify(levels[TREE_HEIGHT][0]) };
}

export function authPath(tree, leaf) {
  const path = [];
  let idx = leaf;
  for (let h = 0; h < TREE_HEIGHT; h++) {
    path.push(hexlify(tree.levels[h][idx ^ 1]));
    idx >>= 1;
  }
  return path;
}

/** WOTS signature over the 32-byte operation hash m with one-time key `leaf`. */
export function wotsSign(ctx, leaf, mHex) {
  const pkSeedB = getBytes(ctx.pkSeed);
  const d = digits(mHex);
  const sig = [];
  for (let i = 0; i < WOTS_LEN; i++) {
    sig.push(hexlify(chainFrom(pkSeedB, ctx.epoch, leaf, i, skChain(ctx, leaf, i), 0, d[i])));
  }
  return sig;
}

/** Recompute the leaf from a signature, exactly as the contract does. */
export function wotsLeafFromSig(pkSeed, epoch, leaf, mHex, sig) {
  const pkSeedB = getBytes(pkSeed);
  const d = digits(mHex);
  const pk = sig.map((s, i) => chainFrom(pkSeedB, epoch, leaf, i, getBytes(s), d[i], W_MAX));
  return hexlify(k(u8(0x01), pkSeedB, u64(epoch), u64(leaf), ...pk));
}

export function rootFromPath(leafHex, leaf, path) {
  let node = getBytes(leafHex);
  let idx = leaf;
  for (let h = 0; h < TREE_HEIGHT; h++) {
    node = (idx & 1) === 0 ? k(u8(0x02), node, getBytes(path[h])) : k(u8(0x02), getBytes(path[h]), node);
    idx >>= 1;
  }
  return hexlify(node);
}
