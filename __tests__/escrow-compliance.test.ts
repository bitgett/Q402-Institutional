/**
 * escrow-compliance.test.ts — AC-1 through AC-4: route-handler level evidence
 * that the escrow OFAC compliance gate and Agent-Wallet SpendCapPolicy intercept
 * fund-moving actions as expected.
 *
 * AC-1: Sanctioned buyer/seller blocked on lock (x402 path, lines 740-744;
 *        EIP-7702 path, lines 232-237) → 451 COMPLIANCE_BLOCKED
 * AC-2: Sanctioned seller blocked on release (line 291); sanctioned buyer
 *        blocked on refund (line 300) → 451 COMPLIANCE_BLOCKED
 * AC-3: Normal addresses complete route-level lock → release and lock → refund
 *        round-trips without false rejection → 200
 * AC-4: Agent-Wallet lock denied when seller is not in allowedRecipients
 *        (SpendCapPolicy via runHooks("beforeAuthorize")) → 403 RECIPIENT_NOT_ALLOWED
 */

import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";
import { ethers } from "ethers";

// ─── In-memory KV stand-in ────────────────────────────────────────────────────

const store = new Map<string, unknown>();

vi.mock("@vercel/kv", () => ({
  kv: {
    get: vi.fn(async (k: string) => (store.has(k) ? store.get(k) : null)),
    set: vi.fn(async (k: string, v: unknown, opts?: { nx?: boolean; ex?: number }) => {
      if (opts?.nx && store.has(k)) return null;
      store.set(k, v);
      return "OK";
    }),
    del: vi.fn(async (k: string) => { store.delete(k); return 1; }),
    incrby: vi.fn(async (k: string, n: number) => {
      const cur = typeof store.get(k) === "number" ? (store.get(k) as number) : 0;
      const next = cur + n;
      store.set(k, next);
      return next;
    }),
    expire: vi.fn(async () => 1),
    rpush: vi.fn(async (k: string, v: unknown) => {
      const arr = (store.get(k) as unknown[]) ?? [];
      arr.push(v);
      store.set(k, arr);
      return arr.length;
    }),
    ltrim: vi.fn(async () => "OK"),
    // sismember: 1 if member in the array stored at key, else 0
    sismember: vi.fn(async (key: string, member: string) => {
      const set = store.get(key);
      if (Array.isArray(set) && (set as string[]).includes(member)) return 1;
      return 0;
    }),
    // scard: length of array at key; default 1 (non-empty) when absent so
    // ComplianceGate's empty-set fail-closed path is not triggered by default
    scard: vi.fn(async (key: string) => {
      const set = store.get(key);
      return Array.isArray(set) ? (set as unknown[]).length : 1;
    }),
  },
}));

vi.mock("@/app/lib/ratelimit", () => ({
  rateLimit: vi.fn(async () => true),
  getClientIP: vi.fn(() => "127.0.0.1"),
}));

vi.mock("@/app/lib/ops-alerts", () => ({
  sendOpsAlert: vi.fn(() => Promise.resolve()),
}));

vi.mock("@/app/lib/escrow-trust-precheck", () => ({
  runEscrowPrecheck: vi.fn(async () => null),
}));

vi.mock("@/app/lib/escrow-relayer", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/app/lib/escrow-relayer")>();
  return {
    ...actual,
    escrowFacilitator: vi.fn(() => "0xfacilitator0000000000000000000000000000"),
    settleEscrowLockFromAuthorization: vi.fn(async () => ({ ok: true, txHash: "0xlocktx" })),
    settleEscrowLock: vi.fn(async () => ({ ok: true, txHash: "0xlegacytx" })),
    settleEscrowRelease: vi.fn(async () => ({ ok: true, txHash: "0xreleasetx" })),
    settleEscrowRefund: vi.fn(async () => ({ ok: true, txHash: "0xrefundtx" })),
    settleEscrowDispute: vi.fn(async () => ({ ok: true, txHash: "0xdisputetx" })),
    settleEscrowResolve: vi.fn(async () => ({ ok: true, txHash: "0xresolvetx" })),
    readEscrowOnchainState: vi.fn(async () => 0),
  };
});

