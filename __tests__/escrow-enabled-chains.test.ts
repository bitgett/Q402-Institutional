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

  // AC-5: whitelist unset → all DEPLOYED chains are available; undeployed are not
  it("AC-5: ESCROW_ENABLED_CHAINS unset → deployed chains (sepolia, bnb) available; undeployed (base-sepolia, base) blocked", async () => {
    vi.stubEnv("ESCROW_ENABLED_CHAINS", "");
    const { isEscrowChainAvailable } = await import("@/app/lib/escrow-contracts");
    expect(isEscrowChainAvailable("sepolia")).toBe(true);
    expect(isEscrowChainAvailable("bnb")).toBe(true);
    // base-sepolia and base have empty vault/lockImpl — blocked by hasDeployedContracts guard
    expect(isEscrowChainAvailable("base-sepolia")).toBe(false);
    expect(isEscrowChainAvailable("base")).toBe(false);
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
  // unset-env + empty vault: whitelist inactive, but empty vault must still block
  it("unset env + empty-vault chain (base-sepolia) → NOT available", async () => {
    vi.stubEnv("ESCROW_ENABLED_CHAINS", "");
    const { isEscrowChainAvailable } = await import("@/app/lib/escrow-contracts");
    expect(isEscrowChainAvailable("base-sepolia")).toBe(false);
  });

  // whitelisted-but-empty: explicit whitelist cannot override missing contracts
  it("whitelisted but empty vault (ESCROW_ENABLED_CHAINS=base-sepolia) → NOT available", async () => {
    vi.stubEnv("ESCROW_ENABLED_CHAINS", "base-sepolia");
    const { isEscrowChainAvailable } = await import("@/app/lib/escrow-contracts");
    expect(isEscrowChainAvailable("base-sepolia")).toBe(false);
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
});

// AC-2 (SCA-446) — Base Sepolia availability + Base mainnet gating
describe("Base Sepolia availability (AC-2 SCA-446)", () => {
  // base-sepolia has empty placeholder vault/lockImpl — blocked by hasDeployedContracts
  // regardless of whitelist. These tests will flip to true once addresses are filled
  // in after the deploy-smoke-base-sepolia.ts run with a funded ESCROW_TESTNET_KEY.
  it("base-sepolia is NOT available when ESCROW_ENABLED_CHAINS includes it (vault still empty placeholder)", async () => {
    vi.stubEnv("ESCROW_ENABLED_CHAINS", "base-sepolia");
    const { isEscrowChainAvailable } = await import("@/app/lib/escrow-contracts");
    expect(isEscrowChainAvailable("base-sepolia")).toBe(false);
  });

  it("base-sepolia is NOT available alongside other chains (vault still empty placeholder)", async () => {
    vi.stubEnv("ESCROW_ENABLED_CHAINS", "sepolia,base-sepolia");
    const { isEscrowChainAvailable } = await import("@/app/lib/escrow-contracts");
    expect(isEscrowChainAvailable("base-sepolia")).toBe(false);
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

  it("base is NOT available even when ESCROW_ENABLED_CHAINS explicitly includes it (vault empty until AC-7 runbook)", async () => {
    // hasDeployedContracts guard blocks base regardless of whitelist until the
    // hands-run mainnet deploy (AC-7 runbook) fills in vault + lockImpl addresses.
    vi.stubEnv("ESCROW_ENABLED_CHAINS", "base");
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

  it("base-sepolia is in ESCROW_CHAINS (config exists)", async () => {
    const { isEscrowChain, getEscrowChain } = await import("@/app/lib/escrow-contracts");
    expect(isEscrowChain("base-sepolia")).toBe(true);
    expect(getEscrowChain("base-sepolia")).not.toBeNull();
    expect(getEscrowChain("base-sepolia")?.chainId).toBe(84532);
    expect(getEscrowChain("base-sepolia")?.explorerTx).toBe("https://sepolia.basescan.org/tx/");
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

  it("ESCROW_ENABLED=1 + base-sepolia in whitelist → base-sepolia NOT available (vault empty), base blocked", async () => {
    vi.stubEnv("ESCROW_ENABLED", "1");
    vi.stubEnv("ESCROW_ENABLED_CHAINS", "base-sepolia");
    vi.resetModules();
    const { ESCROW_ENABLED, isEscrowChainAvailable } = await import("@/app/lib/escrow-contracts");
    expect(ESCROW_ENABLED).toBe(true);
    // base-sepolia blocked by hasDeployedContracts guard (vault still empty placeholder)
    expect(isEscrowChainAvailable("base-sepolia")).toBe(false);
    expect(isEscrowChainAvailable("base")).toBe(false);
    expect(isEscrowChainAvailable("sepolia")).toBe(false);
    expect(isEscrowChainAvailable("bnb")).toBe(false);
  });
});
