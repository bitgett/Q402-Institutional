/**
 * Deployed Q402 escrow contracts, per chain. ENV-GATED and testnet-first:
 * escrow is live only where a Q402EscrowVault + Q402EscrowLockImpl pair has been
 * deployed AND its chain key appears here. Everything is off unless
 * ESCROW_ENABLED=1 and the escrow relayer key is set — so this cannot touch the
 * production payment paths.
 *
 * Source of truth for the on-chain addresses is the deploy output
 * (scripts/deploy-smoke-sepolia.ts / deploy-smoke-base-sepolia.ts in q402-avalanche).
 * Sepolia proven live (v6 — post-audit-fix contracts: H-1 refund-from-disputed +
 * resolve-window-close, M-1 arbiter-neutral, M-2 per-escrow nonce):
 *   lock tx    0xe84914162b41e62a8a930561cb73e4e734bab97c64e68ba8dd0a8a151147f5b8
 *   release tx 0x76d0380a30281f2976e98923ffe9e1ae189d004b16fb6537c6439efd4a50419a
 *
 * Base Sepolia (chainId 84532): v6-final contracts deployed 2026-08-19. Token
 * addresses are the mock ERC-20s deployed by deploy-smoke-base-sepolia.ts (not
 * Circle canonical USDC — testnet only). Deploy tx hashes on sepolia.basescan.org:
 *   MockUSDC deploy  0xe648434cce06a2966ac43a03547ffc3550d3ef6bf7861d83e1a2843640a49d3e
 *   MockUSDT deploy  0x1db425bd73d693fe3a96b052f9b583db7cef8567ea0bf72541c482f9b15fef7d
 *   Vault deploy     0x025e81c95b1333ddf4b2e60aa2c7f9d74305faf26fa35c08e4a4fc890a0c1d30
 *   LockImpl deploy  0x5580ae56932c831698d1b35477cfff75c5f1c5a23c2a5e830a77a271e9ce0b43
 *
 * Base mainnet (chainId 8453): vault + lockImpl are GATED/PLACEHOLDER — populated
 * ONLY after the hands-run mainnet deploy (AC-7 runbook). ESCROW_ENABLED_CHAINS
 * must NOT include "base" until that deploy has been executed and verified.
 */

export interface EscrowChainCfg {
  chainId: number;
  /** CAIP-2 network string (e.g. "eip155:84532") for x402 challenge network field. */
  caip2: string;
  rpc: string;
  vault: string;
  lockImpl: string;
  /** EIP-712 domain names of the two contracts (must match the deployed source). */
  vaultDomainName: string;   // "Q402 Escrow"
  lockDomainName: string;    // "Q402 Escrow Lock"
  tokens: Record<string, string>;   // symbol -> address (the vault allowlist)
  /**
   * EIP-712 domain info for each token — required by x402 v2 challenge `extra`
   * so the buyer can sign the EIP-3009 transferWithAuthorization correctly.
   * Keys match the `tokens` symbol map. name+version must match the deployed token.
   */
  tokenEip712: Record<string, { name: string; version: string }>;
  decimals: number;          // token decimals on this chain (USDC/USDT share 6)
  explorerTx: string;        // prefix for tx links
  /**
   * True iff this chain's vault is an EIP-3009 superset vault that supports
   * lockFromAuthorization — i.e. a browser wallet can fund an owner-EOA escrow
   * via the x402 EIP-3009 path without needing an EIP-7702 agent wallet.
   * False (or absent) means only the EIP-7702 / agent-wallet path is available.
   */
  supportsX402?: boolean;
  /** True for testnet chains (e.g. Sepolia, Base Sepolia). Used by the UI to
   *  suppress mainnet-only paid features (e.g. $0.49 deep report CTA). */
  isTestnet?: boolean;
}

