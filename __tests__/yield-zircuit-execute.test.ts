/**
 * yield-zircuit-execute.test.ts
 *
 * Routing of the Zircuit venue through the shared yield handler (execute.ts) and
 * the cancel route, with every money-moving dependency mocked:
 *   - a deposit that names protocol "zircuit" signs with signZircuitAction
 *     ("supply") and settles with settleZircuitAction, never the ERC-4626 path
 *   - Zircuit is Base + USDC only; a deposit is refused for blocked regions
 *     (withdraw requests and cancels never are)
 *   - a withdraw from a Zircuit position files a REQUEST and answers "pending" with
 *     the receipt's request id and the queue timing (the id is logged on-chain by the
 *     impl, nothing is written to a KV request set)
 *   - a non-Zircuit withdraw still takes the existing signYieldAction path
 *   - cancel binds { walletId, chain, protocol, requestId } into the signed intent,
 *     signs "cancel", books back only the principal recorded at filing and maps
 *     "already processed" to 409
 *   - a Zircuit settle that reverted in the preflight (never broadcast) refunds the
 *     daily op slot; an on-chain revert does not
 *   - a replayed withdraw request (same idempotency key) answers with the original
 *     queued state, never as a payout (Codex 10-21)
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
    listProtocolPositionsStrict: vi.fn(async (..._a: unknown[]) => [] as unknown[]),
    settleYieldAction: vi.fn(async () => ({ success: true, txHash: "0xmorphotx", blockNumber: 1n })),
    settleZircuitAction: vi.fn(async (_a: unknown) => ({ success: true, txHash: "0xzirctx", blockNumber: 2n } as Record<string, unknown>)),
    zircuitPendingRequests: vi.fn(async () => [] as { requestId: string; estimatedAssets: string }[]),
    refundYieldOpBudget: vi.fn(async (..._a: unknown[]) => {}),
  };
});
const { store, WALLET, OWNER, requireIntentAuth, recordRelayedTx, signYieldAction, signZircuitAction,
  listAllPositionsStrict, listProtocolPositionsStrict, settleZircuitAction, zircuitPendingRequests, refundYieldOpBudget } = h;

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
vi.mock("@/app/lib/yield/index", () => ({
  listAllPositionsStrict: h.listAllPositionsStrict,
  listProtocolPositionsStrict: h.listProtocolPositionsStrict,
}));
vi.mock("@/app/lib/yield/relay", () => ({
  settleYieldAction: h.settleYieldAction,
  settleZircuitAction: h.settleZircuitAction,
  yieldFacilitator: () => "0x00000000000000000000000000000000000000fa",
  chargeYieldOpBudget: vi.fn(async () => ({ allowed: true, count: 1, cap: 50 })),
  refundYieldOpBudget: h.refundYieldOpBudget,
}));
vi.mock("@/app/lib/yield/policy", () => ({
  enforceYieldPolicy: vi.fn(async () => ({ allow: true })),
  readTokenBalanceStrict: vi.fn(async () => 1000),
}));
vi.mock("@/app/lib/yield/zircuit", () => ({
  isZircuitChain: (c: string) => c === "base",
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
  listProtocolPositionsStrict.mockResolvedValue([]);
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
  it("files a request and answers pending with the receipt's request id", async () => {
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
    expect([...store.keys()].some((k) => k.startsWith("aw:yield:zircuit:requests:"))).toBe(false);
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

  it("binds the request into the signed intent, signs cancel and books the recorded principal back", async () => {
    store.set(`aw:yield:zircuit:reqprincipal:${WALLET}:7`, 12);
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
    expect((store.get(`aw:yield:${WALLET}`) as Record<string, number>)["base:zircuit:USDC"]).toBe(12);
    expect(recordRelayedTx).toHaveBeenCalledWith(OWNER, expect.objectContaining({ source: "yield_withdraw_cancel" }));
  });

  it("with no principal recorded at filing (uncertain filing) books nothing back, never today's value", async () => {
    store.set(`aw:yield:${WALLET}`, { "base:zircuit:USDC": 30 });
    zircuitPendingRequests.mockResolvedValue([{ requestId: "8", estimatedAssets: "12.5" }]);
    const res = await handleZircuitCancel(req("/x", { ...signed, chain: "base", requestId: "8" }));
    expect(res.status).toBe(200);
    expect((await res.json()).restoredAmount).toBe("12.5"); // shown, not booked
    expect((store.get(`aw:yield:${WALLET}`) as Record<string, number>)["base:zircuit:USDC"]).toBe(30);
  });

  it("maps an already-processed request to 409 and releases the claim", async () => {
    signZircuitAction.mockRejectedValueOnce(new Error("YIELD_ZIRCUIT_REQUEST_PROCESSED:7"));
    const res = await handleZircuitCancel(req("/x", { ...signed, chain: "base", requestId: "7" }));
    expect(res.status).toBe(409);
    expect((await res.json()).error).toBe("REQUEST_PROCESSED");
    expect([...store.keys()].some((k) => k.startsWith("aw:yield:idem:"))).toBe(false);
  });
});

describe("review fixes", () => {
  const ZPOS = { protocol: "zircuit", chain: "base", asset: "USDC", balance: "25", marketAddress: "0x03067bbD0d41E3Fe4A0bb6ca67c99e7352Da4CAE" };

  it("a Zircuit deposit with deposits switched off is a venue-level error, not chain-wide", async () => {
    signZircuitAction.mockRejectedValueOnce(new Error("YIELD_ZIRCUIT_DEPOSITS_DISABLED"));
    const res = await handleYieldAction(req("/x", { ...signed, chain: "base", token: "USDC", amount: "10", protocol: "zircuit" }), "supply");
    expect(res.status).toBe(503);
    expect((await res.json()).error).toBe("zircuit_deposits_disabled");
  });

  it("a Morpho pre-check failure is not reported as a Zircuit error", async () => {
    listAllPositionsStrict.mockResolvedValue([{ protocol: "morpho", chain: "base", asset: "USDC", balance: "25", marketAddress: "0xmorpho" }]);
    signYieldAction.mockRejectedValueOnce(new Error("YIELD_SLIPPAGE_PRECHECK_FAILED"));
    const res = await handleYieldAction(req("/x", { ...signed, chain: "base", token: "USDC", amount: "5" }), "withdraw");
    expect((await res.json()).error).not.toBe("zircuit_unavailable");
  });

  it("a withdraw that names its venue reads only that venue", async () => {
    listProtocolPositionsStrict.mockResolvedValue([ZPOS]);
    listAllPositionsStrict.mockRejectedValue(new Error("another venue's RPC is down"));
    settleZircuitAction.mockResolvedValue({ success: true, txHash: "0xreq", blockNumber: 3n, requestId: "5" });
    const res = await handleYieldAction(req("/x", { ...signed, chain: "base", token: "USDC", amount: "10", protocol: "zircuit" }), "withdraw");
    expect(res.status).toBe(200);
    expect(listProtocolPositionsStrict).toHaveBeenCalledWith("base", WALLET, "zircuit");
    expect(listAllPositionsStrict).not.toHaveBeenCalled();
  });

  it("cancel rejects a non-canonical request id", async () => {
    expect((await handleZircuitCancel(req("/x", { ...signed, chain: "base", requestId: "07" }))).status).toBe(400);
  });

  it("request -> cancel restores the recorded principal (not today's value) and frees the claim for a re-file", async () => {
    store.set(`aw:yield:${WALLET}`, { "base:zircuit:USDC": 20 });
    listAllPositionsStrict.mockResolvedValue([ZPOS]);
    settleZircuitAction.mockResolvedValue({ success: true, txHash: "0xreq", blockNumber: 3n, requestId: "9" });
    const body = { ...signed, chain: "base", token: "USDC", amount: "max" };
    expect((await handleYieldAction(req("/x", body), "withdraw")).status).toBe(200);
    expect((store.get(`aw:yield:${WALLET}`) as Record<string, number>)["base:zircuit:USDC"]).toBeUndefined();
    expect(store.get(`aw:yield:zircuit:reqprincipal:${WALLET}:9`)).toBe(20);

    // today's value is 25.4, but the book gets back exactly the 20 that was removed
    zircuitPendingRequests.mockResolvedValue([{ requestId: "9", estimatedAssets: "25.4" }]);
    settleZircuitAction.mockResolvedValue({ success: true, txHash: "0xcancel", blockNumber: 4n });
    const c = await handleZircuitCancel(req("/x", { ...signed, chain: "base", requestId: "9" }));
    expect(c.status).toBe(200);
    expect((store.get(`aw:yield:${WALLET}`) as Record<string, number>)["base:zircuit:USDC"]).toBe(20);
    expect(store.has(`aw:yield:zircuit:reqprincipal:${WALLET}:9`)).toBe(false);

    // the same request can be filed again right away (claim freed by the cancel)
    settleZircuitAction.mockResolvedValue({ success: true, txHash: "0xreq2", blockNumber: 5n, requestId: "10" });
    expect((await handleYieldAction(req("/x", body), "withdraw")).status).toBe(200);
  });
});

describe("preflight revert (never broadcast)", () => {
  const ZPOS = { protocol: "zircuit", chain: "base", asset: "USDC", balance: "25", marketAddress: "0x03067bbD0d41E3Fe4A0bb6ca67c99e7352Da4CAE" };

  it("a withdraw request refunds the op slot and releases the claim", async () => {
    listAllPositionsStrict.mockResolvedValue([ZPOS]);
    settleZircuitAction.mockResolvedValue({ success: false, preflightReverted: true, error: "Simulation reverted, not sent: Paused" });
    const res = await handleYieldAction(req("/x", { ...signed, chain: "base", token: "USDC", amount: "10" }), "withdraw");
    expect(res.status).toBe(502);
    expect(refundYieldOpBudget).toHaveBeenCalledTimes(1);
    expect([...store.keys()].some((k) => k.startsWith("aw:yield:idem:"))).toBe(false);
  });

  it("a cancel refunds the op slot", async () => {
    settleZircuitAction.mockResolvedValue({ success: false, preflightReverted: true, error: "Simulation reverted, not sent" });
    const res = await handleZircuitCancel(req("/x", { ...signed, chain: "base", requestId: "7" }));
    expect(res.status).toBe(502);
    expect(refundYieldOpBudget).toHaveBeenCalledTimes(1);
  });

  it("an on-chain revert keeps the op slot consumed (the relayer paid gas)", async () => {
    listAllPositionsStrict.mockResolvedValue([ZPOS]);
    settleZircuitAction.mockResolvedValue({ success: false, txHash: "0xrev", error: "Transaction reverted" });
    const res = await handleYieldAction(req("/x", { ...signed, chain: "base", token: "USDC", amount: "10" }), "withdraw");
    expect(res.status).toBe(502);
    expect(refundYieldOpBudget).not.toHaveBeenCalled();
  });
});

describe("replay of a queued withdraw request (Codex 10-21)", () => {
  const ZPOS = { protocol: "zircuit", chain: "base", asset: "USDC", balance: "25", marketAddress: "0x03067bbD0d41E3Fe4A0bb6ca67c99e7352Da4CAE" };

  it("the durable-marker replay keeps action, pending, requestId and the window", async () => {
    listAllPositionsStrict.mockResolvedValue([ZPOS]);
    settleZircuitAction.mockResolvedValue({ success: true, txHash: "0xreq", blockNumber: 3n, requestId: "42" });
    const body = { ...signed, chain: "base", token: "USDC", amount: "10", idempotencyKey: "audit-replay-1021" };
    const first = await (await handleYieldAction(req("/x", body), "withdraw")).json();
    expect(first).toMatchObject({ pending: true, action: "yield_withdraw_request", requestId: "42" });
    const second = await handleYieldAction(req("/x", body), "withdraw");
    expect(second.status).toBe(200);
    expect(await second.json()).toMatchObject({
      status: "ok", idempotent: true, txHash: "0xreq",
      action: "yield_withdraw_request", protocol: "zircuit", pending: true, requestId: "42",
      withdrawal: { mode: "queued", typicalDays: 1, maxDays: 14 },
    });
    expect(settleZircuitAction).toHaveBeenCalledTimes(1);
  });

  it("the short-lived claim also carries the request id and pending state", async () => {
    listAllPositionsStrict.mockResolvedValue([ZPOS]);
    settleZircuitAction.mockResolvedValue({ success: true, txHash: "0xreq", blockNumber: 3n, requestId: "43" });
    await handleYieldAction(req("/x", { ...signed, chain: "base", token: "USDC", amount: "10" }), "withdraw");
    const claim = [...store.entries()].find(([k]) => k.startsWith("aw:yield:idem:"))?.[1] as Record<string, unknown>;
    expect(claim).toMatchObject({ status: "settled", txHash: "0xreq", requestId: "43", pending: true });
  });

  it("a non-Zircuit replay is unchanged", async () => {
    listAllPositionsStrict.mockResolvedValue([{ protocol: "morpho", chain: "base", asset: "USDC", balance: "25", marketAddress: "0xmorpho" }]);
    const body = { ...signed, chain: "base", token: "USDC", amount: "5", idempotencyKey: "morpho-replay" };
    await handleYieldAction(req("/x", body), "withdraw");
    expect(await (await handleYieldAction(req("/x", body), "withdraw")).json()).toEqual({ status: "ok", idempotent: true, txHash: "0xmorphotx" });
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
