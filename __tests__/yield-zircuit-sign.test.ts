/**
 * yield-zircuit-sign.test.ts
 *
 * signZircuitAction's Zircuit health pre-checks (factory paused, vault's composer),
 * read from Zircuit's private storage slots:
 *   - a DEPOSIT fails closed when those reads fail
 *   - a withdraw REQUEST and a CANCEL go ahead when they fail (fund recovery must not
 *     hang on Zircuit's storage layout; the impl allowlist and the relay's revert
 *     preflight still stop a call that would fail)
 *   - when the reads succeed, paused stops everything and a changed composer stops
 *     deposit + request (the vault would refuse them), not cancel
 *   - a zero composer word, or a "new composer" with no code, means Zircuit's layout
 *     moved: a request goes ahead, a deposit does not
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { privateKeyToAccount } from "viem/accounts";
import type { Hex } from "viem";

const COMPOSER = "0xBb801ED781dF31F660cC743bEf7Bb9D04B030923";
const FACTORY = "0x00000000000000000000000000000000000000fc";

const z = vi.hoisted(() => ({
  failHealth: false,
  paused: false,
  vaultComposer: "",
  /** addresses with code (for the rotated-composer check) */
  contracts: new Set<string>(),
}));

vi.mock("viem", async (importOriginal) => {
  const actual = await importOriginal<typeof import("viem")>();
  const word = (a: string) => actual.pad(a as Hex, { size: 32 });
  const fake = {
    getStorageAt: async ({ address }: { address: string }) => {
      if (z.failHealth) throw new Error("storage read failed");
      // composer slot -> factory address; vault slot -> the vault's composer
      return address.toLowerCase() === COMPOSER.toLowerCase() ? word(FACTORY) : word(z.vaultComposer || COMPOSER);
    },
    readContract: async ({ functionName, args }: { functionName: string; args: unknown[] }) => {
      if (functionName === "paused") return z.paused;
      if (functionName === "balanceOf") return 10_000_000n;
      if (functionName === "previewDeposit" || functionName === "previewWithdraw" || functionName === "previewRedeem") return args[0] as bigint;
      if (functionName === "getWithdrawalQueueEntry") {
        return { initiator: OWNER, fulfilled: false, canceled: false };
      }
      throw new Error(`unexpected read ${functionName}`);
    },
    getTransactionCount: async () => 0,
    getCode: async ({ address }: { address: string }) => (z.contracts.has(address.toLowerCase()) ? "0x6080" : undefined),
  };
  return { ...actual, createPublicClient: () => fake };
});

import { signZircuitAction } from "@/app/lib/yield/zircuit-sign";

const PK = ("0x" + "33".repeat(32)) as Hex;
const OWNER = privateKeyToAccount(PK).address;
const FACILITATOR = "0x00000000000000000000000000000000000000fa";
const base = { privateKey: PK, expectedOwner: OWNER, facilitator: FACILITATOR, chain: "base" } as const;

beforeEach(() => {
  z.failHealth = false;
  z.paused = false;
  z.vaultComposer = "";
  z.contracts.clear();
  process.env.ZIRCUIT_YIELD_ENABLED = "true";
  process.env.YIELD_IMPL_BASE_ZIRCUIT = "0x00000000000000000000000000000000000000ee";
});
afterEach(() => {
  delete process.env.ZIRCUIT_YIELD_ENABLED;
  delete process.env.YIELD_IMPL_BASE_ZIRCUIT;
});

describe("health reads fail", () => {
  beforeEach(() => { z.failHealth = true; });

  it("a deposit fails closed", async () => {
    await expect(signZircuitAction({ ...base, action: "supply", amount: "5" })).rejects.toThrow("YIELD_ZIRCUIT_PRECHECK_FAILED");
  });

  it("a withdraw request still signs", async () => {
    const s = await signZircuitAction({ ...base, action: "request", amount: "5" });
    expect(s.action).toBe("request");
    expect(s.amountRaw).toBe(5_000_000n);
    expect(s.minAssetsOut).toBe(4_950_000n);
  });

  it("a cancel still signs", async () => {
    const s = await signZircuitAction({ ...base, action: "cancel", requestId: "7" });
    expect(s.action).toBe("cancel");
    expect(s.requestId).toBe(7n);
  });
});

describe("health reads succeed", () => {
  it("paused stops deposit, request and cancel", async () => {
    z.paused = true;
    await expect(signZircuitAction({ ...base, action: "supply", amount: "5" })).rejects.toThrow("YIELD_ZIRCUIT_PAUSED");
    await expect(signZircuitAction({ ...base, action: "request", amount: "5" })).rejects.toThrow("YIELD_ZIRCUIT_PAUSED");
    await expect(signZircuitAction({ ...base, action: "cancel", requestId: "7" })).rejects.toThrow("YIELD_ZIRCUIT_PAUSED");
  });

  it("a changed vault composer stops deposit and request, not cancel", async () => {
    z.vaultComposer = "0x00000000000000000000000000000000000000c2";
    z.contracts.add(z.vaultComposer);
    await expect(signZircuitAction({ ...base, action: "supply", amount: "5" })).rejects.toThrow("YIELD_ZIRCUIT_COMPOSER_CHANGED");
    await expect(signZircuitAction({ ...base, action: "request", amount: "5" })).rejects.toThrow("YIELD_ZIRCUIT_COMPOSER_CHANGED");
    expect((await signZircuitAction({ ...base, action: "cancel", requestId: "7" })).action).toBe("cancel");
  });

  it("a zero composer word (layout moved) lets a request through, not a deposit", async () => {
    z.vaultComposer = "0x0000000000000000000000000000000000000000";
    expect((await signZircuitAction({ ...base, action: "request", amount: "5" })).action).toBe("request");
    await expect(signZircuitAction({ ...base, action: "supply", amount: "5" })).rejects.toThrow("YIELD_ZIRCUIT_PRECHECK_FAILED");
  });

  it("a mismatched word that is not a contract lets a request through, not a deposit", async () => {
    z.vaultComposer = "0x00000000000000000000000000000000000000d3"; // no code there
    expect((await signZircuitAction({ ...base, action: "request", amount: "5" })).action).toBe("request");
    await expect(signZircuitAction({ ...base, action: "supply", amount: "5" })).rejects.toThrow("YIELD_ZIRCUIT_COMPOSER_CHANGED");
  });

  it("a healthy vault signs a deposit", async () => {
    expect((await signZircuitAction({ ...base, action: "supply", amount: "5" })).action).toBe("supply");
  });
});
