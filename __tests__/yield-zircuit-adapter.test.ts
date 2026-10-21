/**
 * yield-zircuit-adapter.test.ts
 *
 * Pins the Zircuit gating + fail-closed invariants:
 *
 *  1. Until ZIRCUIT_EXECUTION_WIRED the adapter is inert (no RPC, no markets, no
 *     positions) — shipping the code changes nothing.
 *  2. Once wired, reads are flag-INDEPENDENT (turning ZIRCUIT_YIELD_ENABLED off never
 *     hides funds); the flag + a deployed impl gate only new deposits / advertising.
 *  3. The Zircuit impl resolves ONLY from YIELD_IMPL_BASE_ZIRCUIT and never falls
 *     back to the Base Morpho impl (no Zircuit functions, no receive()).
 *  4. signYieldAction refuses protocol "zircuit" (it must not reach the ERC-4626
 *     branch), and signZircuitAction fails closed before any RPC.
 */
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { hexToString } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { yieldImplFor, signYieldAction } from "@/app/lib/yield/sign";
import { signZircuitAction } from "@/app/lib/yield/zircuit-sign";
import {
  ZIRCUIT_EXECUTION_WIRED,
  __setZircuitExecutionWiredForTests,
  zircuitDepositFlag,
  zircuitDepositsEnabled,
  zircuitConfiguredChains,
  zircuitDepositChains,
  zircuitVaultFor,
  zircuitReferralCode,
  zircuitAdapter,
  zircuitTotalPositionValueStrict,
  annualizedFromPrices,
  ZIRCUIT_BASE_USDC,
} from "@/app/lib/yield/zircuit";

const MORPHO_IMPL = "0xd4f703683acac7C02bf482A061C9E1F8DEdA467c";
const ZIRCUIT_IMPL = "0x2222222222222222222222222222222222222222";
// Throwaway key (never funded). The owner check runs before any RPC.
const PK = "0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d" as const;
const OWNER = privateKeyToAccount(PK).address;
const FACILITATOR = "0x3333333333333333333333333333333333333333" as const;

const ENV_KEYS = ["ZIRCUIT_YIELD_ENABLED", "ZIRCUIT_REFERRAL_CODE", "YIELD_IMPL_BASE", "YIELD_IMPL_BASE_ZIRCUIT"] as const;
let saved: Record<string, string | undefined>;
beforeEach(() => {
  saved = {};
  for (const k of ENV_KEYS) { saved[k] = process.env[k]; delete process.env[k]; }
});
afterEach(() => {
  for (const k of ENV_KEYS) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; }
  __setZircuitExecutionWiredForTests(null);
});

describe("execution wiring", () => {
  it("ships wired (execute/relay, cancel route, MCP and dashboard are in)", () => {
    expect(ZIRCUIT_EXECUTION_WIRED).toBe(true);
  });
});

describe("when execution is NOT wired (rollback switch)", () => {
  beforeEach(() => __setZircuitExecutionWiredForTests(false));

  it("is inert even with the deposit flag and impl set (no RPC needed)", async () => {
    process.env.ZIRCUIT_YIELD_ENABLED = "true";
    process.env.YIELD_IMPL_BASE_ZIRCUIT = ZIRCUIT_IMPL;
    expect(zircuitConfiguredChains()).toEqual([]);
    expect(zircuitDepositsEnabled()).toBe(false);
    expect(zircuitDepositChains()).toEqual([]);
    expect(await zircuitAdapter.listMarkets("base")).toEqual([]);
    expect(await zircuitAdapter.listMarketsStrict("base")).toEqual([]);
    expect(await zircuitAdapter.getPositions("base", OWNER)).toEqual([]);
    expect(await zircuitAdapter.getPositionsStrict("base", OWNER)).toEqual([]);
    expect(await zircuitTotalPositionValueStrict("base", OWNER)).toBe(0);
  });
});

describe("after execution is wired", () => {
  beforeEach(() => __setZircuitExecutionWiredForTests(true));

  it("reads are wired on Base regardless of the deposit flag", () => {
    expect(zircuitDepositFlag()).toBe(false);
    expect(zircuitConfiguredChains()).toEqual(["base"]);
  });

  it("deposits need the flag AND a deployed Zircuit impl", () => {
    process.env.ZIRCUIT_YIELD_ENABLED = "true";
    expect(zircuitDepositsEnabled()).toBe(false); // no impl yet
    process.env.YIELD_IMPL_BASE = MORPHO_IMPL;     // the Morpho impl does not count
    expect(zircuitDepositsEnabled()).toBe(false);
    process.env.YIELD_IMPL_BASE_ZIRCUIT = ZIRCUIT_IMPL;
    expect(zircuitDepositsEnabled()).toBe(true);
    expect(zircuitDepositChains()).toEqual(["base"]);
  });

  it("only exact \"true\" turns the flag on", () => {
    process.env.ZIRCUIT_YIELD_ENABLED = "1";
    expect(zircuitDepositFlag()).toBe(false);
  });
});

