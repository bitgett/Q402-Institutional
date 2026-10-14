/**
 * wallets-view-synthetic-reload.test.ts
 *
 * Source-grep guard for the synthetic EOA reload branch added to
 * app/dashboard/v2/views/WalletsView.tsx (SCA-921).
 *
 * The synthetic EOA branch must:
 *   1. Check isSyntheticEoa BEFORE calling getAuthCreds.
 *   2. Fetch /api/wallet/agentic with NO nonce/sig query params.
 *   3. Use the same response-mapping logic (setWallets, setHasMultichainScope,
 *      setMeta, setActiveId) as the normal EOA path.
 *   4. Return early so getAuthCreds is never reached for synthetic sessions.
 *
 * Also verifies:
 *   - useDashboardIdentity is called before the reload callback definition.
 *   - isSyntheticEoa is included in the useCallback dependency array.
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const WALLETS_VIEW = readFileSync(
  resolve(__dirname, "..", "app", "dashboard", "v2", "views", "WalletsView.tsx"),
  "utf8",
);

describe("WalletsView reload — synthetic EOA branch (SCA-921)", () => {
  it("derives isSyntheticEoa from identity.syntheticOwnerAddress before reload", () => {
    const identityIdx = WALLETS_VIEW.indexOf("const identity = useDashboardIdentity()");
    const reloadIdx = WALLETS_VIEW.indexOf("const reload = useCallback(async ()");
    expect(identityIdx).toBeGreaterThan(-1);
    expect(reloadIdx).toBeGreaterThan(-1);
    // identity must be declared before reload
    expect(identityIdx).toBeLessThan(reloadIdx);
  });

  it("isSyntheticEoa is derived from identity.syntheticOwnerAddress", () => {
    expect(WALLETS_VIEW).toMatch(/identity\.syntheticOwnerAddress/);
    expect(WALLETS_VIEW).toMatch(/isSyntheticEoa/);
  });

  it("synthetic branch fetches /api/wallet/agentic with no nonce/sig params", () => {
    // The synthetic branch must call fetch("/api/wallet/agentic") directly —
    // no URLSearchParams with nonce/sig passed to it.
    const syntheticBranchStart = WALLETS_VIEW.indexOf("if (isSyntheticEoa)");
    expect(syntheticBranchStart).toBeGreaterThan(-1);
    // Grab the synthetic branch block up to the return statement
    const syntheticBranch = WALLETS_VIEW.slice(
      syntheticBranchStart,
      WALLETS_VIEW.indexOf("const auth = await getAuthCreds", syntheticBranchStart),
    );
    expect(syntheticBranch).toMatch(/fetch\(["']\/api\/wallet\/agentic["']\)/);
    // Must not pass nonce or sig
    expect(syntheticBranch).not.toMatch(/nonce/);
    expect(syntheticBranch).not.toMatch(/sig/);
  });

  it("synthetic branch comes BEFORE getAuthCreds call", () => {
    const syntheticBranchIdx = WALLETS_VIEW.indexOf("if (isSyntheticEoa)");
    const getAuthCredsIdx = WALLETS_VIEW.indexOf("const auth = await getAuthCreds(addr, signMessage)");
    expect(syntheticBranchIdx).toBeGreaterThan(-1);
    expect(getAuthCredsIdx).toBeGreaterThan(-1);
    expect(syntheticBranchIdx).toBeLessThan(getAuthCredsIdx);
  });

  it("synthetic branch maps setWallets, setHasMultichainScope, setMeta, setActiveId", () => {
    const syntheticBranchStart = WALLETS_VIEW.indexOf("if (isSyntheticEoa)");
    const syntheticBranch = WALLETS_VIEW.slice(
      syntheticBranchStart,
      WALLETS_VIEW.indexOf("const auth = await getAuthCreds", syntheticBranchStart),
    );
    expect(syntheticBranch).toMatch(/setWallets/);
    expect(syntheticBranch).toMatch(/setHasMultichainScope/);
    expect(syntheticBranch).toMatch(/setMeta/);
    expect(syntheticBranch).toMatch(/setActiveId/);
  });

  it("isSyntheticEoa is in the useCallback dependency array", () => {
    expect(WALLETS_VIEW).toMatch(/\[addr,\s*signMessage,\s*custodialActive,.*isSyntheticEoa\]/);
  });
});
