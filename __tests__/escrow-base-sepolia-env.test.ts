/**
 * escrow-base-sepolia-env.test.ts
 *
 * AC-2 (SCA-590): base-sepolia vault/lockImpl/tokens are env-driven.
 * ESCROW_CHAINS is evaluated at module load time, so each case must
 * resetModules + dynamic-import to observe the env at load time.
 */
import { describe, it, expect, vi, afterEach } from "vitest";

afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetModules();
});

describe("base-sepolia env-driven config (AC-2 SCA-590)", () => {
  it("returns env values when BASE_SEPOLIA_ESCROW_* vars are set", async () => {
    vi.stubEnv("BASE_SEPOLIA_ESCROW_VAULT", "0xVaultNew");
    vi.stubEnv("BASE_SEPOLIA_ESCROW_LOCK_IMPL", "0xLockNew");
    vi.stubEnv("BASE_SEPOLIA_ESCROW_USDC", "0xUsdcNew");
    vi.stubEnv("BASE_SEPOLIA_ESCROW_USDT", "0xUsdtNew");
    vi.resetModules();
    const { getEscrowChain } = await import("@/app/lib/escrow-contracts");
    const cfg = getEscrowChain("base-sepolia");
    expect(cfg?.vault).toBe("0xVaultNew");
    expect(cfg?.lockImpl).toBe("0xLockNew");
    expect(cfg?.tokens["USDC"]).toBe("0xUsdcNew");
    expect(cfg?.tokens["USDT"]).toBe("0xUsdtNew");
  });

  it("returns fallback addresses when BASE_SEPOLIA_ESCROW_* vars are not set", async () => {
    vi.resetModules();
    const { getEscrowChain } = await import("@/app/lib/escrow-contracts");
    const cfg = getEscrowChain("base-sepolia");
    expect(cfg?.vault).toBe("0xab05f1356B8D79688cD89Ca915faCb1826C8A451");
    expect(cfg?.lockImpl).toBe("0x2Eb3633Fd2B38dff00eB57850aF60eeBf48aF22E");
    expect(cfg?.tokens["USDC"]).toBe("0x3552601A1088Cd201e0ad0715B50173A56fA34b9");
    expect(cfg?.tokens["USDT"]).toBe("0x6737076eF348399f33971732e02a3D3DE99bf623");
  });
});
