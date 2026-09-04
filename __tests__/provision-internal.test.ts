/**
 * provision-internal.test.ts
 *
 * Unit tests for POST /api/keys/provision-internal.
 * AC numbers refer to the acceptance criteria in SCA-555.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

// ── In-memory KV store ────────────────────────────────────────────────────────
const store = new Map<string, unknown>();

const mockKv = vi.hoisted(() => ({
  get: vi.fn(),
  set: vi.fn(),
  del: vi.fn(),
  incrby: vi.fn(),
  expire: vi.fn(),
  incr: vi.fn(),
  eval: vi.fn(),
}));

vi.mock("@vercel/kv", () => ({ kv: mockKv }));
vi.mock("@/app/lib/ops-alerts", () => ({ sendOpsAlert: vi.fn(() => Promise.resolve()) }));

// Deterministic crypto so we can assert on key values
vi.mock("crypto", async (importOriginal) => {
  const actual = await importOriginal<typeof import("crypto")>();
  let callCount = 0;
  return {
    ...actual,
    randomBytes: vi.fn(() => {
      callCount++;
      // Generate distinct bytes per call so new key !== old key
      const hex = callCount.toString(16).padStart(2, "0").repeat(24).slice(0, 48);
      return Buffer.from(hex, "hex");
    }),
  };
});

import { POST } from "@/app/api/keys/provision-internal/route";
import { getPlanQuota } from "@/app/lib/db";

// ── Helpers ───────────────────────────────────────────────────────────────────

const ADDR   = "0x4c18741e420d756d79233496866443104627d760";
const SECRET = "test-admin-secret-xyz";

function makeReq(opts: {
  headers?: Record<string, string>;
  body?: unknown;
} = {}): Request {
  const headers = new Headers({
    "content-type": "application/json",
    ...(opts.headers ?? {}),
  });
  return new Request("http://localhost/api/keys/provision-internal", {
    method: "POST",
    headers,
    body: JSON.stringify(opts.body ?? {}),
  });
}

function authedReq(body: unknown): Request {
  return makeReq({ headers: { "x-admin-secret": SECRET }, body });
}

const ORIGINAL_SECRET = process.env.ADMIN_SECRET;

beforeEach(() => {
  store.clear();
  vi.clearAllMocks();
  process.env.ADMIN_SECRET = SECRET;

  // rl:* keys for rate limiting
  mockKv.incr.mockImplementation((key: string) => {
    const cur = ((store.get(key) as number | undefined) ?? 0) + 1;
    store.set(key, cur);
    return Promise.resolve(cur);
  });
  mockKv.expire.mockResolvedValue(1);

  mockKv.get.mockImplementation((key: string) =>
    Promise.resolve(store.get(key) ?? null),
  );
  mockKv.set.mockImplementation(
    (key: string, value: unknown, opts?: { nx?: boolean }) => {
      if (opts?.nx && store.has(key)) return Promise.resolve(null);
      store.set(key, value);
      return Promise.resolve("OK");
    },
  );
  mockKv.incrby.mockImplementation((key: string, n: number) => {
    const cur = ((store.get(key) as number | undefined) ?? 0) + n;
    store.set(key, cur);
    return Promise.resolve(cur);
  });
  mockKv.eval.mockResolvedValue(0);
});

afterEach(() => {
  if (ORIGINAL_SECRET === undefined) delete process.env.ADMIN_SECRET;
  else process.env.ADMIN_SECRET = ORIGINAL_SECRET;
});

// ── AC-1: auth + rate limit ───────────────────────────────────────────────────

describe("AC-1: authentication and rate limiting", () => {
  it("returns 401 when x-admin-secret header is absent", async () => {
    const res = await POST(makeReq({ body: { address: ADDR } }) as never);
    expect(res.status).toBe(401);
    const json = await res.json() as { error: string };
    expect(json.error).toBe("Unauthorized");
  });

  it("returns 401 when x-admin-secret is wrong", async () => {
    const res = await POST(
      makeReq({ headers: { "x-admin-secret": "wrong-secret" }, body: { address: ADDR } }) as never,
    );
    expect(res.status).toBe(401);
  });

  it("returns 401 when ADMIN_SECRET env is unset", async () => {
    delete process.env.ADMIN_SECRET;
    const res = await POST(authedReq({ address: ADDR }) as never);
    expect(res.status).toBe(401);
  });

  it("returns 200 with correct secret and valid body", async () => {
    const res = await POST(authedReq({ address: ADDR }) as never);
    expect(res.status).toBe(200);
    const json = await res.json() as { success: boolean };
    expect(json.success).toBe(true);
  });

  it("returns 429 on the 11th request within 60 s from the same IP", async () => {
    // Seed the rate-limit counter to 10 (limit reached)
    const bucket = Math.floor(Date.now() / 1000 / 60);
    store.set(`rl:admin-generate:unknown:${bucket}`, 10);

    const res = await POST(authedReq({ address: ADDR }) as never);
    expect(res.status).toBe(429);
    const json = await res.json() as { error: string };
    expect(json.error).toBe("Too many requests");
  });
});

// ── AC-2: internal subscription + paid key, no trial fields ──────────────────

describe("AC-2: internal subscription and key shape", () => {
  it("responds with success:true, plan:'internal', apiKeyMasked, and full apiKey", async () => {
    const res = await POST(authedReq({ address: ADDR }) as never);
    expect(res.status).toBe(200);
    const json = await res.json() as {
      success: boolean; plan: string; apiKeyMasked: string; apiKey: string;
    };
    expect(json.success).toBe(true);
    expect(json.plan).toBe("internal");
    expect(typeof json.apiKeyMasked).toBe("string");
    expect(json.apiKeyMasked).toContain("****");
    expect(typeof json.apiKey).toBe("string");
    expect(json.apiKey).toMatch(/^q402_live_/);
    // Masked is a truncated prefix, not the full key
    expect(json.apiKeyMasked).not.toBe(json.apiKey);
  });

  it("stores the subscription with plan 'internal' and no trial fields", async () => {
    await POST(authedReq({ address: ADDR }) as never);

    const sub = store.get(`sub:${ADDR}`) as Record<string, unknown>;
    expect(sub.plan).toBe("internal");
    // No trial expiry or trial key
    expect(sub.trialExpiresAt).toBeUndefined();
    expect(sub.trialApiKey).toBeUndefined();
  });

  it("apiKey record is active and tagged with plan 'internal'", async () => {
    const res = await POST(authedReq({ address: ADDR }) as never);
    const { apiKey } = await res.json() as { apiKey: string };

    const rec = store.get(`apikey:${apiKey}`) as Record<string, unknown>;
    expect(rec.active).toBe(true);
    expect(rec.plan).toBe("internal");
    expect(rec.address).toBe(ADDR);
  });

  it("verify response for an internal key has no isTrial or trialExpiresAt", async () => {
    // Simulate what /keys/verify would return for this key by checking the stored record
    const res = await POST(authedReq({ address: ADDR }) as never);
    const { apiKey } = await res.json() as { apiKey: string };

    const rec = store.get(`apikey:${apiKey}`) as Record<string, unknown>;
    // plan is 'internal', not 'trial' — so isTrial logic would not fire in verify
    expect(rec.plan).not.toBe("trial");
    // Subscription has no trialExpiresAt
    const sub = store.get(`sub:${ADDR}`) as Record<string, unknown>;
    expect(sub.trialExpiresAt).toBeUndefined();
  });
});

// ── AC-4: getPlanQuota for 'internal' returns 0 ───────────────────────────────

describe("AC-4: getPlanQuota", () => {
  it("returns 0 for 'internal'", () => {
    expect(getPlanQuota("internal")).toBe(0);
  });

  it("returns 0 for 'INTERNAL' (case-insensitive)", () => {
    expect(getPlanQuota("INTERNAL")).toBe(0);
  });

  it("existing plans return unchanged values", () => {
    expect(getPlanQuota("starter")).toBe(500);
    expect(getPlanQuota("basic")).toBe(1_000);
    expect(getPlanQuota("growth")).toBe(5_000);
  });

  it("unknown plan falls back to TIER_CREDITS[1] = 1000", () => {
    expect(getPlanQuota("totally-unknown-plan-xyz")).toBe(1_000);
  });
});

// ── AC-6: idempotency / key rotation ─────────────────────────────────────────

describe("AC-6: idempotent rotation and credit append", () => {
  it("repeated call rotates key: old key becomes inactive, new key is active", async () => {
    // First call
    const res1 = await POST(authedReq({ address: ADDR, credits: 100 }) as never);
    const { apiKey: key1 } = await res1.json() as { apiKey: string };

    // Second call
    const res2 = await POST(authedReq({ address: ADDR, credits: 200 }) as never);
    const { apiKey: key2 } = await res2.json() as { apiKey: string };

    expect(key1).not.toBe(key2);

    // Old key should be deactivated (allow time for async best-effort)
    await new Promise(r => setTimeout(r, 10));
    const rec1 = store.get(`apikey:${key1}`) as Record<string, unknown>;
    expect(rec1.active).toBe(false);

    // New key is active
    const rec2 = store.get(`apikey:${key2}`) as Record<string, unknown>;
    expect(rec2.active).toBe(true);
  });

  it("subscription points to new key after rotation", async () => {
    await POST(authedReq({ address: ADDR }) as never);
    const res2 = await POST(authedReq({ address: ADDR }) as never);
    const { apiKey: key2 } = await res2.json() as { apiKey: string };

    const sub = store.get(`sub:${ADDR}`) as Record<string, unknown>;
    expect(sub.apiKey).toBe(key2);
  });

  it("appends credits on repeated calls (not overwrite)", async () => {
    await POST(authedReq({ address: ADDR, credits: 500 }) as never);
    const after1 = store.get(`quota:paid:${ADDR}`) as number;
    expect(after1).toBe(500);

    await POST(authedReq({ address: ADDR, credits: 300 }) as never);
    const after2 = store.get(`quota:paid:${ADDR}`) as number;
    expect(after2).toBe(800); // 500 + 300 = 800
  });
});

// ── AC-7: boundary/upper-limit validation ─────────────────────────────────────

describe("AC-7: credits boundary validation", () => {
  it("omitting credits defaults to 1000", async () => {
    await POST(authedReq({ address: ADDR }) as never);
    expect(store.get(`quota:paid:${ADDR}`)).toBe(1_000);
  });

  it("credits = 100_000 (exact upper limit) is accepted", async () => {
    const res = await POST(authedReq({ address: ADDR, credits: 100_000 }) as never);
    expect(res.status).toBe(200);
    expect(store.get(`quota:paid:${ADDR}`)).toBe(100_000);
  });

  it("credits > 100_000 is rejected with 400 (not clamped)", async () => {
    const res = await POST(authedReq({ address: ADDR, credits: 100_001 }) as never);
    expect(res.status).toBe(400);
    // No writes should have happened
    expect(store.has(`quota:paid:${ADDR}`)).toBe(false);
    expect(store.has(`sub:${ADDR}`)).toBe(false);
  });

  it("credits = 999_999 is rejected with 400", async () => {
    const res = await POST(authedReq({ address: ADDR, credits: 999_999 }) as never);
    expect(res.status).toBe(400);
  });

  it("credits = 0 is accepted (no credits added)", async () => {
    const res = await POST(authedReq({ address: ADDR, credits: 0 }) as never);
    expect(res.status).toBe(200);
  });

  it("non-integer credits is rejected with 400", async () => {
    const res = await POST(authedReq({ address: ADDR, credits: 1.5 }) as never);
    expect(res.status).toBe(400);
  });

  it("string credits is rejected with 400", async () => {
    const res = await POST(authedReq({ address: ADDR, credits: "1000" }) as never);
    expect(res.status).toBe(400);
  });

  it("negative credits is rejected with 400", async () => {
    const res = await POST(authedReq({ address: ADDR, credits: -1 }) as never);
    expect(res.status).toBe(400);
  });

  it("label is persisted and readable from subscription", async () => {
    await POST(authedReq({ address: ADDR, label: "bazaar-keepalive-key" }) as never);
    const sub = store.get(`sub:${ADDR}`) as Record<string, unknown>;
    expect(sub.internalLabel).toBe("bazaar-keepalive-key");
  });
});

// ── Input validation ──────────────────────────────────────────────────────────

describe("input validation", () => {
  it("rejects missing address → 400", async () => {
    const res = await POST(authedReq({}) as never);
    expect(res.status).toBe(400);
  });

  it("rejects invalid address (not 0x) → 400", async () => {
    const res = await POST(
      authedReq({ address: "deadbeef1234567890deadbeef1234567890dead" }) as never,
    );
    expect(res.status).toBe(400);
  });

  it("rejects address that is too short → 400", async () => {
    const res = await POST(authedReq({ address: "0x1234" }) as never);
    expect(res.status).toBe(400);
  });

  it("rejects invalid JSON body → 400", async () => {
    const req = new Request("http://localhost/api/keys/provision-internal", {
      method: "POST",
      headers: new Headers({
        "x-admin-secret": SECRET,
        "content-type": "application/json",
      }),
      body: "not-json{{",
    });
    const res = await POST(req as never);
    expect(res.status).toBe(400);
  });

  it("rejects label that is not a string → 400", async () => {
    const res = await POST(authedReq({ address: ADDR, label: 42 }) as never);
    expect(res.status).toBe(400);
  });
});

// ── AC-5: paid funnel bucket exclusion ───────────────────────────────────────

describe("AC-5: paid funnel exclusion", () => {
  it("stores amountUSD=0 and sentinel txHash so paid bucket excludes the address", async () => {
    await POST(authedReq({ address: ADDR }) as never);
    const sub = store.get(`sub:${ADDR}`) as Record<string, unknown>;
    // D4-v2: paid bucket requires amountUSD > 0 OR txHash matching /^0x[0-9a-fA-F]{64}$/
    // admin_grant:internal matches neither — address correctly excluded from paid count.
    expect(sub.amountUSD).toBe(0);
    expect(typeof sub.txHash === "string" && /^0x[0-9a-fA-F]{64}$/.test(sub.txHash as string)).toBe(false);
  });

  it("existing account preserves original txHash (not overwritten)", async () => {
    const existingTxHash = "0x" + "ab".repeat(32);
    store.set(`sub:${ADDR}`, {
      paidAt: "2026-01-01T00:00:00Z",
      apiKey: "q402_live_oldkey",
      plan: "starter",
      txHash: existingTxHash,
      amountUSD: 50,
    });
    store.set(`apikey:q402_live_oldkey`, { address: ADDR, active: true, plan: "starter", createdAt: "2026-01-01T00:00:00Z" });

    await POST(authedReq({ address: ADDR }) as never);
    const sub = store.get(`sub:${ADDR}`) as Record<string, unknown>;
    // Existing txHash preserved — this address already has amountUSD > 0 so
    // funnel-metrics would still count it as paid; but that's pre-existing state.
    expect(sub.txHash).toBe(existingTxHash);
  });
});
