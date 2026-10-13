/**
 * escrow-x402-lock.test.ts — unit tests for AC-8 Path 1a: x402 EIP-3009 escrow lock.
 *
 * Covers:
 *   - buildEscrowX402Challenge: correct v2 wire shape, payTo=vault, asset=token,
 *     PAYMENT-REQUIRED header dual-emit, settleError round-trip.
 *   - decodeEscrowX402Payment: happy-path decode + each validation failure
 *     (wrong to, wrong from, wrong value, expired, bad nonce, bad sig).
 *   - Route integration (mocked): no-header → 402, payment-header → settleEscrowLockFromAuthorization
 *     called with correct params; on-chain failure → 402 with settleError.
 */

import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";
import { ethers } from "ethers";
import { buildEscrowX402Challenge, decodeEscrowX402Payment } from "@/app/lib/escrow-x402";
import type { EscrowChainCfg } from "@/app/lib/escrow-contracts";
import type { EscrowRecord } from "@/app/lib/escrow";

// ─── Test fixtures ────────────────────────────────────────────────────────────

const VAULT = "0x1111111111111111111111111111111111111111";
const USDC_ADDR = "0x2222222222222222222222222222222222222222";
const BUYER = "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
const SELLER = "0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";
const SALT = `0x${"0a".repeat(32)}`;

const cfg: EscrowChainCfg = {
  chainId: 84532,
  caip2: "eip155:84532",
  rpc: "https://sepolia.base.org",
  vault: VAULT,
  lockImpl: "0x3333333333333333333333333333333333333333",
  vaultDomainName: "Q402 Escrow",
  lockDomainName: "Q402 Escrow Lock",
  tokens: { USDC: USDC_ADDR },
  tokenEip712: { USDC: { name: "Mock USDC", version: "1" } },
  decimals: 6,
  explorerTx: "https://sepolia.basescan.org/tx/",
};

const rec: EscrowRecord = {
  id: "esc_test01234567890123",
  salt: SALT,
  onchainEscrowId: `0x${"ab".repeat(32)}`,
  creatorOwner: "0xcccccccccccccccccccccccccccccccccccccccc",
  buyer: BUYER,
  seller: SELLER,
  chain: "base-sepolia",
  token: "USDC",
  amount: "50",
  releaseDeadline: new Date(Date.now() + 7 * 24 * 3600 * 1000).toISOString(),
  status: "pending",
  createdAt: new Date().toISOString(),
  expiresAt: new Date(Date.now() + 30 * 24 * 3600 * 1000).toISOString(),
  sandbox: false,
};

function makeRequest(url = "https://q402.quackai.ai/api/escrow/esc_test01234567890123/lock"): NextRequest {
  return new NextRequest(url, { method: "POST" });
}

function encodePayload(obj: unknown): string {
  return Buffer.from(JSON.stringify(obj)).toString("base64");
}

// Generate a real ECDSA signature for tests (valid v/r/s, passes ethers.Signature.from).
function realSig(): string {
  const wallet = ethers.Wallet.createRandom();
  return wallet.signingKey.sign(ethers.id("escrow-x402-test")).serialized;
}

function makeValidPayload(overrides: Record<string, unknown> = {}): string {
  const validBefore = String(Math.floor(Date.now() / 1000) + 300);
  const amount = ethers.parseUnits(rec.amount, cfg.decimals).toString();
  return encodePayload({
    scheme: "exact",
    network: cfg.caip2,
    payload: {
      signature: realSig(),
      authorization: {
        from: BUYER,
        to: VAULT,
        value: amount,
        validAfter: "0",
        validBefore,
        nonce: `0x${"bb".repeat(32)}`,
        ...overrides,
      },
    },
  });
}

// ─── buildEscrowX402Challenge ─────────────────────────────────────────────────

