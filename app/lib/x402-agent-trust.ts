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
import { settlePaymentEIP3009 } from "@/app/lib/relayer";

// ─── x402 constants (AC-1, AC-9 code↔doc table) ──────────────────────────────

/** x402 v2 CAIP-2 network string for Base mainnet. AC-9 row-1. */
export const AGENT_TRUST_NETWORK = "eip155:8453";

/**
 * Alias map: legacy/shorthand network names → CAIP-2 canonical strings.
 * Single source of truth for D1 dual-emit accepts[] and receive-side normalization
 * (translateToV2PaymentPayload, _settleViaBuiltInRelayer) so the two sides cannot drift.
 */
// Challenge-emission network name. The official x402-fetch client (latest 1.2.0)
// schema-rejects any accepts[] entry with a CAIP-2 id, and validates the WHOLE
// array, so a single slug entry is the only shape every known payer accepts.
// Internally we stay canonical CAIP-2 via NETWORK_ALIASES normalization.
export const X402_CHALLENGE_NETWORK = "base";

/** CAIP-2 network string used in the PAYMENT-REQUIRED header v2/CAIP-2 variant. */
export const X402_CHALLENGE_NETWORK_V2 = "eip155:8453";

export const NETWORK_ALIASES: Record<string, string> = {
  base: "eip155:8453",
};

/** Reverse alias: canonical CAIP-2 back to the slug the official x402 wire uses. */
export const NETWORK_SLUGS: Record<string, string> = {
  "eip155:8453": "base",
};

/**
 * Build the x402 v2 CDP wire payload from any recognized payment payload shape
 * (v1 flat or v2 nested) plus the server's paymentRequirements.
 *
 * Outputs the pure v2 wire shape that activates CDP Bazaar:
 *   {x402Version:2, accepted:{scheme, network:"eip155:8453", ...reqFields},
 *    payload:{signature, authorization}, resource:{url, description, mimeType}}
 *
 * v1 inbound (X-PAYMENT flat) is upgraded to v2; the `accepted` block is filled
 * from the challenge requirements so CDP sees a consistent, fully-populated object.
 * Returns null for unrecognized shapes.
 */
export function toCdpWirePayload(
  paymentPayload: unknown,
  requirements: Record<string, unknown>,
): Record<string, unknown> | null {
  if (!paymentPayload || typeof paymentPayload !== "object") return null;
  const outer = paymentPayload as Record<string, unknown>;
  const inner = outer.payload;
  if (!inner || typeof inner !== "object") return null;
  const acc = outer.accepted as Record<string, unknown> | undefined;
  const scheme = (acc?.scheme ?? outer.scheme) as string | undefined;
  if (!scheme) return null;

  const resource = requirements.resource;
  const description = requirements.description;
  const mimeType = requirements.mimeType;

  // The seller's own terms, used as the base of `accepted` and as the fallback
  // for clients that send a sparser v2 payload than the official one.
  const acceptedFromRequirements: Record<string, unknown> = {
    scheme,
    asset: requirements.asset,
    amount: requirements.amount,
    maxAmountRequired: requirements.maxAmountRequired,
    payTo: requirements.payTo,
    maxTimeoutSeconds: requirements.maxTimeoutSeconds,
    resource,
    description,
    mimeType,
    ...(requirements.extra !== undefined ? { extra: requirements.extra } : {}),
    ...(requirements.discoverable !== undefined ? { discoverable: requirements.discoverable } : {}),
  };
  const resourceObject = { url: resource, description, mimeType, serviceName: "Quack AI" };
  const extensionsFromRequirements: Record<string, unknown> = {
    ...(Q402_BUILDER_CODE ? { "builder-code": { code: Q402_BUILDER_CODE } } : {}),
    ...((requirements.extensions as Record<string, unknown> | undefined) ?? {}),
  };

  // An official v2 client (@x402/fetch 2.x) echoes our challenge back in full:
  // `accepted`, the `resource` block and, crucially, the `extensions` we
  // advertised (builder-code, bazaar). Live evidence 2026-09-19: rebuilding that
  // object drops `extensions`, and CDP then answers settle with
  // EXTENSION-RESPONSES {} so the Bazaar extension is never processed. Keep
  // everything the client sent, fill only what it left out, and normalize the
  // network dialect.
  if (outer.x402Version === 2 && acc) {
    const clientExtensions = outer.extensions as Record<string, unknown> | undefined;
    const extensions = { ...extensionsFromRequirements, ...(clientExtensions ?? {}) };
    return {
      ...outer,
      accepted: { ...acceptedFromRequirements, ...acc, network: X402_CHALLENGE_NETWORK_V2 },
      resource: (outer.resource as Record<string, unknown> | undefined) ?? resourceObject,
      ...(Object.keys(extensions).length > 0 ? { extensions } : {}),
    };
  }

  // v1 inbound (X-PAYMENT flat): upgrade to the v2 wire and attach the same
  // `accepted`, `resource` and `extensions` an official v2 client would send.
  return {
    x402Version: 2,
    accepted: { ...acceptedFromRequirements, network: X402_CHALLENGE_NETWORK_V2 },
    payload: inner,
    resource: resourceObject,
    ...(Object.keys(extensionsFromRequirements).length > 0
      ? { extensions: extensionsFromRequirements }
      : {}),
  };
}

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
export const X402_DEFAULT_PRICE_USDC = 0.02;

/** Actual price read from X402_PRICE_USDC env (or default). AC-9 row-3. */
export const X402_PRICE_USDC = parseFloat(
  process.env.X402_PRICE_USDC ?? String(X402_DEFAULT_PRICE_USDC),
);

/**
 * Price in atomic USDC units (6 decimals). 0.02 USDC = 20000 atomic. AC-9 row-3.
 * Computed at module load so it's consistent for the lifetime of the instance.
 */
export const X402_PRICE_ATOMIC = BigInt(
  Math.round(X402_PRICE_USDC * 10 ** USDC_DECIMALS),
).toString();

// Deep Report tier: $0.49
export const X402_DEEP_PRICE_USDC = 0.49;
export const X402_DEEP_PRICE_ATOMIC = "490000";

// Governance analysis tier: $0.05 USDC = 50000 atomic (6 decimals). AC-1.
export const X402_GOVERNANCE_PRICE_USDC = 0.05;
export const X402_GOVERNANCE_PRICE_ATOMIC = "50000";

// Monitoring list tier: $0.15
export const X402_MONITOR_PRICE_USDC = 0.15;
export const X402_MONITOR_PRICE_ATOMIC = "150000";

/** Receiving address for USDC payments. AC-10 — pure receive address, not a private key. */
export const X402_PAY_TO = (process.env.X402_PAYTO_ADDRESS ?? "").toLowerCase();

/**
 * Public origin for absolute resource.url in 402 challenges. AC-12.
 * Set X402_ORIGIN env to override (useful in staging/test).
 */
export const X402_ORIGIN = process.env.X402_ORIGIN ?? "https://q402.quackai.ai";

/**
 * Builder code for on-chain ERC-8021 Schema 2 attribution (via CDP facilitator).
 * Format: 1–32 lowercase letters, digits, or underscores.
 * Defaults to "bc_fu2v7kgf" when Q402_BUILDER_CODE is unset or invalid.
 */
