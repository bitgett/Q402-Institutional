/**
 * funnel-metrics-bysource.test.ts
 *
 * Tests for the bySource dimension added to GET /api/admin/funnel-metrics
 * (SCA-302).  Uses the same in-memory KV mock + fixture pattern as
 * admin-funnel-metrics.test.ts.
 *
 * AC numbers refer to SCA-302 acceptance criteria.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

// ── In-memory KV store (mirrored from admin-funnel-metrics.test.ts) ───────────
const store = new Map<string, unknown>();
const allKeys: string[] = [];

function storeSet(key: string, value: unknown) {
  if (!store.has(key)) allKeys.push(key);
  store.set(key, value);
}

function matchPattern(key: string, pattern: string): boolean {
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

// ── Helpers ───────────────────────────────────────────────────────────────────
const SECRET = "bysource-admin-secret";
const ORIGINAL_SECRET = process.env.ADMIN_SECRET;

function authedReq(): Request {
  return new Request("http://localhost/api/admin/funnel-metrics", {
    method: "GET",
    headers: new Headers({ "x-q402-admin-key": SECRET }),
  });
}

function setupScanMock() {
  mockKv.scan.mockImplementation((cursor: string | number, opts: { match?: string }) => {
    const pattern = opts?.match ?? "*";
    const matching = allKeys.filter(k => matchPattern(k, pattern) && store.has(k));
    if (String(cursor) === "0") return Promise.resolve(["0", matching]);
    return Promise.resolve(["0", []]);
  });
  mockKv.mget.mockImplementation((...keys: string[]) =>
    Promise.resolve(keys.map(k => store.get(k) ?? null))
  );
}

function todayISO(): string {
  return new Date().toISOString().slice(0, 10);
}

function mkApiKey(address: string, createdAt: string, firstUsedAt?: string) {
  const rec: Record<string, unknown> = {
    address,
    createdAt: `${createdAt}T00:00:00.000Z`,
    active: true,
    plan: "trial",
  };
  if (firstUsedAt) rec.firstUsedAt = `${firstUsedAt}T06:00:00.000Z`;
  return rec;
}

function mkSub(signupSource?: string, paidAt?: string, amountUSD = 0) {
  const rec: Record<string, unknown> = { paidAt: paidAt ? `${paidAt}T00:00:00.000Z` : "", amountUSD, txHash: "" };
  if (signupSource !== undefined) rec.signupSource = signupSource;
  return rec;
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

// Addresses
const A1 = "0xaaaa000000000000000000000000000000000001";
const A2 = "0xaaaa000000000000000000000000000000000002";
const A3 = "0xaaaa000000000000000000000000000000000003";
const B1 = "0xbbbb000000000000000000000000000000000001";
const B2 = "0xbbbb000000000000000000000000000000000002";
const C1 = "0xcccc000000000000000000000000000000000001";

// ── AC-9: backward-compatible response structure ───────────────────────────────
describe("AC-9: bySource added without breaking existing structure", () => {
  it("response still contains daily, cumulative, rates, meta", async () => {
    const res = await GET(authedReq() as never);
    expect(res.status).toBe(200);
    const json = await res.json() as {
      daily: unknown[];
      cumulative: unknown;
      rates: unknown;
      meta: unknown;
      bySource: unknown;
    };
    expect(Array.isArray(json.daily)).toBe(true);
    expect(json.daily.length).toBe(90);
    expect(typeof json.cumulative).toBe("object");
    expect(typeof json.rates).toBe("object");
    expect(typeof json.meta).toBe("object");
  });

  it("cumulative retains signups, connected, activated, paid keys", async () => {
    const res = await GET(authedReq() as never);
    const json = await res.json() as { cumulative: Record<string, number> };
    expect(typeof json.cumulative.signups).toBe("number");
    expect(typeof json.cumulative.connected).toBe("number");
    expect(typeof json.cumulative.activated).toBe("number");
    expect(typeof json.cumulative.paid).toBe("number");
  });

  it("rates retains all five rate keys", async () => {
    const res = await GET(authedReq() as never);
    const json = await res.json() as { rates: Record<string, number> };
    expect(typeof json.rates.signup_to_connected).toBe("number");
    expect(typeof json.rates.connected_to_activated).toBe("number");
    expect(typeof json.rates.signup_to_activated).toBe("number");
    expect(typeof json.rates.activated_to_paid).toBe("number");
    expect(typeof json.rates.signup_to_paid).toBe("number");
  });

  it("bySource is present as an object", async () => {
    const res = await GET(authedReq() as never);
    const json = await res.json() as { bySource: unknown };
    expect(typeof json.bySource).toBe("object");
    expect(json.bySource).not.toBeNull();
  });

  it("each bySource entry has signups, connected, activated, paid and rates", async () => {
    const today = todayISO();
    storeSet(`apikey:bs_a1`, mkApiKey(A1, today));
    storeSet(`sub:${A1}`, mkSub("alpha"));
    setupScanMock();

    const res = await GET(authedReq() as never);
    const json = await res.json() as { bySource: Record<string, Record<string, unknown>> };
    const entry = json.bySource["alpha"];
    expect(typeof entry.signups).toBe("number");
    expect(typeof entry.connected).toBe("number");
    expect(typeof entry.activated).toBe("number");
    expect(typeof entry.paid).toBe("number");
    expect(typeof entry.rates).toBe("object");
    const rates = entry.rates as Record<string, number>;
    expect(typeof rates.signup_to_connected).toBe("number");
    expect(typeof rates.signup_to_paid).toBe("number");
  });
});

// ── AC-10: fixture counts ─────────────────────────────────────────────────────
describe("AC-10: bySource fixture counts", () => {
  const today = todayISO();

  beforeEach(() => {
    // alpha: 3 signups (A1, A2, A3), 2 connected (A1, A2 have firstUsedAt),
    //        1 activated (firstcall for A1), 1 paid (A3 via amountUSD)
    storeSet(`apikey:bs_a1`, mkApiKey(A1, today, today));
    storeSet(`apikey:bs_a2`, mkApiKey(A2, today, today));
    storeSet(`apikey:bs_a3`, mkApiKey(A3, today));
    storeSet(`firstcall:${A1}`, `${today}T10:00:00.000Z`);
    storeSet(`sub:${A1}`, mkSub("alpha"));
    storeSet(`sub:${A2}`, mkSub("alpha"));
    storeSet(`sub:${A3}`, mkSub("alpha", today, 9.99));

    // beta: 2 signups (B1, B2), 1 connected (B1 has firstUsedAt), 0 activated, 0 paid
    storeSet(`apikey:bs_b1`, mkApiKey(B1, today, today));
    storeSet(`apikey:bs_b2`, mkApiKey(B2, today));
    storeSet(`sub:${B1}`, mkSub("beta"));
    storeSet(`sub:${B2}`, mkSub("beta"));

    // unknown: 1 signup (C1, no signupSource field in sub record)
    storeSet(`apikey:bs_c1`, mkApiKey(C1, today));
    storeSet(`sub:${C1}`, mkSub()); // no signupSource → "unknown"

    setupScanMock();
  });

  it("alpha.signups = 3", async () => {
    const res = await GET(authedReq() as never);
    const json = await res.json() as { bySource: Record<string, { signups: number }> };
    expect(json.bySource["alpha"].signups).toBe(3);
  });

  it("alpha.connected = 2", async () => {
    const res = await GET(authedReq() as never);
    const json = await res.json() as { bySource: Record<string, { connected: number }> };
    expect(json.bySource["alpha"].connected).toBe(2);
  });

  it("alpha.activated = 1", async () => {
    const res = await GET(authedReq() as never);
    const json = await res.json() as { bySource: Record<string, { activated: number }> };
    expect(json.bySource["alpha"].activated).toBe(1);
  });

  it("alpha.paid = 1", async () => {
    const res = await GET(authedReq() as never);
    const json = await res.json() as { bySource: Record<string, { paid: number }> };
    expect(json.bySource["alpha"].paid).toBe(1);
  });

  it("beta.signups = 2", async () => {
    const res = await GET(authedReq() as never);
    const json = await res.json() as { bySource: Record<string, { signups: number }> };
    expect(json.bySource["beta"].signups).toBe(2);
  });

  it("beta.connected = 1", async () => {
    const res = await GET(authedReq() as never);
    const json = await res.json() as { bySource: Record<string, { connected: number }> };
    expect(json.bySource["beta"].connected).toBe(1);
  });

  it("beta.activated = 0 and beta.paid = 0", async () => {
    const res = await GET(authedReq() as never);
    const json = await res.json() as { bySource: Record<string, { activated: number; paid: number }> };
    expect(json.bySource["beta"].activated).toBe(0);
    expect(json.bySource["beta"].paid).toBe(0);
  });

  it("sum of bySource[*].signups equals cumulative.signups", async () => {
    const res = await GET(authedReq() as never);
    const json = await res.json() as {
      bySource: Record<string, { signups: number }>;
      cumulative: { signups: number };
    };
    const bsTotal = Object.values(json.bySource).reduce((s, e) => s + e.signups, 0);
    expect(bsTotal).toBe(json.cumulative.signups);
  });

  it("rates within each source entry are in [0, 1] and not NaN", async () => {
    const res = await GET(authedReq() as never);
    const json = await res.json() as { bySource: Record<string, { rates: Record<string, number> }> };
    for (const [src, entry] of Object.entries(json.bySource)) {
      for (const [rateKey, val] of Object.entries(entry.rates)) {
        expect(Number.isNaN(val), `${src}.${rateKey} should not be NaN`).toBe(false);
        expect(val, `${src}.${rateKey} >= 0`).toBeGreaterThanOrEqual(0);
        expect(val, `${src}.${rateKey} <= 1`).toBeLessThanOrEqual(1);
      }
    }
  });
});

// ── AC-11: missing signupSource → "unknown" bucket ───────────────────────────
describe("AC-11: accounts without signupSource go to unknown bucket", () => {
  it("historical record (no signupSource field) is counted in unknown", async () => {
    const today = todayISO();
    storeSet(`apikey:hist_k1`, mkApiKey(C1, today));
    // sub record without signupSource field (historical)
    storeSet(`sub:${C1}`, { paidAt: "", amountUSD: 0, txHash: "" });
    setupScanMock();

    const res = await GET(authedReq() as never);
    const json = await res.json() as { bySource: Record<string, { signups: number }> };
    expect(json.bySource["unknown"].signups).toBe(1);
  });

  it("historical record is NOT modified by the aggregation (no field written back)", async () => {
    const today = todayISO();
    const origSub = { paidAt: "", amountUSD: 0, txHash: "" };
    storeSet(`sub:${C1}`, origSub);
    storeSet(`apikey:hist_k2`, mkApiKey(C1, today));
    setupScanMock();

    await GET(authedReq() as never);
    // The store value should be the same object reference we put in — not mutated
    const stored = store.get(`sub:${C1}`) as Record<string, unknown>;
    expect(stored.signupSource).toBeUndefined();
  });

  it("account with empty string signupSource goes to unknown", async () => {
    const today = todayISO();
    storeSet(`apikey:hist_k3`, mkApiKey(A1, today));
    storeSet(`sub:${A1}`, { paidAt: "", amountUSD: 0, txHash: "", signupSource: "" });
    setupScanMock();

    const res = await GET(authedReq() as never);
    const json = await res.json() as { bySource: Record<string, { signups: number }> };
    expect(json.bySource["unknown"].signups).toBe(1);
  });
});

// ── AC-13: no PII in response (including bySource) ───────────────────────────
describe("AC-13: zero PII in full response with bySource", () => {
  it("response body does not contain any Ethereum address", async () => {
    const today = todayISO();
    storeSet(`apikey:pii_k1`, mkApiKey(A1, today));
    storeSet(`sub:${A1}`, mkSub("alpha", today, 9));
    setupScanMock();

    const res = await GET(authedReq() as never);
    const body = await res.text();
    expect(/0x[0-9a-fA-F]{40}/.test(body)).toBe(false);
  });

  it("response body does not contain @ (email)", async () => {
    const today = todayISO();
    storeSet(`apikey:pii_k2`, mkApiKey(A2, today));
    storeSet(`sub:${A2}`, mkSub("beta"));
    setupScanMock();

    const res = await GET(authedReq() as never);
    const body = await res.text();
    expect(body.includes("@")).toBe(false);
  });
});

// ── AC-9 (backward compat): existing tests still hold with bySource present ───
describe("AC-9 backward compat: existing structure intact", () => {
  it("daily row shape unchanged", async () => {
    const res = await GET(authedReq() as never);
    const json = await res.json() as { daily: Array<Record<string, unknown>> };
    const row = json.daily[0];
    expect(typeof row.date).toBe("string");
    expect(typeof row.signups).toBe("number");
    expect(typeof row.connected).toBe("number");
    expect(typeof row.activated).toBe("number");
    expect(typeof row.paid).toBe("number");
  });
});
