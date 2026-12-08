// Generate the ML-DSA-65 key for Trust Receipt co-signing.
//
//   node scripts/gen-receipt-pq-key.mjs <seed-output-file>
//
// Writes the secret 32-byte seed (hex) to <seed-output-file> and NOTHING
// secret to stdout. Put that value into the Vercel env as RECEIPT_PQ_SEED
// (Sensitive), then delete the file. Paste the printed public key into
// RECEIPT_PQ_PUBLIC_KEY in app/lib/receipt-pq-key.ts.
//
//   node scripts/gen-receipt-pq-key.mjs --public-from <seed-file>
//
// Re-derives and prints the public key from an existing seed file.

import { ml_dsa65 } from "@noble/post-quantum/ml-dsa.js";
import { randomBytes } from "node:crypto";
import { existsSync, readFileSync, writeFileSync, realpathSync } from "node:fs";
import { resolve, relative, isAbsolute, dirname, basename } from "node:path";
import { fileURLToPath } from "node:url";
import { keccak256, hexlify } from "ethers";

const args = process.argv.slice(2);
let seedHex;
if (args[0] === "--public-from" && args[1]) {
  seedHex = readFileSync(args[1], "utf8").trim().replace(/^0x/, "");
} else if (args[0] && !args[0].startsWith("--")) {
  // This repo is public: never let the secret seed land inside it. Compare
  // real paths so a symlinked directory can't smuggle the file back in.
  const repoRoot = realpathSync(resolve(dirname(fileURLToPath(import.meta.url)), ".."));
  const target = resolve(realpathSync(dirname(resolve(args[0]))), basename(args[0]));
  const rel = relative(repoRoot, target);
  if (!rel.startsWith("..") && !isAbsolute(rel)) {
    console.error("Refusing to write the seed inside the repository; choose a path outside it");
    process.exit(1);
  }
  if (existsSync(args[0])) {
    console.error(`Refusing to overwrite ${args[0]}`);
    process.exit(1);
  }
  seedHex = randomBytes(32).toString("hex");
  writeFileSync(args[0], seedHex + "\n", { mode: 0o600 });
  console.log(`Seed written to ${args[0]} (set it as RECEIPT_PQ_SEED, then delete the file)`);
} else {
  console.error("usage: node scripts/gen-receipt-pq-key.mjs <seed-output-file> | --public-from <seed-file>");
  process.exit(1);
}

if (!/^[0-9a-fA-F]{64}$/.test(seedHex)) {
  console.error("Seed must be 32 bytes of hex");
  process.exit(1);
}
const { publicKey } = ml_dsa65.keygen(Buffer.from(seedHex, "hex"));
const pkHex = hexlify(publicKey);
console.log(`ML-DSA-65 public key (${publicKey.length} bytes), key id ${keccak256(pkHex).slice(0, 18)}:`);
console.log(pkHex);