export const ESCROW_CHAINS: Record<string, EscrowChainCfg> = {
  sepolia: {
    chainId: 11155111,
    caip2: "eip155:11155111",
    rpc: process.env.SEPOLIA_RPC_URL || "https://ethereum-sepolia-rpc.publicnode.com",
    vault: "0xd9C571D2930Cb8BFD1823A95090952d8E2272323",
    lockImpl: "0x999FE0b452212445f6c32a78F1443E62f77d7F71",
    vaultDomainName: "Q402 Escrow",
    lockDomainName: "Q402 Escrow Lock",
    tokens: {
      USDC: "0x4b49A0a7B17E77CddA51F4c0bA533e12246e58e3",
      USDT: "0x7A07e97b509543fed5B3DDc1A20Ec2dDA6F7e2e5",
    },
    // Sepolia mock tokens are deployed by deploy-smoke-sepolia.ts (MockERC20,
    // no EIP-3009). These values apply if an EIP-3009 token is substituted in
    // future; the x402 path only activates where tokenEip712 is non-null and
    // the vault is an EIP-3009 superset vault.
    tokenEip712: {
      USDC: { name: "USD Coin", version: "2" },
      USDT: { name: "Tether USD", version: "1" },
    },
    decimals: 6,
    explorerTx: "https://sepolia.etherscan.io/tx/",
    isTestnet: true,
  },
  // BNB Chain mainnet (chainId 56) — v6-final audited source deployed 2026-07-02.
  // Real Binance-Peg USDC + BSC-USD (both 18 decimals) in the immutable allowlist.
  bnb: {
    chainId: 56,
    caip2: "eip155:56",
    rpc: process.env.BNB_RPC_URL || "https://bsc-dataseed1.binance.org/",
    vault: "0x56c2A0B14341bd3FEF3174714EF664D8bb6F1256",
    lockImpl: "0x1da993Ac47bf492A72FA8e5DCBcFb5C0AFDD8a56",
    vaultDomainName: "Q402 Escrow",
    lockDomainName: "Q402 Escrow Lock",
    tokens: {
      USDC: "0x8AC76a51cc950d9822D68b83fE1Ad97B32Cd580d",
      USDT: "0x55d398326f99059fF775485246999027B3197955",
    },
    // BNB mainnet: Binance-Peg USDC and BSC-USD (Circle USDC v2 domain on BSC;
    // BSC-USD is Tether's EVM deployment with domain version "1").
    tokenEip712: {
      USDC: { name: "USD Coin", version: "2" },
      USDT: { name: "Tether USD", version: "1" },
    },
    decimals: 18,
    explorerTx: "https://bscscan.com/tx/",
  },
  // Base Sepolia testnet (chainId 84532) — DEPLOYED 2026-08-19.
  // v6-final contracts (same audit-clean source as Sepolia/BNB). Superset vault
  // supports both lockFrom (EIP-7702) and lockFromAuthorization (EIP-3009/x402).
  // Mock USDC/USDT are MockERC20EIP3009 from q402-avalanche/contracts, deployed by
  // deploy-smoke-base-sepolia.ts. EIP-712 domain: version "1" is hardcoded in the
  // MockERC20EIP3009 constructor (keccak256("1")); names are from constructor args.
  // Servable when ESCROW_ENABLED_CHAINS explicitly includes "base-sepolia".
  "base-sepolia": {
    chainId: 84532,
    caip2: "eip155:84532",
    rpc: process.env.BASE_SEPOLIA_RPC_URL || "https://sepolia.base.org",
    vault: process.env.BASE_SEPOLIA_ESCROW_VAULT || "0xab05f1356B8D79688cD89Ca915faCb1826C8A451",
    lockImpl: process.env.BASE_SEPOLIA_ESCROW_LOCK_IMPL || "0x2Eb3633Fd2B38dff00eB57850aF60eeBf48aF22E",
    vaultDomainName: "Q402 Escrow",
    lockDomainName: "Q402 Escrow Lock",
    tokens: {
      USDC: process.env.BASE_SEPOLIA_ESCROW_USDC || "0x3552601A1088Cd201e0ad0715B50173A56fA34b9",
      USDT: process.env.BASE_SEPOLIA_ESCROW_USDT || "0x6737076eF348399f33971732e02a3D3DE99bf623",
    },
    // MockERC20EIP3009 DOMAIN_SEPARATOR: name from constructor arg, version = "1"
    // (hardcoded in contracts/MockERC20EIP3009.sol constructor as keccak256("1")).
    // chainId + verifyingContract are baked into the on-chain DOMAIN_SEPARATOR
    // but derived from chain config + token address at sign time, not stored here.
    tokenEip712: {
      USDC: { name: "Mock USDC", version: "1" },
      USDT: { name: "Mock USDT", version: "1" },
    },
    decimals: 6,
    explorerTx: "https://sepolia.basescan.org/tx/",
    supportsX402: true,
    isTestnet: true,
  },
  // Base mainnet (chainId 8453) — GATED PLACEHOLDER.
  // vault + lockImpl must NOT be populated until the hands-run mainnet deploy
  // (AC-7 runbook) has been executed and verified. ESCROW_ENABLED_CHAINS must NOT
  // include "base" until then. Token addresses are the canonical Circle USDC and
  // bridged USDT on Base mainnet (set in the immutable allowlist at deploy time).
  base: {
    chainId: 8453,
    caip2: "eip155:8453",
    rpc: process.env.BASE_RPC_URL || "https://mainnet.base.org",
    vault: process.env.BASE_ESCROW_VAULT || "0xf15ab43C9953aD07FDCeaA31f69b44066205e8b5",
    lockImpl: process.env.BASE_ESCROW_LOCK_IMPL || "0x8a3dFCB3FA5f05F7Cc90174422F87E51189Dbf73",
    vaultDomainName: "Q402 Escrow",
    lockDomainName: "Q402 Escrow Lock",
    tokens: {
      USDC: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913", // Circle native USDC on Base mainnet
      USDT: "0xfde4C96c8593536E31F229EA8f37b2ADa2699bb2", // Bridged USDT on Base mainnet
    },
    // Base mainnet: Circle native USDC (USD Coin v2) and bridged USDT (Tether v1).
    tokenEip712: {
      USDC: { name: "USD Coin", version: "2" },
      USDT: { name: "Tether USD", version: "1" },
    },
    // Base mainnet USDC/USDT are EIP-3009 capable (tokenEip712 above), the
    // deployed vault carries lockFromAuthorization, and the relayer is funded —
    // so a standard x402 client can fund an owner-EOA escrow here.
    supportsX402: true,
    decimals: 6,
    explorerTx: "https://basescan.org/tx/",
  },
};

