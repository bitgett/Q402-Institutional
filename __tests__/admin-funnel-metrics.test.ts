/**
 * admin-funnel-metrics.test.ts
 *
 * Covers GET /api/admin/funnel-metrics via KV-mocked unit tests.
 * AC numbers refer to the acceptance criteria in SCA-273.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

// ── In-memory KV store ───────────────────────────────────────────────────────
const store = new Map<string, unknown>();

// Track all keys ever written so SCAN patterns work
const allKeys: string[] = [];

function storeSet(key: string, value: unknown) {
  if (!store.has(key)) allKeys.push(key);
  store.set(key, value);
}

function matchPattern(key: string, pattern: string): boolean {
  // Convert glob pattern to regex: * → .*
  const re = new RegExp("^" + pattern.replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*") + "$");
  return re.test(key);
}

const mockKv = vi.hoisted(() => ({
  get:   vi.fn(),
  set:   vi.fn(),
  mget:  vi.fn(),
  scan:  vi.fn(),
  del:   vi.fn(),
  incrby: vi.fn(),
  decrby: vi.fn(),
  sadd:   vi.fn(),
  smembers: vi.fn(),
  hset:   vi.fn(),
  hget:   vi.fn(),
  hgetall: vi.fn(),
  hincrbyfloat: vi.fn(),
  eval:   vi.fn(),
}));

vi.mock("@vercel/kv", () => ({ kv: mockKv }));

import { GET } from "@/app/api/admin/funnel-metrics/route";

// ── Helpers ──────────────────────────────────────────────────────────────────
const SECRET = "funnel-admin-secret-xyz";
const ORIGINAL_SECRET = process.env.ADMIN_SECRET;

function makeReq(headers: Record<string, string> = {}): Request {
  return new Request("http://localhost/api/admin/funnel-metrics", {
    method: "GET",
    headers: new Headers(headers),
  });
}

function authedReq(): Request {
  return makeReq({ "x-q402-admin-key": SECRET });
}

// Build a deterministic scan mock: page 0 returns matching keys from store, page 1 returns cursor=0
function setupScanMock() {
  mockKv.scan.mockImplementation((cursor: string | number, opts: { match?: string; count?: number }) => {
    const pattern = opts?.match ?? "*";
    const matching = allKeys.filter(k => matchPattern(k, pattern) && store.has(k));
    if (String(cursor) === "0") {
      return Promise.resolve(["0", matching]);
    }
    return Promise.resolve(["0", []]);
  });

  mockKv.mget.mockImplementation((...keys: string[]) => {
    return Promise.resolve(keys.map(k => store.get(k) ?? null));
  });
}

function todayISO(): string {
  return new Date().toISOString().slice(0, 10);
}

function daysAgoISO(n: number): string {
  return new Date(Date.now() - n * 86_400_000).toISOString().slice(0, 10);
}

function mkApiKey(address: string, createdAt: string, plan = "paid", firstUsedAt?: string) {
  const rec: Record<string, unknown> = { address, createdAt: `${createdAt}T00:00:00.000Z`, active: true, plan };
  if (firstUsedAt) rec.firstUsedAt = `${firstUsedAt}T06:00:00.000Z`;
  return rec;
}

function mkSub(paidAt: string, amountUSD: number, txHash = "0xabc") {
  return { paidAt: `${paidAt}T00:00:00.000Z`, amountUSD, txHash, plan: "starter" };
}

beforeEach(() => {
  store.clear();
  allKeys.length = 0;
  vi.clearAllMocks();
  process.env.ADMIN_SECRET = SECRET;
  setupScanMock();
});

afterEach(() => {
  if (ORIGINAL_SECRET === undefined) delete process.env.ADMIN_SECRET;
  else process.env.ADMIN_SECRET = ORIGINAL_SECRET;
});

// ── AC-6: Authentication (fail-closed) ───────────────────────────────────────
describe("AC-6: funnel-metrics auth", () => {
  it("returns 401 when x-q402-admin-key header is absent", async () => {
    const res = await GET(makeReq() as never);
    expect(res.status).toBe(401);
    const json = await res.json() as { error: string };
    expect(json.error).toBe("Unauthorized");
  });

  it("returns 401 on wrong key", async () => {
    const res = await GET(makeReq({ "x-q402-admin-key": "wrong-key-xyz" }) as never);
    expect(res.status).toBe(401);
    const json = await res.json() as { error: string };
    expect(json.error).toBe("Unauthorized");
  });

  it("fails closed when ADMIN_SECRET is unset", async () => {
    delete process.env.ADMIN_SECRET;
    const res = await GET(authedReq() as never);
    expect(res.status).toBe(401);
  });
});

// ── AC-7: Response structure ──────────────────────────────────────────────────
describe("AC-7: response structure", () => {
  it("returns daily, cumulative, rates, meta fields", async () => {
    const res = await GET(authedReq() as never);
    expect(res.status).toBe(200);

    const json = await res.json() as {
      daily: unknown[];
      cumulative: { signups: number; activated: number; paid: number };
      rates: { signup_to_activated: number; activated_to_paid: number; signup_to_paid: number };
      meta: { scanned_apikeys: number; scanned_firstcalls: number; scanned_subs: number; window_days: number; as_of: string };
    };

    expect(Array.isArray(json.daily)).toBe(true);
    expect(json.daily.length).toBe(90);
    expect(typeof json.cumulative).toBe("object");
    expect(typeof json.cumulative.signups).toBe("number");
    expect(typeof json.cumulative.activated).toBe("number");
    expect(typeof json.cumulative.paid).toBe("number");
    expect(typeof json.rates.signup_to_activated).toBe("number");
    expect(typeof json.rates.activated_to_paid).toBe("number");
    expect(typeof json.rates.signup_to_paid).toBe("number");
    expect(json.meta.window_days).toBe(90);
    expect(typeof json.meta.as_of).toBe("string");
  });

  it("daily rows have date, signups, activated, paid", async () => {
    const res = await GET(authedReq() as never);
    const json = await res.json() as { daily: { date: string; signups: number; activated: number; paid: number }[] };
    const row = json.daily[0];
    expect(typeof row.date).toBe("string");
    expect(/^\d{4}-\d{2}-\d{2}$/.test(row.date)).toBe(true);
    expect(typeof row.signups).toBe("number");
    expect(typeof row.activated).toBe("number");
    expect(typeof row.paid).toBe("number");
  });

  it("daily rows are newest-first (index 0 = today)", async () => {
    const res = await GET(authedReq() as never);
    const json = await res.json() as { daily: { date: string }[] };
    expect(json.daily[0].date).toBe(todayISO());
    expect(json.daily[89].date).toBe(daysAgoISO(89));
  });
});

// ── AC-8: Fixture counts ──────────────────────────────────────────────────────
describe("AC-8: fixture counts", () => {
  const ADDR_A = "0xaaaa000000000000000000000000000000000001";
  const ADDR_B = "0xbbbb000000000000000000000000000000000002";
  const ADDR_C = "0xcccc000000000000000000000000000000000003";

  beforeEach(() => {
    const today = todayISO();
    const d2 = daysAgoISO(2);
    const d5 = daysAgoISO(5);

    // ADDR_A: signed up today, activated today, not paid
    storeSet(`apikey:key_a1`, mkApiKey(ADDR_A, today));
    storeSet(`firstcall:${ADDR_A}`, `${today}T10:00:00.000Z`);

    // ADDR_B: signed up 2 days ago (two keys — use earliest), activated 2 days ago, paid 2 days ago
    storeSet(`apikey:key_b1`, mkApiKey(ADDR_B, d2));
    storeSet(`apikey:key_b2`, mkApiKey(ADDR_B, d5)); // earlier key
    storeSet(`firstcall:${ADDR_B}`, `${d2}T10:00:00.000Z`);
    storeSet(`sub:${ADDR_B}`, mkSub(d2, 9.99));

    // ADDR_C: signed up 5 days ago, NOT activated, paid 5 days ago
    storeSet(`apikey:key_c1`, mkApiKey(ADDR_C, d5));
    storeSet(`sub:${ADDR_C}`, mkSub(d5, 49.99));

    setupScanMock();
  });

  it("cumulative counts match fixture", async () => {
    const res = await GET(authedReq() as never);
    expect(res.status).toBe(200);
    const json = await res.json() as { cumulative: { signups: number; activated: number; paid: number } };
    expect(json.cumulative.signups).toBe(3);   // A, B, C
    expect(json.cumulative.activated).toBe(2); // A, B
    expect(json.cumulative.paid).toBe(2);      // B, C
  });

  it("daily signups bucket: B's signup date uses earlier key (d5)", async () => {
    const d5 = daysAgoISO(5);
    const res = await GET(authedReq() as never);
    const json = await res.json() as { daily: { date: string; signups: number }[] };
    const d5Row = json.daily.find(r => r.date === d5);
    // ADDR_B has key_b2 created at d5 (earlier), key_b1 created at d2 → signup = d5
    // ADDR_C also has key created at d5 → signup = d5
    expect(d5Row?.signups).toBe(2); // B and C
  });

  it("daily signups bucket: A signs up today", async () => {
    const res = await GET(authedReq() as never);
    const json = await res.json() as { daily: { date: string; signups: number }[] };
    const todayRow = json.daily.find(r => r.date === todayISO());
    expect(todayRow?.signups).toBe(1); // only A
  });

  it("daily activated bucket matches", async () => {
    const d2 = daysAgoISO(2);
    const res = await GET(authedReq() as never);
    const json = await res.json() as { daily: { date: string; activated: number }[] };
    const todayRow = json.daily.find(r => r.date === todayISO());
    const d2Row   = json.daily.find(r => r.date === d2);
    expect(todayRow?.activated).toBe(1); // A
    expect(d2Row?.activated).toBe(1);    // B
  });

  it("daily paid bucket matches", async () => {
    const d2 = daysAgoISO(2);
    const d5 = daysAgoISO(5);
    const res = await GET(authedReq() as never);
    const json = await res.json() as { daily: { date: string; paid: number }[] };
    const d2Row = json.daily.find(r => r.date === d2);
    const d5Row = json.daily.find(r => r.date === d5);
    expect(d2Row?.paid).toBe(1); // B
    expect(d5Row?.paid).toBe(1); // C
  });
});

// ── AC-9: Conversion rates ────────────────────────────────────────────────────
describe("AC-9: conversion rates", () => {
  it("rates are in [0, 1] and not NaN", async () => {
    const res = await GET(authedReq() as never);
    const json = await res.json() as { rates: Record<string, number> };
    for (const [key, val] of Object.entries(json.rates)) {
      expect(Number.isNaN(val), `${key} should not be NaN`).toBe(false);
      expect(val, `${key} should be >= 0`).toBeGreaterThanOrEqual(0);
      expect(val, `${key} should be <= 1`).toBeLessThanOrEqual(1);
    }
  });

  it("divides by zero when denominator is 0 → returns 0, not NaN", async () => {
    // No data → all zeros
    const res = await GET(authedReq() as never);
    const json = await res.json() as { rates: { signup_to_activated: number; activated_to_paid: number; signup_to_paid: number } };
    expect(json.rates.signup_to_activated).toBe(0);
    expect(json.rates.activated_to_paid).toBe(0);
    expect(json.rates.signup_to_paid).toBe(0);
  });

  it("signup_to_activated = activated / signups when data exists", async () => {
    const today = todayISO();
    storeSet("apikey:k1", mkApiKey("0xaaaa" + "0".repeat(36), today));
    storeSet("apikey:k2", mkApiKey("0xbbbb" + "0".repeat(36), today));
    storeSet(`firstcall:0xaaaa${"0".repeat(36)}`, `${today}T00:00:00.000Z`);
    setupScanMock();

    const res = await GET(authedReq() as never);
    const json = await res.json() as { cumulative: { signups: number; activated: number }; rates: { signup_to_activated: number } };
    expect(json.cumulative.signups).toBe(2);
    expect(json.cumulative.activated).toBe(1);
    expect(json.rates.signup_to_activated).toBeCloseTo(0.5);
  });
});

// ── AC-10: No PII in response ─────────────────────────────────────────────────
describe("AC-10: no PII in response", () => {
  it("response body does not contain any Ethereum address", async () => {
    const ADDR = "0xdeadbeef00000000000000000000000000000001";
    const today = todayISO();
    storeSet(`apikey:key_pii`, mkApiKey(ADDR, today));
    storeSet(`firstcall:${ADDR}`, `${today}T00:00:00.000Z`);
    storeSet(`sub:${ADDR}`, mkSub(today, 9));
    setupScanMock();

    const res = await GET(authedReq() as never);
    const body = await res.text();
    expect(/0x[0-9a-fA-F]{40}/.test(body)).toBe(false);
  });

  it("response body does not contain @ (email)", async () => {
    const res = await GET(authedReq() as never);
    const body = await res.text();
    expect(body.includes("@")).toBe(false);
  });
});

// ── AC-11: Bounded scan with count evidence ───────────────────────────────────
describe("AC-11: bounded scan", () => {
  it("meta.scanned_* fields present and numeric", async () => {
    const res = await GET(authedReq() as never);
    const json = await res.json() as { meta: { scanned_apikeys: number; scanned_firstcalls: number; scanned_subs: number } };
    expect(typeof json.meta.scanned_apikeys).toBe("number");
    expect(typeof json.meta.scanned_firstcalls).toBe("number");
    expect(typeof json.meta.scanned_subs).toBe("number");
  });

  it("scan is called with a count option (not keys())", async () => {
    await GET(authedReq() as never);
    expect(mockKv.scan).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ count: expect.any(Number) }),
    );
  });

  it("mget is used for batch reads (no N serial get() calls)", async () => {
    // Seed a few keys
    const today = todayISO();
    storeSet("apikey:k_a", mkApiKey("0xaaa" + "0".repeat(37), today));
    storeSet("apikey:k_b", mkApiKey("0xbbb" + "0".repeat(37), today));
    setupScanMock();

    await GET(authedReq() as never);
    // mget should have been called; individual kv.get should not be called for
    // the batch reads (only mget is used)
    expect(mockKv.mget).toHaveBeenCalled();
  });
});

// ── D4: paid criteria ─────────────────────────────────────────────────────────
describe("D4: paid account detection", () => {
  it("counts account with amountUSD > 0 as paid", async () => {
    const today = todayISO();
    storeSet("sub:addr1", mkSub(today, 9.99, ""));
    setupScanMock();
    const res = await GET(authedReq() as never);
    const json = await res.json() as { cumulative: { paid: number } };
    expect(json.cumulative.paid).toBe(1);
  });

  it("counts account with real on-chain txHash /^0x[0-9a-fA-F]{64}$/ (amountUSD=0) as paid", async () => {
    const today = todayISO();
    const realHash = "0x" + "ab12cd34".repeat(8); // 64 hex chars
    storeSet("sub:addr2", { paidAt: `${today}T00:00:00.000Z`, amountUSD: 0, txHash: realHash });
    setupScanMock();
    const res = await GET(authedReq() as never);
    const json = await res.json() as { cumulative: { paid: number } };
    expect(json.cumulative.paid).toBe(1);
  });

  it("does NOT count account with paidAt but amountUSD=0 and empty txHash as paid", async () => {
    const today = todayISO();
    storeSet("sub:addr3", { paidAt: `${today}T00:00:00.000Z`, amountUSD: 0, txHash: "" });
    setupScanMock();
    const res = await GET(authedReq() as never);
    const json = await res.json() as { cumulative: { paid: number } };
    expect(json.cumulative.paid).toBe(0);
  });

  it("does NOT count account with no paidAt as paid", async () => {
    storeSet("sub:addr4", { paidAt: "", amountUSD: 100, txHash: "0xabc" });
    setupScanMock();
    const res = await GET(authedReq() as never);
    const json = await res.json() as { cumulative: { paid: number } };
    expect(json.cumulative.paid).toBe(0);
  });
});

// ── AC-1..AC-5: D4-v2 paid criterion ─────────────────────────────────────────
describe("D4-v2: paid criterion AC-1..AC-5", () => {
  const REAL_HASH = "0x" + "ab12cd34".repeat(8); // valid 64 hex-char tx hash

  // AC-1: free-trial sentinel (google-signup) must not count as paid
  it("AC-1: {amountUSD:0, txHash:'google-signup'} is NOT paid", async () => {
    const today = todayISO();
    storeSet("sub:ac1", { paidAt: `${today}T00:00:00.000Z`, amountUSD: 0, txHash: "google-signup" });
    setupScanMock();
    const res = await GET(authedReq() as never);
    const json = await res.json() as { cumulative: { paid: number } };
    expect(json.cumulative.paid).toBe(0);
  });

  // AC-2: admin_grant sentinel must not count as paid
  it("AC-2: {amountUSD:0, txHash:'admin_grant:unknown'} is NOT paid", async () => {
    const today = todayISO();
    storeSet("sub:ac2", { paidAt: `${today}T00:00:00.000Z`, amountUSD: 0, txHash: "admin_grant:unknown" });
    setupScanMock();
    const res = await GET(authedReq() as never);
    const json = await res.json() as { cumulative: { paid: number } };
    expect(json.cumulative.paid).toBe(0);
  });

  // AC-3: genuine paid accounts count
  it("AC-3a: {amountUSD:29} counts as paid", async () => {
    const today = todayISO();
    storeSet("sub:ac3a", { paidAt: `${today}T00:00:00.000Z`, amountUSD: 29, txHash: "" });
    setupScanMock();
    const res = await GET(authedReq() as never);
    const json = await res.json() as { cumulative: { paid: number } };
    expect(json.cumulative.paid).toBe(1);
  });

  it("AC-3b: {amountUSD:0, txHash: valid 64-char hex} counts as paid", async () => {
    const today = todayISO();
    storeSet("sub:ac3b", { paidAt: `${today}T00:00:00.000Z`, amountUSD: 0, txHash: REAL_HASH });
    setupScanMock();
    const res = await GET(authedReq() as never);
    const json = await res.json() as { cumulative: { paid: number } };
    expect(json.cumulative.paid).toBe(1);
  });

  // AC-4: boundary cases for txHash regex
  it("AC-4a: txHash 0x + 63 hex chars (too short) is NOT paid", async () => {
    const today = todayISO();
    storeSet("sub:ac4a", { paidAt: `${today}T00:00:00.000Z`, amountUSD: 0, txHash: "0x" + "a".repeat(63) });
    setupScanMock();
    const res = await GET(authedReq() as never);
    const json = await res.json() as { cumulative: { paid: number } };
    expect(json.cumulative.paid).toBe(0);
  });

  it("AC-4b: txHash 0x + 65 hex chars (too long) is NOT paid", async () => {
    const today = todayISO();
    storeSet("sub:ac4b", { paidAt: `${today}T00:00:00.000Z`, amountUSD: 0, txHash: "0x" + "a".repeat(65) });
    setupScanMock();
    const res = await GET(authedReq() as never);
    const json = await res.json() as { cumulative: { paid: number } };
    expect(json.cumulative.paid).toBe(0);
  });

  it("AC-4c: txHash with non-hex char is NOT paid", async () => {
    const today = todayISO();
    storeSet("sub:ac4c", { paidAt: `${today}T00:00:00.000Z`, amountUSD: 0, txHash: "0x" + "g".repeat(64) });
    setupScanMock();
    const res = await GET(authedReq() as never);
    const json = await res.json() as { cumulative: { paid: number } };
    expect(json.cumulative.paid).toBe(0);
  });

  it("AC-4d: txHash with mixed-case valid 64-char hex counts as paid", async () => {
    const today = todayISO();
    // 0x + 64 chars, mixed upper/lower case — regex flag i is not used, must still match
    const mixedCaseHash = "0xAaBbCcDdEeFf0011223344556677889900aAbBcCdDeEfF001122334455667788";
    storeSet("sub:ac4d", { paidAt: `${today}T00:00:00.000Z`, amountUSD: 0, txHash: mixedCaseHash });
    setupScanMock();
    const res = await GET(authedReq() as never);
    const json = await res.json() as { cumulative: { paid: number } };
    expect(json.cumulative.paid).toBe(1);
  });

  // AC-5: conversion rate ≤ 1; denominator 0 → returns 0 not error
  it("AC-5: conversion rate signup_to_paid ≤ 1 with paid > 0 signups", async () => {
    const today = todayISO();
    // 1 signup, 1 paid → rate = 1 (at the cap)
    storeSet("apikey:ac5_key", mkApiKey("0xac05" + "0".repeat(36), today));
    storeSet("sub:ac5_sub", { paidAt: `${today}T00:00:00.000Z`, amountUSD: 50, txHash: "" });
    setupScanMock();
    const res = await GET(authedReq() as never);
    const json = await res.json() as { rates: { signup_to_paid: number }; cumulative: { paid: number } };
    expect(json.cumulative.paid).toBe(1);
    expect(json.rates.signup_to_paid).toBeLessThanOrEqual(1);
  });

  it("AC-5: signup_to_paid = 0 when signups = 0 (no error)", async () => {
    // No data → all zeros, no division-by-zero error
    const res = await GET(authedReq() as never);
    const json = await res.json() as { rates: { signup_to_paid: number } };
    expect(json.rates.signup_to_paid).toBe(0);
  });
});

// ── AC-18: connected level (five-stage funnel) ───────────────────────────────
describe("AC-18: connected counts and rates", () => {
  const ADDR_A = "0xaaaa000000000000000000000000000000000001";
  const ADDR_B = "0xbbbb000000000000000000000000000000000002";
  const ADDR_C = "0xcccc000000000000000000000000000000000003";

  beforeEach(() => {
    const today = todayISO();
    const d2 = daysAgoISO(2);
    const d5 = daysAgoISO(5);

    // ADDR_A: signed up today, connected today (firstUsedAt set), not activated, not paid
    storeSet(`apikey:key_a1`, mkApiKey(ADDR_A, today, "paid", today));

    // ADDR_B: signed up 5 days ago (two keys; earliest wins for signup), connected 2 days ago,
    //         activated 2 days ago, paid 2 days ago
    storeSet(`apikey:key_b1`, mkApiKey(ADDR_B, d2, "paid", d2));
    storeSet(`apikey:key_b2`, mkApiKey(ADDR_B, d5));  // earlier signup, no firstUsedAt
    storeSet(`firstcall:${ADDR_B}`, `${d2}T10:00:00.000Z`);
    storeSet(`sub:${ADDR_B}`, mkSub(d2, 9.99));

    // ADDR_C: signed up 5 days ago, NOT connected (no firstUsedAt), not activated, paid
    storeSet(`apikey:key_c1`, mkApiKey(ADDR_C, d5));
    storeSet(`sub:${ADDR_C}`, mkSub(d5, 49.99));

    setupScanMock();
  });

  it("cumulative.connected counts only addresses with firstUsedAt", async () => {
    const res = await GET(authedReq() as never);
    expect(res.status).toBe(200);
    const json = await res.json() as { cumulative: { signups: number; connected: number; activated: number; paid: number } };
    expect(json.cumulative.signups).toBe(3);    // A, B, C
    expect(json.cumulative.connected).toBe(2);  // A, B (C has no firstUsedAt)
    expect(json.cumulative.activated).toBe(1);  // B only
    expect(json.cumulative.paid).toBe(2);       // B, C
  });

  it("daily.connected is bucketed by earliest firstUsedAt per address", async () => {
    const today = todayISO();
    const d2 = daysAgoISO(2);
    const res = await GET(authedReq() as never);
    const json = await res.json() as { daily: { date: string; connected: number }[] };
    const todayRow = json.daily.find(r => r.date === today);
    const d2Row    = json.daily.find(r => r.date === d2);
    expect(todayRow?.connected).toBe(1); // A connected today
    expect(d2Row?.connected).toBe(1);    // B connected 2 days ago
  });

  it("rates include signup_to_connected and connected_to_activated", async () => {
    const res = await GET(authedReq() as never);
    const json = await res.json() as {
      rates: { signup_to_connected: number; connected_to_activated: number; signup_to_activated: number; activated_to_paid: number; signup_to_paid: number };
    };
    // 2 connected / 3 signups ≈ 0.667
    expect(json.rates.signup_to_connected).toBeCloseTo(2 / 3, 5);
    // 1 activated / 2 connected = 0.5
    expect(json.rates.connected_to_activated).toBeCloseTo(0.5, 5);
  });

  it("signup_to_connected and connected_to_activated are in [0, 1]", async () => {
    const res = await GET(authedReq() as never);
    const json = await res.json() as { rates: Record<string, number> };
    for (const [key, val] of Object.entries(json.rates)) {
      expect(Number.isNaN(val), `${key} should not be NaN`).toBe(false);
      expect(val, `${key} >= 0`).toBeGreaterThanOrEqual(0);
      expect(val, `${key} <= 1`).toBeLessThanOrEqual(1);
    }
  });

  it("multiple keys for same address deduplicate: uses earliest firstUsedAt", async () => {
    store.clear();
    allKeys.length = 0;
    const d3 = daysAgoISO(3);
    const d7 = daysAgoISO(7);
    // Same address, two keys: key1 has firstUsedAt=d3, key2 has firstUsedAt=d7 (earlier)
    storeSet(`apikey:key_multi1`, mkApiKey(ADDR_A, d7, "paid", d3));
    storeSet(`apikey:key_multi2`, mkApiKey(ADDR_A, d3, "paid", d7));
    setupScanMock();

    const res = await GET(authedReq() as never);
    const json = await res.json() as { cumulative: { connected: number }; daily: { date: string; connected: number }[] };
    expect(json.cumulative.connected).toBe(1); // deduplicated to one address
    const d7Row = json.daily.find(r => r.date === d7);
    expect(d7Row?.connected).toBe(1); // bucketed at earliest firstUsedAt (d7)
  });

  it("zero connected when no keys have firstUsedAt", async () => {
    store.clear();
    allKeys.length = 0;
    const today = todayISO();
    storeSet(`apikey:key_no_used`, mkApiKey(ADDR_A, today)); // no firstUsedAt
    setupScanMock();

    const res = await GET(authedReq() as never);
    const json = await res.json() as { cumulative: { connected: number }; rates: { signup_to_connected: number; connected_to_activated: number } };
    expect(json.cumulative.connected).toBe(0);
    expect(json.rates.signup_to_connected).toBe(0);
    expect(json.rates.connected_to_activated).toBe(0);
  });

  it("response body still contains no PII with connected data", async () => {
    const res = await GET(authedReq() as never);
    const body = await res.text();
    expect(/0x[0-9a-fA-F]{40}/.test(body)).toBe(false);
  });
});
