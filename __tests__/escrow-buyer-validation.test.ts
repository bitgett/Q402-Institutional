/**
 * escrow-buyer-validation.test.ts
 *
 * Verifies the M4 fix: seller/arbiter uniqueness checks use the ACTUAL buyer
 * (the Agent Wallet address when fundFrom != "owner"), not always ownerAddress.
 *
 * Pre-fix behaviour:
 *   - seller == agentWallet was accepted (bug: agent wallet IS the buyer)
 *   - seller == ownerAddress was rejected (bug: owner EOA is NOT the buyer)
 *
 * Post-fix behaviour:
 *   - seller == agentWallet is rejected
 *   - seller == ownerAddress is accepted (owner EOA is the seller, not buyer)
 */
import { describe, it, expect } from "vitest";
import {
  resolveEffectiveBuyer,
  validateSellerVsBuyer,
  validateArbiterVsBuyer,
} from "@/app/lib/escrow-validation";

const OWNER = "0xA000000000000000000000000000000000000001";
const AGENT_WALLET = "0xB000000000000000000000000000000000000002";
const SELLER = "0xC000000000000000000000000000000000000003";

describe("M4: seller validation uses actual buyer, not ownerAddress", () => {
  it("rejects seller == agentWallet and allows seller == ownerAddress when fundFrom = agentWallet", () => {
    const buyer = resolveEffectiveBuyer(OWNER, AGENT_WALLET);
    // agent wallet IS the buyer — seller cannot equal it
    expect(validateSellerVsBuyer(AGENT_WALLET, buyer)).not.toBeNull();
    // owner EOA is NOT the buyer in this config — fine as seller
    expect(validateSellerVsBuyer(OWNER, buyer)).toBeNull();
  });

  it("rejects arbiter == agentWallet and allows arbiter == ownerAddress when fundFrom = agentWallet", () => {
    const buyer = resolveEffectiveBuyer(OWNER, AGENT_WALLET);
    // agent wallet IS the buyer — arbiter cannot equal it
    expect(validateArbiterVsBuyer(AGENT_WALLET, buyer, SELLER)).not.toBeNull();
    // owner EOA is NOT the buyer — valid neutral arbiter candidate
    expect(validateArbiterVsBuyer(OWNER, buyer, SELLER)).toBeNull();
  });
});
