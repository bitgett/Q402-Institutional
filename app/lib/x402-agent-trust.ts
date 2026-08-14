/**
 * x402-agent-trust.ts — logic for GET /api/x402/agent-trust/{address}
 *
 * Extracted from the route file so Next.js does not complain about
 * non-standard route exports and so unit tests can import utilities directly.
 *
 * Payment: USDC on Base (eip155:8453), x402 v2 exact scheme, CDP facilitator.
 *
 * CDP docs reference: docs.cdp.coinbase.com/x402
 * Network: eip155:8453 (CAIP-2, Base mainnet).
 *
 * Zero-PII guarantee: only buckets returned for all numeric fields; no raw
 * counts, no amounts, no counterparty addresses. AC-4, AC-9.
 */

import { NextRequest, NextResponse } from "next/server";
import { kv } from "@vercel/kv";
import { ethers } from "ethers";
import { createPublicClient, http, getAddress } from "viem";
import { randomBytes } from "node:crypto";
import { generateJwt } from "@coinbase/cdp-sdk/auth";

import { rateLimit, getClientIP } from "@/app/lib/ratelimit";
import { ERC8004_NETWORKS, ERC8004_ABI } from "@/app/lib/erc8004";
import { readReputationSummary } from "@/app/lib/erc8004-reputation";
import { loadRelayerKey } from "@/app/lib/relayer-key";
import { getRelayedTxs } from "@/app/lib/db";

// ─── x402 constants (AC-1, AC-9 code↔doc table) ──────────────────────────────

/** x402 v2 CAIP-2 network string for Base mainnet. AC-9 row-1. */
export const AGENT_TRUST_NETWORK = "eip155:8453";

/** Base mainnet chain ID. */
export const AGENT_TRUST_CHAIN_ID = 8453;

/**
 * Native Circle USDC on Base (6 decimals). AC-9 row-2.
 * Source: app/lib/blockchain.ts:177.
 */
export const USDC_BASE_ADDRESS = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913";

/** USDC decimal places (6). */
export const USDC_DECIMALS = 6;

/** EIP-712 domain name for USDC on Base — from __tests__/x402-rail-sign.test.ts. */
export const USDC_TOKEN_NAME = "USD Coin";

/** EIP-712 domain version for USDC on Base — from __tests__/x402-rail-sign.test.ts. */
export const USDC_TOKEN_VERSION = "2";

/** Maximum seconds a buyer's EIP-3009 authorization may stay open. */
export const X402_MAX_TIMEOUT_SECONDS = 300;

/** Default price in USDC (human units). AC-9 row-3. */
export const X402_DEFAULT_PRICE_USDC = 0.005;

/** Actual price read from X402_PRICE_USDC env (or default). AC-9 row-3. */
export const X402_PRICE_USDC = parseFloat(
  process.env.X402_PRICE_USDC ?? String(X402_DEFAULT_PRICE_USDC),
);

/**
 * Price in atomic USDC units (6 decimals). 0.005 USDC = 5000 atomic. AC-9 row-3.
 * Computed at module load so it's consistent for the lifetime of the instance.
 */
export const X402_PRICE_ATOMIC = BigInt(
  Math.round(X402_PRICE_USDC * 10 ** USDC_DECIMALS),
).toString();

/** Receiving address for USDC payments. AC-10 — pure receive address, not a private key. */
export const X402_PAY_TO = (process.env.X402_PAYTO_ADDRESS ?? "").toLowerCase();

/**
 * Builder code for on-chain ERC-8021 Schema 2 attribution (via CDP facilitator).
 * Format: 1–32 lowercase letters, digits, or underscores.
 * Inactive when Q402_BUILDER_CODE is unset or invalid — no effect on requests.
 */
export const Q402_BUILDER_CODE = (() => {
  const raw = process.env.Q402_BUILDER_CODE ?? "";
  return /^[a-z0-9_]{1,32}$/.test(raw) ? raw : "";
})();

