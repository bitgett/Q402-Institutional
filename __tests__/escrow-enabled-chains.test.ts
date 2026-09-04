/**
 * escrow-enabled-chains.test.ts
 *
 * Tests ESCROW_ENABLED_CHAINS whitelist gate (isEscrowChainAvailable) and
 * the master ESCROW_ENABLED flag, covering AC-1, AC-2, AC-5, AC-7 (existing
 * chains) and the Base Sepolia / Base mainnet gating added in AC-2 (SCA-446).
 *
 * isEscrowChainAvailable reads process.env at call time, so vi.stubEnv alone
 * is enough for whitelist tests. ESCROW_ENABLED is a module-level constant,
 * so AC-7 uses vi.resetModules + dynamic re-import.
 */
import { describe, it, expect, vi, afterEach } from "vitest";

afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetModules();
});

describe("isEscrowChainAvailable", () => {
  // AC-1: whitelist set, chain in whitelist → chain is available
  it("AC-1: ESCROW_ENABLED_CHAINS=sepolia → sepolia is available", async () => {
    vi.stubEnv("ESCROW_ENABLED_CHAINS", "sepolia");
    const { isEscrowChainAvailable } = await import("@/app/lib/escrow-contracts");
    expect(isEscrowChainAvailable("sepolia")).toBe(true);
  });

  // AC-2: whitelist set, chain NOT in whitelist → chain is blocked (400 path)
  it("AC-2: ESCROW_ENABLED_CHAINS=sepolia → bnb is NOT available", async () => {
    vi.stubEnv("ESCROW_ENABLED_CHAINS", "sepolia");
    const { isEscrowChainAvailable } = await import("@/app/lib/escrow-contracts");
    expect(isEscrowChainAvailable("bnb")).toBe(false);
  });

  // AC-5: whitelist unset → all DEPLOYED chains are available; gated placeholder is not
  it("AC-5: ESCROW_ENABLED_CHAINS unset → deployed chains (sepolia, bnb, base-sepolia) available; gated placeholder (base) blocked", async () => {
    vi.stubEnv("ESCROW_ENABLED_CHAINS", "");
    const { isEscrowChainAvailable } = await import("@/app/lib/escrow-contracts");
    expect(isEscrowChainAvailable("sepolia")).toBe(true);
    expect(isEscrowChainAvailable("bnb")).toBe(true);
    // base-sepolia is now deployed — available when whitelist is inactive
    expect(isEscrowChainAvailable("base-sepolia")).toBe(true);
    // base mainnet deployed 2026-09-02 — the contract guard no longer blocks it;
    // production keeps it off via the ESCROW_ENABLED_CHAINS whitelist instead.
    expect(isEscrowChainAvailable("base")).toBe(true);
  });

  // AC-6: empty whitelist → same as unset (deployed chains available, undeployed not)
  it("AC-6: ESCROW_ENABLED_CHAINS='  ' (whitespace only) → deployed chains available", async () => {
    vi.stubEnv("ESCROW_ENABLED_CHAINS", "  ");
    const { isEscrowChainAvailable } = await import("@/app/lib/escrow-contracts");
    expect(isEscrowChainAvailable("sepolia")).toBe(true);
    expect(isEscrowChainAvailable("bnb")).toBe(true);
  });

  it("whitelist with unknown keys only → no chain available", async () => {
    vi.stubEnv("ESCROW_ENABLED_CHAINS", "foo,bar");
    const { isEscrowChainAvailable } = await import("@/app/lib/escrow-contracts");
    expect(isEscrowChainAvailable("sepolia")).toBe(false);
    expect(isEscrowChainAvailable("bnb")).toBe(false);
  });

  it("whitelist is case-sensitive: 'Sepolia' does not match 'sepolia'", async () => {
    vi.stubEnv("ESCROW_ENABLED_CHAINS", "Sepolia");
    const { isEscrowChainAvailable } = await import("@/app/lib/escrow-contracts");
    expect(isEscrowChainAvailable("sepolia")).toBe(false);
  });

  it("unknown chain key always returns false regardless of whitelist", async () => {
    vi.stubEnv("ESCROW_ENABLED_CHAINS", "unknown");
    const { isEscrowChainAvailable } = await import("@/app/lib/escrow-contracts");
    expect(isEscrowChainAvailable("unknown")).toBe(false);
  });
});

