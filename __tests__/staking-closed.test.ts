import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { QUACK_NEW_STAKING_OPEN } from "../app/lib/feature-flags";

const read = (p: string) => readFileSync(resolve(__dirname, "..", p), "utf8");

describe("new Q staking is closed (Quack AI stopped it at the contract)", () => {
  it("flag is off", () => {
    expect(QUACK_NEW_STAKING_OPEN).toBe(false);
  });
  it("API refuses action stake before signing anything", () => {
    const src = read("app/api/wallet/agentic/stake/route.ts");
    const gate = src.indexOf("STAKING_CLOSED");
    expect(gate).toBeGreaterThan(-1);
    expect(gate).toBeLessThan(src.indexOf("requireIntentAuth({"));
  });
  it("modal hides the stake form while closed", () => {
    const src = read("app/dashboard/components/AgenticWalletStakeModal.tsx");
    expect(src).toContain("QUACK_NEW_STAKING_OPEN && mode === \"stake\"");
    expect(src).toContain("New staking has ended");
  });
});