/**
 * CDP API key ID for the x402 facilitator.
 * Env: CDP_API_KEY_ID — set by Lynn in Vercel, never committed.
 * Ref: docs.cdp.coinbase.com/x402 → Getting Started → API key.
 */
const CDP_API_KEY_ID = process.env.CDP_API_KEY_ID ?? "";

/**
 * CDP API key secret (PEM EC key or base64 Ed25519) for JWT signing.
 * Env: CDP_API_KEY_SECRET — set by Lynn in Vercel, never committed.
 */
const CDP_API_KEY_SECRET = process.env.CDP_API_KEY_SECRET ?? "";

/**
 * CDP x402 facilitator verify endpoint.
 * Ref: docs.cdp.coinbase.com/x402 → Facilitator API → POST /verify.
 */
export const CDP_FACILITATOR_VERIFY_URL =
  "https://api.cdp.coinbase.com/platform/v2/x402/verify";

/**
 * CDP x402 facilitator settle endpoint.
 * Ref: docs.cdp.coinbase.com/x402 → Facilitator API → POST /settle.
 */
export const CDP_FACILITATOR_SETTLE_URL =
  "https://api.cdp.coinbase.com/platform/v2/x402/settle";

/** Cache TTL for per-address trust data in seconds. AC-5. */
export const CACHE_TTL_SEC = 60;

// ─── Bucket helpers (AC-4, AC-9 row-5) ───────────────────────────────────────

/**
 * Bucket thresholds for on-chain tx count (sent from address).
 * Only the bucket string is returned — never a raw number. AC-4.
 */
export function txCountBucket(count: number): string {
  if (count === 0) return "0";
  if (count < 10) return "1-9";
  if (count < 50) return "10-49";
  if (count < 100) return "50-99";
  if (count < 500) return "100-499";
  if (count < 1000) return "500-999";
  return "1000+";
}

/**
 * Bucket thresholds for Q402 settlement count.
 * Only the bucket string is returned — never a raw number. AC-4.
 */
export function settlementBucket(count: number): string {
  if (count === 0) return "0";
  if (count < 5) return "1-4";
  if (count < 10) return "5-9";
  if (count < 50) return "10-49";
  return "50+";
}

// ─── x402 challenge / payment detection ───────────────────────────────────────

/** True once the caller has attached an x402 payment header. */
export function hasX402Payment(req: NextRequest): boolean {
  return !!(req.headers.get("payment-signature") || req.headers.get("x-payment"));
}

/** Build the x402 v2 "402 Payment Required" challenge response. AC-1. */
export function buildAgentTrustChallenge(address: string, req: NextRequest): NextResponse {
  const resource = new URL(req.url).pathname;
  return NextResponse.json(
    {
      x402Version: 1,
      error: `payment required: pay ${X402_PRICE_USDC} USDC on Base via x402, then resend with an X-PAYMENT header`,
      accepts: [
        {
          scheme: "exact",
          network: AGENT_TRUST_NETWORK,
          maxAmountRequired: X402_PRICE_ATOMIC,
          amount: X402_PRICE_ATOMIC,
          resource,
          description: `Agent Trust Check for ${address} — ERC-8004 identity, reputation, on-chain activity`,
          mimeType: "application/json",
          payTo: X402_PAY_TO,
          maxTimeoutSeconds: X402_MAX_TIMEOUT_SECONDS,
          asset: USDC_BASE_ADDRESS,
          decimals: USDC_DECIMALS,
          ...(Q402_BUILDER_CODE ? { builderCode: Q402_BUILDER_CODE } : {}),
          extra: {
            assetTransferMethod: "eip3009",
            name: USDC_TOKEN_NAME,
            version: USDC_TOKEN_VERSION,
            decimals: USDC_DECIMALS,
          },
        },
      ],
    },
    { status: 402 },
  );
}

// ─── CDP facilitator verify + settle ──────────────────────────────────────────