vi.mock("@/app/lib/escrow-contracts", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/app/lib/escrow-contracts")>();
  return {
    ...actual,
    ESCROW_ENABLED: true,
    getEscrowChain: vi.fn((chain: string) => {
      if (chain !== "base-sepolia") return actual.getEscrowChain(chain);
      return {
        chainId: 84532,
        caip2: "eip155:84532",
        rpc: "https://sepolia.base.org",
        vault: "0x1111111111111111111111111111111111111111",
        lockImpl: "0x3333333333333333333333333333333333333333",
        vaultDomainName: "Q402 Escrow",
        lockDomainName: "Q402 Escrow Lock",
        tokens: { USDC: "0x2222222222222222222222222222222222222222" },
        tokenEip712: { USDC: { name: "Mock USDC", version: "1" } },
        decimals: 6,
        explorerTx: "https://sepolia.basescan.org/tx/",
      };
    }),
    isEscrowChainAvailable: vi.fn((chain: unknown) => chain === "base-sepolia"),
  };
});

// AC-4 only: mock the DB and wallet modules
vi.mock("@/app/lib/db", () => ({
  getApiKeyRecord: vi.fn(async () => null),
}));

vi.mock("@/app/lib/agentic-wallet", () => ({
  getActiveAgenticWallet: vi.fn(async () => null),
  decryptPrivateKey: vi.fn(() => { throw new Error("decryptPrivateKey must not be reached in deny path"); }),
  chargeAgainstDailyLimit: vi.fn(async () => ({ allowed: true, total: 0 })),
  refundDailySpend: vi.fn(async () => {}),
  acquireWalletChainLock: vi.fn(async () => "wc-token"),
  releaseWalletChainLock: vi.fn(async () => {}),
}));

vi.mock("@/app/lib/auth", () => ({
  requireIntentAuth: vi.fn(async () => "0xowner"),
  buildIntentMessage: vi.fn(() => "intent"),
}));

vi.mock("@/app/lib/escrow-agentic-sign", () => ({
  signEscrowLockWithKey: vi.fn(async () => ({ witnessSig: "0xwitsig", authorization: {} })),
  signEscrowVaultActionWithKey: vi.fn(async () => "0xvaultsig"),
}));

// ─── Constants ────────────────────────────────────────────────────────────────

const VAULT = "0x1111111111111111111111111111111111111111";
const BUYER = "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
const SELLER = "0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";
const CREATOR_OWNER = "0xcccccccccccccccccccccccccccccccccccccccc";
const OTHER_ADDR = "0xdddddddddddddddddddddddddddddddddddddddd";

import { createEscrow, escrowKey } from "@/app/lib/escrow";

// ─── Helpers ─────────────────────────────────────────────────────────────────

function realSig(): string {
  const wallet = ethers.Wallet.createRandom();
  return wallet.signingKey.sign(ethers.id("escrow-compliance-test")).serialized;
}

function encodePayload(obj: unknown): string {
  return Buffer.from(JSON.stringify(obj)).toString("base64");
}

function makeX402Header(overrides: Record<string, unknown> = {}): string {
  return encodePayload({
    scheme: "exact",
    network: "eip155:84532",
    payload: {
      signature: realSig(),
      authorization: {
        from: BUYER,
        to: VAULT,
        value: ethers.parseUnits("50", 6).toString(),
        validAfter: "0",
        validBefore: String(Math.floor(Date.now() / 1000) + 300),
        nonce: `0x${"cc".repeat(32)}`,
        ...overrides,
      },
    },
  });
}

