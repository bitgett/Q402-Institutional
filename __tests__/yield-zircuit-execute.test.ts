/**
 * yield-zircuit-execute.test.ts
 *
 * Routing of the Zircuit venue through the shared yield handler (execute.ts) and
 * the cancel route, with every money-moving dependency mocked:
 *   - a deposit that names protocol "zircuit" signs with signZircuitAction
 *     ("supply") and settles with settleZircuitAction, never the ERC-4626 path
 *   - Zircuit is Base + USDC only; a deposit is refused for blocked regions
 *     (withdraw requests and cancels never are)
 *   - a withdraw from a Zircuit position files a REQUEST, records the request id
 *     from the receipt, and answers "pending" with the queue timing
 *   - a non-Zircuit withdraw still takes the existing signYieldAction path
 *   - cancel binds { walletId, chain, protocol, requestId } into the signed intent,
 *     signs "cancel", books the principal back and maps "already processed" to 409
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const h = vi.hoisted(() => {
  const store = new Map<string, unknown>();
  return {
    store,
    WALLET: "0x00000000000000000000000000000000000000aa",
    OWNER: "0x00000000000000000000000000000000000000bb",
    mockKv: {
      get: vi.fn(async (k: string) => store.get(k) ?? null),
      set: vi.fn(async (k: string, v: unknown, opts?: { nx?: boolean }) => {
        if (opts?.nx && store.has(k)) return null;
        store.set(k, v);
        return "OK";
      }),
      del: vi.fn(async (k: string) => { store.delete(k); return 1; }),
    },
    requireIntentAuth: vi.fn(async (args: { address?: string | null }) => (args.address ?? "").toLowerCase()),
    recordRelayedTx: vi.fn(async (..._a: unknown[]) => {}),
    signYieldAction: vi.fn(async (_p: unknown) => ({ amount: "5", protocol: "morpho", pool: "0xmorpho" })),
    signZircuitAction: vi.fn(async (p: { action: string; amount?: string }) => ({
      action: p.action, amount: p.amount ?? "", vault: "0x03067bbD0d41E3Fe4A0bb6ca67c99e7352Da4CAE",
    })),
    listAllPositionsStrict: vi.fn(async () => [] as unknown[]),
    settleYieldAction: vi.fn(async () => ({ success: true, txHash: "0xmorphotx", blockNumber: 1n })),
    settleZircuitAction: vi.fn(async (_a: unknown) => ({ success: true, txHash: "0xzirctx", blockNumber: 2n } as Record<string, unknown>)),
    recordZircuitRequest: vi.fn(async (..._a: unknown[]) => {}),
    zircuitPendingRequests: vi.fn(async () => [] as { requestId: string; estimatedAssets: string }[]),
  };
});
const { store, WALLET, OWNER, requireIntentAuth, recordRelayedTx, signYieldAction, signZircuitAction,
  listAllPositionsStrict, settleZircuitAction, recordZircuitRequest, zircuitPendingRequests } = h;

vi.mock("@vercel/kv", () => ({ kv: h.mockKv }));
vi.mock("@/app/lib/auth", () => ({ requireIntentAuth: h.requireIntentAuth }));
vi.mock("@/app/lib/ratelimit", () => ({ rateLimit: vi.fn(async () => true), getClientIP: () => "1.1.1.1" }));
vi.mock("@/app/lib/chain-status", () => ({ isChainDisabled: () => false, CHAIN_DISABLED_MESSAGE: "held" }));
vi.mock("@/app/lib/ops-alerts", () => ({ sendOpsAlert: vi.fn(async () => {}) }));
vi.mock("@/app/lib/agentic-wallet", () => ({
  decryptPrivateKey: () => "0x" + "11".repeat(32),
  resolveWallet: vi.fn(async () => ({ address: h.WALLET })),
  isKeystoreReady: () => ({ ok: true }),
  acquireWalletChainLock: vi.fn(async () => "lock-token"),
  releaseWalletChainLock: vi.fn(async () => {}),
}));
vi.mock("@/app/lib/db", () => ({
  getApiKeyRecord: vi.fn(async () => null),
  getSubscription: vi.fn(async () => ({ apiKey: "q402_live_paid", paidAt: new Date().toISOString(), amountUSD: 0 })),
  hasMultichainScope: () => true,
  isCashPaidSubscription: () => false,
  getScopedCredits: vi.fn(async () => 100),
  recordRelayedTx: h.recordRelayedTx,
}));
vi.mock("@/app/lib/agentic-wallet-sign", () => ({ isAgenticChainKey: (c: unknown) => c === "bnb" || c === "base" }));
vi.mock("@/app/lib/yield/sign", () => ({ signYieldAction: h.signYieldAction }));
vi.mock("@/app/lib/yield/zircuit-sign", () => ({ signZircuitAction: h.signZircuitAction }));
vi.mock("@/app/lib/yield/morpho", () => ({ morphoSupportedChains: () => ["base"] }));
vi.mock("@/app/lib/yield/index", () => ({ listAllPositionsStrict: h.listAllPositionsStrict }));
vi.mock("@/app/lib/yield/relay", () => ({
  settleYieldAction: h.settleYieldAction,
  settleZircuitAction: h.settleZircuitAction,
  yieldFacilitator: () => "0x00000000000000000000000000000000000000fa",
  chargeYieldOpBudget: vi.fn(async () => ({ allowed: true, count: 1, cap: 50 })),
  refundYieldOpBudget: vi.fn(async () => {}),
}));
vi.mock("@/app/lib/yield/policy", () => ({
  enforceYieldPolicy: vi.fn(async () => ({ allow: true })),
  readTokenBalanceStrict: vi.fn(async () => 1000),
}));
vi.mock("@/app/lib/yield/zircuit", () => ({
  isZircuitChain: (c: string) => c === "base",
  recordZircuitRequest: h.recordZircuitRequest,
  zircuitPendingRequests: h.zircuitPendingRequests,
  ZIRCUIT_WITHDRAWAL_WINDOW_DAYS: [1, 14],
}));

import { handleYieldAction, handleZircuitCancel, zircuitDepositGeoBlocked } from "@/app/lib/yield/execute";

function req(path: string, body: Record<string, unknown>, headers: Record<string, string> = {}): NextRequest {
  return new NextRequest(`http://localhost${path}`, {
    method: "POST",
    body: JSON.stringify(body),
    headers: { "content-type": "application/json", ...headers },
  });
}
const signed = { ownerAddress: OWNER, nonce: "chal", signature: "0xsig", walletId: WALLET };

beforeEach(() => {
  store.clear();
  vi.clearAllMocks();
  delete process.env.ZIRCUIT_BLOCKED_COUNTRIES;
  listAllPositionsStrict.mockResolvedValue([]);
  settleZircuitAction.mockResolvedValue({ success: true, txHash: "0xzirctx", blockNumber: 2n });
});

describe("Zircuit deposit", () => {
  it("routes to signZircuitAction(supply) + settleZircuitAction, not the ERC-4626 path", async () => {
    const res = await handleYieldAction(
      req("/api/wallet/agentic/yield/deposit", { ...signed, chain: "base", token: "USDC", amount: "10", protocol: "zircuit" }),
      "supply",
    );
    const body = await res.json();
    expect(res.status).toBe(200);
    expect(body.protocol).toBe("zircuit");
    expect(body.action).toBe("yield_deposit");
    expect(signZircuitAction).toHaveBeenCalledWith(expect.objectContaining({ action: "supply", amount: "10", chain: "base" }));
    expect(settleZircuitAction).toHaveBeenCalledTimes(1);
    expect(signYieldAction).not.toHaveBeenCalled();
    expect(recordRelayedTx).toHaveBeenCalledWith(OWNER, expect.objectContaining({ source: "yield_deposit", protocol: "zircuit" }));
  });

  it("refuses Zircuit off Base or with USDT", async () => {
    const onBnb = await handleYieldAction(
      req("/x", { ...signed, chain: "bnb", token: "USDC", amount: "10", protocol: "zircuit" }), "supply");
    expect(onBnb.status).toBe(400);
    const usdt = await handleYieldAction(
      req("/x", { ...signed, chain: "base", token: "USDT", amount: "10", protocol: "zircuit" }), "supply");
    expect(usdt.status).toBe(400);
    expect(signZircuitAction).not.toHaveBeenCalled();
  });

  it("blocks deposits from a blocked region before any signing", async () => {
    const res = await handleYieldAction(
      req("/x", { ...signed, chain: "base", token: "USDC", amount: "10", protocol: "zircuit" }, { "x-vercel-ip-country": "US" }),
      "supply",
    );
    expect(res.status).toBe(451);
    expect((await res.json()).error).toBe("ZIRCUIT_REGION_BLOCKED");
    expect(requireIntentAuth).not.toHaveBeenCalled();
    expect(signZircuitAction).not.toHaveBeenCalled();
  });

  it("lets other regions deposit", async () => {
    const res = await handleYieldAction(
      req("/x", { ...signed, chain: "base", token: "USDC", amount: "10", protocol: "zircuit" }, { "x-vercel-ip-country": "KR" }),
      "supply",
    );
    expect(res.status).toBe(200);
  });
});

describe("Zircuit withdraw = queued request", () => {
  it("files a request, records the receipt's request id and answers pending", async () => {
    listAllPositionsStrict.mockResolvedValue([
      { protocol: "zircuit", chain: "base", asset: "USDC", balance: "25", marketAddress: "0x03067bbD0d41E3Fe4A0bb6ca67c99e7352Da4CAE" },
    ]);
    settleZircuitAction.mockResolvedValue({ success: true, txHash: "0xreq", blockNumber: 3n, requestId: "42" });
    const res = await handleYieldAction(
      req("/api/wallet/agentic/yield/withdraw", { ...signed, chain: "base", token: "USDC", amount: "10" }),
      "withdraw",
    );
    const body = await res.json();
    expect(res.status).toBe(200);
    expect(signZircuitAction).toHaveBeenCalledWith(expect.objectContaining({ action: "request", amount: "10" }));
    expect(recordZircuitRequest).toHaveBeenCalledWith(WALLET, "42");
    expect(body).toMatchObject({ action: "yield_withdraw_request", pending: true, requestId: "42", withdrawal: { mode: "queued", typicalDays: 1, maxDays: 14 } });
    expect(recordRelayedTx).toHaveBeenCalledWith(OWNER, expect.objectContaining({ source: "yield_withdraw_request" }));
  });

  it("is never region-blocked (fund recovery)", async () => {
    listAllPositionsStrict.mockResolvedValue([
      { protocol: "zircuit", chain: "base", asset: "USDC", balance: "25", marketAddress: "0x03067bbD0d41E3Fe4A0bb6ca67c99e7352Da4CAE" },
    ]);
    const res = await handleYieldAction(
      req("/x", { ...signed, chain: "base", token: "USDC", amount: "max" }, { "x-vercel-ip-country": "US" }),
      "withdraw",
    );
    expect(res.status).toBe(200);
    expect(signZircuitAction).toHaveBeenCalledWith(expect.objectContaining({ action: "request", amount: "max" }));
  });

  it("a Morpho position still takes the existing ERC-4626 path", async () => {
    listAllPositionsStrict.mockResolvedValue([
      { protocol: "morpho", chain: "base", asset: "USDC", balance: "25", marketAddress: "0xmorpho" },
    ]);
    const res = await handleYieldAction(req("/x", { ...signed, chain: "base", token: "USDC", amount: "5" }), "withdraw");
    expect(res.status).toBe(200);
    expect(signYieldAction).toHaveBeenCalledTimes(1);
    expect(signZircuitAction).not.toHaveBeenCalled();
  });
});

describe("Zircuit cancel", () => {
  it("validates chain and request id before auth", async () => {
    expect((await handleZircuitCancel(req("/x", { ...signed, chain: "bnb", requestId: "1" }))).status).toBe(400);
    expect((await handleZircuitCancel(req("/x", { ...signed, chain: "base", requestId: "abc" }))).status).toBe(400);
    expect((await handleZircuitCancel(req("/x", { ...signed, chain: "base", requestId: "1", protocol: "morpho" }))).status).toBe(400);
    expect(requireIntentAuth).not.toHaveBeenCalled();
  });

  it("binds the request into the signed intent, signs cancel and books the principal back", async () => {
    zircuitPendingRequests.mockResolvedValue([{ requestId: "7", estimatedAssets: "12.5" }]);
    const res = await handleZircuitCancel(req("/api/wallet/agentic/yield/cancel", { ...signed, chain: "base", requestId: "7" }));
    const body = await res.json();
    expect(res.status).toBe(200);
    expect(requireIntentAuth).toHaveBeenCalledWith(expect.objectContaining({
      action: "agentic.yield_cancel",
      intent: { walletId: WALLET, chain: "base", protocol: "zircuit", requestId: "7" },
    }));
    expect(signZircuitAction).toHaveBeenCalledWith(expect.objectContaining({ action: "cancel", requestId: "7" }));
    expect(body).toMatchObject({ action: "yield_withdraw_cancel", requestId: "7", restoredAmount: "12.5" });
    expect((store.get(`aw:yield:${WALLET}`) as Record<string, number>)["base:zircuit:USDC"]).toBe(12.5);
    expect(recordRelayedTx).toHaveBeenCalledWith(OWNER, expect.objectContaining({ source: "yield_withdraw_cancel" }));
  });

  it("maps an already-processed request to 409 and releases the claim", async () => {
    signZircuitAction.mockRejectedValueOnce(new Error("YIELD_ZIRCUIT_REQUEST_PROCESSED:7"));
    const res = await handleZircuitCancel(req("/x", { ...signed, chain: "base", requestId: "7" }));
    expect(res.status).toBe(409);
    expect((await res.json()).error).toBe("REQUEST_PROCESSED");
    expect([...store.keys()].some((k) => k.startsWith("aw:yield:idem:"))).toBe(false);
  });
});

describe("zircuitDepositGeoBlocked", () => {
  it("blocks the default list, allows others and a missing header", () => {
    expect(zircuitDepositGeoBlocked("US")).toBe(true);
    expect(zircuitDepositGeoBlocked("ir")).toBe(true);
    expect(zircuitDepositGeoBlocked("KR")).toBe(false);
    expect(zircuitDepositGeoBlocked(null)).toBe(false);
  });

  it("honors ZIRCUIT_BLOCKED_COUNTRIES", () => {
    process.env.ZIRCUIT_BLOCKED_COUNTRIES = "SG, kr";
    expect(zircuitDepositGeoBlocked("KR")).toBe(true);
    expect(zircuitDepositGeoBlocked("US")).toBe(false);
  });
});