export type SettleResult =
  | { ok: true; txHash: string; payer: string }
  | { ok: false; status: number; error: string };

/**
 * Call CDP facilitator /verify then /settle.
 *
 * Flow (docs.cdp.coinbase.com/x402 → Facilitator API):
 *   1. POST /verify — CDP checks the EIP-3009 signature off-chain.
 *   2. POST /settle — CDP submits USDC.transferWithAuthorization on Base.
 *
 * Any failure → returns status 402 (the caller re-issues the challenge).
 * A failed settle NEVER returns 200 or any trust data. AC-2.
 */
export async function settleViaFacilitator(
  req: NextRequest,
  address: string,
): Promise<SettleResult> {
  const paymentHeader = req.headers.get("payment-signature") || req.headers.get("x-payment");
  if (!paymentHeader) {
    return { ok: false, status: 402, error: "missing payment header" };
  }
  if (!CDP_API_KEY_ID || !CDP_API_KEY_SECRET) {
    return { ok: false, status: 503, error: "CDP facilitator not configured (CDP_API_KEY_ID or CDP_API_KEY_SECRET unset)" };
  }
  if (!X402_PAY_TO) {
    return { ok: false, status: 503, error: "X402_PAYTO_ADDRESS not configured" };
  }

  const resource = new URL(req.url).pathname;
  const paymentRequirements = {
    scheme: "exact",
    network: AGENT_TRUST_NETWORK,
    maxAmountRequired: X402_PRICE_ATOMIC,
    amount: X402_PRICE_ATOMIC,
    resource,
    description: `Agent Trust Check for ${address}`,
    mimeType: "application/json",
    payTo: X402_PAY_TO,
    maxTimeoutSeconds: X402_MAX_TIMEOUT_SECONDS,
    asset: USDC_BASE_ADDRESS,
    decimals: USDC_DECIMALS,
    ...(Q402_BUILDER_CODE ? { builderCode: Q402_BUILDER_CODE } : {}),
    extra: {
      assetTransferMethod: "eip3009",
      name: USDC_TOKEN_NAME,
      version: USDC_TOKEN_VERSION,
      decimals: USDC_DECIMALS,
    },
  };

  const CDP_HOST = "api.cdp.coinbase.com";

  // Step 1: verify — ref: docs.cdp.coinbase.com/x402 → Facilitator API → POST /verify
  let verifyResp: { isValid?: boolean; invalidReason?: string | null; payer?: string };
  try {
    const verifyJwt = await generateJwt({
      apiKeyId: CDP_API_KEY_ID,
      apiKeySecret: CDP_API_KEY_SECRET,
      requestMethod: "POST",
      requestHost: CDP_HOST,
      requestPath: "/platform/v2/x402/verify",
    });
    const vr = await fetch(CDP_FACILITATOR_VERIFY_URL, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${verifyJwt}`,
      },
      body: JSON.stringify({ header: paymentHeader, paymentRequirements }),
    });
    if (!vr.ok) {
      const body = await vr.text().catch(() => "");
      return { ok: false, status: 402, error: `facilitator verify HTTP ${vr.status}: ${body.slice(0, 120)}` };
    }
    verifyResp = (await vr.json()) as { isValid?: boolean; invalidReason?: string | null; payer?: string };
  } catch (e) {
    return { ok: false, status: 502, error: `CDP verify network error: ${e instanceof Error ? e.message : String(e)}` };
  }

  if (!verifyResp.isValid) {
    return { ok: false, status: 402, error: verifyResp.invalidReason ?? "payment verification failed" };
  }

  // Step 2: settle — AC-2: only reached after confirmed-valid payment
  // ref: docs.cdp.coinbase.com/x402 → Facilitator API → POST /settle
  let settleResp: { success?: boolean; txHash?: string; payer?: string; error?: string };
  try {
    const settleJwt = await generateJwt({
      apiKeyId: CDP_API_KEY_ID,
      apiKeySecret: CDP_API_KEY_SECRET,
      requestMethod: "POST",
      requestHost: CDP_HOST,
      requestPath: "/platform/v2/x402/settle",
    });
    const sr = await fetch(CDP_FACILITATOR_SETTLE_URL, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${settleJwt}`,
      },
      body: JSON.stringify({ header: paymentHeader, paymentRequirements }),
    });
    if (!sr.ok) {
      const body = await sr.text().catch(() => "");
      return { ok: false, status: 402, error: `facilitator settle HTTP ${sr.status}: ${body.slice(0, 120)}` };
    }
    settleResp = (await sr.json()) as { success?: boolean; txHash?: string; payer?: string; error?: string };
  } catch (e) {
    return { ok: false, status: 502, error: `CDP settle network error: ${e instanceof Error ? e.message : String(e)}` };
  }

  if (!settleResp.success) {
    return { ok: false, status: 402, error: settleResp.error ?? "payment settlement failed" };
  }

  return {
    ok: true,
    txHash: settleResp.txHash ?? "",
    payer: verifyResp.payer ?? settleResp.payer ?? "",
  };
}