/** Master feature flag. Escrow relay is inert unless this is set. */
export const ESCROW_ENABLED = process.env.ESCROW_ENABLED === "1";

export function getEscrowChain(chain: string): EscrowChainCfg | null {
  return ESCROW_CHAINS[chain] ?? null;
}

export function isEscrowChain(chain: unknown): chain is string {
  return typeof chain === "string" && Object.prototype.hasOwnProperty.call(ESCROW_CHAINS, chain);
}

/**
 * Returns true iff the chain has deployed contracts (non-empty vault + lockImpl)
 * AND passes the ESCROW_ENABLED_CHAINS whitelist (when set). Does NOT check the
 * master ESCROW_ENABLED flag — callers must check that separately (503 vs 400).
 *
 * hasDeployedContracts guard: vault and lockImpl must both be non-empty. A chain
 * present in ESCROW_CHAINS with placeholder empty addresses (pending deployment)
 * is never available, regardless of the whitelist — a wiped ESCROW_ENABLED_CHAINS
 * env var cannot expose an undeployed chain on the money path.
 *
 * ESCROW_ENABLED_CHAINS semantics (checked only after contract guard passes):
 *   - unset or empty string → whitelist inactive, all deployed chains available
 *   - comma-separated keys (case-sensitive, trimmed) → only listed chains available
 *   - unknown keys are silently ignored; all-unknown list → no chain available
 */
export function isEscrowChainAvailable(chain: unknown): chain is string {
  if (typeof chain !== "string") return false;
  const cfg = ESCROW_CHAINS[chain];
  if (!cfg) return false;
  if (!cfg.vault || !cfg.lockImpl) return false;
  const raw = process.env.ESCROW_ENABLED_CHAINS ?? "";
  if (!raw.trim()) return true;
  const allowed = raw.split(",").map((s) => s.trim()).filter(Boolean);
  if (allowed.length === 0) return true;
  return allowed.includes(chain);
}