describe("vault resolution", () => {
  it("Base USDC only", () => {
    expect(zircuitVaultFor("base")?.toLowerCase()).toBe(ZIRCUIT_BASE_USDC.vault.toLowerCase());
    expect(zircuitVaultFor("bnb")).toBeNull();
    expect(zircuitVaultFor("base", "USDT")).toBeNull();
  });
});

describe("referral code", () => {
  it("is zero when unset (deposit still works, just unattributed)", () => {
    expect(zircuitReferralCode()).toBe(`0x${"0".repeat(64)}`);
  });
  it("encodes as a right-padded bytes32, the composer's oftCmd format", () => {
    process.env.ZIRCUIT_REFERRAL_CODE = "Q402";
    const code = zircuitReferralCode();
    expect(code).toHaveLength(66);
    expect(hexToString(code, { size: 32 })).toBe("Q402");
  });
  it("fails closed when longer than 32 bytes", () => {
    process.env.ZIRCUIT_REFERRAL_CODE = "x".repeat(33);
    expect(() => zircuitReferralCode()).toThrow("ZIRCUIT_REFERRAL_CODE_TOO_LONG");
  });
});

describe("trailing APY", () => {
  it("annualizes 30-day share-price growth simply", () => {
    // 1.047782 -> 1.053777 over 30 days (Base, 2026-10-17) ~= 6.96%
    const apy = annualizedFromPrices(1_053_777n, 1_047_782n, 30);
    expect(apy).toBeGreaterThan(0.069);
    expect(apy).toBeLessThan(0.0705);
  });
  it("reports 0 (unknown) for a flat or falling price", () => {
    expect(annualizedFromPrices(1_000_000n, 1_000_000n, 30)).toBe(0);
    expect(annualizedFromPrices(999_000n, 1_000_000n, 30)).toBe(0);
  });
});

describe("per-protocol impl: zircuit never borrows the Morpho impl", () => {
  it("is undefined without YIELD_IMPL_BASE_ZIRCUIT even when YIELD_IMPL_BASE is set", () => {
    process.env.YIELD_IMPL_BASE = MORPHO_IMPL;
    expect(yieldImplFor("base", "zircuit")).toBeUndefined();
    expect(yieldImplFor("base", "morpho")?.toLowerCase()).toBe(MORPHO_IMPL.toLowerCase());
  });
  it("resolves YIELD_IMPL_BASE_ZIRCUIT when set", () => {
    process.env.YIELD_IMPL_BASE_ZIRCUIT = ZIRCUIT_IMPL;
    expect(yieldImplFor("base", "zircuit")?.toLowerCase()).toBe(ZIRCUIT_IMPL);
  });
});

describe("signers fail closed", () => {
  const base = { privateKey: PK, expectedOwner: OWNER, facilitator: FACILITATOR } as const;

  it("signYieldAction refuses protocol zircuit (no ERC-4626 mis-route)", async () => {
    process.env.YIELD_IMPL_BASE = MORPHO_IMPL;
    await expect(signYieldAction({
      ...base, chain: "base", token: "USDC", action: "supply", amount: "1", protocol: "zircuit",
    })).rejects.toThrow("YIELD_ZIRCUIT_USE_SIGN_ZIRCUIT_ACTION");
  });

  it("signZircuitAction: Base only", async () => {
    await expect(signZircuitAction({ ...base, chain: "bnb", action: "request", amount: "1" }))
      .rejects.toThrow("YIELD_ZIRCUIT_UNSUPPORTED_CHAIN:bnb");
  });

  it("signZircuitAction: a deposit needs the flag", async () => {
    process.env.YIELD_IMPL_BASE_ZIRCUIT = ZIRCUIT_IMPL;
    await expect(signZircuitAction({ ...base, chain: "base", action: "supply", amount: "1" }))
      .rejects.toThrow("YIELD_ZIRCUIT_DEPOSITS_DISABLED");
  });

  it("signZircuitAction: request/cancel are NOT flag-gated, but need the impl", async () => {
    process.env.YIELD_IMPL_BASE = MORPHO_IMPL;
    await expect(signZircuitAction({ ...base, chain: "base", action: "request", amount: "1" }))
      .rejects.toThrow("YIELD_IMPL_NOT_DEPLOYED:base:zircuit");
    await expect(signZircuitAction({ ...base, chain: "base", action: "cancel", requestId: 1n }))
      .rejects.toThrow("YIELD_IMPL_NOT_DEPLOYED:base:zircuit");
  });

  it("signZircuitAction: a swapped key cannot sign for another wallet record", async () => {
    process.env.ZIRCUIT_YIELD_ENABLED = "true";
    process.env.YIELD_IMPL_BASE_ZIRCUIT = ZIRCUIT_IMPL;
    await expect(signZircuitAction({ ...base, expectedOwner: FACILITATOR, chain: "base", action: "supply", amount: "1" }))
      .rejects.toThrow("KEY_RECORD_MISMATCH");
  });
});