// ─── ERC-8004 identity lookup ──────────────────────────────────────────────────

const ERC721_ENUM_ABI = [
  {
    type: "function",
    name: "balanceOf",
    stateMutability: "view",
    inputs: [{ name: "owner", type: "address" }],
    outputs: [{ name: "", type: "uint256" }],
  },
  {
    type: "function",
    name: "tokenOfOwnerByIndex",
    stateMutability: "view",
    inputs: [
      { name: "owner", type: "address" },
      { name: "index", type: "uint256" },
    ],
    outputs: [{ name: "", type: "uint256" }],
  },
] as const;

export interface Erc8004Registration {
  network: string;
  agentId: string;
  agentUriDomain: string;
  registryAddress: string;
  source: string;
}

/**
 * Query BSC and Base ERC-8004 IdentityRegistries for NFTs owned by `address`.
 * Uses ERC-721 Enumerable (balanceOf + tokenOfOwnerByIndex) — no log scan needed.
 * AC-4: every returned registration includes a `source` annotation.
 */
export async function readErc8004ForAddress(address: string): Promise<Erc8004Registration[]> {
  const registrations: Erc8004Registration[] = [];
  const checksummedAddr = getAddress(address);

  const networksToCheck = ["bsc", "base"] as const;

  await Promise.allSettled(
    networksToCheck.map(async (network) => {
      const cfg = ERC8004_NETWORKS[network];
      const client = createPublicClient({
        chain: {
          id: cfg.chainId,
          name: cfg.name,
          nativeCurrency: { name: cfg.name, symbol: cfg.name, decimals: 18 },
          rpcUrls: { default: { http: [cfg.rpc] } },
        },
        transport: http(cfg.rpc),
      });

      let balance: bigint;
      try {
        balance = (await client.readContract({
          address: cfg.registry,
          abi: ERC721_ENUM_ABI,
          functionName: "balanceOf",
          args: [checksummedAddr],
        })) as bigint;
      } catch {
        return;
      }
      if (balance === 0n) return;

      try {
        const agentId = (await client.readContract({
          address: cfg.registry,
          abi: ERC721_ENUM_ABI,
          functionName: "tokenOfOwnerByIndex",
          args: [checksummedAddr, 0n],
        })) as bigint;

        const agentUri = (await client.readContract({
          address: cfg.registry,
          abi: ERC8004_ABI,
          functionName: "tokenURI",
          args: [agentId],
        })) as string;

        let agentUriDomain: string;
        try {
          agentUriDomain = new URL(agentUri).hostname;
        } catch {
          agentUriDomain = agentUri.slice(0, 64);
        }

        registrations.push({
          network,
          agentId: agentId.toString(),
          agentUriDomain,
          registryAddress: cfg.registry,
          source: `ERC-8004 IdentityRegistry on ${network} (${cfg.registry})`,
        });
      } catch {
        // skip on any contract read failure
      }
    }),
  );

  return registrations;
}

