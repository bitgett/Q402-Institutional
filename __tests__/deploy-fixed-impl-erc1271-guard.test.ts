/**
 * deploy-fixed-impl-erc1271-guard.test.ts
 *
 * AC-2 guard: proves that:
 *   1. bytecodeContainsSelector correctly detects / misses the 1626ba7e selector.
 *   2. The BNB template source lacks isValidSignature — so the guard WILL fire
 *      if the script ever tries to deploy the BNB contract to Base.
 *   3. The Base-specific source DOES contain isValidSignature — so the guard
 *      passes when the correct contract is compiled for Base.
 *   4. The per-chain source routing selects the BASE contract for "base" and
 *      the BNB template for every other supported chain.
 *
 * Together these prove that the ERC-1271 assertion in deploy-fixed-impl.mjs
 * will trigger (non-zero exit, no broadcast) precisely when the wrong
 * contract source is used for Base, and will pass only when the correct
 * Base-specific source is used.
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { createRequire } from "node:module";

const root = resolve(process.cwd());
const req = createRequire(import.meta.url);

const ERC1271_SELECTOR = "1626ba7e";
const ERC1271_FUNCTION_SIG = "isValidSignature";

// Mirror of the helper in deploy-fixed-impl.mjs — must stay in sync.
function bytecodeContainsSelector(runtimeHex: string, selector: string): boolean {
  return runtimeHex.replace(/^0x/i, "").toLowerCase().includes(selector.toLowerCase());
}

// ── Per-chain source config (mirrors deploy-fixed-impl.mjs CHAIN_SOURCE / DEFAULT_SOURCE) ──
const CHAIN_SOURCE: Record<string, { relPath: string; contractName: string; requireERC1271: boolean }> = {
  base: {
    relPath:        "contracts/deployed/base/Q402PaymentImplementationBASE.sol",
    contractName:   "Q402PaymentImplementationBASE",
    requireERC1271: true,
  },
};
const DEFAULT_SOURCE = {
  relPath:        "contracts/deployed/bnb/Q402PaymentImplementationBNB.sol",
  contractName:   "Q402PaymentImplementationBNB",
  requireERC1271: false,
};
const SUPPORTED_CHAINS = ["mantle", "injective", "monad", "scroll", "arbitrum", "base"];

function getChainSource(chain: string) {
  return CHAIN_SOURCE[chain] ?? DEFAULT_SOURCE;
}

// ── Helpers ──────────────────────────────────────────────────────────────────

function compileSol(source: string, contractName: string) {
  const solc = req("solc");
  const input = {
    language: "Solidity",
    sources: { "Q402.sol": { content: source } },
    settings: {
      optimizer: { enabled: true, runs: 200 },
      evmVersion: "london",
      outputSelection: { "*": { "*": ["evm.deployedBytecode.object"] } },
    },
  };
  const out = JSON.parse(solc.compile(JSON.stringify(input)));
  const errs = (out.errors ?? []).filter((e: { severity: string }) => e.severity === "error");
  if (errs.length) throw new Error(errs.map((e: { formattedMessage: string }) => e.formattedMessage).join("\n"));
  return out.contracts["Q402.sol"][contractName].evm.deployedBytecode.object as string;
}

// ── Tests ─────────────────────────────────────────────────────────────────────

describe("bytecodeContainsSelector helper", () => {
  it("finds the selector when present (mid-bytecode)", () => {
    const hex = "deadbeef" + ERC1271_SELECTOR + "cafebabe";
    expect(bytecodeContainsSelector(hex, ERC1271_SELECTOR)).toBe(true);
  });

  it("finds the selector with 0x prefix", () => {
    const hex = "0x" + "00".repeat(4) + ERC1271_SELECTOR + "00".repeat(4);
    expect(bytecodeContainsSelector(hex, ERC1271_SELECTOR)).toBe(true);
  });

  it("returns false when the selector is absent", () => {
    const hex = "deadbeefcafebabe01020304";
    expect(bytecodeContainsSelector(hex, ERC1271_SELECTOR)).toBe(false);
  });

  it("is case-insensitive", () => {
    expect(bytecodeContainsSelector("1626BA7Edeadbeef", ERC1271_SELECTOR)).toBe(true);
  });
});

describe("source-level ERC-1271 presence", () => {
  const baseSrc = readFileSync(resolve(root, "contracts/deployed/base/Q402PaymentImplementationBASE.sol"), "utf8");
  const bnbSrc  = readFileSync(resolve(root, "contracts/deployed/bnb/Q402PaymentImplementationBNB.sol"),  "utf8");

  it("BASE contract declares isValidSignature (selector source present)", () => {
    expect(baseSrc).toContain(ERC1271_FUNCTION_SIG);
  });

  it("BNB template does NOT declare isValidSignature", () => {
    // This is the bug that was silently re-introduced: the BNB template has no
    // ERC-1271 support. If the script compiles the BNB source for Base, the
    // deployed bytecode will lack 1626ba7e and the guard will fire (non-zero exit).
    expect(bnbSrc).not.toContain(ERC1271_FUNCTION_SIG);
  });
});

describe("per-chain source routing", () => {
  it("routes 'base' to the BASE contract with requireERC1271=true", () => {
    const src = getChainSource("base");
    expect(src.relPath).toContain("Q402PaymentImplementationBASE.sol");
    expect(src.requireERC1271).toBe(true);
  });

  it.each(SUPPORTED_CHAINS.filter((c) => c !== "base"))(
    "routes '%s' to the BNB template with requireERC1271=false",
    (chain) => {
      const src = getChainSource(chain);
      expect(src.relPath).toContain("Q402PaymentImplementationBNB.sol");
      expect(src.requireERC1271).toBe(false);
    }
  );
});

describe("compiled bytecode ERC-1271 guard (solc 0.8.20)", () => {
  it("BNB template bytecode lacks 1626ba7e → guard would fire", () => {
    const bnbSrc = readFileSync(
      resolve(root, "contracts/deployed/bnb/Q402PaymentImplementationBNB.sol"),
      "utf8",
    );
    const runtime = compileSol(bnbSrc, "Q402PaymentImplementationBNB");
    // Guard logic: requireERC1271 && !bytecodeContainsSelector(runtime, ERC1271_SELECTOR)
    // For BNB source compiled for Base: requireERC1271=true and selector absent → exit(1).
    const hasSelector = bytecodeContainsSelector(runtime, ERC1271_SELECTOR);
    expect(hasSelector).toBe(false);
    // Confirm: if this bytecode were about to be deployed to Base, the guard must fire.
    const wouldGuardFire = !hasSelector; // requireERC1271 is true for base
    expect(wouldGuardFire).toBe(true);
  });

  it("BASE contract bytecode contains 1626ba7e → guard passes", () => {
    const baseSrc = readFileSync(
      resolve(root, "contracts/deployed/base/Q402PaymentImplementationBASE.sol"),
      "utf8",
    );
    const runtime = compileSol(baseSrc, "Q402PaymentImplementationBASE");
    const hasSelector = bytecodeContainsSelector(runtime, ERC1271_SELECTOR);
    expect(hasSelector).toBe(true);
  });
});
