/**
 * GET /api/settlements/public
 *
 * Returns the most recent N Base mainnet (eip155:8453) settlement tx hashes
 * so external auditors can verify ERC-8021 Builder Code attribution without
 * any credentials. Public posture matches app/api/stats/public/route.ts:
 * no auth, CORS *, CDN cache headers, X-Robots-Tag: noindex.
 *
 * Data source: relaytx:{addr}:{YYYY-MM} KV lists, filtered to chain==="base",
 * scanning current + previous month only (two keys per address at most).
 * No payment-party addresses, amounts, tokens, API keys, or internal IDs
 * leave this route — only txHash + block (null for relay path) + timestamp.
 *
 * Scan bounds (constraint §3 of SCA-866 spec):
 *   MAX_KEYS      = 500  — at most 500 address-month slices scanned; keeps
 *                          KV read budget bounded even with thousands of keys.
 *   DEADLINE_MS   = 8000 — stop after 8 s wall time; Vercel Functions default
 *                          timeout is 10 s, leaving safe headroom.
 *   ITEMS_PER_KEY = 50   — read only the 50 most-recent entries per address-
 *                          month slice. Base settlements are infrequent per
 *                          address; 50 is ample without blowing KV bandwidth.
 * Touching either bound sets partial:true in the response.
 */
import { NextResponse } from "next/server";
import { kv } from "@vercel/kv";
import type { RelayedTx } from "@/app/lib/db";

// Public posture — aligned with app/api/stats/public/route.ts:34,39-50,84-86
const CACHE_HEADER = "public, s-maxage=60, stale-while-revalidate=120";

const CORS_HEADERS: Record<string, string> = {
  "Access-Control-Allow-Origin":  "*",
  "Access-Control-Allow-Methods": "GET, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type",
  "Access-Control-Max-Age":       "86400",
};

const RESPONSE_HEADERS: Record<string, string> = {
  "Cache-Control":   CACHE_HEADER,
  "X-Robots-Tag":    "noindex, nofollow",
  ...CORS_HEADERS,
};

// Scan bounds — see file-level comment for rationale.
const MAX_KEYS      = 500;
const DEADLINE_MS   = 8_000;
const ITEMS_PER_KEY = 50;

const LIMIT_MAX     = 20;
const LIMIT_DEFAULT = 20;

// chain stored as "base" in RelayedTx; CAIP-2 form is eip155:8453.
// chainId 8453 source: app/lib/relayer.ts:299 CHAIN_CONFIG.base.chainId.
const BASE_CHAIN_LABEL = "base";
const BASE_CHAIN_CAIP2 = "eip155:8453";

const TX_HASH_RE = /^0x[0-9a-fA-F]{64}$/;

function ym(date = new Date()): string {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}`;
}

function parseLimit(raw: string | null): number {
  if (raw === null) return LIMIT_DEFAULT;
  const n = parseInt(raw, 10);
  // ?limit=0, negative, or non-numeric → default 20
  if (!Number.isFinite(n) || n <= 0) return LIMIT_DEFAULT;
  return Math.min(n, LIMIT_MAX);
}

export async function GET(request: Request) {
  try {
    const url    = new URL(request.url);
    const limit  = parseLimit(url.searchParams.get("limit"));
    const deadline = Date.now() + DEADLINE_MS;

    const candidates: Array<{ txHash: string; block: null; timestamp: string }> = [];
    let partial     = false;
    let keysScanned = 0;

    // Scan only current month + previous month (two month-keys per address).
    const now  = new Date();
    const prev = new Date(now);
    prev.setMonth(prev.getMonth() - 1);
    const months = [ym(now), ym(prev)];

    outer:
    for (const month of months) {
      let cursor: string | number = 0;

      do {
        if (Date.now() >= deadline) { partial = true; break outer; }

        const [next, batch]: [string | number, string[]] = await kv.scan(cursor, {
          match: `relaytx:*:${month}`,
          count: 100,
        });
        cursor = next;

        for (const key of batch) {
          if (keysScanned >= MAX_KEYS) { partial = true; break outer; }
          if (Date.now() >= deadline)  { partial = true; break outer; }

          keysScanned++;
          let txs: RelayedTx[] = [];

          // LIST format (modern)
          try {
            const list = await kv.lrange<RelayedTx>(key, -ITEMS_PER_KEY, -1);
            if (list.length > 0) txs = list;
          } catch { /* WRONGTYPE — legacy JSON-array key; fall through */ }

          // Legacy JSON-array fallback
          if (txs.length === 0) {
            try {
              const arr = (await kv.get<RelayedTx[]>(key)) ?? [];
              txs = arr.slice(-ITEMS_PER_KEY);
            } catch { /* ignore — key may be an unsupported type */ }
          }

          for (const tx of txs) {
            if (tx.chain !== BASE_CHAIN_LABEL) continue;
            if (!tx.relayTxHash || !TX_HASH_RE.test(tx.relayTxHash)) continue;
            candidates.push({
              txHash:    tx.relayTxHash,
              block:     null,
              timestamp: tx.relayedAt,
            });
          }
        }
      } while (String(cursor) !== "0");
    }

    // Sort newest-first, deduplicate on txHash, take top `limit`.
    candidates.sort((a, b) => b.timestamp.localeCompare(a.timestamp));
    const seen  = new Set<string>();
    const items: typeof candidates = [];
    for (const c of candidates) {
      if (seen.has(c.txHash)) continue;
      seen.add(c.txHash);
      items.push(c);
      if (items.length >= limit) break;
    }

    return NextResponse.json(
      {
        chain:   BASE_CHAIN_CAIP2,
        count:   items.length,
        asOf:    new Date().toISOString(),
        partial,
        items,
      },
      { headers: RESPONSE_HEADERS },
    );
  } catch (err) {
    console.error("[settlements/public] scan failed:", err);
    return NextResponse.json(
      { error: "settlements_unavailable" },
      { status: 500, headers: { ...CORS_HEADERS, "Cache-Control": "no-store" } },
    );
  }
}

export async function OPTIONS() {
  return new NextResponse(null, { status: 204, headers: CORS_HEADERS });
}