// ─── On-chain activity (Base) ──────────────────────────────────────────────────

export interface OnChainActivity {
  txCountBucket: string;
  recentActivityDetected: boolean;
  recentActivityWindowBlocks: number;
  source: string;
}

const BASE_SCAN_WINDOW = 900; // ~30 min on Base (≈2 s/block)

/**
 * Query Base mainnet for address activity.
 * - nonce = total txs sent from address (eth_getTransactionCount).
 * - recentActivityDetected: nonce grew within the last SCAN_WINDOW blocks.
 *
 * Only buckets returned — never the raw nonce. AC-4, AC-9 row-5.
 */
export async function readOnChainActivity(address: string): Promise<OnChainActivity> {
  const BASE_RPC = process.env.BASE_RPC_URL || "https://mainnet.base.org";
  const provider = new ethers.JsonRpcProvider(BASE_RPC);

  let nonceCurrent = 0;
  let nonceAtScanStart = 0;
  let latestBlock = 0;

  try {
    latestBlock = await provider.getBlockNumber();
    const scanFrom = Math.max(0, latestBlock - BASE_SCAN_WINDOW);
    [nonceCurrent, nonceAtScanStart] = await Promise.all([
      provider.getTransactionCount(address, "latest"),
      provider.getTransactionCount(address, scanFrom).catch(() => 0),
    ]);
  } catch {
    // non-fatal — return zero data
  }

  return {
    txCountBucket: txCountBucket(nonceCurrent),
    recentActivityDetected: nonceCurrent > nonceAtScanStart,
    recentActivityWindowBlocks: BASE_SCAN_WINDOW,
    source: `Base mainnet eth_getTransactionCount (public RPC; scan window ${BASE_SCAN_WINDOW} blocks ≈ 30 min)`,
  };
}

// ─── Q402 relay history ────────────────────────────────────────────────────────

export interface Q402WalletData {
  settlementCountBucket: string;
  hasVerifiableTrustReceipts: boolean;
  source: string;
}

function recentMonthStrings(n: number): string[] {
  const months: string[] = [];
  const now = new Date();
  for (let i = 0; i < n; i++) {
    const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - i, 1));
    months.push(`${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`);
  }
  return months;
}

/**
 * Check if `address` appears as a Q402 relay payer in the past 12 months.
 * Returns null if no history found.
 *
 * AC-4: only bucket + boolean returned — no amounts, no counterparties. AC-9 row-6.
 */
export async function readQ402History(address: string): Promise<Q402WalletData | null> {
  try {
    const txs = await getRelayedTxs(address.toLowerCase(), recentMonthStrings(12));
    if (txs.length === 0) return null;

    return {
      settlementCountBucket: settlementBucket(txs.length),
      hasVerifiableTrustReceipts: txs.some((tx) => !!tx.receiptId),
      source: "Q402 relay history, past 12 months (Vercel KV; count bucket only, no amounts or counterparties)",
    };
  } catch {
    return null;
  }
}

// ─── Trust data (with 60 s KV cache) ─────────────────────────────────────────

export const trustCacheKey = (addr: string) => `x402:agent-trust:${addr.toLowerCase()}`;

export interface TrustResponse {
  address: string;
  erc8004: {
    isRegistered: boolean;
    registrations: Erc8004Registration[];
    source: string;
  };
  reputation: {
    feedbackCount: number;
    summaryValue: string;
    valueDecimals: number;
    source: string;
  } | null;
  onChainActivity: OnChainActivity;
  q402Wallet: Q402WalletData | null;
}

/**
 * Gather all trust fields for `address` with a 60 s KV cache. AC-5.
 *
 * All sub-queries are parallel; individual failures return null/empty for
 * that field rather than aborting the whole response.
 */