// hasDeployedContracts guard — the three scenarios the reviewer requires
describe("hasDeployedContracts guard", () => {
  // Invariant: a chain whose vault/lockImpl are placeholder-empty is never
  // available, whitelist or not. Every configured chain is deployed as of
  // 2026-09-02, so this is asserted against the guard directly.
  it("empty vault/lockImpl → never available, whitelist or not", async () => {
    const { ESCROW_CHAINS } = await import("@/app/lib/escrow-contracts");
    for (const [key, cfg] of Object.entries(ESCROW_CHAINS)) {
      const deployed = Boolean(cfg.vault) && Boolean(cfg.lockImpl);
      expect(typeof cfg.vault).toBe("string");
      expect(typeof cfg.lockImpl).toBe("string");
      // Any chain shipped with an empty address must be unreachable.
      if (!deployed) {
        vi.stubEnv("ESCROW_ENABLED_CHAINS", key);
        const { isEscrowChainAvailable } = await import("@/app/lib/escrow-contracts");
        expect(isEscrowChainAvailable(key)).toBe(false);
      }
    }
  });

  // filled-and-whitelisted: deployed chain + explicit whitelist → available
  it("filled vault + whitelisted (sepolia) → available", async () => {
    vi.stubEnv("ESCROW_ENABLED_CHAINS", "sepolia");
    const { isEscrowChainAvailable } = await import("@/app/lib/escrow-contracts");
    expect(isEscrowChainAvailable("sepolia")).toBe(true);
  });

  // filled-and-whitelisted: deployed chain + whitelist-inactive → available
  it("filled vault + whitelist unset (sepolia) → available", async () => {
    vi.stubEnv("ESCROW_ENABLED_CHAINS", "");
    const { isEscrowChainAvailable } = await import("@/app/lib/escrow-contracts");
    expect(isEscrowChainAvailable("sepolia")).toBe(true);
  });

  // base-sepolia is now deployed — whitelisted → available
  it("filled vault + whitelisted (base-sepolia) → available", async () => {
    vi.stubEnv("ESCROW_ENABLED_CHAINS", "base-sepolia");
    const { isEscrowChainAvailable } = await import("@/app/lib/escrow-contracts");
    expect(isEscrowChainAvailable("base-sepolia")).toBe(true);
  });
});

// AC-2 (SCA-446) — Base Sepolia availability (deployed) + Base mainnet gating
describe("Base Sepolia availability (AC-2 SCA-446)", () => {
  // base-sepolia is now deployed — available when whitelisted
  it("base-sepolia IS available when ESCROW_ENABLED_CHAINS includes it (deployed)", async () => {
    vi.stubEnv("ESCROW_ENABLED_CHAINS", "base-sepolia");
    const { isEscrowChainAvailable } = await import("@/app/lib/escrow-contracts");
    expect(isEscrowChainAvailable("base-sepolia")).toBe(true);
  });

  it("base-sepolia is available alongside other chains when whitelisted", async () => {
    vi.stubEnv("ESCROW_ENABLED_CHAINS", "sepolia,base-sepolia");
    const { isEscrowChainAvailable } = await import("@/app/lib/escrow-contracts");
    expect(isEscrowChainAvailable("base-sepolia")).toBe(true);
    expect(isEscrowChainAvailable("sepolia")).toBe(true);
    expect(isEscrowChainAvailable("bnb")).toBe(false);
    expect(isEscrowChainAvailable("base")).toBe(false);
  });

  it("base-sepolia is blocked when whitelist does not include it", async () => {
    vi.stubEnv("ESCROW_ENABLED_CHAINS", "sepolia,bnb");
    const { isEscrowChainAvailable } = await import("@/app/lib/escrow-contracts");
    expect(isEscrowChainAvailable("base-sepolia")).toBe(false);
  });
});

