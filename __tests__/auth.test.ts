import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { ethers } from "ethers";
import { parseSiweMessage, createSiweMessage } from "viem/siwe";

// In-memory @vercel/kv so the real nonce / challenge round trips run.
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
    ttl: vi.fn(async () => 3600),
  },
}));

// Import AFTER mock is registered.
import {
  authOrigin,
  buildAuthMessage,
  buildChallengeMessage,
  buildIntentMessage,
  createOrGetNonce,
  verifyNonceSignature,
  createFreshChallenge,
  verifyAndConsumeChallenge,
  SESSION_STATEMENT,
  CHALLENGE_STATEMENT,
} from "@/app/lib/auth";

const ADDR = "0xfc77ff29178b7286a8ba703d7a70895ca74ff466";
const ISSUED = "2026-11-05T00:00:00.000Z";
const EXPIRES = "2026-11-05T01:00:00.000Z";

const ENV_KEYS = ["Q402_AUTH_ORIGIN", "VERCEL_ENV", "NEXT_PUBLIC_BASE_URL"] as const;
let savedEnv: Record<string, string | undefined>;

beforeEach(() => {
  store.clear();
  savedEnv = Object.fromEntries(ENV_KEYS.map((k) => [k, process.env[k]]));
  for (const k of ENV_KEYS) delete process.env[k];
  process.env.VERCEL_ENV = "production";
});

afterEach(() => {
  for (const k of ENV_KEYS) {
    if (savedEnv[k] === undefined) delete process.env[k];
    else process.env[k] = savedEnv[k];
  }
});

// ── Origin pinning ─────────────────────────────────────────────────────────────

describe("authOrigin", () => {
  it("pins production to q402.quackai.ai even if NEXT_PUBLIC_BASE_URL points elsewhere", () => {
    process.env.NEXT_PUBLIC_BASE_URL = "https://q402-institutional.vercel.app";
    expect(authOrigin()).toEqual({ domain: "q402.quackai.ai", uri: "https://q402.quackai.ai" });
  });

  it("uses NEXT_PUBLIC_BASE_URL outside production (preview / local dev)", () => {
    process.env.VERCEL_ENV = "preview";
    process.env.NEXT_PUBLIC_BASE_URL = "http://localhost:3000/";
    expect(authOrigin()).toEqual({ domain: "localhost:3000", uri: "http://localhost:3000" });
  });

  it("Q402_AUTH_ORIGIN overrides everything", () => {
    process.env.Q402_AUTH_ORIGIN = "https://pay.example.org";
    expect(authOrigin().domain).toBe("pay.example.org");
  });
});

// ── Message format ─────────────────────────────────────────────────────────────

describe("buildAuthMessage (EIP-4361)", () => {
  it("is byte-identical to viem's reference SIWE serializer", () => {
    const ours = buildAuthMessage(ADDR, "a1b2c3d4e5f60011a1b2c3d4e5f60011", ISSUED, EXPIRES);
    const reference = createSiweMessage({
      domain: "q402.quackai.ai",
      address: ethers.getAddress(ADDR) as `0x${string}`,
      statement: SESSION_STATEMENT,
      uri: "https://q402.quackai.ai",
      version: "1",
      chainId: 56,
      nonce: "a1b2c3d4e5f60011a1b2c3d4e5f60011",
      issuedAt: new Date(ISSUED),
      expirationTime: new Date(EXPIRES),
    });
    expect(ours).toBe(reference);
  });

  it("parses as SIWE with our domain, a checksummed address and the nonce", () => {
    const parsed = parseSiweMessage(buildAuthMessage(ADDR, "abcdef0123456789", ISSUED, EXPIRES));
    expect(parsed.domain).toBe("q402.quackai.ai");
    expect(parsed.address).toBe(ethers.getAddress(ADDR));
    expect(parsed.nonce).toBe("abcdef0123456789");
    expect(parsed.uri).toBe("https://q402.quackai.ai");
  });

  it("session and challenge messages differ for identical inputs", () => {
    const a = buildAuthMessage(ADDR, "token1234", ISSUED, EXPIRES);
    const c = buildChallengeMessage(ADDR, "token1234", ISSUED, EXPIRES);
    expect(a).not.toBe(c);
    expect(a).toContain(SESSION_STATEMENT);
    expect(c).toContain(CHALLENGE_STATEMENT);
    expect(parseSiweMessage(c).domain).toBe("q402.quackai.ai");
  });

  it("intent messages name the only site they may be signed on", () => {
    const m = buildIntentMessage(ADDR, "agentic.send", { amount: "1" }, "c1");
    expect(m).toContain("Only sign this on https://q402.quackai.ai");
  });
});