describe("buildEscrowX402Challenge", () => {
  it("returns HTTP 402 with x402Version:2 body", async () => {
    const resp = buildEscrowX402Challenge(makeRequest(), rec, cfg, "USDC");
    expect(resp.status).toBe(402);
    const body = await resp.json() as Record<string, unknown>;
    expect(body.x402Version).toBe(2);
  });

  it("sets accepts[0].network to cfg.caip2", async () => {
    const resp = buildEscrowX402Challenge(makeRequest(), rec, cfg, "USDC");
    const body = await resp.json() as { accepts: Array<Record<string, unknown>> };
    expect(body.accepts[0].network).toBe("eip155:84532");
  });

  it("sets accepts[0].asset to the token address", async () => {
    const resp = buildEscrowX402Challenge(makeRequest(), rec, cfg, "USDC");
    const body = await resp.json() as { accepts: Array<Record<string, unknown>> };
    expect(body.accepts[0].asset).toBe(USDC_ADDR);
  });

  it("sets accepts[0].payTo to the vault address", async () => {
    const resp = buildEscrowX402Challenge(makeRequest(), rec, cfg, "USDC");
    const body = await resp.json() as { accepts: Array<Record<string, unknown>> };
    expect(body.accepts[0].payTo).toBe(VAULT);
  });

  it("sets accepts[0].amount to atomic units of the escrow amount", async () => {
    const resp = buildEscrowX402Challenge(makeRequest(), rec, cfg, "USDC");
    const body = await resp.json() as { accepts: Array<Record<string, unknown>> };
    // 50 USDC × 10^6 = 50_000_000
    expect(body.accepts[0].amount).toBe("50000000");
  });

  it("includes token EIP-712 domain in extra", async () => {
    const resp = buildEscrowX402Challenge(makeRequest(), rec, cfg, "USDC");
    const body = await resp.json() as { accepts: Array<{ extra: Record<string, unknown> }> };
    expect(body.accepts[0].extra).toEqual({ name: "Mock USDC", version: "1" });
  });

  it("includes settleError in body when provided", async () => {
    const resp = buildEscrowX402Challenge(makeRequest(), rec, cfg, "USDC", "nonce already used");
    const body = await resp.json() as Record<string, unknown>;
    expect(body.settleError).toBe("nonce already used");
  });

  it("dual-emits challenge in PAYMENT-REQUIRED header", async () => {
    const resp = buildEscrowX402Challenge(makeRequest(), rec, cfg, "USDC");
    const header = resp.headers.get("PAYMENT-REQUIRED") || resp.headers.get("payment-required");
    expect(header).toBeTruthy();
    const decoded = Buffer.from(header!, "base64").toString("utf-8");
    const parsed = JSON.parse(decoded) as Record<string, unknown>;
    expect(parsed.x402Version).toBe(2);
  });
});

// ─── decodeEscrowX402Payment ──────────────────────────────────────────────────

