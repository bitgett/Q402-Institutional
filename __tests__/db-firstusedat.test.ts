/**
 * db-firstusedat.test.ts
 *
 * Tests for firstUsedAt tracking in getApiKeyRecord() (app/lib/db.ts).
 * AC numbers refer to acceptance criteria in SCA-275.
 *
 * AC-14: firstUsedAt written as valid ISO after first successful auth
 * AC-15: existing firstUsedAt is never overwritten (idempotent)
 * AC-16: write failure is non-blocking (main flow unaffected)
 * AC-17: auth failure (null record) produces no write
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

// ── Structural assertions (source-grep) ──────────────────────────────────────
const dbSrc = readFileSync(
  resolve(__dirname, "..", "app", "lib", "db.ts"),
  "utf8",
).replace(/\r\n/g, "\n");

describe("Structural: firstUsedAt in ApiKeyRecord interface", () => {
  it("ApiKeyRecord interface declares firstUsedAt as optional string", () => {
    expect(dbSrc).toMatch(/firstUsedAt\?:\s*string/);
  });
});

describe("Structural: getApiKeyRecord writes firstUsedAt", () => {
  it("checks !record.firstUsedAt before writing", () => {
    expect(dbSrc).toMatch(/!record\.firstUsedAt/);
  });

  it("uses new Date().toISOString() for the timestamp", () => {
    const fnStart = dbSrc.indexOf("async function getApiKeyRecord");
    expect(fnStart).toBeGreaterThan(-1);
    const fnBody = dbSrc.slice(fnStart, fnStart + 500);
    expect(fnBody).toMatch(/new Date\(\)\.toISOString\(\)/);
  });

  it("write is wrapped in try/catch (non-blocking)", () => {
    const fnStart = dbSrc.indexOf("async function getApiKeyRecord");
    const fnBody = dbSrc.slice(fnStart, fnStart + 600);
    expect(fnBody).toMatch(/\btry\s*\{/);
    expect(fnBody).toMatch(/\bcatch\b/);
  });

  it("catch block logs an error (non-silent failure)", () => {
    const fnStart = dbSrc.indexOf("async function getApiKeyRecord");
    const fnBody = dbSrc.slice(fnStart, fnStart + 600);
    expect(fnBody).toMatch(/console\.error/);
  });

  it("writes to the same apiKeyRecKey (no new KV namespace)", () => {
    const fnStart = dbSrc.indexOf("async function getApiKeyRecord");
    const fnBody = dbSrc.slice(fnStart, fnStart + 600);
    expect(fnBody).toMatch(/kv\.set\(apiKeyRecKey\(apiKey\)/);
  });
});

// ── Behavioural tests via mocked @vercel/kv ──────────────────────────────────
const mockKv = vi.hoisted(() => ({
  get: vi.fn(),
  set: vi.fn(),
}));

vi.mock("@vercel/kv", () => ({ kv: mockKv }));

import { getApiKeyRecord } from "@/app/lib/db";

const BASE_RECORD = {
  address: "0xtest",
  createdAt: "2026-01-01T00:00:00.000Z",
  active: true,
  plan: "paid",
};

beforeEach(() => {
  vi.clearAllMocks();
});

// ── AC-17: null record (auth failure) → no write ─────────────────────────────
describe("AC-17: invalid key — no write on auth failure", () => {
  it("returns null and does not call kv.set when key is not found", async () => {
    mockKv.get.mockResolvedValueOnce(null);
    const result = await getApiKeyRecord("q402_live_nonexistent");
    expect(result).toBeNull();
    expect(mockKv.set).not.toHaveBeenCalled();
  });
});

// ── AC-14: first auth → firstUsedAt written ──────────────────────────────────
describe("AC-14: firstUsedAt written on first successful auth", () => {
  it("calls kv.set with firstUsedAt when record lacks it", async () => {
    mockKv.get.mockResolvedValueOnce({ ...BASE_RECORD }); // no firstUsedAt
    mockKv.set.mockResolvedValueOnce("OK");

    const result = await getApiKeyRecord("q402_live_abc");
    expect(result).not.toBeNull();
    expect(result!.firstUsedAt).toBeDefined();
    // Verify it's a valid ISO string
    expect(() => new Date(result!.firstUsedAt!).toISOString()).not.toThrow();
    expect(mockKv.set).toHaveBeenCalledOnce();
    const setArg = mockKv.set.mock.calls[0][1] as Record<string, unknown>;
    expect(typeof setArg.firstUsedAt).toBe("string");
    expect(setArg.firstUsedAt).toMatch(/^\d{4}-\d{2}-\d{2}T/);
  });
});

// ── AC-15: idempotency — existing firstUsedAt never overwritten ───────────────
describe("AC-15: idempotent — existing firstUsedAt is not changed", () => {
  it("does not call kv.set when firstUsedAt already exists", async () => {
    const existing = "2026-07-01T00:00:00.000Z";
    mockKv.get.mockResolvedValueOnce({ ...BASE_RECORD, firstUsedAt: existing });

    const result = await getApiKeyRecord("q402_live_abc");
    expect(result!.firstUsedAt).toBe(existing);
    expect(mockKv.set).not.toHaveBeenCalled();
  });
});

// ── AC-16: non-blocking — write failure does not affect the return value ──────
describe("AC-16: write failure is non-blocking", () => {
  it("returns the record even when kv.set throws", async () => {
    mockKv.get.mockResolvedValueOnce({ ...BASE_RECORD });
    mockKv.set.mockRejectedValueOnce(new Error("KV write timeout"));

    const result = await getApiKeyRecord("q402_live_abc");
    expect(result).not.toBeNull();
    expect(result!.address).toBe(BASE_RECORD.address);
  });
});
