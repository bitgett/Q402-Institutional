/**
 * escrow-enabled-chains.test.ts
 *
 * Tests ESCROW_ENABLED_CHAINS whitelist gate (isEscrowChainAvailable) and
 * the master ESCROW_ENABLED flag, covering AC-1, AC-2, AC-5, AC-7.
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

  // AC-5: whitelist unset → all configured chains are available
  it("AC-5: ESCROW_ENABLED_CHAINS unset → sepolia and bnb both available", async () => {
    vi.stubEnv("ESCROW_ENABLED_CHAINS", "");
    const { isEscrowChainAvailable } = await import("@/app/lib/escrow-contracts");
    expect(isEscrowChainAvailable("sepolia")).toBe(true);
    expect(isEscrowChainAvailable("bnb")).toBe(true);
  });

  // AC-6: empty whitelist → same as unset
  it("AC-6: ESCROW_ENABLED_CHAINS='  ' (whitespace only) → both chains available", async () => {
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
});
