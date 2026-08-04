/**
 * GET /api/admin/funnel-metrics
 *
 * Operator-only conversion-funnel aggregates.
 * No PII in response — only counts and rates.
 *
 * Response shape:
 *   {
 *     daily: [{ date, signups, connected, activated, paid }],   // last 90 days, newest first
 *     cumulative: { signups, connected, activated, paid },
 *     rates: { signup_to_connected, connected_to_activated, signup_to_activated, activated_to_paid, signup_to_paid },
 *     meta: { scanned_apikeys, scanned_firstcalls, scanned_subs, as_of }
 *   }
 *
 * Definitions (from Spec SCA-263 / SCA-275):
 *   signups   – unique addresses, bucketed by their earliest ApiKeyRecord.createdAt (D2)
 *   connected – unique addresses with ≥1 ApiKeyRecord.firstUsedAt, bucketed by earliest firstUsedAt (D2.5)
 *   activated – addresses with a `firstcall:{addr}` key, bucketed by that value (D3)
 *   paid      – subscription with paidAt AND (amountUSD > 0 OR txHash matches real on-chain
 *               hash /^0x[0-9a-fA-F]{64}$/); sentinel strings excluded by design (D4-v2)
 *               bucketed by paidAt (D4-v2)
 *
 * Auth: x-q402-admin-key header timing-safe-compared against ADMIN_SECRET.
 *
 * Scan strategy: three cursor-based SCAN passes (apikey:*, firstcall:*, sub:*)
 * followed by chunked MGET for values. One bounded pass; no per-account serial
 * fan-out. Allows seconds-level latency on large namespaces.
 */

import { NextRequest, NextResponse } from "next/server";
import { timingSafeEqual } from "node:crypto";
import { kv } from "@vercel/kv";

export const runtime = "nodejs";

const SCAN_COUNT   = 200;
// D4-v2: real on-chain hashes are exactly 0x + 64 hex digits.
// Sentinel strings ("google-signup", "admin_grant:unknown", etc.) never match.
const TX_HASH_RE = /^0x[0-9a-fA-F]{64}$/;
const MAX_SCAN_ITERS = 10_000;
const MGET_CHUNK   = 100;
const WINDOW_DAYS  = 90;

function adminAuth(req: NextRequest): boolean {
  const expected = process.env.ADMIN_SECRET;
  if (!expected) return false;
  const presented = req.headers.get("x-q402-admin-key") ?? "";
  if (presented.length !== expected.length) return false;
  try {
    return timingSafeEqual(Buffer.from(presented), Buffer.from(expected));
  } catch {
    return false;
  }
}

async function scanKeys(pattern: string): Promise<string[]> {
  const keys: string[] = [];
  let cursor: string | number = 0;
  let iters = 0;
  do {
    const [next, batch]: [string | number, string[]] = await kv.scan(cursor, {
      match: pattern,
      count: SCAN_COUNT,
    });
    cursor = next;
    keys.push(...batch);
    iters++;
    if (iters >= MAX_SCAN_ITERS) break;
  } while (String(cursor) !== "0");
  return keys;
}

async function mgetChunked<T>(keys: string[]): Promise<(T | null)[]> {
  if (keys.length === 0) return [];
  const out: (T | null)[] = [];
  for (let i = 0; i < keys.length; i += MGET_CHUNK) {
    const chunk = keys.slice(i, i + MGET_CHUNK);
    const vals = await kv.mget<(T | null)[]>(...chunk);
    out.push(...vals);
  }
  return out;
}

function isoToDate(iso: string | null | undefined): string | null {
  if (typeof iso !== "string" || iso.length < 10) return null;
  const d = iso.slice(0, 10);
  return /^\d{4}-\d{2}-\d{2}$/.test(d) ? d : null;
}

function safeDivide(num: number, den: number): number {
  if (den === 0) return 0;
  const r = num / den;
  return Number.isFinite(r) ? Math.min(1, Math.max(0, r)) : 0;
}

interface ApiKeyRecord {
  address?: unknown;
  createdAt?: unknown;
  active?: unknown;
  plan?: unknown;
  firstUsedAt?: unknown;
}

interface SubRecord {
  paidAt?: unknown;
  amountUSD?: unknown;
  txHash?: unknown;
  signupSource?: unknown;
}