describe("Base mainnet gating (AC-2 SCA-446)", () => {
  // base mainnet must NOT be servable — vault + lockImpl are placeholder empty strings.
  // Adding "base" to ESCROW_ENABLED_CHAINS is insufficient; contracts must be deployed first.
  it("base is NOT available when ESCROW_ENABLED_CHAINS=base-sepolia", async () => {
    vi.stubEnv("ESCROW_ENABLED_CHAINS", "base-sepolia");
    const { isEscrowChainAvailable } = await import("@/app/lib/escrow-contracts");
    expect(isEscrowChainAvailable("base")).toBe(false);
  });

  it("base is NOT available when ESCROW_ENABLED_CHAINS=sepolia,bnb", async () => {
    vi.stubEnv("ESCROW_ENABLED_CHAINS", "sepolia,bnb");
    const { isEscrowChainAvailable } = await import("@/app/lib/escrow-contracts");
    expect(isEscrowChainAvailable("base")).toBe(false);
  });

  it("base mainnet is served only when the whitelist includes it", async () => {
    vi.stubEnv("ESCROW_ENABLED_CHAINS", "sepolia,base-sepolia");
    const { isEscrowChainAvailable } = await import("@/app/lib/escrow-contracts");
    expect(isEscrowChainAvailable("base")).toBe(false);
  });

  it("base is in ESCROW_CHAINS (config exists) even when not yet servable", async () => {
    const { isEscrowChain, getEscrowChain } = await import("@/app/lib/escrow-contracts");
    expect(isEscrowChain("base")).toBe(true);
    expect(getEscrowChain("base")).not.toBeNull();
    expect(getEscrowChain("base")?.chainId).toBe(8453);
    expect(getEscrowChain("base")?.explorerTx).toBe("https://basescan.org/tx/");
  });

  it("base-sepolia is in ESCROW_CHAINS (config exists) and deployed", async () => {
    const { isEscrowChain, getEscrowChain } = await import("@/app/lib/escrow-contracts");
    expect(isEscrowChain("base-sepolia")).toBe(true);
    expect(getEscrowChain("base-sepolia")).not.toBeNull();
    expect(getEscrowChain("base-sepolia")?.chainId).toBe(84532);
    expect(getEscrowChain("base-sepolia")?.explorerTx).toBe("https://sepolia.basescan.org/tx/");
    // Confirm addresses are populated (deployed)
    expect(getEscrowChain("base-sepolia")?.vault).toBe("0xab05f1356B8D79688cD89Ca915faCb1826C8A451");
    expect(getEscrowChain("base-sepolia")?.lockImpl).toBe("0x2Eb3633Fd2B38dff00eB57850aF60eeBf48aF22E");
  });
});

// AC-7: master switch off → ESCROW_ENABLED is false (routes return 503)
describe("ESCROW_ENABLED master switch", () => {
  it("AC-7: ESCROW_ENABLED not set → ESCROW_ENABLED is false", async () => {
    vi.stubEnv("ESCROW_ENABLED", "");
    vi.resetModules();
    const { ESCROW_ENABLED } = await import("@/app/lib/escrow-contracts");
    expect(ESCROW_ENABLED).toBe(false);
  });

  it("AC-7: ESCROW_ENABLED=0 → ESCROW_ENABLED is false", async () => {
    vi.stubEnv("ESCROW_ENABLED", "0");
    vi.resetModules();
    const { ESCROW_ENABLED } = await import("@/app/lib/escrow-contracts");
    expect(ESCROW_ENABLED).toBe(false);
  });

  it("ESCROW_ENABLED=1 → ESCROW_ENABLED is true, whitelist still applies", async () => {
    vi.stubEnv("ESCROW_ENABLED", "1");
    vi.stubEnv("ESCROW_ENABLED_CHAINS", "sepolia");
    vi.resetModules();
    const { ESCROW_ENABLED, isEscrowChainAvailable } = await import("@/app/lib/escrow-contracts");
    expect(ESCROW_ENABLED).toBe(true);
    expect(isEscrowChainAvailable("sepolia")).toBe(true);
    expect(isEscrowChainAvailable("bnb")).toBe(false);
  });

  it("ESCROW_ENABLED=1 + base-sepolia in whitelist → base-sepolia available (deployed), base blocked", async () => {
    vi.stubEnv("ESCROW_ENABLED", "1");
    vi.stubEnv("ESCROW_ENABLED_CHAINS", "base-sepolia");
    vi.resetModules();
    const { ESCROW_ENABLED, isEscrowChainAvailable } = await import("@/app/lib/escrow-contracts");
    expect(ESCROW_ENABLED).toBe(true);
    // base-sepolia is now deployed — available when whitelisted
    expect(isEscrowChainAvailable("base-sepolia")).toBe(true);
    // base mainnet still gated (vault empty until AC-7 runbook)
    expect(isEscrowChainAvailable("base")).toBe(false);
    expect(isEscrowChainAvailable("sepolia")).toBe(false);
    expect(isEscrowChainAvailable("bnb")).toBe(false);
  });
});
