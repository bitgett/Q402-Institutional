/**
 * yield-zircuit-positions.test.ts
 *
 * GET /api/wallet/agentic/yield/positions while some venues are down (Codex 10-21):
 *   - a pending Zircuit request that read cleanly keeps the response a partial 200
 *     (with unavailable/unavailableVenues), so the dashboard still shows it and its
 *     cancel, even when other venues failed on every chain
 *   - only when nothing at all was readable (positions AND requests) is it a 503
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const h = vi.hoisted(() => ({
  requests: vi.fn(async (..._a: unknown[]) => [{ protocol: "zircuit", chain: "base", requestId: "42", status: "pending", estimatedAssets: "25" }] as unknown[]),
}));

vi.mock("@/app/lib/auth", () => ({ requireAuth: vi.fn(async () => "0xowner") }));
vi.mock("@/app/lib/ratelimit", () => ({ rateLimit: vi.fn(async () => true), getClientIP: () => "1.1.1.1" }));
vi.mock("@/app/lib/db", () => ({ getApiKeyRecord: vi.fn(async () => null) }));
vi.mock("@/app/lib/agentic-wallet", () => ({ resolveWallet: vi.fn(async () => ({ address: "0xwallet" })) }));
vi.mock("@/app/lib/yield", () => ({
  yieldSupportedChains: () => ["base", "bnb"],
  listAllPositionsSettled: vi.fn(async (chain: string) => ({ positions: [], failed: [chain === "base" ? "morpho" : "aave"] })),
}));
vi.mock("@/app/lib/yield/zircuit", () => ({
  zircuitConfiguredChains: () => ["base"],
  zircuitWithdrawalRequests: h.requests,
}));

import { GET } from "@/app/api/wallet/agentic/yield/positions/route";

const get = () => GET(new NextRequest("http://localhost/api/wallet/agentic/yield/positions?address=0xowner"));

beforeEach(() => {
  h.requests.mockClear();
});

describe("positions with other venues down", () => {
  it("a cleanly read pending request keeps it a partial 200, request included", async () => {
    const res = await get();
    const body = await res.json();
    expect(res.status).toBe(200);
    expect(body.withdrawalRequests).toHaveLength(1);
    expect(body.pendingWithdrawalUsd).toBe(25);
    expect(body.unavailable).toBe(true);
    expect(body.unavailableVenues).toEqual(["base:morpho", "bnb:aave"]);
    expect(body.withdrawalRequestsUnavailableChains).toBeUndefined();
  });

  it("an empty but successful request read is still a successful read (200)", async () => {
    h.requests.mockResolvedValueOnce([]);
    expect((await get()).status).toBe(200);
  });

  it("nothing readable at all (venues and requests failed) is a 503", async () => {
    h.requests.mockRejectedValueOnce(new Error("rpc down"));
    const res = await get();
    expect(res.status).toBe(503);
    expect((await res.json()).withdrawalRequestsUnavailableChains).toEqual(["base"]);
  });
});
