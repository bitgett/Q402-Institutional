/**
 * auth-client-tagged-result.test.ts
 *
 * Pins the three failure reasons getAuthCreds now returns, and verifies
 * that clearAuthCache causes the next getAuthCreds call to re-fetch a
 * nonce (instead of using the stale cached pair).
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

// ── Stubs for browser APIs ────────────────────────────────────────────────────

// sessionStorage stub
const sessionMap = new Map<string, string>();
const sessionStorageStub: Storage = {
  getItem: (k) => sessionMap.get(k) ?? null,
  setItem: (k, v) => { sessionMap.set(k, v); },
  removeItem: (k) => { sessionMap.delete(k); },
  clear: () => sessionMap.clear(),
  key: (i) => Array.from(sessionMap.keys())[i] ?? null,
  get length() { return sessionMap.size; },
};

// localStorage stub (getActiveProvider reads it to determine wallet type)
const localMap = new Map<string, string>();
const localStorageStub: Storage = {
  getItem: (k) => localMap.get(k) ?? null,
  setItem: (k, v) => { localMap.set(k, v); },
  removeItem: (k) => { localMap.delete(k); },
  clear: () => localMap.clear(),
  key: (i) => Array.from(localMap.keys())[i] ?? null,
  get length() { return localMap.size; },
};

beforeEach(() => {
  sessionMap.clear();
  localMap.clear();
  vi.stubGlobal("sessionStorage", sessionStorageStub);
  vi.stubGlobal("localStorage", localStorageStub);
  // Default: no wallet provider (window.ethereum undefined)
  vi.stubGlobal("window", { ethereum: undefined });
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

// ── Mock wallet provider ──────────────────────────────────────────────────────

function makeProvider() {
  return {
    request: vi.fn().mockResolvedValue("0xsignature"),
    isMetaMask: true,
  };
}

// ── Import under test (after globals are set up in each test via beforeEach) ──

// We use a dynamic import so the module sees the stubbed globals.
// The module is re-evaluated per test suite via vi.resetModules().

// What /api/auth/nonce returns: the nonce plus the exact EIP-4361 text to sign.
const siweText = (n: string) =>
  `q402.quackai.ai wants you to sign in with your Ethereum account:
0xFC77ff29178B7286a8bA703D7a70895CA74fF466

Sign in to Q402.

URI: https://q402.quackai.ai
Version: 1
Chain ID: 56
Nonce: ${n}
Issued At: 2026-11-05T00:00:00.000Z
Expiration Time: 2026-11-05T01:00:00.000Z`;
const issued = (n: string) => ({ nonce: n, expiresIn: 3600, message: siweText(n) });

describe("getAuthCreds — failure reasons", () => {
  it("returns no_provider when getActiveProvider() returns null", async () => {
    // window.ethereum is not set → getActiveProvider() returns null
    // fetchNonce must succeed so we reach the provider check
    global.fetch = vi.fn().mockResolvedValueOnce({
      ok: true,
      json: async () => issued("abc123"),
    });

    const { getAuthCreds } = await import("@/app/lib/auth-client");
    const signMessage = vi.fn().mockResolvedValue(null);

    const result = await getAuthCreds("0xabc", signMessage);

    expect(result).toEqual({ ok: false, reason: "no_provider" });
    expect(signMessage).not.toHaveBeenCalled(); // no prompt if no provider
  });

  it("returns user_rejected when signMessage returns null with provider present", async () => {
    // Provide a window.ethereum so getActiveProvider() returns non-null
    vi.stubGlobal("window", { ethereum: makeProvider() });

    global.fetch = vi.fn().mockResolvedValueOnce({
      ok: true,
      json: async () => issued("abc123"),
    });

    const { getAuthCreds } = await import("@/app/lib/auth-client");
    const signMessage = vi.fn().mockResolvedValue(null); // user dismissed

    const result = await getAuthCreds("0xabc", signMessage);

    expect(result).toEqual({ ok: false, reason: "user_rejected" });
    expect(signMessage).toHaveBeenCalledOnce();
  });

  it("returns nonce_fetch_failed when fetchNonce returns null (non-2xx)", async () => {
    global.fetch = vi.fn().mockResolvedValueOnce({ ok: false, json: async () => ({}) });

    const { getAuthCreds } = await import("@/app/lib/auth-client");
    const signMessage = vi.fn();

    const result = await getAuthCreds("0xabc", signMessage);

    expect(result).toEqual({ ok: false, reason: "nonce_fetch_failed" });
    expect(signMessage).not.toHaveBeenCalled();
  });

  it("returns nonce_fetch_failed when fetchNonce throws (network error)", async () => {
    global.fetch = vi.fn().mockRejectedValueOnce(new Error("network down"));

    const { getAuthCreds } = await import("@/app/lib/auth-client");
    const signMessage = vi.fn();

    const result = await getAuthCreds("0xabc", signMessage);

    expect(result).toEqual({ ok: false, reason: "nonce_fetch_failed" });
    expect(signMessage).not.toHaveBeenCalled();
  });

  it("returns ok: true with nonce and signature on success", async () => {
    vi.stubGlobal("window", { ethereum: makeProvider() });

    global.fetch = vi.fn().mockResolvedValueOnce({
      ok: true,
      json: async () => issued("freshNonce"),
    });

    const { getAuthCreds } = await import("@/app/lib/auth-client");
    const signMessage = vi.fn().mockResolvedValue("0xsig");

    const result = await getAuthCreds("0xabc", signMessage);

    expect(result).toEqual({ ok: true, nonce: "freshNonce", signature: "0xsig" });
    // The wallet is asked to sign the server's EIP-4361 text verbatim.
    expect(signMessage).toHaveBeenCalledWith(siweText("freshNonce"));
  });

  it("refuses a server message that does not carry the issued nonce", async () => {
    vi.stubGlobal("window", { ethereum: makeProvider() });
    global.fetch = vi.fn().mockResolvedValueOnce({
      ok: true,
      json: async () => ({ nonce: "n9", expiresIn: 3600, message: siweText("other") }),
    });
    const { getAuthCreds } = await import("@/app/lib/auth-client");
    const signMessage = vi.fn().mockResolvedValue("0xsig");
    expect(await getAuthCreds("0xabc", signMessage)).toEqual({ ok: false, reason: "nonce_fetch_failed" });
    expect(signMessage).not.toHaveBeenCalled();
  });

  it("no_provider is distinct from user_rejected: signMessage is not called for no_provider", async () => {
    // Explicitly verify the signMessage is NOT invoked so callers can show
    // "unlock your wallet" instead of "go sign" for no_provider.
    global.fetch = vi.fn().mockResolvedValueOnce({
      ok: true,
      json: async () => issued("n1"),
    });
    // window.ethereum = undefined → no provider

    const { getAuthCreds } = await import("@/app/lib/auth-client");
    const signMessage = vi.fn();

    const result = await getAuthCreds("0x1234", signMessage);

    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reason).toBe("no_provider");
    expect(signMessage).not.toHaveBeenCalled();
  });
});

describe("clearAuthCache — auto-retry on next getAuthCreds call", () => {
  it("re-fetches nonce after clearAuthCache instead of using stale cache", async () => {
    vi.stubGlobal("window", { ethereum: makeProvider() });

    // First successful auth
    global.fetch = vi.fn()
      .mockResolvedValueOnce({ ok: true, json: async () => issued("nonce1") })
      .mockResolvedValueOnce({ ok: true, json: async () => issued("nonce2") });

    const { getAuthCreds, clearAuthCache } = await import("@/app/lib/auth-client");
    const signMessage = vi.fn()
      .mockResolvedValueOnce("0xsig1")
      .mockResolvedValueOnce("0xsig2");

    // First call — populates cache
    const first = await getAuthCreds("0xabc", signMessage);
    expect(first).toMatchObject({ ok: true, nonce: "nonce1" });
    expect(signMessage).toHaveBeenCalledTimes(1);

    // Second call without cache clear — should return cached, NOT call fetch or signMessage again
    const cached = await getAuthCreds("0xabc", signMessage);
    expect(cached).toMatchObject({ ok: true, nonce: "nonce1" });
    expect(signMessage).toHaveBeenCalledTimes(1); // still 1

    // Clear cache
    clearAuthCache("0xabc");

    // Third call — cache is gone, must re-fetch nonce and re-sign
    const fresh = await getAuthCreds("0xabc", signMessage);
    expect(fresh).toMatchObject({ ok: true, nonce: "nonce2" });
    expect(signMessage).toHaveBeenCalledTimes(2); // called again
    expect(global.fetch).toHaveBeenCalledTimes(2); // fetched nonce twice
  });
});