async function seedEscrow(opts: Partial<Parameters<typeof createEscrow>[0]> = {}) {
  return createEscrow({
    creatorOwner: CREATOR_OWNER,
    buyer: BUYER,
    seller: SELLER,
    chain: "base-sepolia",
    token: "USDC",
    amount: "50",
    sandbox: false,
    ...opts,
  });
}

async function seedOpenEscrow() {
  const escrow = await seedEscrow();
  store.set(escrowKey(escrow.id), { ...escrow, status: "open", lockTxHash: "0xprevtx" });
  return { ...escrow, status: "open" as const };
}

// Seed `address` into the OFAC sanctioned set.
function sanctionAddress(addr: string) {
  const existing = (store.get("ofac:sanctioned") as string[] | undefined) ?? [];
  store.set("ofac:sanctioned", [...existing, addr.toLowerCase()]);
}

beforeEach(() => {
  store.clear();
  vi.clearAllMocks();
});

// ─── AC-1: OFAC blocks x402 lock ─────────────────────────────────────────────

describe("AC-1 (x402 path): OFAC compliance gate blocks lock when buyer or seller is sanctioned", () => {
  it("returns 451 COMPLIANCE_BLOCKED when buyer is sanctioned", async () => {
    sanctionAddress(BUYER);
    const { POST } = await import("@/app/api/escrow/[id]/[action]/route");
    const escrow = await seedEscrow();

    const req = new NextRequest(
      `https://q402.quackai.ai/api/escrow/${escrow.id}/lock`,
      { method: "POST", body: "{}", headers: { "payment-signature": makeX402Header() } },
    );
    const resp = await POST(req, { params: Promise.resolve({ id: escrow.id, action: "lock" }) });

    expect(resp.status).toBe(451);
    const body = await resp.json() as { error: string };
    expect(body.error).toBe("COMPLIANCE_BLOCKED");
  });

  it("returns 451 COMPLIANCE_BLOCKED when seller is sanctioned", async () => {
    sanctionAddress(SELLER);
    const { POST } = await import("@/app/api/escrow/[id]/[action]/route");
    const escrow = await seedEscrow();

    const req = new NextRequest(
      `https://q402.quackai.ai/api/escrow/${escrow.id}/lock`,
      { method: "POST", body: "{}", headers: { "payment-signature": makeX402Header({ nonce: `0x${"d1".repeat(32)}` }) } },
    );
    const resp = await POST(req, { params: Promise.resolve({ id: escrow.id, action: "lock" }) });

    expect(resp.status).toBe(451);
    const body = await resp.json() as { error: string };
    expect(body.error).toBe("COMPLIANCE_BLOCKED");
  });
});

// ─── AC-1: OFAC blocks EIP-7702 lock ─────────────────────────────────────────

describe("AC-1 (EIP-7702 path): OFAC compliance gate blocks lock when buyer or seller is sanctioned", () => {
  function eip7702Body(extra: Record<string, unknown> = {}): string {
    return JSON.stringify({
      witnessSig: "0xwitnesssig",
      authorization: {
        from: BUYER, to: VAULT,
        value: ethers.parseUnits("50", 6).toString(),
        validAfter: "0", validBefore: "9999999999",
        nonce: `0x${"e1".repeat(32)}`, deadline: "9999999999",
      },
      nonce: "111111",
      deadline: "9999999999",
      ...extra,
    });
  }

  it("returns 451 COMPLIANCE_BLOCKED when buyer is sanctioned (EIP-7702 lock)", async () => {
    sanctionAddress(BUYER);
    const { POST } = await import("@/app/api/escrow/[id]/[action]/route");
    const escrow = await seedEscrow();

    const req = new NextRequest(
      `https://q402.quackai.ai/api/escrow/${escrow.id}/lock`,
      { method: "POST", body: eip7702Body() },
    );
    const resp = await POST(req, { params: Promise.resolve({ id: escrow.id, action: "lock" }) });

    expect(resp.status).toBe(451);
    const body = await resp.json() as { error: string };
    expect(body.error).toBe("COMPLIANCE_BLOCKED");
  });

  it("returns 451 COMPLIANCE_BLOCKED when seller is sanctioned (EIP-7702 lock)", async () => {
    sanctionAddress(SELLER);
    const { POST } = await import("@/app/api/escrow/[id]/[action]/route");
    const escrow = await seedEscrow();

    const req = new NextRequest(
      `https://q402.quackai.ai/api/escrow/${escrow.id}/lock`,
      { method: "POST", body: eip7702Body({ nonce: "222222" }) },
    );
    const resp = await POST(req, { params: Promise.resolve({ id: escrow.id, action: "lock" }) });

    expect(resp.status).toBe(451);
    const body = await resp.json() as { error: string };
    expect(body.error).toBe("COMPLIANCE_BLOCKED");
  });
});

