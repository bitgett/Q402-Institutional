/**
 * receipt-rulecheck-integration.test.ts  (AC-2 / AC-6)
 *
 * Full-chain integration test: send route → submitToRelay (real) →
 * relay route handler → createReceipt, verifying that
 * ruleCheckVersion / ruleCheckedAt / ruleCheckResult enter the receipt's
 * signedFields (and thus the ECDSA + ML-DSA-65 signatures) when and
 * only when CRON_SECRET is set.
 *
 * Root-cause diagnosis (AC-1 / AC-6):
 *   Production receipts for wallets with non-null hookConfig are missing
 *   the three ruleCheck fields because the internal trust gate in
 *   relay/route.ts never fires. The gate requires CRON_SECRET to be
 *   present and non-empty; when it is unset (or the env var is absent
 *   from the Vercel deployment), submitToRelay omits the
 *   X-Q402-Internal-Trust header and the relay drops all ruleCheck fields.
 *
 *   Code path is correct — no code change is needed.
 *   Required fix: set CRON_SECRET in the Vercel production environment.
 *
 * AC-2  "must FAIL before fix, PASS after":
 *   - subtest "without CRON_SECRET" mirrors the production failure mode.
 *   - subtest "with CRON_SECRET"    confirms the code is correct once env is fixed.
 *
 * AC-3  "null-hookConfig wallets and old receipts: three fields absent"
 *   - subtest "null hookConfig" checks no ruleCheck fields enter the receipt.
 *
 * AC-4  No real on-chain payments — settlePayment is mocked throughout.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { NextRequest } from "next/server";
import {
  verifyReceiptSignature,
  verifyReceiptPqSignature,
  type Receipt,
  type ReceiptSignedFields,
} from "@/app/lib/receipt-shared";
import { _resetReceiptPqCacheForTesting } from "@/app/lib/receipt-pq";
import { getWalletHookConfig } from "@/app/lib/hooks";

// ─── Test constants (plain literals so mock-factory closures are TDZ-safe) ───

const TEST_API_KEY = "q402_live_" + "a".repeat(32);
const TEST_RELAYER_KEY = "0x" + "22".repeat(32);
const TEST_WALLET_ADDRESS = "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
const TEST_OWNER = "0x1111111111111111111111111111111111111111";
const TEST_RECIPIENT = "0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";
const BNB_IMPL_CONTRACT = "0x6cF4aD62C208b6494a55a1494D497713ba013dFa";
const FAKE_TX_HASH = "0x" + "ff".repeat(32);
const TEST_CRON_SECRET = "test-cron-secret-for-rulecheck-integration-test";
const TEST_HOOK_CONFIG = {
  reputationGate: { enabled: true, minScore: 0, onUnknown: "allow" as const },
};

// ─── In-memory KV (hoisted so it's available inside vi.mock factories) ───────

const store = vi.hoisted(() => new Map<string, unknown>());
const mockKv = vi.hoisted(() => ({
  get: vi.fn(async (k: string) => store.get(k) ?? null),
  set: vi.fn(async (k: string, v: unknown, opts?: { nx?: boolean; ex?: number }) => {
    if (opts?.nx && store.has(k)) return null;
    store.set(k, v);
    return "OK";
  }),
  del: vi.fn(async (k: string) => {
    const had = store.delete(k);
    return had ? 1 : 0;
  }),
  incr: vi.fn(async (k: string) => {
    const cur = typeof store.get(k) === "number" ? (store.get(k) as number) : 0;
    const next = cur + 1;
    store.set(k, next);
    return next;
  }),
  incrby: vi.fn(async (k: string, n: number) => {
    const cur = typeof store.get(k) === "number" ? (store.get(k) as number) : 0;
    const next = cur + n;
    store.set(k, next);
    return next;
  }),
  hincrbyfloat: vi.fn(async () => 0),
  expire: vi.fn(async () => 1),
  eval: vi.fn(async () => 0),
}));

// ─── Module mocks ─────────────────────────────────────────────────────────────

vi.mock("@vercel/kv", () => ({ kv: mockKv }));

// Keep all next/server exports; replace `after` to run its callback
// synchronously so KV writes in after-hooks complete before assertions.
vi.mock("next/server", async (importOriginal) => {
  const actual = await importOriginal<typeof import("next/server")>();
  return {
    ...actual,
    after: (fn: () => void | Promise<void>) => {
      Promise.resolve()
        .then(() => (typeof fn === "function" ? fn() : undefined))
        .catch(() => {});
    },
  };
});

// Override only the PQ public key so test receipts can be verified
// against the key derived from the seed "11".repeat(32).
vi.mock("@/app/lib/receipt-pq-key", async (importOriginal) => {
  const orig = await importOriginal<typeof import("@/app/lib/receipt-pq-key")>();
  const { ml_dsa65 } = await import("@noble/post-quantum/ml-dsa.js");
  const { hexlify } = await import("ethers");
  const pk = hexlify(ml_dsa65.keygen(new Uint8Array(32).fill(0x11)).publicKey);
  return { ...orig, RECEIPT_PQ_PUBLIC_KEY: pk };
});

// Accept any private key — no production RELAYER_ADDRESS assertion.
vi.mock("@/app/lib/relayer-key", async () => {
  const { Wallet } = await import("ethers");
  return {
    loadRelayerKey: () => {
      const pk = process.env.RELAYER_PRIVATE_KEY;
      if (!pk) return { ok: false as const, reason: "missing", detail: "not set" };
      const key = pk.startsWith("0x") ? pk : `0x${pk}`;
      try {
        return { ok: true as const, privateKey: key, address: new Wallet(key).address };
      } catch {
        return { ok: false as const, reason: "missing" as const, detail: "invalid key" };
      }
    },
  };
});

// Mock JsonRpcProvider so the relay's relayer-balance pre-flight passes
// without hitting any real RPC endpoint (AC-4: no real on-chain calls).
vi.mock("ethers", async (importOriginal) => {
  const actual = await importOriginal<typeof import("ethers")>();
  const mockProvider = {
    getBalance: vi.fn(async () => BigInt("10000000000000000000")), // 10 BNB — plenty
    getFeeData: vi.fn(async () => ({
      maxFeePerGas: 3_000_000_000n,
      gasPrice: 3_000_000_000n,
    })),
    getCode: vi.fn(async () => "0x"),
  };
  return { ...actual, JsonRpcProvider: vi.fn(() => mockProvider) };
});

// Agentic wallet: return a minimal wallet record; skip keystore encrypt/decrypt.
vi.mock("@/app/lib/agentic-wallet", () => ({
  isKeystoreReady: vi.fn(() => ({ ok: true })),
  resolveWallet: vi.fn(async () => ({
    address: "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa", // TEST_WALLET_ADDRESS
    ownerAddr: "0x1111111111111111111111111111111111111111", // TEST_OWNER
    createdAt: 1_000_000,
    deletedAt: undefined,
    encryptedPK: { nonce: "00", ciphertext: "00", tag: "00" },
  })),
  isWalletLocked: vi.fn(() => false),
  walletLocked: (a: string) => ({ error: "AGENT_WALLET_LOCKED", message: a }),
  decryptPrivateKey: vi.fn(() => "0x" + "aa".repeat(32)), // TEST_WALLET_KEY (unused — signAgenticPayment is mocked)
  chargeAgainstDailyLimit: vi.fn(async () => ({
    allowed: true,
    limit: 1000,
    spent: 0,
    requested: 1,
  })),
  refundDailySpend: vi.fn(async () => {}),
  acquireWalletChainLock: vi.fn(async () => "lock-token-test"),
  releaseWalletChainLock: vi.fn(async () => {}),
}));

// Keep real canonicalHookConfig / canonicalJson (send route uses them to
// compute ruleCheckVersion); mock only the I/O-bound functions.
vi.mock("@/app/lib/hooks", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/app/lib/hooks")>();
  return {
    ...actual,
    getWalletHookConfig: vi.fn(async () => TEST_HOOK_CONFIG),
    runHooks: vi.fn(async () => ({ outcome: { action: "allow" as const } })),
  };
});

// Keep real submitToRelay (the function under test); stub signAgenticPayment
// to return a known BNB/USDT EIP-7702 SignedPayment without hitting any RPC.
vi.mock("@/app/lib/agentic-wallet-sign", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/app/lib/agentic-wallet-sign")>();
  return {
    ...actual,
    signAgenticPayment: vi.fn(async () => ({
      chain: "bnb" as const,
      token: "USDT" as const,
      fromAddr: "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa" as `0x${string}`,
      to: "0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb" as `0x${string}`,
      amount: "1",
      amountRaw: BigInt("1000000000000000000"),
      nonceUint: 123n,
      deadline: BigInt(Math.floor(Date.now() / 1000) + 600),
      witnessSig: ("0x" + "ab".repeat(65)) as `0x${string}`,
      authorization: {
        chainId: 56,
        address: "0x6cF4aD62C208b6494a55a1494D497713ba013dFa", // BNB_IMPL_CONTRACT
        nonce: 0,
        yParity: 0,
        r: "0x" + "11".repeat(32),
        s: "0x" + "22".repeat(32),
      },
      rail: "q402" as const,
    })),
  };
});

// Keep CHAIN_CONFIG / getTokenConfig real; stub the actual on-chain settlement.
vi.mock("@/app/lib/relayer", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/app/lib/relayer")>();
  return {
    ...actual,
    settlePayment: vi.fn(async () => ({
      success: true,
      txHash: "0x" + "ff".repeat(32), // FAKE_TX_HASH
      blockNumber: BigInt(12345678),
      gasCostNative: 0.001,
    })),
    settlePaymentEIP3009: vi.fn(async () => ({ success: false, error: "not used" })),
    settlePaymentXLayerEIP7702: vi.fn(async () => ({ success: false, error: "not used" })),
  };
});

// Always pass the off-chain witness pre-check (AC-4: no real signature).
vi.mock("@/app/lib/witness-verify", () => ({
  witnessSignerMatches: vi.fn(() => true),
}));

// Keep complianceGate and all other exports from the real module (registry.ts
// imports complianceGate by name). Only override isSanctioned so the relay
// route's direct OFAC check always passes. complianceGate.run() is never
// actually invoked because runHooks is fully mocked above.
vi.mock("@/app/lib/hooks/compliance", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/app/lib/hooks/compliance")>();
  return { ...actual, isSanctioned: vi.fn(async () => false) };
});

// All DB calls: return minimal valid data.
vi.mock("@/app/lib/db", () => ({
  getApiKeyRecord: vi.fn(async (apiKey: string) =>
    apiKey === TEST_API_KEY
      ? { address: "0x1111111111111111111111111111111111111111", active: true, isSandbox: false, plan: "paid" as const }
      : null,
  ),
  getSubscription: vi.fn(async () => ({
    apiKey: TEST_API_KEY,
    sandboxApiKey: null,
    trialApiKey: null,
    trialSandboxApiKey: null,
    paidAt: new Date(Date.now() - 7 * 24 * 60 * 60 * 1000).toISOString(),
    amountUSD: 100,
    trialExpiresAt: null,
    paidQuotaBonus: 500,
    trialQuotaBonus: 0,
    quotaBonus: 500,
    firstCallAt: null,
  })),
  hasMultichainScope: vi.fn(() => true),
  getScopedCredits: vi.fn(async () => 500),
  initScopedQuotaIfNeeded: vi.fn(async () => {}),
  decrementScopedCredit: vi.fn(async () => ({ ok: true, remaining: 499 })),
  refundScopedCredit: vi.fn(async () => {}),
  seedFromLegacy: vi.fn(async () => 0),
  getGasBalance: vi.fn(async () => ({ bnb: 1.0 })),
  recordRelayedTx: vi.fn(async () => {}),
  setSubscription: vi.fn(async () => {}),
  getWebhookConfig: vi.fn(async () => null),
  recordWebhookDelivery: vi.fn(async () => {}),
  isCashPaidSubscription: vi.fn(() => false),
  incrStatsCounters: vi.fn(async () => {}),
  setTrialFundingParent: vi.fn(async () => {}),
  isTrialSponsorshipSuspended: vi.fn(async () => false),
}));

vi.mock("@/app/lib/ratelimit", () => ({
  rateLimit: vi.fn(async () => true),
  getClientIP: vi.fn(() => "127.0.0.1"),
}));

vi.mock("@/app/lib/chain-status", () => ({
  isChainDisabled: vi.fn(() => false),
  CHAIN_DISABLED_MESSAGE: "chain disabled",
}));

vi.mock("@/app/lib/trial-guards", () => ({
  isTrialChainAllowed: vi.fn(() => true),
}));

vi.mock("@/app/lib/ops-alerts", () => ({
  sendOpsAlert: vi.fn(async () => {}),
}));

vi.mock("@/app/lib/receipt-backfill", () => ({
  queueReceiptBackfill: vi.fn(async () => {}),
}));

vi.mock("@/app/lib/quack-price", () => ({
  quackAmountToUsd: vi.fn(async () => 0),
}));

// ─── Helpers ──────────────────────────────────────────────────────────────────

function buildSendRequest(extra: object = {}): NextRequest {
  return new NextRequest("https://q402.test/api/wallet/agentic/send", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      apiKey: TEST_API_KEY,
      chain: "bnb",
      token: "USDT",
      to: TEST_RECIPIENT,
      amount: "1",
      ...extra,
    }),
  });
}

function getReceiptFromStore(): Receipt | null {
  for (const [key, value] of store.entries()) {
    if (key.startsWith("receipt:rct_")) return value as Receipt;
  }
  return null;
}

// ─── Setup / teardown ─────────────────────────────────────────────────────────

beforeEach(() => {
  store.clear();
  vi.clearAllMocks();
  _resetReceiptPqCacheForTesting();

  process.env.NEXT_PUBLIC_BASE_URL = "https://q402.test";
  process.env.RELAYER_PRIVATE_KEY = TEST_RELAYER_KEY;
  process.env.RECEIPT_PQ_SEED = "11".repeat(32);

  // Intercept the internal fetch from submitToRelay → relay route handler.
  global.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url =
      typeof input === "string"
        ? input
        : input instanceof URL
          ? input.href
          : (input as Request).url;

    if (url === "https://q402.test/api/relay") {
      const { POST } = await import("@/app/api/relay/route");
      const relayReq = new NextRequest(url, {
        method: "POST",
        headers: (init?.headers ?? {}) as Record<string, string>,
        body: typeof init?.body === "string" ? init.body : undefined,
      });
      return POST(relayReq);
    }

    throw new Error(`Unexpected fetch in test: ${url}`);
  }) as typeof global.fetch;
});

afterEach(() => {
  delete process.env.CRON_SECRET;
  delete process.env.NEXT_PUBLIC_BASE_URL;
  delete process.env.RELAYER_PRIVATE_KEY;
  delete process.env.RECEIPT_PQ_SEED;
});

// ─── Tests ────────────────────────────────────────────────────────────────────

describe("receipt ruleCheck fields — full send→relay→createReceipt chain", () => {
  it("AC-2 (PASS path): with CRON_SECRET set, receipt has all three ruleCheck fields and sigs verify", async () => {
    // Arrange: set CRON_SECRET so the trust gate fires.
    process.env.CRON_SECRET = TEST_CRON_SECRET;

    const { POST } = await import("@/app/api/wallet/agentic/send/route");
    const req = buildSendRequest();

    // Act: full send pipeline.
    const resp = await POST(req);
    const body = await resp.json();

    expect(resp.status, `send returned non-200: ${JSON.stringify(body)}`).toBe(200);
    expect(body.txHash).toBe(FAKE_TX_HASH);
    expect(body.receiptId).toMatch(/^rct_[0-9a-f]{24}$/);

    // Assert: receipt stored in KV has the three fields.
    const receipt = getReceiptFromStore();
    expect(receipt, "receipt not found in KV store").not.toBeNull();

    expect(receipt!.ruleCheckVersion, "ruleCheckVersion missing").toMatch(/^0x[0-9a-f]{64}$/);
    expect(receipt!.ruleCheckedAt, "ruleCheckedAt missing").toMatch(/^\d{4}-\d{2}-\d{2}T/);
    expect(receipt!.ruleCheckResult, "ruleCheckResult missing").toBe("allow");

    // Build the ReceiptSignedFields the same way createReceipt does.
    const signedFields: ReceiptSignedFields = {
      receiptId: receipt!.receiptId,
      createdAt: receipt!.createdAt,
      txHash: receipt!.txHash,
      chain: receipt!.chain,
      payer: receipt!.payer,
      recipient: receipt!.recipient,
      token: receipt!.token,
      tokenAmount: receipt!.tokenAmount,
      tokenAmountRaw: receipt!.tokenAmountRaw,
      method: receipt!.method,
      sandbox: receipt!.sandbox,
      ruleCheckVersion: receipt!.ruleCheckVersion,
      ruleCheckedAt: receipt!.ruleCheckedAt,
      ruleCheckResult: receipt!.ruleCheckResult,
    };

    // ECDSA verify.
    const ecdsaOk = verifyReceiptSignature(signedFields, receipt!.signature, receipt!.signedBy);
    expect(ecdsaOk, "ECDSA signature invalid").toBe(true);

    // ML-DSA-65 verify against the test PQ public key.
    const { ml_dsa65 } = await import("@noble/post-quantum/ml-dsa.js");
    const { hexlify } = await import("ethers");
    const testPqPk = hexlify(ml_dsa65.keygen(new Uint8Array(32).fill(0x11)).publicKey);

    expect(receipt!.pqSignature, "pqSignature missing").toBeTruthy();
    const pqOk = await verifyReceiptPqSignature(signedFields, receipt!.pqSignature!, testPqPk);
    expect(pqOk, "ML-DSA-65 signature invalid").toBe(true);
  });

  it("AC-2 (FAIL path / production failure mode): without CRON_SECRET, receipt has NO ruleCheck fields", async () => {
    // Arrange: CRON_SECRET is NOT set — mirrors the production environment.
    delete process.env.CRON_SECRET;

    const { POST } = await import("@/app/api/wallet/agentic/send/route");
    const req = buildSendRequest();

    // Act.
    const resp = await POST(req);
    const body = await resp.json();

    expect(resp.status, `send returned non-200: ${JSON.stringify(body)}`).toBe(200);
    expect(body.txHash).toBe(FAKE_TX_HASH);

    // Assert: NO ruleCheck fields in receipt — this is the production failure mode.
    const receipt = getReceiptFromStore();
    expect(receipt, "receipt not found in KV store").not.toBeNull();

    expect(receipt!.ruleCheckVersion, "ruleCheckVersion should be absent without CRON_SECRET").toBeUndefined();
    expect(receipt!.ruleCheckedAt, "ruleCheckedAt should be absent without CRON_SECRET").toBeUndefined();
    expect(receipt!.ruleCheckResult, "ruleCheckResult should be absent without CRON_SECRET").toBeUndefined();

    // ECDSA and PQ signatures still verify (receipt is still valid, just missing
    // the three fields — exactly the behaviour observed in production).
    const signedFields: ReceiptSignedFields = {
      receiptId: receipt!.receiptId,
      createdAt: receipt!.createdAt,
      txHash: receipt!.txHash,
      chain: receipt!.chain,
      payer: receipt!.payer,
      recipient: receipt!.recipient,
      token: receipt!.token,
      tokenAmount: receipt!.tokenAmount,
      tokenAmountRaw: receipt!.tokenAmountRaw,
      method: receipt!.method,
      sandbox: receipt!.sandbox,
      // ruleCheck fields intentionally omitted — they're not in this receipt.
    };

    const ecdsaOk = verifyReceiptSignature(signedFields, receipt!.signature, receipt!.signedBy);
    expect(ecdsaOk, "ECDSA signature invalid on no-ruleCheck receipt").toBe(true);
  });

  it("AC-3: null hookConfig wallet — ruleCheck fields absent even with CRON_SECRET", async () => {
    // Arrange: CRON_SECRET set, but getWalletHookConfig returns null for this call.
    process.env.CRON_SECRET = TEST_CRON_SECRET;
    // getWalletHookConfig is imported at the top of the file; since the whole
    // module is mocked the reference is a vi.fn we can override per-test.
    vi.mocked(getWalletHookConfig).mockResolvedValueOnce(null);

    const { POST } = await import("@/app/api/wallet/agentic/send/route");
    const req = buildSendRequest();

    // Act.
    const resp = await POST(req);
    const body = await resp.json();

    expect(resp.status, `send returned non-200: ${JSON.stringify(body)}`).toBe(200);
    expect(body.txHash).toBe(FAKE_TX_HASH);

    // Assert: receipt has no ruleCheck fields (hookConfig was null).
    const receipt = getReceiptFromStore();
    expect(receipt, "receipt not found in KV store").not.toBeNull();

    expect(receipt!.ruleCheckVersion, "ruleCheckVersion should be absent for null hookConfig").toBeUndefined();
    expect(receipt!.ruleCheckedAt, "ruleCheckedAt should be absent for null hookConfig").toBeUndefined();
    expect(receipt!.ruleCheckResult, "ruleCheckResult should be absent for null hookConfig").toBeUndefined();
  });
});

describe("one key, one payment: send → relay → settle", () => {
  const go = async (extra: object) => {
    const { POST } = await import("@/app/api/wallet/agentic/send/route");
    const r = await POST(buildSendRequest(extra));
    return { status: r.status, body: await r.json() };
  };
  const forgetClaims = () => { for (const k of [...store.keys()]) if (!/settled/.test(k) && /send/.test(k)) store.delete(k); };

  it("replayOnly returns the recorded payment and never sends", async () => {
    const { settlePayment } = await import("@/app/lib/relayer");
    vi.mocked(settlePayment).mockClear();
    const none = await go({ idempotencyKey: "payreq-none-0001", replayOnly: true });
    expect(none).toMatchObject({ status: 409, body: { code: "PAYMENT_UNCONFIRMED" } });
    expect(settlePayment).not.toHaveBeenCalled();
    expect((await go({ idempotencyKey: "payreq-paid-0001" })).status).toBe(200);
    forgetClaims(); // over 30 minutes later
    expect(await go({ idempotencyKey: "payreq-paid-0001", replayOnly: true })).toMatchObject({ status: 200, body: { txHash: FAKE_TX_HASH, replayed: true } });
    expect(settlePayment).toHaveBeenCalledTimes(1);
  });

  it("a wallet that can't sign anymore: a clear answer, nothing claimed or sent", async () => {
    const { settlePayment } = await import("@/app/lib/relayer");
    const { isWalletLocked } = await import("@/app/lib/agentic-wallet");
    vi.mocked(settlePayment).mockClear();
    vi.mocked(isWalletLocked).mockReturnValueOnce(true);
    const claims = () => [...store.keys()].filter(k => /send|daily/.test(k)).length;
    const before = claims();
    expect(await go({ idempotencyKey: "payreq-lock-0001" })).toMatchObject({ status: 409, body: { error: "AGENT_WALLET_LOCKED" } });
    expect(claims()).toBe(before);
    expect(settlePayment).not.toHaveBeenCalled();
    expect((await go({ idempotencyKey: "payreq-lock-0001" })).status).toBe(200);
  });

  it("sent but not confirmed: never sent again under the same key", async () => {
    const { settlePayment } = await import("@/app/lib/relayer");
    vi.mocked(settlePayment).mockClear();
    vi.mocked(settlePayment).mockResolvedValueOnce({ success: false, unconfirmed: true, txHash: FAKE_TX_HASH, error: "Timed out" });
    expect(await go({ idempotencyKey: "payreq-lost-0001" })).toMatchObject({ status: 502, body: { error: "relay_outcome_uncertain" } });
    expect((await go({ idempotencyKey: "payreq-lost-0001" })).status).toBe(502);
    forgetClaims();
    expect((await go({ idempotencyKey: "payreq-lost-0001" })).status).toBe(502);
    expect(settlePayment).toHaveBeenCalledTimes(1);
  });
});
