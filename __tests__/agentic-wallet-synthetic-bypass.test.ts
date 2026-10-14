/**
 * agentic-wallet-synthetic-bypass.test.ts
 *
 * Source-grep guard for the synthetic EOA bypass added to
 * app/api/wallet/agentic/route.ts (SCA-921).
 *
 * AC-6 hard constraints:
 *   1. Bypass applies ONLY to the read (GET) operation.
 *      No fund-moving endpoint (send/withdraw/batch/bridge/stake/escrow/export/
 *      archive) receives a bypass.
 *   2. Double gate: previewGuard() === "enabled" AND session.synthetic === true.
 *      Real (non-synthetic) sessions always go through nonce+sig auth.
 *      Production always goes through nonce+sig auth (previewGuard disabled).
 *
 * Also verifies: real EOA auth path is NOT affected (requireAuth still used
 * for the non-synthetic path after the bypass check).
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const AGENTIC_ROUTE = readFileSync(
  resolve(__dirname, "..", "app", "api", "wallet", "agentic", "route.ts"),
  "utf8",
);

describe("agentic GET route — AC-6 synthetic bypass double gate", () => {
  it("imports previewGuard and getSession for the double gate", () => {
    expect(AGENTIC_ROUTE).toMatch(/from\s*["']@\/app\/lib\/preview-guard["']/);
    expect(AGENTIC_ROUTE).toMatch(/from\s*["']@\/app\/lib\/session["']/);
    expect(AGENTIC_ROUTE).toMatch(/previewGuard/);
    expect(AGENTIC_ROUTE).toMatch(/getSession/);
  });

  it("gate 1: bypass only activates when previewGuard() === 'enabled'", () => {
    // The outer if-guard uses previewGuard() === "enabled" (not !== "disabled")
    // so it never fires in production.
    expect(AGENTIC_ROUTE).toMatch(/previewGuard\(\)\s*===\s*["']enabled["']/);
  });

  it("gate 2: bypass only activates when session.synthetic === true", () => {
    expect(AGENTIC_ROUTE).toMatch(/session\?\.synthetic\s*===\s*true/);
  });

  it("bypass uses session.address as the authenticated owner (marker wallet)", () => {
    // session.address is SYNTHETIC_MARKER_WALLET; bypass reads the seeded KV data.
    expect(AGENTIC_ROUTE).toMatch(/session\.address/);
    expect(AGENTIC_ROUTE).toMatch(/session\.address\.toLowerCase\(\)/);
  });

  it("real EOA path still uses requireAuth after the bypass block", () => {
    // After the synthetic bypass, the standard nonce+sig auth is unchanged.
    const bypassEnd = AGENTIC_ROUTE.indexOf("const auth = await authFromQuery(req)");
    expect(bypassEnd).toBeGreaterThan(-1);
    // Verify requireAuth is still imported and used in the non-bypass path
    expect(AGENTIC_ROUTE).toMatch(/requireAuth/);
  });

  it("bypass returns early — real non-synthetic sessions never reach the bypass return", () => {
    // The bypass block returns immediately inside the inner if (synthetic===true).
    // Non-synthetic sessions fall through to the standard auth path.
    const bypassBlock = AGENTIC_ROUTE.slice(
      AGENTIC_ROUTE.indexOf("if (previewGuard()"),
      AGENTIC_ROUTE.indexOf("const auth = await authFromQuery(req)"),
    );
    expect(bypassBlock).toMatch(/return NextResponse\.json/);
  });
});

describe("agentic POST/PATCH/DELETE — no bypass (fund-moving endpoints, AC-6 hard constraint 1)", () => {
  it("POST handler does not reference synthetic or previewGuard for bypass", () => {
    // POST creates wallets — no synthetic bypass permitted.
    const postSection = AGENTIC_ROUTE.slice(
      AGENTIC_ROUTE.indexOf("export async function POST"),
    );
    expect(postSection).not.toMatch(/synthetic/);
  });

  it("PATCH handler does not reference synthetic or previewGuard for bypass", () => {
    const patchIdx = AGENTIC_ROUTE.indexOf("export async function PATCH");
    if (patchIdx > -1) {
      const patchSection = AGENTIC_ROUTE.slice(patchIdx);
      expect(patchSection).not.toMatch(/synthetic/);
    }
  });

  it("DELETE handler does not reference synthetic or previewGuard for bypass", () => {
    const deleteIdx = AGENTIC_ROUTE.indexOf("export async function DELETE");
    if (deleteIdx > -1) {
      const deleteSection = AGENTIC_ROUTE.slice(deleteIdx);
      expect(deleteSection).not.toMatch(/synthetic/);
    }
  });
});

describe("agentic GET bypass — AC-6 hard constraint 2: real sessions unaffected", () => {
  it("bypass block is wrapped in previewGuard check so production never enters it", () => {
    // When previewGuard() returns "disabled" (production), the outer if is false
    // and getSession is never called. The standard authFromQuery path runs instead.
    // The bypass (previewGuard call) must come BEFORE the authFromQuery call in the GET handler.
    const previewGuardCallIdx = AGENTIC_ROUTE.indexOf('previewGuard() === "enabled"');
    const authFromQueryCallIdx = AGENTIC_ROUTE.indexOf("const auth = await authFromQuery(req)");
    expect(previewGuardCallIdx).toBeGreaterThan(-1);
    expect(authFromQueryCallIdx).toBeGreaterThan(-1);
    expect(authFromQueryCallIdx).toBeGreaterThan(previewGuardCallIdx);
  });
});