// ── Session nonce round trip ──────────────────────────────────────────────────

describe("session nonce", () => {
  it("accepts a signature over the issued message and rejects others", async () => {
    const wallet = ethers.Wallet.createRandom();
    const addr = wallet.address.toLowerCase();
    const issued = await createOrGetNonce(addr);
    expect(parseSiweMessage(issued.message).nonce).toBe(issued.nonce);

    const good = await wallet.signMessage(issued.message);
    expect(await verifyNonceSignature(addr, issued.nonce, good)).toEqual({ ok: true });

    // The pre-SIWE text with the same nonce no longer counts.
    const legacyText = `Q402 Institutional\nSign in to prove wallet ownership.\n\nAddress: ${addr}\nNonce: ${issued.nonce}`;
    const legacySig = await wallet.signMessage(legacyText);
    expect(await verifyNonceSignature(addr, issued.nonce, legacySig)).toEqual({ ok: false, code: "SIG_MISMATCH" });

    // Another wallet's signature over the right text fails too.
    const other = await ethers.Wallet.createRandom().signMessage(issued.message);
    expect(await verifyNonceSignature(addr, issued.nonce, other)).toEqual({ ok: false, code: "SIG_MISMATCH" });
  });

  it("is idempotent within the window", async () => {
    const a = await createOrGetNonce(ADDR);
    const b = await createOrGetNonce(ADDR);
    expect(b.nonce).toBe(a.nonce);
    expect(b.message).toBe(a.message);
  });

  it("replaces a pre-SIWE nonce left in KV and treats it as expired", async () => {
    store.set(`auth_nonce:${ADDR}`, "deadbeefdeadbeefdeadbeefdeadbeef");
    expect(await verifyNonceSignature(ADDR, "deadbeefdeadbeefdeadbeefdeadbeef", "0x00"))
      .toEqual({ ok: false, code: "NONCE_EXPIRED" });
    const fresh = await createOrGetNonce(ADDR);
    expect(fresh.nonce).not.toBe("deadbeefdeadbeefdeadbeefdeadbeef");
    expect(store.get(`auth_nonce:${ADDR}`)).toMatchObject({ v: 2, nonce: fresh.nonce });
  });

  it("rejects a nonce past its expiration time", async () => {
    const wallet = ethers.Wallet.createRandom();
    const addr = wallet.address.toLowerCase();
    store.set(`auth_nonce:${addr}`, {
      v: 2, nonce: "00112233445566778899aabbccddeeff",
      issuedAt: "2020-01-01T00:00:00.000Z", expirationTime: "2020-01-01T01:00:00.000Z",
    });
    const msg = buildAuthMessage(addr, "00112233445566778899aabbccddeeff", "2020-01-01T00:00:00.000Z", "2020-01-01T01:00:00.000Z");
    const sig = await wallet.signMessage(msg);
    expect(await verifyNonceSignature(addr, "00112233445566778899aabbccddeeff", sig))
      .toEqual({ ok: false, code: "NONCE_EXPIRED" });
  });
});

// ── One-time challenge round trip ─────────────────────────────────────────────

describe("fresh challenge", () => {
  it("verifies once, then refuses a replay", async () => {
    const wallet = ethers.Wallet.createRandom();
    const addr = wallet.address.toLowerCase();
    const ch = await createFreshChallenge(addr);
    expect(parseSiweMessage(ch.message).nonce).toBe(ch.challenge);
    const sig = await wallet.signMessage(ch.message);
    expect(await verifyAndConsumeChallenge(addr, ch.challenge, sig)).toEqual({ ok: true });
    expect(await verifyAndConsumeChallenge(addr, ch.challenge, sig)).toEqual({ ok: false, code: "NONCE_EXPIRED" });
  });

  it("treats a pre-SIWE challenge marker as expired", async () => {
    store.set(`auth_challenge:${ADDR}:abc`, "1");
    expect(await verifyAndConsumeChallenge(ADDR, "abc", "0x00")).toEqual({ ok: false, code: "NONCE_EXPIRED" });
  });

  it("rejects the old 'Authorize sensitive action' text", async () => {
    const wallet = ethers.Wallet.createRandom();
    const addr = wallet.address.toLowerCase();
    const ch = await createFreshChallenge(addr);
    const legacy = `Q402 Institutional\nAuthorize sensitive action (key rotation / payment activation).\n\nAddress: ${addr}\nChallenge: ${ch.challenge}`;
    const sig = await wallet.signMessage(legacy);
    expect(await verifyAndConsumeChallenge(addr, ch.challenge, sig)).toEqual({ ok: false, code: "SIG_MISMATCH" });
  });
});
