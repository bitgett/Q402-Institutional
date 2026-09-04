/**
 * escrow-risk-upsell-testnet.test.ts — AC-4 (SCA-605)
 *
 * Verifies the data-driven testnet gate that suppresses the $0.49 deep-report
 * CTA on testnets.  The UI reads `isTestnet` from the /api/escrow/chains
 * response, which derives it from ESCROW_CHAINS[chain].isTestnet.  Testing the
 * source data here is the canonical proxy for the display behaviour (AC-1/AC-2).
 *
 * AC-1: testnet chains (base-sepolia, sepolia) expose isTestnet=true
 *       → RiskUpsellBanner hides the paid CTA and promotes "Proceed anyway"
 * AC-2: mainnet chain (bnb) has isTestnet falsy
 *       → RiskUpsellBanner shows the paid CTA unchanged
 */
import { describe, it, expect } from "vitest";
import { ESCROW_CHAINS } from "@/app/lib/escrow-contracts";

describe("isTestnet field on ESCROW_CHAINS (AC-4 SCA-605)", () => {
  it("AC-1: testnet chains have isTestnet=true — suppresses paid CTA on testnets", () => {
    expect(ESCROW_CHAINS["base-sepolia"].isTestnet).toBe(true);
    expect(ESCROW_CHAINS["sepolia"].isTestnet).toBe(true);
  });

  it("AC-2: mainnet chain bnb has isTestnet falsy — paid CTA unchanged on mainnet", () => {
    expect(ESCROW_CHAINS["bnb"].isTestnet).toBeFalsy();
  });
});
