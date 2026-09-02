import { NextResponse } from "next/server";
import { ESCROW_ENABLED, ESCROW_CHAINS, isEscrowChainAvailable } from "@/app/lib/escrow-contracts";

/**
 * GET /api/escrow/chains
 *
 * Returns the set of currently enabled escrow chains with their display
 * metadata. Used by the frontend to build chain dropdowns without
 * hardcoding any chain names or explorer URLs.
 *
 * Response is intentionally minimal — only the fields the UI needs:
 *   key          the internal chain key (e.g. "bnb", "base-sepolia")
 *   name         human-readable display name
 *   chainId      EVM chain id, for wallet_switchEthereumChain
 *   explorerTx   tx-hash URL prefix (append the hash to get a working link)
 *   supportsX402 true iff browser wallets can fund owner-EOA escrows via
 *                the EIP-3009 / x402 path (no agent wallet required)
 *   rpc          public RPC URL, for wallet_addEthereumChain on unknown chains
 *   isTestnet    true for testnet chains; used by the UI to suppress mainnet-only
 *                paid features (e.g. $0.49 deep report CTA)
 */
export const runtime = "nodejs";

const CHAIN_DISPLAY_NAMES: Record<string, string> = {
  bnb: "BNB Chain",
  sepolia: "Sepolia",
  "base-sepolia": "Base Sepolia",
  base: "Base",
};

function chainDisplayName(key: string): string {
  return CHAIN_DISPLAY_NAMES[key] ?? key;
}

export async function GET() {
  if (!ESCROW_ENABLED) {
    return NextResponse.json({ chains: [] });
  }

  const chains = Object.entries(ESCROW_CHAINS)
    .filter(([key]) => isEscrowChainAvailable(key))
    .map(([key, cfg]) => ({
      key,
      name: chainDisplayName(key),
      chainId: cfg.chainId,
      explorerTx: cfg.explorerTx,
      supportsX402: !!cfg.supportsX402,
      rpc: cfg.rpc,
      isTestnet: !!cfg.isTestnet,
    }));

  return NextResponse.json({ chains });
}