interface BySourceEntry {
  signups: number;
  connected: number;
  activated: number;
  paid: number;
  rates: {
    signup_to_connected: number;
    connected_to_activated: number;
    signup_to_activated: number;
    activated_to_paid: number;
    signup_to_paid: number;
  };
}

export async function GET(req: NextRequest): Promise<NextResponse> {
  if (!adminAuth(req)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const asOf = new Date().toISOString();
  const nowMs = Date.now();

  // Build the 90-day date window (YYYY-MM-DD strings, newest-first order)
  const dateList: string[] = [];
  for (let d = 0; d < WINDOW_DAYS; d++) {
    dateList.push(new Date(nowMs - d * 86_400_000).toISOString().slice(0, 10));
  }
  const minDate = dateList[dateList.length - 1]; // oldest in window
  const dateSet = new Set(dateList);

  // Mutable counters per date (initialised to 0)
  const signupsByDay    = new Map<string, number>(dateList.map(d => [d, 0]));
  const connectedByDay  = new Map<string, number>(dateList.map(d => [d, 0]));
  const activatedByDay  = new Map<string, number>(dateList.map(d => [d, 0]));
  const paidByDay       = new Map<string, number>(dateList.map(d => [d, 0]));

  // ── 1. apikey:* → signup dates ────────────────────────────────────────────
  // Scan all API-key records, find the earliest createdAt per address.
  // This is D2: "earliest ApiKeyRecord.createdAt for that address".
  const apikeyKeys = await scanKeys("apikey:*");
  const apikeyVals = await mgetChunked<ApiKeyRecord>(apikeyKeys);

  const earliestKey  = new Map<string, string>(); // addr → earliest createdAt ISO
  const earliestUsed = new Map<string, string>(); // addr → earliest firstUsedAt ISO
  for (const rec of apikeyVals) {
    if (!rec || typeof rec !== "object") continue;
    const addr = typeof rec.address === "string" ? rec.address.toLowerCase() : "";
    const created = typeof rec.createdAt === "string" ? rec.createdAt : "";
    if (!addr || !created) continue;
    const prev = earliestKey.get(addr);
    if (!prev || created < prev) earliestKey.set(addr, created);

    // connected: track earliest firstUsedAt per address
    const firstUsed = typeof rec.firstUsedAt === "string" ? rec.firstUsedAt : "";
    if (firstUsed) {
      const prevUsed = earliestUsed.get(addr);
      if (!prevUsed || firstUsed < prevUsed) earliestUsed.set(addr, firstUsed);
    }
  }

  let cumSignups = 0;
  for (const [, created] of earliestKey) {
    const d = isoToDate(created);
    if (!d) continue;
    cumSignups++;
    if (dateSet.has(d)) signupsByDay.set(d, (signupsByDay.get(d) ?? 0) + 1);
  }

  let cumConnected = 0;
  for (const [, firstUsed] of earliestUsed) {
    const d = isoToDate(firstUsed);
    if (!d) continue;
    cumConnected++;
    if (dateSet.has(d)) connectedByDay.set(d, (connectedByDay.get(d) ?? 0) + 1);
  }

  // ── 2. firstcall:* → activation dates ────────────────────────────────────
  // D3: only accounts with a written firstCallAt are counted as "activated".
  // The value is an ISO timestamp string.
  const firstcallKeys = await scanKeys("firstcall:*");
  const firstcallVals = await mgetChunked<string>(firstcallKeys);

  const cumActivated = firstcallKeys.length;
  for (const val of firstcallVals) {
    if (typeof val !== "string") continue;
    const d = isoToDate(val);
    if (d && dateSet.has(d)) activatedByDay.set(d, (activatedByDay.get(d) ?? 0) + 1);
  }

  // ── 3. sub:* → paid accounts + source index ──────────────────────────────
  // D4: paidAt non-empty AND (amountUSD > 0 OR txHash non-empty).
  // Bucketed by paidAt date.
  // Also builds addrToSource for bySource aggregation (AC-9 through AC-12).
  const subKeys = await scanKeys("sub:*");
  const subVals = await mgetChunked<SubRecord>(subKeys);

  // addr → normalised signupSource (or "unknown" when field absent/empty)
  const addrToSource = new Map<string, string>();
  let cumPaid = 0;
  // Track paid addresses and their sources for bySource.paid
  const paidAddrToSource = new Map<string, string>();
  for (let i = 0; i < subKeys.length; i++) {
    const sub = subVals[i];
    if (!sub || typeof sub !== "object") continue;
    const addr = subKeys[i].slice("sub:".length).toLowerCase();
    const src = typeof sub.signupSource === "string" && sub.signupSource
      ? sub.signupSource
      : "unknown";
    addrToSource.set(addr, src);

    const paidAt = typeof sub.paidAt === "string" ? sub.paidAt : "";
    if (!paidAt) continue;
    const hasMoney = (typeof sub.amountUSD === "number" && sub.amountUSD > 0)
      || (typeof sub.txHash === "string" && TX_HASH_RE.test(sub.txHash));
    if (!hasMoney) continue;
    cumPaid++;
    const d = isoToDate(paidAt);
    if (d && dateSet.has(d)) paidByDay.set(d, (paidByDay.get(d) ?? 0) + 1);
    paidAddrToSource.set(addr, src);
  }

  // ── 4. bySource aggregation ───────────────────────────────────────────────
  // Groups all four funnel stages by signupSource without extra scan passes.
  const bsCounters = new Map<string, { signups: number; connected: number; activated: number; paid: number }>();
  function bsGet(src: string) {
    let e = bsCounters.get(src);
    if (!e) { e = { signups: 0, connected: 0, activated: 0, paid: 0 }; bsCounters.set(src, e); }
    return e;
  }
  for (const [addr] of earliestKey) {
    bsGet(addrToSource.get(addr) ?? "unknown").signups++;
  }
  for (const [addr] of earliestUsed) {
    bsGet(addrToSource.get(addr) ?? "unknown").connected++;
  }
  for (const key of firstcallKeys) {
    const addr = key.slice("firstcall:".length).toLowerCase();
    bsGet(addrToSource.get(addr) ?? "unknown").activated++;
  }
  for (const [, src] of paidAddrToSource) {
    bsGet(src).paid++;
  }
  const bySource: Record<string, BySourceEntry> = {};
  for (const [src, c] of bsCounters) {
    bySource[src] = {
      signups:   c.signups,
      connected: c.connected,
      activated: c.activated,
      paid:      c.paid,
      rates: {
        signup_to_connected:    safeDivide(c.connected, c.signups),
        connected_to_activated: safeDivide(c.activated, c.connected),
        signup_to_activated:    safeDivide(c.activated, c.signups),
        activated_to_paid:      safeDivide(c.paid,      c.activated),
        signup_to_paid:         safeDivide(c.paid,      c.signups),
      },
    };
  }

  // ── 5. Build response ─────────────────────────────────────────────────────
  const daily = dateList.map(date => ({
    date,
    signups:   signupsByDay.get(date)   ?? 0,
    connected: connectedByDay.get(date) ?? 0,
    activated: activatedByDay.get(date) ?? 0,
    paid:      paidByDay.get(date)      ?? 0,
  }));

  const cumulative = {
    signups:   cumSignups,
    connected: cumConnected,
    activated: cumActivated,
    paid:      cumPaid,
  };

  const rates = {
    signup_to_connected:    safeDivide(cumConnected, cumSignups),
    connected_to_activated: safeDivide(cumActivated, cumConnected),
    signup_to_activated:    safeDivide(cumActivated, cumSignups),
    activated_to_paid:      safeDivide(cumPaid,      cumActivated),
    signup_to_paid:         safeDivide(cumPaid,      cumSignups),
  };

  // Meta: scan counts for AC-11 (bounded scan evidence)
  const meta = {
    scanned_apikeys:    apikeyKeys.length,
    scanned_firstcalls: firstcallKeys.length,
    scanned_subs:       subKeys.length,
    window_days:        WINDOW_DAYS,
    min_date:           minDate,
    as_of:              asOf,
  };

  const body = JSON.stringify({ daily, cumulative, rates, meta, bySource });

  // AC-10: assert no PII leaked before sending
  const PII_ADDR  = /0x[0-9a-fA-F]{40}/;
  const PII_EMAIL = /@/;
  if (PII_ADDR.test(body) || PII_EMAIL.test(body)) {
    console.error("[funnel-metrics] PII leak detected in response — aborting");
    return NextResponse.json({ error: "internal_error" }, { status: 500 });
  }

  return new NextResponse(body, {
    status: 200,
    headers: { "content-type": "application/json" },
  });
}