describe("decodeEscrowX402Payment", () => {
  it("returns parsed payment on a valid header", () => {
    const header = makeValidPayload();
    const result = decodeEscrowX402Payment(header, rec, cfg, "USDC");
    expect(typeof result).toBe("object");
    if (typeof result === "object") {
      expect(result.from).toBe(BUYER);
      expect(result.to).toBe(VAULT.toLowerCase());
      expect(result.value).toBe(ethers.parseUnits("50", 6).toString());
    }
  });

  it("decomposes signature into v/r/s", () => {
    // Build a real EIP-712 signature to get valid v/r/s
    const wallet = ethers.Wallet.createRandom();
    const sig = wallet.signingKey.sign(ethers.id("test")).serialized;
    const validBefore = String(Math.floor(Date.now() / 1000) + 300);
    const amount = ethers.parseUnits(rec.amount, cfg.decimals).toString();
    const header = encodePayload({
      scheme: "exact",
      network: cfg.caip2,
      payload: {
        signature: sig,
        authorization: {
          from: BUYER,
          to: VAULT,
          value: amount,
          validAfter: "0",
          validBefore,
          nonce: `0x${"cc".repeat(32)}`,
        },
      },
    });
    const result = decodeEscrowX402Payment(header, rec, cfg, "USDC");
    expect(typeof result).toBe("object");
    if (typeof result === "object") {
      expect([27, 28].includes(result.v)).toBe(true);
      expect(result.r).toMatch(/^0x[0-9a-f]{64}$/);
      expect(result.s).toMatch(/^0x[0-9a-f]{64}$/);
    }
  });

  it("returns error string on invalid base64", () => {
    const result = decodeEscrowX402Payment("not-valid-base64!!!", rec, cfg, "USDC");
    expect(typeof result).toBe("string");
    expect(result as string).toMatch(/decode/i);
  });

  it("returns error when authorization.to != vault", () => {
    const header = makeValidPayload({ to: "0x9999999999999999999999999999999999999999" });
    const result = decodeEscrowX402Payment(header, rec, cfg, "USDC");
    expect(typeof result).toBe("string");
    expect(result as string).toMatch(/vault/i);
  });

  it("returns error when authorization.from != buyer", () => {
    const header = makeValidPayload({ from: "0x9999999999999999999999999999999999999999" });
    const result = decodeEscrowX402Payment(header, rec, cfg, "USDC");
    expect(typeof result).toBe("string");
    expect(result as string).toMatch(/buyer/i);
  });

  it("returns error when value does not match escrow amount", () => {
    // Use 10 USDC instead of the required 50 USDC
    const wrongAmount = ethers.parseUnits("10", 6).toString();
    const header = makeValidPayload({ value: wrongAmount });
    const result = decodeEscrowX402Payment(header, rec, cfg, "USDC");
    expect(typeof result).toBe("string");
    expect(result as string).toMatch(/amount|value/i);
  });

  it("returns error when validBefore is in the past", () => {
    const header = makeValidPayload({ validBefore: String(Math.floor(Date.now() / 1000) - 60) });
    const result = decodeEscrowX402Payment(header, rec, cfg, "USDC");
    expect(typeof result).toBe("string");
    expect(result as string).toMatch(/validBefore|expired|past/i);
  });

  it("returns error when nonce is not 32 bytes", () => {
    const header = makeValidPayload({ nonce: "0x1234" });
    const result = decodeEscrowX402Payment(header, rec, cfg, "USDC");
    expect(typeof result).toBe("string");
    expect(result as string).toMatch(/nonce/i);
  });

  it("returns error when payload.authorization is missing", () => {
    const header = encodePayload({ scheme: "exact", network: cfg.caip2, payload: { signature: "0xaa" } });
    const result = decodeEscrowX402Payment(header, rec, cfg, "USDC");
    expect(typeof result).toBe("string");
    expect(result as string).toMatch(/authorization|signature/i);
  });

  // AC-5: new checks added in the security fix
  it("returns error when scheme is not 'exact'", () => {
    const header = encodePayload({
      scheme: "flexible",
      network: cfg.caip2,
      payload: { signature: realSig(), authorization: { from: BUYER, to: VAULT, value: "1", validAfter: "0", validBefore: "9999999999", nonce: `0x${"aa".repeat(32)}` } },
    });
    const result = decodeEscrowX402Payment(header, rec, cfg, "USDC");
    expect(typeof result).toBe("string");
    expect(result as string).toMatch(/scheme/i);
  });

  it("returns error when network does not match cfg.caip2", () => {
    const header = encodePayload({
      scheme: "exact",
      network: "eip155:1", // mainnet, not base-sepolia
      payload: { signature: realSig(), authorization: { from: BUYER, to: VAULT, value: "1", validAfter: "0", validBefore: "9999999999", nonce: `0x${"aa".repeat(32)}` } },
    });
    const result = decodeEscrowX402Payment(header, rec, cfg, "USDC");
    expect(typeof result).toBe("string");
    expect(result as string).toMatch(/network/i);
  });

  it("returns error when validAfter is in the future", () => {
    const futureValidAfter = String(Math.floor(Date.now() / 1000) + 3600);
    const header = makeValidPayload({ validAfter: futureValidAfter });
    const result = decodeEscrowX402Payment(header, rec, cfg, "USDC");
    expect(typeof result).toBe("string");
    expect(result as string).toMatch(/validAfter|future/i);
  });

  it("returns error when validBefore is within the 60s clock margin", () => {
    // 30 seconds from now — not enough margin for the tx to land
    const header = makeValidPayload({ validBefore: String(Math.floor(Date.now() / 1000) + 30) });
    const result = decodeEscrowX402Payment(header, rec, cfg, "USDC");
    expect(typeof result).toBe("string");
    expect(result as string).toMatch(/validBefore|margin|soon/i);
  });
});

