/**
 * admin-credits-grant.test.ts
 *
 * Covers POST /api/admin/credits-grant via KV-mocked unit tests.
 * AC numbers refer to the acceptance criteria in the issue spec.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

// ── In-memory KV store ───────────────────────────────────────────────────────
const store = new Map<string, unknown>();

const mockKv = vi.hoisted(() => ({
  get: vi.fn(),
  set: vi.fn(),
  del: vi.fn(),
  incrby: vi.fn(),
  decrby: vi.fn(),
  sadd: vi.fn(),
  srem: vi.fn(),
  smembers: vi.fn(),
  hset: vi.fn(),
  hget: vi.fn(),
  hgetall: vi.fn(),
  hincrbyfloat: vi.fn(),
  eval: vi.fn(),
}));

vi.mock("@vercel/kv", () => ({ kv: mockKv }));
vi.mock("@/app/lib/ops-alerts", () => ({ sendOpsAlert: vi.fn(() => Promise.resolve()) }));

import { POST } from "@/app/api/admin/credits-grant/route";

// ── Helpers ──────────────────────────────────────────────────────────────────

const ADDR    = "0x4c18741e420d756d79233496866443104627d760";
const SECRET  = "test-admin-secret-xyz";

function makeReq(
  opts: {
    headers?: Record<string, string>;
    body?: unknown;
  } = {},
): Request {
  const headers = new Headers({
    "content-type": "application/json",
    ...(opts.headers ?? {}),
  });
  return new Request("http://localhost/api/admin/credits-grant", {
    method: "POST",
    headers,
    body: JSON.stringify(opts.body ?? {}),
  });
}

function authedReq(body: unknown): Request {
  return makeReq({ headers: { "x-q402-admin-key": SECRET }, body });
}

const MINIMAL_SUB = {
  paidAt:         "",
  apiKey:         "q402_live_abc",
  plan:           "starter",
  txHash:         "0xabc",
  amountUSD:      0,
  paidQuotaBonus:  0,
  trialQuotaBonus: 0,
  quotaBonus:      0,
};

const ORIGINAL_SECRET = process.env.ADMIN_SECRET;

beforeEach(() => {
  store.clear();
  vi.clearAllMocks();
  process.env.ADMIN_SECRET = SECRET;

  mockKv.get.mockImplementation((key: string) =>
    Promise.resolve(store.get(key) ?? null),
  );
  mockKv.set.mockImplementation((key: string, value: unknown, opts?: { nx?: boolean }) => {
    if (opts?.nx && store.has(key)) return Promise.resolve(null);
    store.set(key, value);
    return Promise.resolve("OK");
  });
  mockKv.incrby.mockImplementation((key: string, n: number) => {
    const cur = (store.get(key) as number | undefined) ?? 0;
    const next = cur + n;
    store.set(key, next);
    return Promise.resolve(next);
  });
  mockKv.eval.mockResolvedValue(0);
});

afterEach(() => {
  if (ORIGINAL_SECRET === undefined) delete process.env.ADMIN_SECRET;
  else process.env.ADMIN_SECRET = ORIGINAL_SECRET;
});

// ── AC-1: missing header → 401 ────────────────────────────────────────────────
describe("AC-1: no X-Q402-Admin-Key header", () => {
  it("returns 401 when header is absent", async () => {
    store.set(`sub:${ADDR}`, MINIMAL_SUB);
    const res = await POST(makeReq({ body: { address: ADDR, scope: "paid", amount: 100 } }) as never);
    expect(res.status).toBe(401);
    const json = await res.json() as { error: string };
    expect(json.error).toBe("Unauthorized");
  });
});

// ── AC-2: wrong key → 401 ─────────────────────────────────────────────────────
describe("AC-2: wrong X-Q402-Admin-Key", () => {
  it("returns 401 on mismatch", async () => {
    store.set(`sub:${ADDR}`, MINIMAL_SUB);
    const res = await POST(makeReq({
      headers: { "x-q402-admin-key": "definitely-wrong-key-xyz" },
      body: { address: ADDR, scope: "paid", amount: 100 },
    }) as never);
    expect(res.status).toBe(401);
  });

  it("rejects a prefix-match key (shorter length)", async () => {
    store.set(`sub:${ADDR}`, MINIMAL_SUB);
    const res = await POST(makeReq({
      headers: { "x-q402-admin-key": SECRET.slice(0, -1) },
      body: { address: ADDR, scope: "paid", amount: 100 },
    }) as never);
    expect(res.status).toBe(401);
  });
});

// ── AC-3: ADMIN_SECRET unset → 401 ───────────────────────────────────────────
describe("AC-3: ADMIN_SECRET env var unset", () => {
  it("fails closed even with a valid-looking key", async () => {
    delete process.env.ADMIN_SECRET;
    store.set(`sub:${ADDR}`, MINIMAL_SUB);
    const res = await POST(authedReq({ address: ADDR, scope: "paid", amount: 100 }) as never);
    expect(res.status).toBe(401);
  });
});

// ── AC-4: normal grant ────────────────────────────────────────────────────────
describe("AC-4: successful paid credit grant", () => {
  it("returns 200 with correct balance after granting 1000 paid credits", async () => {
    // Start with P=500 in the paid pool
    store.set(`sub:${ADDR}`, { ...MINIMAL_SUB, paidQuotaBonus: 500, quotaBonus: 500 });
    store.set(`quota:paid:${ADDR}`, 500);

    const res = await POST(authedReq({ address: ADDR, scope: "paid", amount: 1000 }) as never);
    expect(res.status).toBe(200);

    const json = await res.json() as {
      success: boolean; address: string; scope: string; granted: number; balance: number;
    };
    expect(json.success).toBe(true);
    expect(json.address).toBe(ADDR);
    expect(json.scope).toBe("paid");
    expect(json.granted).toBe(1000);
    expect(json.balance).toBe(1500); // P + 1000

    // Verify the KV store was incremented
    expect(store.get(`quota:paid:${ADDR}`)).toBe(1500);
  });

  it("normalizes address to lowercase before writing", async () => {
    const mixed = "0x4C18741E420D756d79233496866443104627D760";
    const lower = mixed.toLowerCase();
    store.set(`sub:${lower}`, MINIMAL_SUB);
    store.set(`quota:paid:${lower}`, 0);

    const res = await POST(authedReq({ address: mixed, scope: "paid", amount: 50 }) as never);
    expect(res.status).toBe(200);
    const json = await res.json() as { address: string };
    expect(json.address).toBe(lower);
  });
});

// ── AC-5: address without subscription → 404 ─────────────────────────────────
describe("AC-5: address without subscription", () => {
  it("returns 404 with ADDRESS_NOT_FOUND and makes no KV writes", async () => {
    // No sub in store
    const res = await POST(authedReq({ address: ADDR, scope: "paid", amount: 100 }) as never);
    expect(res.status).toBe(404);
    const json = await res.json() as { error: string };
    expect(json.error).toBe("ADDRESS_NOT_FOUND");

    // No quota key or sub key must have been created
    expect(store.has(`sub:${ADDR}`)).toBe(false);
    expect(store.has(`quota:paid:${ADDR}`)).toBe(false);
    expect(store.has(`quota:trial:${ADDR}`)).toBe(false);
    expect(mockKv.incrby).not.toHaveBeenCalled();
  });
});

// ── AC-6: scope isolation ─────────────────────────────────────────────────────
describe("AC-6: scope isolation", () => {
  it("trial grant does not touch paid pool", async () => {
    store.set(`sub:${ADDR}`, { ...MINIMAL_SUB, paidQuotaBonus: 200, trialQuotaBonus: 50, quotaBonus: 250 });
    store.set(`quota:paid:${ADDR}`, 200);
    store.set(`quota:trial:${ADDR}`, 50);

    const res = await POST(authedReq({ address: ADDR, scope: "trial", amount: 300 }) as never);
    expect(res.status).toBe(200);
    expect(store.get(`quota:trial:${ADDR}`)).toBe(350);
    expect(store.get(`quota:paid:${ADDR}`)).toBe(200); // unchanged
  });

  it("paid grant does not touch trial pool", async () => {
    store.set(`sub:${ADDR}`, { ...MINIMAL_SUB, paidQuotaBonus: 100, trialQuotaBonus: 75, quotaBonus: 175 });
    store.set(`quota:paid:${ADDR}`, 100);
    store.set(`quota:trial:${ADDR}`, 75);

    const res = await POST(authedReq({ address: ADDR, scope: "paid", amount: 500 }) as never);
    expect(res.status).toBe(200);
    expect(store.get(`quota:paid:${ADDR}`)).toBe(600);
    expect(store.get(`quota:trial:${ADDR}`)).toBe(75); // unchanged
  });
});

// ── AC-7: input validation ────────────────────────────────────────────────────
describe("AC-7: input validation returns 400 with no writes", () => {
  beforeEach(() => {
    store.set(`sub:${ADDR}`, MINIMAL_SUB);
  });

  it.each([
    ["amount missing",          { address: ADDR, scope: "paid" }],
    ["amount = 0",              { address: ADDR, scope: "paid", amount: 0 }],
    ["amount negative",         { address: ADDR, scope: "paid", amount: -1 }],
    ["amount > 100000",         { address: ADDR, scope: "paid", amount: 100001 }],
    ["amount float",            { address: ADDR, scope: "paid", amount: 1.5 }],
    ["amount string",           { address: ADDR, scope: "paid", amount: "500" }],
  ])("rejects %s → 400, no writes", async (_label, body) => {
    const res = await POST(authedReq(body) as never);
    expect(res.status).toBe(400);
    const json = await res.json() as { error: string };
    expect(json.error).toBe("INVALID_AMOUNT");
    expect(mockKv.incrby).not.toHaveBeenCalled();
  });

  it.each([
    ["scope missing",  { address: ADDR, amount: 100 }],
    ["scope invalid",  { address: ADDR, scope: "free", amount: 100 }],
    ["scope number",   { address: ADDR, scope: 1, amount: 100 }],
  ])("rejects %s → 400", async (_label, body) => {
    const res = await POST(authedReq(body) as never);
    expect(res.status).toBe(400);
    const json = await res.json() as { error: string };
    expect(json.error).toBe("INVALID_SCOPE");
    expect(mockKv.incrby).not.toHaveBeenCalled();
  });

  it.each([
    ["address missing",      { scope: "paid", amount: 100 }],
    ["address too short",    { address: "0x1234", scope: "paid", amount: 100 }],
    ["address no 0x prefix", { address: "4c18741e420d756d79233496866443104627d760", scope: "paid", amount: 100 }],
    ["address not hex",      { address: "0xZZZZZZZZZZZZZZZZZZZZZZZZZZZZZZZZZZZZZZ", scope: "paid", amount: 100 }],
  ])("rejects %s → 400", async (_label, body) => {
    const res = await POST(authedReq(body) as never);
    expect(res.status).toBe(400);
    const json = await res.json() as { error: string };
    expect(json.error).toBe("INVALID_ADDRESS");
    expect(mockKv.incrby).not.toHaveBeenCalled();
  });

  it("rejects invalid JSON body → 400", async () => {
    const req = new Request("http://localhost/api/admin/credits-grant", {
      method: "POST",
      headers: new Headers({ "x-q402-admin-key": SECRET, "content-type": "application/json" }),
      body: "not-json{{",
    });
    const res = await POST(req as never);
    expect(res.status).toBe(400);
    const json = await res.json() as { error: string };
    expect(json.error).toBe("INVALID_JSON");
    expect(mockKv.incrby).not.toHaveBeenCalled();
  });

  it("amount exactly 100000 is accepted (boundary)", async () => {
    store.set(`quota:paid:${ADDR}`, 0);
    const res = await POST(authedReq({ address: ADDR, scope: "paid", amount: 100_000 }) as never);
    expect(res.status).toBe(200);
  });
});

// ── AC-8: dashboard mirror sync ───────────────────────────────────────────────
describe("AC-8: dashboard mirror sync", () => {
  it("updates paidQuotaBonus, trialQuotaBonus, quotaBonus on the sub", async () => {
    store.set(`sub:${ADDR}`, { ...MINIMAL_SUB, paidQuotaBonus: 0, trialQuotaBonus: 200, quotaBonus: 200 });
    store.set(`quota:trial:${ADDR}`, 200);
    store.set(`quota:paid:${ADDR}`, 0);

    const res = await POST(authedReq({ address: ADDR, scope: "paid", amount: 1000 }) as never);
    expect(res.status).toBe(200);

    const updatedSub = store.get(`sub:${ADDR}`) as typeof MINIMAL_SUB;
    expect(updatedSub.paidQuotaBonus).toBe(1000);
    expect(updatedSub.trialQuotaBonus).toBe(200); // preserved from scoped key
    expect(updatedSub.quotaBonus).toBe(1200);
  });

  it("preserves other-scope sub value when that scoped key has not been seeded", async () => {
    // trial scoped key does NOT exist — should preserve sub.trialQuotaBonus, not zero it out
    store.set(`sub:${ADDR}`, { ...MINIMAL_SUB, paidQuotaBonus: 0, trialQuotaBonus: 500, quotaBonus: 500 });
    // Only paid pool seeded
    store.set(`quota:paid:${ADDR}`, 0);
    // quota:trial:${ADDR} intentionally absent

    const res = await POST(authedReq({ address: ADDR, scope: "paid", amount: 300 }) as never);
    expect(res.status).toBe(200);

    const updatedSub = store.get(`sub:${ADDR}`) as typeof MINIMAL_SUB;
    expect(updatedSub.paidQuotaBonus).toBe(300);
    expect(updatedSub.trialQuotaBonus).toBe(500); // preserved, not zeroed
    expect(updatedSub.quotaBonus).toBe(800);
  });
});