// ─── AC-2: OFAC blocks release / refund ──────────────────────────────────────

describe("AC-2: OFAC compliance gate blocks release and refund when recipient is sanctioned", () => {
  it("returns 451 COMPLIANCE_BLOCKED when seller is sanctioned on release", async () => {
    sanctionAddress(SELLER);
    const { POST } = await import("@/app/api/escrow/[id]/[action]/route");
    const escrow = await seedOpenEscrow();

    const req = new NextRequest(
      `https://q402.quackai.ai/api/escrow/${escrow.id}/release`,
      {
        method: "POST",
        body: JSON.stringify({ sig: "0xsig", nonce: "33333", deadline: "9999999999" }),
      },
    );
    const resp = await POST(req, { params: Promise.resolve({ id: escrow.id, action: "release" }) });

    expect(resp.status).toBe(451);
    const body = await resp.json() as { error: string };
    expect(body.error).toBe("COMPLIANCE_BLOCKED");
  });

  it("returns 451 COMPLIANCE_BLOCKED when buyer is sanctioned on refund", async () => {
    sanctionAddress(BUYER);
    const { POST } = await import("@/app/api/escrow/[id]/[action]/route");
    const escrow = await seedOpenEscrow();

    const req = new NextRequest(
      `https://q402.quackai.ai/api/escrow/${escrow.id}/refund`,
      { method: "POST", body: "{}" },
    );
    const resp = await POST(req, { params: Promise.resolve({ id: escrow.id, action: "refund" }) });

    expect(resp.status).toBe(451);
    const body = await resp.json() as { error: string };
    expect(body.error).toBe("COMPLIANCE_BLOCKED");
  });
});

// ─── AC-3: Clean addresses complete round-trips ───────────────────────────────