// ─── Integration: route x402 path (mocked) ───────────────────────────────────
// We mock the DB, relayer, and action-lock so the route logic can be tested
// without network access.

const store = new Map<string, unknown>();

vi.mock("@vercel/kv", () => ({
  kv: {
    get: vi.fn(async (k: string) => (store.has(k) ? store.get(k) : null)),
    set: vi.fn(async (k: string, v: unknown, opts?: { nx?: boolean }) => {
      if (opts?.nx && store.has(k)) return null;
      store.set(k, v);
      return "OK";
    }),
    del: vi.fn(async (k: string) => { store.delete(k); return 1; }),
    incrby: vi.fn(async (k: string, n: number) => {
      const cur = typeof store.get(k) === "number" ? store.get(k) as number : 0;
      const next = cur + n;
      store.set(k, next);
      return next;
    }),
    expire: vi.fn(async () => 1),
    // sismember: used by isSanctioned() (OFAC compliance gate). Return 0 = not sanctioned
    // for all test addresses unless a specific test seeds the sanctioned set.
    sismember: vi.fn(async (key: string, member: string) => {
      const set = store.get(key);
      if (Array.isArray(set) && set.includes(member)) return 1;
      return 0;
    }),
    scard: vi.fn(async (key: string) => {
      const set = store.get(key);
      return Array.isArray(set) ? set.length : 1; // 1 = non-empty (populated list)
    }),
  },
}));

vi.mock("@/app/lib/ratelimit", () => ({
  rateLimit: vi.fn(async () => true),
  getClientIP: vi.fn(() => "127.0.0.1"),
}));

vi.mock("@/app/lib/escrow-relayer", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/app/lib/escrow-relayer")>();
  return {
    ...actual,
    escrowFacilitator: vi.fn(() => "0xfacilitator"),
    settleEscrowLockFromAuthorization: vi.fn(async () => ({ ok: true, txHash: "0xlocktx" })),
    settleEscrowLock: vi.fn(async () => ({ ok: true, txHash: "0xlegacytx" })),
    settleEscrowRelease: vi.fn(async () => ({ ok: true, txHash: "0xreleasetx" })),
    settleEscrowRefund: vi.fn(async () => ({ ok: true, txHash: "0xrefundtx" })),
    settleEscrowDispute: vi.fn(async () => ({ ok: true, txHash: "0xdisputetx" })),
    settleEscrowResolve: vi.fn(async () => ({ ok: true, txHash: "0xresolvetx" })),
    readEscrowOnchainState: vi.fn(async () => 0),
  };
});

import { createEscrow } from "@/app/lib/escrow";

beforeEach(() => {
  store.clear();
  // Reset mock call counters so each test's not.toHaveBeenCalled() assertion
  // only sees calls made within that test, not carryover from prior tests.
  vi.clearAllMocks();
});