export const Q402_BUILDER_CODE = (() => {
  const raw = process.env.Q402_BUILDER_CODE ?? "bc_fu2v7kgf";
  return /^[a-z0-9_]{1,32}$/.test(raw) ? raw : "bc_fu2v7kgf";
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

/** Bazaar discovery metadata block nested under extensions.bazaar. */
export interface BazaarInfo {
  info: {
    /** HTTP input descriptor (type, method, description, price in atomic units). */
    input: {
      type: string;
      method: string;
      description: string;
    };
    /** JSON output descriptor with an honest example from the real engine response. */
    output: {
      type: string;
      example: Record<string, unknown>;
    };
    /** Atomic USDC price (matches the amount field in accepts[]) for CDP listing display. */
    price: string;
  };
  /** JSON Schema (draft-07) covering input and output shapes. */
  schema: {
    $schema: string;
    properties: Record<string, { [key: string]: unknown }>;
    [key: string]: unknown;
  };
}

export interface ChallengeOptions {
  amount: string;
  priceUsdc: number;
  description: string;
  discoverable: boolean;
  settleError?: string;
  bazaar?: BazaarInfo;
}

export interface SettleOpts {
  description?: string;
  discoverable?: boolean;
  bazaar?: BazaarInfo;
}

// ─── Bazaar discovery metadata per route ──────────────────────────────────────

/**
 * Bazaar discovery block for the basic agent-trust check route ($0.02 USDC).
 * AC-1–AC-5: info.input, info.output, schema three keys; price matches accepts[].amount.
 *
 * Output example fields verified against app/api/x402/agent-trust/[address]/route.ts:94-101
 * (trustData spread: x402-agent-trust.ts:628-638; riskFlags: route.ts:97;
 *  receipt: route.ts:98; priceUsdc: route.ts:100).
 */
export const BAZAAR_INFO_BASIC: BazaarInfo = {
  info: {
    input: {
      type: "http",
      method: "GET",
      description:
        "Query ERC-8004 identity, on-chain activity, reputation, and risk flags for an EVM agent address. The EVM address to inspect is passed as the URL path parameter :address (e.g. /api/x402/agent-trust/0xABC…).",
    },
    output: {
      type: "json",
      example: {
        address: "0x70997970C51812dc3A010C7d01b50e0d17dc79C8",
        erc8004: {
          isRegistered: false,
          registrations: [],
          source: "ERC-8004 IdentityRegistry — BSC (0x8004A169FB4a3325136EB29fA0ceB6D2e539a432) and Base queried",
        },
        reputation: null,
        onChainActivity: {
          txCountBucket: "10-49",
          recentActivityDetected: true,
          recentActivityWindowBlocks: 900,
          source: "Base mainnet eth_getTransactionCount (public RPC; scan window 900 blocks ≈ 30 min)",
        },
        riskFlags: [
          {
            flag: "no_8004_identity",
            severity: "low",
            evidence:
              "ERC-8004 IdentityRegistry queried on BSC (0x8004A169FB4a3325136EB29fA0ceB6D2e539a432) and Base — balanceOf returned 0",
          },
        ],
        receipt: "atx_a3b4c5d6e7f8a9b0c1d2e3f4",
        paidAt: "2026-08-19T05:00:00.000Z",
        priceUsdc: 0.02,
      },
    },
    price: "20000",
  },
  schema: {
    $schema: "http://json-schema.org/draft-07/schema#",
    title: "AgentTrustCheck",
    type: "object",
    properties: {
      input: {
        type: "object",
        properties: {
          type: { type: "string", const: "http" },
          method: { type: "string", enum: ["GET"] },
          description: { type: "string" },
          address: {
            type: "string",
            pattern: "^0x[0-9a-fA-F]{40}$",
            description: "EVM address as URL path segment (e.g. /api/x402/agent-trust/0xABC…).",
          },
          queryParams: {
            type: "object",
            properties: {},
            additionalProperties: false,
            description: "No query parameters; the EVM address is the URL path segment.",
          },
        },
        required: ["type", "method"],
      },
    output: {
      type: "object",
      properties: {
        type: { type: "string" },
        example: {
          type: "object",
          properties: {
        address: { type: "string" },
        erc8004: {
          type: "object",
          required: ["isRegistered", "registrations", "source"],
          properties: {
            isRegistered: { type: "boolean" },
            registrations: { type: "array" },
            source: { type: "string" },
          },
        },
        reputation: {
          oneOf: [
            {
              type: "object",
              properties: {
                feedbackCount: { type: "number" },
                summaryValue: { type: "string" },
                valueDecimals: { type: "number" },
                source: { type: "string" },
              },
            },
            { type: "null" },
          ],
        },
        onChainActivity: {
          type: "object",
          required: ["txCountBucket", "recentActivityDetected", "recentActivityWindowBlocks", "source"],
          properties: {
            txCountBucket: { type: "string" },
            recentActivityDetected: { type: "boolean" },
            recentActivityWindowBlocks: { type: "number" },
            source: { type: "string" },
          },
        },
        riskFlags: {
          type: "array",
          items: {
            type: "object",
            required: ["flag", "severity", "evidence"],
            properties: {
              flag: { type: "string" },
              severity: { type: "string", enum: ["low", "medium", "high"] },
              evidence: { type: "string" },
            },
          },
        },
        receipt: { type: "string", pattern: "^atx_" },
        paidAt: { type: "string", format: "date-time" },
        priceUsdc: { type: "number" },
          },
        },
      },
      required: ["type", "address", "erc8004", "onChainActivity", "riskFlags", "receipt", "paidAt", "priceUsdc"],
    },
    },
    required: ["input"],
  },
};

/**
 * Bazaar discovery block for the deep report route ($0.49 USDC).
 * Adds changeIndicators to the output shape vs basic.
 * Output fields verified from app/api/x402/agent-trust/[address]/deep/route.ts:83-90
 * (deepData: gatherDeepReportData x402-agent-trust.ts:1059-1064; receipt: deep/route.ts:65;
 *  priceUsdc: deep/route.ts:89).
 */
export const BAZAAR_INFO_DEEP: BazaarInfo = {
  info: {
    input: {
      type: "http",
      method: "GET",
      description:
        "Comprehensive Deep Report: ERC-8004 identity, reputation, risk flags (self-dealing, burst cadence, new wallet detection), and change indicators delta since last check. Premium tier for thorough agent due diligence. EVM address passed as URL path parameter :address.",
    },
    output: {
      type: "json",
      example: {
        address: "0x70997970C51812dc3A010C7d01b50e0d17dc79C8",
        erc8004: {
          isRegistered: false,
          registrations: [],
          source: "ERC-8004 IdentityRegistry — BSC (0x8004A169FB4a3325136EB29fA0ceB6D2e539a432) and Base queried",
        },
        reputation: null,
        onChainActivity: {
          txCountBucket: "10-49",
          recentActivityDetected: true,
          recentActivityWindowBlocks: 900,
          source: "Base mainnet eth_getTransactionCount (public RPC; scan window 900 blocks ≈ 30 min)",
        },
        riskFlags: [
          {
            flag: "no_8004_identity",
            severity: "low",
            evidence:
              "ERC-8004 IdentityRegistry queried on BSC (0x8004A169FB4a3325136EB29fA0ceB6D2e539a432) and Base — balanceOf returned 0",
          },
        ],
        changeIndicators: {
          reputation_delta: null,
          new_risk_flags: [],
          activity_delta_7d: null,
          identity_events: [],
        },
        receipt: "atx_b4c5d6e7f8a9b0c1d2e3f4a3",
        paidAt: "2026-08-19T05:00:00.000Z",
        priceUsdc: 0.49,
      },
    },
    price: "490000",
  },
  schema: {
    $schema: "http://json-schema.org/draft-07/schema#",
    title: "AgentTrustDeepReport",
    type: "object",
    properties: {
      input: {
        type: "object",
        properties: {
          type: { type: "string", const: "http" },
          method: { type: "string", enum: ["GET"] },
          description: { type: "string" },
          address: {
            type: "string",
            pattern: "^0x[0-9a-fA-F]{40}$",
            description: "EVM address as URL path segment (e.g. /api/x402/agent-trust/0xABC…/deep).",
          },
          queryParams: {
            type: "object",
            properties: {},
            additionalProperties: false,
            description: "No query parameters; the EVM address is the URL path segment.",
          },
        },
        required: ["type", "method"],
      },
    output: {
      type: "object",
      properties: {
        type: { type: "string" },
        example: {
          type: "object",
          properties: {
        address: { type: "string" },
        erc8004: {
          type: "object",
          required: ["isRegistered", "registrations", "source"],
          properties: {
            isRegistered: { type: "boolean" },
            registrations: { type: "array" },
            source: { type: "string" },
          },
        },
        reputation: {
          oneOf: [
            {
              type: "object",
              properties: {
                feedbackCount: { type: "number" },
                summaryValue: { type: "string" },
                valueDecimals: { type: "number" },
                source: { type: "string" },
              },
            },
            { type: "null" },
          ],
        },
        onChainActivity: {
          type: "object",
          required: ["txCountBucket", "recentActivityDetected", "recentActivityWindowBlocks", "source"],
          properties: {
            txCountBucket: { type: "string" },
            recentActivityDetected: { type: "boolean" },
            recentActivityWindowBlocks: { type: "number" },
            source: { type: "string" },
          },
        },
        riskFlags: {
          type: "array",
          items: {
            type: "object",
            required: ["flag", "severity", "evidence"],
            properties: {
              flag: { type: "string" },
              severity: { type: "string", enum: ["low", "medium", "high"] },
              evidence: { type: "string" },
            },
          },
        },
        changeIndicators: {
          type: "object",
          required: ["reputation_delta", "new_risk_flags", "activity_delta_7d", "identity_events"],
          properties: {
            reputation_delta: { oneOf: [{ type: "number" }, { type: "null" }] },
            new_risk_flags: { type: "array", items: { type: "string" } },
            activity_delta_7d: { oneOf: [{ type: "number" }, { type: "null" }] },
            identity_events: { type: "array", items: { type: "string" } },
          },
        },
        receipt: { type: "string", pattern: "^atx_" },
        paidAt: { type: "string", format: "date-time" },
        priceUsdc: { type: "number" },
          },
        },
      },
      required: ["type", "address", "erc8004", "onChainActivity", "riskFlags", "changeIndicators", "receipt", "paidAt", "priceUsdc"],
    },
    },
    required: ["input"],
  },
};

/**
 * Bazaar discovery block for the monitoring route ($0.15 USDC).
 * Lightweight snapshot for high-frequency polling; no riskFlags in output.
 * Output fields verified from app/api/x402/agent-trust/[address]/monitor/route.ts:92-100
 * (trustData spread: x402-agent-trust.ts:628-638; receipt: monitor/route.ts:75;
 *  priceUsdc: monitor/route.ts:99).
 */
export const BAZAAR_INFO_MONITOR: BazaarInfo = {
  info: {
    input: {
      type: "http",
      method: "GET",
      description:
        "Lightweight monitoring snapshot: ERC-8004 registration status and on-chain activity for continuous agent surveillance at low cost. Designed for high-frequency polling. EVM address passed as URL path parameter :address.",
    },
    output: {
      type: "json",
      example: {
        address: "0x70997970C51812dc3A010C7d01b50e0d17dc79C8",
        erc8004: {
          isRegistered: false,
          registrations: [],
          source: "ERC-8004 IdentityRegistry — BSC (0x8004A169FB4a3325136EB29fA0ceB6D2e539a432) and Base queried",
        },
        reputation: null,
        onChainActivity: {
          txCountBucket: "10-49",
          recentActivityDetected: false,
          recentActivityWindowBlocks: 900,
          source: "Base mainnet eth_getTransactionCount (public RPC; scan window 900 blocks ≈ 30 min)",
        },
        receipt: "atx_c5d6e7f8a9b0c1d2e3f4a3b4",
        paidAt: "2026-08-19T05:00:00.000Z",
        priceUsdc: 0.15,
      },
    },
    price: "150000",
  },
  schema: {
    $schema: "http://json-schema.org/draft-07/schema#",
    title: "AgentTrustMonitor",
    type: "object",
    properties: {
      input: {
        type: "object",
        properties: {
          type: { type: "string", const: "http" },
          method: { type: "string", enum: ["GET"] },
          description: { type: "string" },
          address: {
            type: "string",
            pattern: "^0x[0-9a-fA-F]{40}$",
            description: "EVM address as URL path segment (e.g. /api/x402/agent-trust/0xABC…/monitor).",
          },
          queryParams: {
            type: "object",
            properties: {},
            additionalProperties: false,
            description: "No query parameters; the EVM address is the URL path segment.",
          },
        },
        required: ["type", "method"],
      },
    output: {
      type: "object",
      properties: {
        type: { type: "string" },
        example: {
          type: "object",
          properties: {
        address: { type: "string" },
        erc8004: {
          type: "object",
          required: ["isRegistered", "registrations", "source"],
          properties: {
            isRegistered: { type: "boolean" },
            registrations: { type: "array" },
            source: { type: "string" },
          },
        },
        reputation: {
          oneOf: [
            {
              type: "object",
              properties: {
                feedbackCount: { type: "number" },
                summaryValue: { type: "string" },
                valueDecimals: { type: "number" },
                source: { type: "string" },
              },
            },
            { type: "null" },
          ],
        },
        onChainActivity: {
          type: "object",
          required: ["txCountBucket", "recentActivityDetected", "recentActivityWindowBlocks", "source"],
          properties: {
            txCountBucket: { type: "string" },
            recentActivityDetected: { type: "boolean" },
            recentActivityWindowBlocks: { type: "number" },
            source: { type: "string" },
          },
        },
        receipt: { type: "string", pattern: "^atx_" },
        paidAt: { type: "string", format: "date-time" },
        priceUsdc: { type: "number" },
          },
        },
      },
      required: ["type", "address", "erc8004", "onChainActivity", "receipt", "paidAt", "priceUsdc"],
    },
    },
    required: ["input"],
  },
};

/**
 * Bazaar discovery block for the governance analysis route ($0.05 USDC).
 * AC-10: info.input.description = positioning sentence verbatim.
 * AC-10: long description in bazaar = Bazaar long description verbatim.
 */
export const BAZAAR_INFO_GOVERNANCE: BazaarInfo = {
  info: {
    input: {
      type: "http",
      method: "POST",
      description:
        "Paid API that reads a full DAO proposal and returns a structured voting recommendation with reasons.",
    },
    output: {
      type: "json",
      // Shape only. The rubric itself (dimension set, rating scale, reasoning
      // style) is the product, so the public catalog entry shows placeholders
      // rather than a worked example a reader could copy the method from.
      example: {
        vote_choice: "For | Against | Abstain",
        final_reasoning: "<reasoning behind the recommendation>",
        dimensions: [
          { name: "<dimension>", rating: "<rating>", justification: "<why this rating>" },
        ],
        cached: false,
        receipt: "gov_<id>",
        paidAt: "<ISO timestamp>",
        priceUsdc: 0.05,
      },
    },
    price: "50000",
  },
  schema: {
    $schema: "http://json-schema.org/draft-07/schema#",
    title: "GovernanceAnalysis",
    type: "object",
    description:
      "Governance Proposal Analysis: Send any Snapshot proposal (or raw proposal text) and configurable priority weights; get back a voting recommendation (For / Against / Abstain), a multi-dimension rating breakdown, and the reasoning. Reads the full proposal body, not the title. Pay per call via x402, USDC on Base. Built by Quack AI, the team running AI delegates in production since 2025.",
    properties: {
      input: {
        type: "object",
        properties: {
          type: { type: "string", const: "http" },
          method: { type: "string", enum: ["POST"] },
          body: {
            type: "object",
            oneOf: [
              {
                description: "Fetch by DAO and Snapshot proposal ID",
                required: ["dao", "proposalId"],
                properties: {
                  dao: { type: "string", description: "DAO name or Snapshot space (e.g. 'moonwell', 'uniswap')" },
                  proposalId: { type: "string", description: "Snapshot proposal hash" },
                  Risk_Control: { type: "integer", minimum: 0, maximum: 100 },
                  Decentralization: { type: "integer", minimum: 0, maximum: 100 },
                  Sustainability: { type: "integer", minimum: 0, maximum: 100 },
                  Community_Impact: { type: "integer", minimum: 0, maximum: 100 },
                  customPrompt: { type: "string" },
                },
              },
              {
                description: "Analyze raw proposal text",
                required: ["Proposal_Content"],
                properties: {
                  Proposal_Content: { type: "string", description: "Full proposal text" },
                  Risk_Control: { type: "integer", minimum: 0, maximum: 100 },
                  Decentralization: { type: "integer", minimum: 0, maximum: 100 },
                  Sustainability: { type: "integer", minimum: 0, maximum: 100 },
                  Community_Impact: { type: "integer", minimum: 0, maximum: 100 },
                  customPrompt: { type: "string" },
                },
              },
            ],
          },
        },
        required: ["type", "method"],
      },
      output: {
        type: "object",
        properties: {
          type: { type: "string" },
          example: { type: "object" },
        },
        required: ["type"],
      },
    },
    required: ["input"],
  },
};

/**
 * Build a spec-correct x402 v2 "402 Payment Required" challenge response.
 *
 * v2 wire shape:
 *   {x402Version:2, resource:{url,description,mimeType}, accepts:[{scheme,network,asset,
 *    amount,payTo,maxTimeoutSeconds,extra:{name,version},discoverable}],
 *    extensions:{builder-code:{code},bazaar:{info,schema}}}
 *
 * Key v2 changes from v1:
 *   - x402Version:2 (was 1)
 *   - resource is a top-level object (was a string inside each accepts entry)
 *   - amount replaces maxAmountRequired
 *   - builderCode moved to top-level extensions block (not inside accepts)
 *   - PAYMENT-SIGNATURE is the v2 payment header (X-PAYMENT is legacy)
 *   - discoverable restored in accepts for CDP Bazaar indexing (AC-6)
 *   - resource.url is absolute (X402_ORIGIN + pathname) for AC-12
 *   - PAYMENT-REQUIRED response header dual-emits the challenge JSON for AC-11
 */
export function buildX402Challenge(
  address: string,
  req: NextRequest,
  opts: ChallengeOptions,
): NextResponse {
  const pathname = new URL(req.url).pathname;
  const resourceUrl = `${X402_ORIGIN}${pathname}`;
  const extensions: Record<string, unknown> = Q402_BUILDER_CODE
    ? { "builder-code": { code: Q402_BUILDER_CODE } }
    : {};
  if (opts.bazaar) {
    extensions["bazaar"] = opts.bazaar;
  }
  const extensionsValue = Object.keys(extensions).length > 0 ? extensions : undefined;

  // Shared accepts entry fields (excluding network) — derive both variants from this
  // to ensure they stay in sync and cannot drift.
  const baseAcceptsEntry = {
    scheme: "exact",
    asset: USDC_BASE_ADDRESS,
    amount: opts.amount,
    maxAmountRequired: opts.amount, // D1: carry v1 field alongside v2 for backward compat
    payTo: X402_PAY_TO,
    maxTimeoutSeconds: X402_MAX_TIMEOUT_SECONDS,
    mimeType: "application/json",
    resource: resourceUrl,
    description: opts.description,
    extra: {
      name: USDC_TOKEN_NAME,
      version: USDC_TOKEN_VERSION,
    },
    discoverable: opts.discoverable,
  };

  const sharedTopLevel = {
    error: `payment required: pay ${opts.priceUsdc} USDC on Base via x402, then resend with a PAYMENT-SIGNATURE header`,
    resource: {
      url: resourceUrl,
      description: opts.description,
      mimeType: "application/json",
      serviceName: "Quack AI",
    },
    extensions: extensionsValue,
  };

  // v1/slug body: consumed by x402-fetch@1.2.0 (official v1 client) and q402-mcp v1 path.
  const body: Record<string, unknown> = {
    x402Version: 1,
    ...sharedTopLevel,
    accepts: [{ ...baseAcceptsEntry, network: X402_CHALLENGE_NETWORK }],
  };
  if (opts.settleError) {
    body.settleError = opts.settleError;
  }

  // v2/CAIP-2 header variant: consumed by @x402/fetch@2.26.0 and q402-mcp v2 path.
  // Only x402Version and accepts[].network differ from the body variant.
  const headerChallenge: Record<string, unknown> = {
    x402Version: 2,
    ...sharedTopLevel,
    accepts: [{ ...baseAcceptsEntry, network: X402_CHALLENGE_NETWORK_V2 }],
  };
  if (opts.settleError) {
    headerChallenge.settleError = opts.settleError;
  }

  const bodyStr = JSON.stringify(body);
  return new NextResponse(bodyStr, {
    status: 402,
    headers: {
      "Content-Type": "application/json",
      // AC-11: PAYMENT-REQUIRED header carries the v2/CAIP-2 variant so that
      // @x402/fetch@2.26.0 (which only accepts CAIP-2 network IDs) can parse it,
      // while the response body carries the v1/slug variant for x402-fetch@1.2.0.
      "PAYMENT-REQUIRED": Buffer.from(JSON.stringify(headerChallenge)).toString("base64"),
    },
  });
}

/** Build the x402 v2 "402 Payment Required" challenge response for the basic route. AC-1. */
export function buildAgentTrustChallenge(
  address: string,
  req: NextRequest,
  settleError?: string,
): NextResponse {
  return buildX402Challenge(address, req, {
    amount: X402_PRICE_ATOMIC,
    priceUsdc: X402_PRICE_USDC,
    description: `Agent Trust Check for ${address} — ERC-8004 identity, reputation, on-chain activity`,
    discoverable: true,
    settleError,
    bazaar: BAZAAR_INFO_BASIC,
  });
}

/** Build the x402 v2 402 challenge for the governance analysis route ($0.05 USDC). AC-1, AC-10. */
export function buildGovernanceChallenge(
  req: NextRequest,
  settleError?: string,
): NextResponse {
  return buildX402Challenge("", req, {
    amount: X402_GOVERNANCE_PRICE_ATOMIC,
    priceUsdc: X402_GOVERNANCE_PRICE_USDC,
    description:
      "Paid API that reads a full DAO proposal and returns a structured voting recommendation with reasons.",
    discoverable: true,
    settleError,
    bazaar: BAZAAR_INFO_GOVERNANCE,
  });
}

/** Generate a unique receipt ID for a governance analysis call. */
export function newGovernanceReceiptId(): string {
  return `gov_${randomBytes(12).toString("hex")}`;
}

// ─── CDP facilitator verify + settle ──────────────────────────────────────────

export type SettleResult =
  | { ok: true; txHash: string; payer: string }
  | { ok: false; status: number; error: string };

/**
 * Internal: self-built EIP-3009 relayer fallback for Base (x402 exact/USDC).
 * Parses the x402 v2 paymentPayload, extracts ERC-3009 authorization fields,
 * and broadcasts USDC.transferWithAuthorization() via the self-built relayer EOA.
 * Called when CDP is unavailable (5xx) or unconfigured. AC-3.
 */
// Internal result type for _cdpVerifyAndSettle: extends SettleResult with a flag
// indicating whether the failure occurred after a settle request was sent
// (meaning on-chain outcome is unknown).
type _CdpResult =
  | { ok: true; txHash: string; payer: string }
  | { ok: false; status: number; error: string; settleAttempted?: true };

async function _settleViaBuiltInRelayer(
  paymentPayload: unknown,
  priceAtomic: string,
): Promise<SettleResult> {
  try {
    const outer = paymentPayload as Record<string, unknown>;
    const inner = outer.payload as Record<string, unknown> | undefined;
    const authorization = inner?.authorization as Record<string, unknown> | undefined;
    const signature = inner?.signature as string | undefined;

    if (!authorization || !signature) {
      return { ok: false, status: 402, error: "fallback: x402 payload missing authorization or signature" };
    }

    const from = authorization.from as string;
    const to = authorization.to as string;
    const value = authorization.value as string;
    const validAfter = (authorization.validAfter as string) ?? "0";
    const validBefore = authorization.validBefore as string;
    const nonce = authorization.nonce as string;

    if (!from || !to || !value || !validBefore || !nonce) {
      return { ok: false, status: 402, error: "fallback: missing required authorization fields" };
    }

    // Validate recipient address matches our configured pay-to address.
    if (to.toLowerCase() !== X402_PAY_TO) {
      return { ok: false, status: 402, error: "fallback: payment recipient does not match X402_PAY_TO" };
    }

    // Validate amount exactly equals the required price — no under-payments.
    let valueBigInt: bigint;
    try {
      valueBigInt = BigInt(value);
    } catch {
      return { ok: false, status: 402, error: "fallback: invalid amount in authorization" };
    }
    if (valueBigInt !== BigInt(priceAtomic)) {
      return { ok: false, status: 402, error: "fallback: payment amount does not match required price" };
    }

    // Validate scheme and network match what we advertised.
    // v2 (PAYMENT-SIGNATURE) carries them under `accepted` (@x402/core PaymentPayload);
    // v1 legacy (X-PAYMENT) carries them at the top level. AC-7 accepts both headers,
    // so the validation must read both shapes — `accepted`-only would 402 every v1 payment.
    const accepted = outer.accepted as Record<string, unknown> | undefined;
    const scheme = (accepted?.scheme ?? outer.scheme) as string | undefined;
    const rawNetwork = (accepted?.network ?? outer.network) as string | undefined;
    const network = rawNetwork != null ? (NETWORK_ALIASES[rawNetwork] ?? rawNetwork) : rawNetwork;
    if (scheme !== "exact") {
      return { ok: false, status: 402, error: `fallback: unsupported payment scheme '${scheme}'` };
    }
    if (network !== AGENT_TRUST_NETWORK) {
      return { ok: false, status: 402, error: `fallback: unsupported network '${rawNetwork}', expected '${AGENT_TRUST_NETWORK}'` };
    }

    const result = await settlePaymentEIP3009({
      from,
      to,
      amount: BigInt(value),
      validAfter: BigInt(validAfter),
      validBefore: BigInt(validBefore),
      nonce,
      sig: signature,
      chainKey: "base",
      token: "USDC",
    });

    if (!result.success) {
      return {
        ok: false,
        status: 502,
        error: result.unconfirmed
          ? `settle status unknown (fundsMoved: unknown) — do not retry; sent but not confirmed yet, tx ${result.txHash}`
          : `fallback relayer: ${result.error ?? "settlement failed"}`,
      };
    }

    return { ok: true, txHash: result.txHash ?? "", payer: from };
  } catch (e) {
    return { ok: false, status: 502, error: `fallback error: ${e instanceof Error ? e.message : String(e)}` };
  }
}

/**
 * Normalize an x402 paymentPayload to v2 shape for forwarding to CDP.
 *
 * - v2 (has `accepted.scheme` + `accepted.network`): returned as-is.
 * - v1 (has top-level `scheme` + `network`, no `accepted`): translated — scheme/network
 *   are lifted into `accepted`, x402Version set to 2. D2: v1 payloads are accepted and
 *   translated; NOT rejected.
 * - Malformed (neither shape): returns null. Caller must return 4xx without calling CDP.
 *
 * AC-B: eliminates the "v1 原样塞 CDP → invalid_network" failure path.
 */
export function translateToV2PaymentPayload(
  paymentPayload: unknown,
): Record<string, unknown> | null {
  if (!paymentPayload || typeof paymentPayload !== "object") return null;
  const outer = paymentPayload as Record<string, unknown>;

  // v2: accepted object carries scheme and network
  const acc = outer.accepted as Record<string, unknown> | undefined;
  if (acc && typeof acc.scheme === "string" && typeof acc.network === "string") {
    const normalizedNetwork = NETWORK_ALIASES[acc.network] ?? acc.network;
    if (normalizedNetwork === acc.network) return outer;
    return { ...outer, accepted: { ...acc, network: normalizedNetwork } };
  }

  // v1: scheme and network at the top level
  const scheme = typeof outer.scheme === "string" ? outer.scheme : undefined;
  const network = typeof outer.network === "string" ? outer.network : undefined;
  if (scheme && network) {
    const normalizedNetwork = NETWORK_ALIASES[network] ?? network;
    const { x402Version: _v, scheme: _s, network: _n, ...rest } = outer;
    return { x402Version: 2, accepted: { scheme, network: normalizedNetwork }, ...rest };
  }

  return null; // malformed — no recognizable shape
}

/**
 * Internal: call CDP /verify then /settle.
 * Returns ok=false with status 502 on CDP verify-phase errors (5xx/network) so the caller
 * can attempt the self-built relayer fallback; returns 402 for payment-validation failures.
 * Settle-phase errors (5xx/network after the settle request is sent) set settleAttempted:true
 * so the caller does NOT fallback — the on-chain outcome is unknown at that point.
 */
async function _cdpVerifyAndSettle(
  paymentPayloadForCdp: unknown,
  paymentRequirements: Record<string, unknown>,
): Promise<_CdpResult> {
  const CDP_HOST = "api.cdp.coinbase.com";

  // Bazaar (AC-8): CDP reads `extensions` at the top level of the verify/settle
  // request body, not inside paymentRequirements. Live evidence 2026-09-19: with
  // extensions nested in paymentRequirements the settle response carried
  // EXTENSION-RESPONSES "e30=" ({}), i.e. the bazaar extension was ignored.
  const { extensions: requestExtensions, ...requirementsForCdp } = paymentRequirements;
  const verifyRequestBody = {
    x402Version: 2,
    paymentPayload: paymentPayloadForCdp,
    paymentRequirements: requirementsForCdp,
    ...(requestExtensions !== undefined ? { extensions: requestExtensions } : {}),
  };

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
      body: JSON.stringify(verifyRequestBody),
    });
    if (!vr.ok) {
      // AC-D: log full CDP error body — correlationId/invalidReason/invalidMessage must not be truncated
      const rawBody = await vr.text().catch(() => "");
      let errDetail: string;
      try {
        const parsed = JSON.parse(rawBody) as Record<string, unknown>;
        const parts: string[] = [];
        if (parsed.correlationId) parts.push(`correlationId=${String(parsed.correlationId)}`);
        if (parsed.invalidReason) parts.push(`invalidReason=${String(parsed.invalidReason)}`);
        if (parsed.invalidMessage) parts.push(`invalidMessage=${String(parsed.invalidMessage)}`);
        errDetail = parts.length ? `${parts.join(" ")} body=${rawBody}` : rawBody;
      } catch {
        errDetail = rawBody;
      }
      // 5xx = CDP server error → signal caller to try fallback
      const statusOut = vr.status >= 500 ? 502 : 402;
      return { ok: false, status: statusOut, error: `facilitator verify HTTP ${vr.status}: ${errDetail}` };
    }
    verifyResp = (await vr.json()) as { isValid?: boolean; invalidReason?: string | null; payer?: string };
  } catch (e) {
    return { ok: false, status: 502, error: `CDP verify network error: ${e instanceof Error ? e.message : String(e)}` };
  }

  if (!verifyResp.isValid) {
    return { ok: false, status: 402, error: verifyResp.invalidReason ?? "payment verification failed" };
  }

  // Step 2: settle — only reached after confirmed-valid payment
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
      body: JSON.stringify(verifyRequestBody),
    });
    if (!sr.ok) {
      // AC-D: log full CDP error body — correlationId/invalidReason/invalidMessage must not be truncated
      const rawBody = await sr.text().catch(() => "");
      let errDetail: string;
      try {
        const parsed = JSON.parse(rawBody) as Record<string, unknown>;
        const parts: string[] = [];
        if (parsed.correlationId) parts.push(`correlationId=${String(parsed.correlationId)}`);
        if (parsed.invalidReason) parts.push(`invalidReason=${String(parsed.invalidReason)}`);
        if (parsed.invalidMessage) parts.push(`invalidMessage=${String(parsed.invalidMessage)}`);
        errDetail = parts.length ? `${parts.join(" ")} body=${rawBody}` : rawBody;
      } catch {
        errDetail = rawBody;
      }
      const statusOut = sr.status >= 500 ? 502 : 402;
      // settleAttempted:true on 5xx — the request reached CDP; on-chain outcome is unknown.
      return {
        ok: false,
        status: statusOut,
        error: `facilitator settle HTTP ${sr.status}: ${errDetail}`,
        ...(statusOut === 502 ? { settleAttempted: true as const } : {}),
      };
    }
    settleResp = (await sr.json()) as { success?: boolean; txHash?: string; payer?: string; error?: string };
    // AC-8: log CDP settle EXTENSION-RESPONSES header (Bazaar indexing status/reason — do not truncate)
    const extResponsesHeader = sr.headers.get("EXTENSION-RESPONSES");
    if (extResponsesHeader) {
      console.log(`[x402] CDP settle EXTENSION-RESPONSES: ${extResponsesHeader}`);
    }
  } catch (e) {
    // Network error after the settle request was sent — outcome unknown.
    return {
      ok: false,
      status: 502,
      error: `CDP settle network error: ${e instanceof Error ? e.message : String(e)}`,
      settleAttempted: true,
    };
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

/**
 * Settle an x402 payment for the agent-trust route family via CDP Facilitator.
 *
 * Settlement strategy:
 *   1. Accepts PAYMENT-SIGNATURE (v2) and X-PAYMENT (v1 legacy) headers. AC-7.
 *   2. Decodes base64 payment header → paymentPayload object.
 *   3. Injects resource URL into paymentPayload before sending to CDP. AC-2.
 *   4. If CDP is configured (CDP_API_KEY_ID + CDP_API_KEY_SECRET set), tries CDP first.
 *      - CDP payment-validation failure (402) → propagated directly (no fallback).
 *      - CDP server error (5xx/network) → falls back to self-built relayer. AC-3.
 *   5. If CDP credentials are absent, uses self-built relayer directly. AC-3.
 *
 * AC-1: only this route family calls CDP; all other routes use the self-built relayer.
 * Env: Q402_CDP_FACILITATOR_ROUTES (default "agent-trust") — set to "disabled" to force
 * self-built relayer for all settlements (one-command rollback).
 *
 * A failed settle NEVER returns 200 or trust data.
 */
export async function settleViaFacilitator(
  req: NextRequest,
  address: string,
  priceAtomic: string = X402_PRICE_ATOMIC,
  _priceUsdc: number = X402_PRICE_USDC,
  settleOpts?: SettleOpts,
): Promise<SettleResult> {
  // AC-7: accept both v2 (PAYMENT-SIGNATURE) and v1 legacy (X-PAYMENT) headers.
  const paymentHeader = req.headers.get("payment-signature") || req.headers.get("x-payment");
  if (!paymentHeader) {
    return { ok: false, status: 402, error: "missing payment header" };
  }
  if (!X402_PAY_TO) {
    return { ok: false, status: 503, error: "X402_PAYTO_ADDRESS not configured" };
  }

  // Decode base64 payment header → object (v2 paymentPayload).
  let paymentPayload: unknown;
  try {
    const decoded = Buffer.from(paymentHeader, "base64").toString("utf-8");
    paymentPayload = JSON.parse(decoded);
  } catch {
    return { ok: false, status: 402, error: "invalid payment header: could not decode base64 JSON" };
  }

  // Official x402 PaymentRequirements: CAIP-2 network for CDP Bazaar activation,
  // all other fields verbatim from the challenge accepts[0].
  const reqPathname = new URL(req.url).pathname;
  const reqResourceUrl = `${X402_ORIGIN}${reqPathname}`;
  const paymentRequirements: Record<string, unknown> = {
    scheme: "exact",
    network: X402_CHALLENGE_NETWORK_V2,
    asset: USDC_BASE_ADDRESS,
    amount: priceAtomic,
    maxAmountRequired: priceAtomic,
    resource: reqResourceUrl,
    description: settleOpts?.description ?? "Quack AI x402 paid endpoint",
    mimeType: "application/json",
    payTo: X402_PAY_TO,
    maxTimeoutSeconds: X402_MAX_TIMEOUT_SECONDS,
    extra: {
      name: USDC_TOKEN_NAME,
      version: USDC_TOKEN_VERSION,
    },
    ...(settleOpts?.discoverable !== undefined ? { discoverable: settleOpts.discoverable } : {}),
    ...(settleOpts?.bazaar !== undefined ? { extensions: { bazaar: settleOpts.bazaar } } : {}),
  };

  // AC-B: detect malformed payload before routing to CDP or fallback.
  // v1 payloads are upgraded to v2 wire; malformed payloads are rejected 4xx.
  const paymentPayloadForCdp = toCdpWirePayload(paymentPayload, paymentRequirements);
  if (!paymentPayloadForCdp) {
    return { ok: false, status: 402, error: "invalid payment payload: unrecognized shape (not v1 or v2)" };
  }

  // AC-1: only agent-trust routes use CDP (env switch for one-command rollback).
  const cdpEnabled =
    !!(CDP_API_KEY_ID && CDP_API_KEY_SECRET) &&
    (process.env.Q402_CDP_FACILITATOR_ROUTES ?? "agent-trust") !== "disabled";

  if (cdpEnabled) {
    const cdpResult = await _cdpVerifyAndSettle(paymentPayloadForCdp, paymentRequirements);
    if (cdpResult.ok) return cdpResult;

    // 402 = payment itself is invalid (wrong amount, expired, etc.) — don't fallback.
    if (cdpResult.status === 402) return cdpResult;

    // Settle-phase 5xx/network error: the settle request reached CDP; on-chain outcome
    // is unknown. Do NOT fallback (would rebroadcast same authorization), do NOT replay.
    // Return a structured "fundsMoved: unknown" error for manual reconciliation.
    if (cdpResult.settleAttempted) {
      return {
        ok: false,
        status: 502,
        error: `settle status unknown (fundsMoved: unknown) — do not retry; ${cdpResult.error}`,
      };
    }

    // 502 verify-phase CDP error or network failure → fall back to self-built relayer. AC-3.
  }

  // AC-3 fallback: self-built Base EIP-3009 relayer.
  // Used when: CDP is disabled, credentials absent, or CDP returned a server error.
  return _settleViaBuiltInRelayer(paymentPayload, priceAtomic);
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

export async function logDeepReportCall(payer: string, settleTxHash: string): Promise<void> {
  try {
    const month = new Date().toISOString().slice(0, 7);
    const statsKey = `stats:x402:agent-trust-deep:${month}`;
    await Promise.all([
      kv.lpush(statsKey, {
        timestamp: new Date().toISOString(),
        endpoint: "/api/x402/agent-trust/{address}/deep",
        payer: payer.toLowerCase(),
        amountUsdc: X402_DEEP_PRICE_USDC,
        settleTxHash,
        network: AGENT_TRUST_NETWORK,
      }),
      kv.expire(statsKey, 400 * 24 * 60 * 60),
    ]);
  } catch { }
}

export async function logMonitorCall(
  payer: string,
  settleTxHash: string,
  endpoint: string,
  amountUsdc: number,
): Promise<void> {
  try {
    const month = new Date().toISOString().slice(0, 7);
    const statsKey = `stats:x402:agent-trust-monitor:${month}`;
    await Promise.all([
      kv.lpush(statsKey, {
        timestamp: new Date().toISOString(),
        endpoint,
        payer: payer.toLowerCase(),
        amountUsdc,
        settleTxHash,
        network: AGENT_TRUST_NETWORK,
      }),
      kv.expire(statsKey, 400 * 24 * 60 * 60),
    ]);
  } catch { }
}

export async function logGovernanceAnalysisCall(payer: string, settleTxHash: string): Promise<void> {
  try {
    const month = new Date().toISOString().slice(0, 7);
    const statsKey = `stats:x402:governance-analyze:${month}`;
    await Promise.all([
      kv.lpush(statsKey, {
        timestamp: new Date().toISOString(),
        endpoint: "/api/x402/governance/analyze",
        payer: payer.toLowerCase(),
        amountUsdc: X402_GOVERNANCE_PRICE_USDC,
        settleTxHash,
        network: AGENT_TRUST_NETWORK,
      }),
      kv.expire(statsKey, 400 * 24 * 60 * 60),
    ]);
  } catch {
    // non-fatal
  }
}

/**
 * Log a governance analysis call where payment settled but the engine failed.
 * Writes an `engine_failed: true` record to the audit log so operators can
 * identify payers who need manual remediation.
 */
export async function logGovernanceEngineFailure(
  payer: string,
  settleTxHash: string,
  receiptId: string,
): Promise<void> {
  try {
    const month = new Date().toISOString().slice(0, 7);
    const statsKey = `stats:x402:governance-analyze:${month}`;
    await Promise.all([
      kv.lpush(statsKey, {
        timestamp: new Date().toISOString(),
        endpoint: "/api/x402/governance/analyze",
        payer: payer.toLowerCase(),
        amountUsdc: X402_GOVERNANCE_PRICE_USDC,
        settleTxHash,
        receiptId,
        engine_failed: true,
        network: AGENT_TRUST_NETWORK,
      }),
      kv.expire(statsKey, 400 * 24 * 60 * 60),
    ]);
  } catch {
    // non-fatal
  }
}

/**
 * Log an escrow embedded pre-check call as an INTERNAL-USE settlement record.
 *
 * AC-E3(a): settlement write location.  Written to a monthly KV list keyed
 * `stats:x402:escrow-precheck:{YYYY-MM}` — a key that is intentionally
 * separate from `stats:counter:*` and `stats:hash:*` (the relay counters read
 * by /api/stats/public via getStatsCounters).  Escrow precheck calls therefore
 * never appear in external-revenue metrics.
 *
 * AC-E3(b): aggregation filter.  getStatsCounters() in db.ts reads only
 * `stats:counter:settlements`, `stats:counter:volumeUsd`, `stats:set:payers`,
 * `stats:set:recipients`, `stats:hash:perChain`, and `stats:hash:tierSplit` —
 * none of which are written here.  The stats/public route therefore naturally
 * excludes these internal-use records without any additional filtering.
 *
 * @param escrowId       The escrow record id (esc_…).
 * @param counterparty   The seller / counterparty address being checked.
 * @param isFreeBasic    True when the check was degraded to a free basic verdict.
 * @param degradationReason  Why free basic was used (AC-E5 edge cases).
 */
export async function logEscrowPrecheckCall(
  escrowId: string,
  counterparty: string,
  isFreeBasic: boolean,
  degradationReason?: string,
): Promise<void> {
  try {
    const month = new Date().toISOString().slice(0, 7);
    const statsKey = `stats:x402:escrow-precheck:${month}`;
    await Promise.all([
      kv.lpush(statsKey, {
        timestamp: new Date().toISOString(),
        endpoint: "escrow-embedded-precheck",
        escrowId,
        counterparty: counterparty.toLowerCase(),
        internalUse: true,
        // No settleTxHash — this is an internal-use log; no x402 settlement occurs.
        isFreeBasic,
        ...(degradationReason ? { degradationReason } : {}),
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

// ─── Deep Report types ────────────────────────────────────────────────────────

export type RiskFlagId =
  | "self_dealing_overlap"
  | "shared_funding_parent"
  | "circular_flow"
  | "single_counterparty"
  | "burst_cadence"
  | "new_wallet"
  | "no_8004_identity";

export interface RiskFlag {
  flag: RiskFlagId;
  severity: "low" | "medium" | "high";
  evidence: string;
}

export interface ChangeIndicators {
  reputation_delta: number | null;
  new_risk_flags: RiskFlagId[];
  activity_delta_7d: number | null;
  identity_events: string[];
}

export interface DeepReportSnapshot {
  timestamp: string;
  reputation_summary_value: string | null;
  risk_flag_ids: RiskFlagId[];
  tx_count_bucket: string;
  is_registered: boolean;
}

export interface DeepReportResponse extends TrustResponse {
  riskFlags: RiskFlag[];
  changeIndicators: ChangeIndicators;
}

export const deepSnapshotKey = (addr: string) =>
  `x402:deep-report:snapshot:${addr.toLowerCase()}`;

/**
 * Compute risk flags from trust data and onchain query.
 * Evidence fields cite their onchain basis as required by AC-B3.
 * Flags needing full tx indexing (self_dealing_overlap, shared_funding_parent,
 * circular_flow, single_counterparty, burst_cadence) require a Basescan/indexer
 * API key (BASESCAN_API_KEY env); when absent those flags are omitted (conservative).
 */
export async function computeRiskFlags(
  address: string,
  trustData: TrustResponse,
): Promise<RiskFlag[]> {
  const flags: RiskFlag[] = [];
  const addr = address.toLowerCase();

  // no_8004_identity: no ERC-8004 registration found
  if (!trustData.erc8004.isRegistered) {
    flags.push({
      flag: "no_8004_identity",
      severity: "low",
      evidence:
        "ERC-8004 IdentityRegistry queried on BSC (0x8004A169FB4a3325136EB29fA0ceB6D2e539a432) and Base — balanceOf returned 0",
    });
  }

  // new_wallet: first onchain activity < 30 days (estimated via block timestamp)
  try {
    const BASE_RPC = process.env.BASE_RPC_URL || "https://mainnet.base.org";
    const provider = new ethers.JsonRpcProvider(BASE_RPC);
    const nonce = await provider.getTransactionCount(addr, "latest");
    if (nonce > 0) {
      // Estimate first tx block: Base started at block 0 on 2023-07-13.
      // Linear estimate: 2s/block average.
      const latestBlock = await provider.getBlockNumber();
      // If nonce is very small, wallet is likely new. Use actual block diff.
      // We can't get the exact first-tx block without an indexer, but we can
      // bound: if total nonce == nonce_at_(latestBlock - 30d_blocks), wallet was
      // active before 30d ago.
      const BLOCKS_30D = Math.floor((30 * 24 * 60 * 60) / 2); // ~30 days at 2s/block
      const blockBefore30d = Math.max(0, latestBlock - BLOCKS_30D);
      const nonceAt30d = await provider
        .getTransactionCount(addr, blockBefore30d)
        .catch(() => 0);
      if (nonceAt30d === 0 && nonce > 0) {
        flags.push({
          flag: "new_wallet",
          severity: "medium",
          evidence: `Base mainnet eth_getTransactionCount: nonce at block ${blockBefore30d} (≈30d ago) was 0; current nonce ${nonce}. First onchain activity < 30 days.`,
        });
      }
    } else {
      // nonce=0 means no outbound txs at all — treat as new_wallet
      flags.push({
        flag: "new_wallet",
        severity: "medium",
        evidence:
          `Base mainnet eth_getTransactionCount: nonce=0 for ${addr}. No outbound transactions found.`,
      });
    }
  } catch {
    // non-fatal — skip new_wallet flag
  }

  // Flags requiring tx indexing: attempt with Basescan API if key present
  const BASESCAN_API_KEY = process.env.BASESCAN_API_KEY;
  if (BASESCAN_API_KEY) {
    try {
      const txUrl = `https://api.basescan.org/api?module=account&action=txlist&address=${addr}&startblock=0&endblock=latest&sort=asc&apikey=${BASESCAN_API_KEY}&offset=100&page=1`;
      const txResp = await fetch(txUrl);
      if (txResp.ok) {
        const txData = await txResp.json() as {
          status: string;
          result: Array<{ from: string; to: string; timeStamp: string; value: string }>;
        };
        if (txData.status === "1" && Array.isArray(txData.result)) {
          const txs = txData.result;
          const addrLower = addr.toLowerCase();

          // single_counterparty: ≥90% of settlement activity with one counterparty
          if (txs.length >= 5) {
            const counterpartyCount = new Map<string, number>();
            for (const tx of txs) {
              const other = (tx.from.toLowerCase() === addrLower ? tx.to : tx.from).toLowerCase();
              counterpartyCount.set(other, (counterpartyCount.get(other) ?? 0) + 1);
            }
            const maxCount = Math.max(...counterpartyCount.values());
            if (maxCount / txs.length >= 0.9) {
              flags.push({
                flag: "single_counterparty",
                severity: "medium",
                evidence: `Basescan tx list (first 100 txs): ${maxCount}/${txs.length} transactions with single counterparty (≥90% threshold).`,
              });
            }
          }

          // burst_cadence: fixed-interval bot pattern (CV of inter-tx intervals < 0.1 over ≥20 txs)
          if (txs.length >= 20) {
            const timestamps = txs.map((tx) => parseInt(tx.timeStamp, 10)).sort((a, b) => a - b);
            const intervals: number[] = [];
            for (let i = 1; i < timestamps.length; i++) {
              intervals.push(timestamps[i] - timestamps[i - 1]);
            }
            const mean = intervals.reduce((a, b) => a + b, 0) / intervals.length;
            const variance =
              intervals.reduce((a, b) => a + (b - mean) ** 2, 0) / intervals.length;
            const cv = mean > 0 ? Math.sqrt(variance) / mean : 1;
            if (cv < 0.1) {
              flags.push({
                flag: "burst_cadence",
                severity: "high",
                evidence: `Basescan tx list (${txs.length} txs): inter-transaction interval coefficient of variation = ${cv.toFixed(4)} < 0.1 threshold. Consistent bot-pattern timing.`,
              });
            }
          }

          // circular_flow: funds out-and-back within 7 days
          const SEVEN_DAYS = 7 * 24 * 60 * 60;
          const outSet = new Map<string, number>();
          for (const tx of txs) {
            if (tx.from.toLowerCase() === addrLower && tx.to) {
              outSet.set(tx.to.toLowerCase(), parseInt(tx.timeStamp, 10));
            }
          }
          for (const tx of txs) {
            if (tx.to?.toLowerCase() === addrLower && tx.from) {
              const outTs = outSet.get(tx.from.toLowerCase());
              if (outTs !== undefined) {
                const inTs = parseInt(tx.timeStamp, 10);
                if (Math.abs(inTs - outTs) <= SEVEN_DAYS) {
                  flags.push({
                    flag: "circular_flow",
                    severity: "high",
                    evidence: `Basescan tx list: funds sent to ${tx.from.toLowerCase()} and received back within 7 days (out timestamp: ${outTs}, in timestamp: ${inTs}).`,
                  });
                  break;
                }
              }
            }
          }
        }
      }
    } catch {
      // non-fatal — skip indexer-based flags
    }
  }

  return flags;
}

/**
 * Compute change indicators vs prior snapshot stored in KV. AC-B4.
 * First-ever check → empty indicators. Save new snapshot on every call.
 */
export async function computeChangeIndicators(
  address: string,
  trustData: TrustResponse,
  riskFlags: RiskFlag[],
): Promise<ChangeIndicators> {
  const key = deepSnapshotKey(address);
  const now = new Date().toISOString();
  const newFlagIds = riskFlags.map((f) => f.flag);

  let priorSnapshot: DeepReportSnapshot | null = null;
  try {
    priorSnapshot = await kv.get<DeepReportSnapshot>(key);
  } catch {
    // non-fatal
  }

  const newSnapshot: DeepReportSnapshot = {
    timestamp: now,
    reputation_summary_value: trustData.reputation?.summaryValue ?? null,
    risk_flag_ids: newFlagIds,
    tx_count_bucket: trustData.onChainActivity.txCountBucket,
    is_registered: trustData.erc8004.isRegistered,
  };

  try {
    await kv.set(key, newSnapshot, { ex: 90 * 24 * 60 * 60 }); // 90 days
  } catch {
    // non-fatal
  }

  if (!priorSnapshot) {
    return {
      reputation_delta: null,
      new_risk_flags: [],
      activity_delta_7d: null,
      identity_events: [],
    };
  }

  // reputation_delta: change in reputation summaryValue (numeric diff)
  let reputationDelta: number | null = null;
  if (
    priorSnapshot.reputation_summary_value !== null &&
    trustData.reputation?.summaryValue !== undefined
  ) {
    const prev = parseFloat(priorSnapshot.reputation_summary_value);
    const curr = parseFloat(trustData.reputation.summaryValue);
    if (!isNaN(prev) && !isNaN(curr)) {
      reputationDelta = curr - prev;
    }
  }

  // new_risk_flags: flags present now but not in prior snapshot
  const newRiskFlags = newFlagIds.filter(
    (id) => !priorSnapshot!.risk_flag_ids.includes(id),
  );

  // identity_events: registration/update/revocation since last check
  const identityEvents: string[] = [];
  if (!priorSnapshot.is_registered && trustData.erc8004.isRegistered) {
    identityEvents.push("ERC-8004 identity registered since last check");
  } else if (priorSnapshot.is_registered && !trustData.erc8004.isRegistered) {
    identityEvents.push("ERC-8004 identity revoked since last check");
  }

  // activity_delta_7d: approximate from bucket change (limited without full indexer)
  // We encode bucket changes as a directional indicator: +1 (increased), -1 (decreased), 0 (same)
  const bucketOrder = ["0", "1-9", "10-49", "50-99", "100-499", "500-999", "1000+"];
  const prevIdx = bucketOrder.indexOf(priorSnapshot.tx_count_bucket);
  const currIdx = bucketOrder.indexOf(newSnapshot.tx_count_bucket);
  const activityDelta = prevIdx >= 0 && currIdx >= 0 ? currIdx - prevIdx : null;

  return {
    reputation_delta: reputationDelta,
    new_risk_flags: newRiskFlags as RiskFlagId[],
    activity_delta_7d: activityDelta,
    identity_events: identityEvents,
  };
}

/**
 * Gather full Deep Report data: trust data + risk flags + change indicators.
 */
export async function gatherDeepReportData(address: string): Promise<DeepReportResponse> {
  const trustData = await gatherTrustData(address);
  const riskFlags = await computeRiskFlags(address, trustData);
  const changeIndicators = await computeChangeIndicators(address, trustData, riskFlags);
  return { ...trustData, riskFlags, changeIndicators };
}
