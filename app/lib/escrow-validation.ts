/**
 * Pure validation helpers for the escrow creation form.
 *
 * M4 fix: comparisons are made against the ACTUAL buyer (effectiveBuyer),
 * which is the Agent Wallet address when funding from one and ownerAddress
 * when the owner funds directly. Previously, all checks used ownerAddress
 * unconditionally, causing:
 *   - false rejections: seller == ownerAddress blocked when agent wallet is buyer
 *   - missed rejections: seller == agentWallet passed when agent wallet is buyer
 */

/** Resolve the effective buyer address from the "Fund from" selector state. */
export function resolveEffectiveBuyer(ownerAddress: string | null, fundFrom: string): string | null {
  return fundFrom !== "owner" ? fundFrom : ownerAddress;
}

/**
 * Validate that the seller address differs from the actual buyer.
 * Returns an error string, or null if valid.
 */
export function validateSellerVsBuyer(seller: string, effectiveBuyer: string | null): string | null {
  if (!effectiveBuyer || !seller) return null;
  if (seller.toLowerCase() === effectiveBuyer.toLowerCase()) {
    return "Seller must differ from you (the buyer).";
  }
  return null;
}

/**
 * Validate that the arbiter is neutral — neither the buyer nor the seller.
 * Returns an error string, or null if valid.
 */
export function validateArbiterVsBuyer(arbiter: string, effectiveBuyer: string | null, seller: string): string | null {
  if (!arbiter) return null;
  const a = arbiter.toLowerCase();
  if (effectiveBuyer && a === effectiveBuyer.toLowerCase()) {
    return "Arbiter must be a neutral third party (not buyer or seller).";
  }
  if (seller && a === seller.toLowerCase()) {
    return "Arbiter must be a neutral third party (not buyer or seller).";
  }
  return null;
}