describe("AC-3: Normal addresses complete route-level round-trips without rejection", () => {
  it("x402 lock → release succeeds for unsanctioned addresses", async () => {
    const { POST } = await import("@/app/api/escrow/[id]/[action]/route");
    const escrow = await seedEscrow();

    // Lock via x402 path
    const lockResp = await POST(
      new NextRequest(
        `https://q402.quackai.ai/api/escrow/${escrow.id}/lock`,
        { method: "POST", body: "{}", headers: { "payment-signature": makeX402Header({ nonce: `0x${"a3".repeat(32)}` }) } },
      ),
      { params: Promise.resolve({ id: escrow.id, action: "lock" }) },
    );
    expect(lockResp.status).toBe(200);
    const lockBody = await lockResp.json() as { status: string; txHash: string };
    expect(lockBody.status).toBe("open");
    expect(lockBody.txHash).toBe("0xlocktx");

    // Release (escrow is now "open" in KV after markEscrowLocked)
    const releaseResp = await POST(
      new NextRequest(
        `https://q402.quackai.ai/api/escrow/${escrow.id}/release`,
        { method: "POST", body: JSON.stringify({ sig: "0xsig", nonce: "44444", deadline: "9999999999" }) },
      ),
      { params: Promise.resolve({ id: escrow.id, action: "release" }) },
    );
    expect(releaseResp.status).toBe(200);
    const releaseBody = await releaseResp.json() as { status: string; txHash: string };
    expect(releaseBody.status).toBe("release");
    expect(releaseBody.txHash).toBe("0xreleasetx");
  });

  it("x402 lock → refund succeeds for unsanctioned addresses", async () => {
    const { POST } = await import("@/app/api/escrow/[id]/[action]/route");
    const escrow = await seedEscrow();

    // Lock via x402 path
    const lockResp = await POST(
      new NextRequest(
        `https://q402.quackai.ai/api/escrow/${escrow.id}/lock`,
        { method: "POST", body: "{}", headers: { "payment-signature": makeX402Header({ nonce: `0x${"b3".repeat(32)}` }) } },
      ),
      { params: Promise.resolve({ id: escrow.id, action: "lock" }) },
    );
    expect(lockResp.status).toBe(200);
    const lockBody = await lockResp.json() as { status: string };
    expect(lockBody.status).toBe("open");

    // Refund (permissionless — no sig/nonce/deadline required)
    const refundResp = await POST(
      new NextRequest(
        `https://q402.quackai.ai/api/escrow/${escrow.id}/refund`,
        { method: "POST", body: "{}" },
      ),
      { params: Promise.resolve({ id: escrow.id, action: "refund" }) },
    );
    expect(refundResp.status).toBe(200);
    const refundBody = await refundResp.json() as { status: string; txHash: string };
    expect(refundBody.status).toBe("refund");
    expect(refundBody.txHash).toBe("0xrefundtx");
  });
});

// ─── AC-4: Agent-Wallet SpendCapPolicy deny ───────────────────────────────────

describe("AC-4: Agent-Wallet lock is denied when seller is not in allowedRecipients", () => {
  it("returns 403 RECIPIENT_NOT_ALLOWED when SpendCapPolicy blocks the seller", async () => {
    const { getApiKeyRecord } = await import("@/app/lib/db");
    const { getActiveAgenticWallet } = await import("@/app/lib/agentic-wallet");

    const WALLET_ID = BUYER; // walletId = wallet address (the agent wallet IS the buyer)

    // Authenticate the API key as CREATOR_OWNER
    vi.mocked(getApiKeyRecord).mockResolvedValue({
      active: true,
      isSandbox: false,
      address: CREATOR_OWNER,
    } as Awaited<ReturnType<typeof getApiKeyRecord>>);

    // The agent wallet's address must match rec.buyer so ownership check passes
    vi.mocked(getActiveAgenticWallet).mockResolvedValue({
      address: BUYER,
      ownerAddr: CREATOR_OWNER,
      walletId: WALLET_ID,
    } as unknown as Awaited<ReturnType<typeof getActiveAgenticWallet>>);

    // Seed SpendCapPolicy: SELLER is NOT in allowedRecipients → RECIPIENT_NOT_ALLOWED
    store.set(`aw:hooks:${WALLET_ID.toLowerCase()}`, {
      spendCap: {
        enabled: true,
        allowedRecipients: [OTHER_ADDR], // SELLER absent from whitelist
      },
    });

    const { POST } = await import("@/app/api/escrow/[id]/[action]/route");

    // Agent-Wallet-funded escrow (fundingWalletId triggers server-signed lock path)
    const escrow = await seedEscrow({ fundingWalletId: WALLET_ID });

    const req = new NextRequest(
      `https://q402.quackai.ai/api/escrow/${escrow.id}/lock`,
      { method: "POST", body: JSON.stringify({ apiKey: "q402_validtestapikey" }) },
    );
    const resp = await POST(req, { params: Promise.resolve({ id: escrow.id, action: "lock" }) });

    expect(resp.status).toBe(403);
    const body = await resp.json() as { error: string };
    expect(body.error).toBe("RECIPIENT_NOT_ALLOWED");
  });
});