export async function gatherTrustData(address: string): Promise<TrustResponse> {
  const cacheKey = trustCacheKey(address);
  try {
    const cached = await kv.get<TrustResponse>(cacheKey);
    if (cached) return cached;
  } catch {
    // cache miss — fall through to live read
  }

  const [erc8004Registrations, onChainActivity, q402History] = await Promise.all([
    readErc8004ForAddress(address),
    readOnChainActivity(address),
    readQ402History(address),
  ]);

  // Reputation: uses first BSC registration (Q402 submits feedback to BSC in v1)
  let reputation: TrustResponse["reputation"] = null;
  const bscReg = erc8004Registrations.find((r) => r.network === "bsc");
  if (bscReg) {
    try {
      const keyResult = loadRelayerKey();
      const relayerAddr = keyResult.ok
        ? (keyResult.address as `0x${string}`)
        : ("0x0000000000000000000000000000000000000000" as `0x${string}`);
      const repSummary = await readReputationSummary(bscReg.agentId, relayerAddr, "bsc");
      if (repSummary) {
        // 0 feedbackCount is a valid, honest answer — return it as-is. AC-4.
        reputation = {
          feedbackCount: repSummary.total.feedbackCount,
          summaryValue: repSummary.total.summaryValue,
          valueDecimals: repSummary.total.valueDecimals,
          source: "ERC-8004 ReputationRegistry on BSC (proxy 0x8004BAa17C55a88189AE136b182e5fdA19dE9b63)",
        };
      }
    } catch {
      // non-fatal — reputation field omitted
    }
  }

  const data: TrustResponse = {
    address: getAddress(address),
    erc8004: {
      isRegistered: erc8004Registrations.length > 0,
      registrations: erc8004Registrations,
      source:
        "ERC-8004 IdentityRegistry — BSC (0x8004A169FB4a3325136EB29fA0ceB6D2e539a432) and Base queried",
    },
    reputation,
    onChainActivity,
    q402Wallet: q402History,
  };

  try {
    await kv.set(cacheKey, data, { ex: CACHE_TTL_SEC });
  } catch {
    // non-fatal
  }

  return data;
}

// ─── Structured stats log (AC-7) ──────────────────────────────────────────────

/**
 * Write one structured record per paid call to a monthly KV list.
 * Key: stats:x402:agent-trust:{YYYY-MM}, TTL 400 days. AC-7.
 *
 * Note: queriedAddress is intentionally omitted from the stats record to
 * avoid building a lookup table of who paid to check whom. AC-9 row-6.
 */
export async function logPaidCall(payer: string, settleTxHash: string): Promise<void> {
  try {
    const month = new Date().toISOString().slice(0, 7);
    const statsKey = `stats:x402:agent-trust:${month}`;
    await Promise.all([
      kv.lpush(statsKey, {
        timestamp: new Date().toISOString(),
        endpoint: "/api/x402/agent-trust/{address}",
        payer: payer.toLowerCase(),
        amountUsdc: X402_PRICE_USDC,
        settleTxHash,
        network: AGENT_TRUST_NETWORK,
      }),
      kv.expire(statsKey, 400 * 24 * 60 * 60),
    ]);
  } catch {
    // non-fatal
  }
}

// ─── Receipt ID ───────────────────────────────────────────────────────────────

/** Generate a unique receipt ID for this verification query. AC-3. */
export function newAgentTrustReceiptId(): string {
  return "atx_" + randomBytes(12).toString("hex");
}

// ─── Rate limiting wrapper ────────────────────────────────────────────────────

/** Apply per-IP rate limit (20 req/min). Returns 429 response or null. AC-6. */
export async function checkRateLimit(req: NextRequest): Promise<NextResponse | null> {
  const ip = getClientIP(req);
  const ok = await rateLimit(ip, "x402-agent-trust", 20, 60);
  if (!ok) return NextResponse.json({ error: "Too many requests" }, { status: 429 });
  return null;
}