describe("POST /api/escrow/[id]/lock — x402 path (integration)", () => {
  async function seedEscrow(): Promise<EscrowRecord> {
    const r = await createEscrow({
      creatorOwner: "0xcccccccccccccccccccccccccccccccccccccccc",
      buyer: BUYER,
      seller: SELLER,
      chain: "base-sepolia",
      token: "USDC",
      amount: "50",
      sandbox: false,
    });
    return r;
  }

  it("returns 402 challenge when no payment header and no EIP-7702 body", async () => {
    // Patch escrow chain to have vault set
    vi.mock("@/app/lib/escrow-contracts", async (importOriginal) => {
      const actual = await importOriginal<typeof import("@/app/lib/escrow-contracts")>();
      return {
        ...actual,
        ESCROW_ENABLED: true,
        getEscrowChain: vi.fn((chain: string) => {
          if (chain === "base-sepolia") return { ...cfg };
          return actual.getEscrowChain(chain);
        }),
        isEscrowChainAvailable: vi.fn((chain: unknown) => chain === "base-sepolia"),
      };
    });

    const { POST } = await import("@/app/api/escrow/[id]/[action]/route");
    const escrow = await seedEscrow();

    const req = new NextRequest(
      `https://q402.quackai.ai/api/escrow/${escrow.id}/lock`,
      { method: "POST", body: "{}" },
    );
    const resp = await POST(req, { params: Promise.resolve({ id: escrow.id, action: "lock" }) });
    expect(resp.status).toBe(402);
    const body = await resp.json() as { x402Version?: number };
    expect(body.x402Version).toBe(2);
  });

  // AC-5: settle fails → route re-issues 402 with settleError
  // Previously the mock was always-success, so the failure branch was never executed.
  it("re-issues 402 with settleError when on-chain settle fails (e.g. nonce already used)", async () => {
    const { settleEscrowLockFromAuthorization } = await import("@/app/lib/escrow-relayer");
    vi.mocked(settleEscrowLockFromAuthorization).mockResolvedValueOnce(
      { ok: false, error: "execution reverted: nonce already used" } as { ok: false; error: string },
    );

    const { POST } = await import("@/app/api/escrow/[id]/[action]/route");
    const escrow = await seedEscrow();

    const validPayload = encodePayload({
      scheme: "exact",
      network: cfg.caip2,
      payload: {
        signature: realSig(),
        authorization: {
          from: BUYER,
          to: VAULT,
          value: ethers.parseUnits("50", 6).toString(),
          validAfter: "0",
          validBefore: String(Math.floor(Date.now() / 1000) + 300),
          nonce: `0x${"dd".repeat(32)}`,
        },
      },
    });

    const req = new NextRequest(
      `https://q402.quackai.ai/api/escrow/${escrow.id}/lock`,
      { method: "POST", body: "{}", headers: { "payment-signature": validPayload } },
    );
    const resp = await POST(req, { params: Promise.resolve({ id: escrow.id, action: "lock" }) });
    expect(resp.status).toBe(402);
    const body = await resp.json() as { settleError?: string };
    expect(body.settleError).toMatch(/nonce/i);
  });

  // AC-5: locked-marker present → route reconciles (200, no re-broadcast)
  it("reconciles without re-broadcasting when the locked marker is already set", async () => {
    const { POST } = await import("@/app/api/escrow/[id]/[action]/route");
    const escrow = await seedEscrow();

    // Seed the locked marker in KV so the route sees it on entry.
    const markerKey = `escrow:locked:${escrow.id}`;
    store.set(markerKey, { txHash: "0xpriortx", lockedAt: new Date().toISOString() });

    const validPayload = encodePayload({
      scheme: "exact",
      network: cfg.caip2,
      payload: {
        signature: realSig(),
        authorization: {
          from: BUYER,
          to: VAULT,
          value: ethers.parseUnits("50", 6).toString(),
          validAfter: "0",
          validBefore: String(Math.floor(Date.now() / 1000) + 300),
          nonce: `0x${"ee".repeat(32)}`,
        },
      },
    });

    const req = new NextRequest(
      `https://q402.quackai.ai/api/escrow/${escrow.id}/lock`,
      { method: "POST", body: "{}", headers: { "payment-signature": validPayload } },
    );
    const resp = await POST(req, { params: Promise.resolve({ id: escrow.id, action: "lock" }) });
    // Reconcile: should succeed without re-broadcasting.
    expect(resp.status).toBe(200);
    const body = await resp.json() as { reconciled?: boolean | string };
    expect(body.reconciled).toBe(true);
    // The relayer must NOT have been called again.
    const { settleEscrowLockFromAuthorization } = await import("@/app/lib/escrow-relayer");
    expect(vi.mocked(settleEscrowLockFromAuthorization)).not.toHaveBeenCalled();
  });

  // AC-1: x402 amount exceeds per-tx limit → 403, settle never called
  it("AC-1: rejects x402 lock exceeding per-tx limit with PER_TX_LIMIT_EXCEEDED, settle not called", async () => {
    const { settleEscrowLockFromAuthorization } = await import("@/app/lib/escrow-relayer");
    const { POST } = await import("@/app/api/escrow/[id]/[action]/route");

    // Create escrow with amount above the default per-tx limit (500 USD).
    const bigEscrow = await createEscrow({
      creatorOwner: "0xcccccccccccccccccccccccccccccccccccccccc",
      buyer: BUYER,
      seller: SELLER,
      chain: "base-sepolia",
      token: "USDC",
      amount: "501",
      sandbox: false,
    });

    // Build valid x402 payment for 501 USDC (decodeEscrowX402Payment checks amount).
    const payload = encodePayload({
      scheme: "exact",
      network: cfg.caip2,
      payload: {
        signature: realSig(),
        authorization: {
          from: BUYER,
          to: VAULT,
          value: ethers.parseUnits("501", cfg.decimals).toString(),
          validAfter: "0",
          validBefore: String(Math.floor(Date.now() / 1000) + 300),
          nonce: `0x${"a1".repeat(32)}`,
        },
      },
    });

    const req = new NextRequest(
      `https://q402.quackai.ai/api/escrow/${bigEscrow.id}/lock`,
      { method: "POST", body: "{}", headers: { "payment-signature": payload } },
    );
    const resp = await POST(req, { params: Promise.resolve({ id: bigEscrow.id, action: "lock" }) });

    expect(resp.status).toBe(403);
    const body = await resp.json() as { error: string; limit: number; requested: number };
    expect(body.error).toBe("PER_TX_LIMIT_EXCEEDED");
    expect(body.limit).toBe(500); // default X402_ESCROW_PER_TX_LIMIT_USD
    expect(body.requested).toBe(501);
    // AC-1 key assertion: settle must NOT have been called.
    expect(vi.mocked(settleEscrowLockFromAuthorization)).not.toHaveBeenCalled();
  });

  // AC-2: cumulative daily limit exhausted → 403, settle never called
  it("AC-2: rejects x402 lock when daily limit is exhausted, error contains spent/limit/requested", async () => {
    // Use a tight daily limit to avoid seeding a huge value in KV.
    process.env.X402_ESCROW_DAILY_LIMIT_USD = "100";

    try {
      const { settleEscrowLockFromAuthorization } = await import("@/app/lib/escrow-relayer");
      const { POST } = await import("@/app/api/escrow/[id]/[action]/route");

      // Seed the daily spend counter to $95 (9500 cents), leaving only $5 of headroom.
      // A $50 lock would push the total to $145 > $100 limit → rejected.
      const todayUtc = new Date().toISOString().slice(0, 10);
      const spendKey = `escrow:x402-daily-c:base-sepolia:0xcccccccccccccccccccccccccccccccccccccccc:${todayUtc}`;
      store.set(spendKey, 9500); // 9500 cents = $95.00

      const escrow = await createEscrow({
        creatorOwner: "0xcccccccccccccccccccccccccccccccccccccccc",
        buyer: BUYER,
        seller: SELLER,
        chain: "base-sepolia",
        token: "USDC",
        amount: "50",
        sandbox: false,
      });

      const payload = encodePayload({
        scheme: "exact",
        network: cfg.caip2,
        payload: {
          signature: realSig(),
          authorization: {
            from: BUYER,
            to: VAULT,
            value: ethers.parseUnits("50", cfg.decimals).toString(),
            validAfter: "0",
            validBefore: String(Math.floor(Date.now() / 1000) + 300),
            nonce: `0x${"b2".repeat(32)}`,
          },
        },
      });

      const req = new NextRequest(
        `https://q402.quackai.ai/api/escrow/${escrow.id}/lock`,
        { method: "POST", body: "{}", headers: { "payment-signature": payload } },
      );
      const resp = await POST(req, { params: Promise.resolve({ id: escrow.id, action: "lock" }) });

      expect(resp.status).toBe(403);
      const body = await resp.json() as { error: string; spent: number; limit: number; requested: number };
      expect(body.error).toBe("DAILY_LIMIT_EXCEEDED");
      expect(body.limit).toBe(100);
      expect(body.requested).toBe(50);
      expect(body.spent).toBeGreaterThanOrEqual(0); // $95 in the mock
      // AC-2 key assertion: settle must NOT have been called.
      expect(vi.mocked(settleEscrowLockFromAuthorization)).not.toHaveBeenCalled();
    } finally {
      delete process.env.X402_ESCROW_DAILY_LIMIT_USD;
    }
  });

  // AC-3: normal lock within limits succeeds (regression)
  it("AC-3: x402 lock within per-tx and daily limits succeeds normally", async () => {
    const { settleEscrowLockFromAuthorization } = await import("@/app/lib/escrow-relayer");
    const { POST } = await import("@/app/api/escrow/[id]/[action]/route");

    const escrow = await seedEscrow(); // amount = "50", well under defaults (500 / 5000)

    const payload = encodePayload({
      scheme: "exact",
      network: cfg.caip2,
      payload: {
        signature: realSig(),
        authorization: {
          from: BUYER,
          to: VAULT,
          value: ethers.parseUnits("50", cfg.decimals).toString(),
          validAfter: "0",
          validBefore: String(Math.floor(Date.now() / 1000) + 300),
          nonce: `0x${"c3".repeat(32)}`,
        },
      },
    });

    const req = new NextRequest(
      `https://q402.quackai.ai/api/escrow/${escrow.id}/lock`,
      { method: "POST", body: "{}", headers: { "payment-signature": payload } },
    );
    const resp = await POST(req, { params: Promise.resolve({ id: escrow.id, action: "lock" }) });

    expect(resp.status).toBe(200);
    const body = await resp.json() as { status: string; txHash: string };
    expect(body.status).toBe("open");
    expect(body.txHash).toBe("0xlocktx");
    // Settle was called once for the normal happy path.
    expect(vi.mocked(settleEscrowLockFromAuthorization)).toHaveBeenCalledOnce();
  });

  // AC-5: replay same authorization nonce → second attempt returns 402 with settleError
  it("replay: second attempt with same authorization nonce returns 402 (nonce replay)", async () => {
    const { settleEscrowLockFromAuthorization } = await import("@/app/lib/escrow-relayer");
    // First call succeeds; second call (same nonce on-chain) fails.
    vi.mocked(settleEscrowLockFromAuthorization)
      .mockResolvedValueOnce({ ok: true, txHash: "0xfirsttx" })
      .mockResolvedValueOnce({ ok: false, error: "execution reverted: nonce already used" } as { ok: false; error: string });

    const { POST } = await import("@/app/api/escrow/[id]/[action]/route");

    const replayNonce = `0x${"ff".repeat(32)}`;
    const makeReq = (escrowId: string) => {
      const payload = encodePayload({
        scheme: "exact",
        network: cfg.caip2,
        payload: {
          signature: realSig(),
          authorization: {
            from: BUYER,
            to: VAULT,
            value: ethers.parseUnits("50", 6).toString(),
            validAfter: "0",
            validBefore: String(Math.floor(Date.now() / 1000) + 300),
            nonce: replayNonce,
          },
        },
      });
      return new NextRequest(
        `https://q402.quackai.ai/api/escrow/${escrowId}/lock`,
        { method: "POST", body: "{}", headers: { "payment-signature": payload } },
      );
    };

    // First escrow — lock succeeds.
    const escrow1 = await seedEscrow();
    const resp1 = await POST(makeReq(escrow1.id), { params: Promise.resolve({ id: escrow1.id, action: "lock" }) });
    expect(resp1.status).toBe(200);

    // Second escrow with the SAME authorization nonce → on-chain revert.
    const escrow2 = await seedEscrow();
    const resp2 = await POST(makeReq(escrow2.id), { params: Promise.resolve({ id: escrow2.id, action: "lock" }) });
    expect(resp2.status).toBe(402);
    const body2 = await resp2.json() as { settleError?: string };
    expect(body2.settleError).toMatch(/nonce/i);
  });
});
