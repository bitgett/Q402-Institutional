/**
 * auth-client.ts — browser-side nonce + signature management
 *
 * Two-tier auth:
 *
 * SESSION (low-risk — getAuthCreds):
 *   Caches {nonce, signature} in sessionStorage for 55 min (server TTL: 1h).
 *   One wallet popup per session.  Reused for: read, webhook, provision.
 *
 * FRESH CHALLENGE (high-risk — getFreshChallenge):
 *   One-time challenge, 5-min TTL, consumed after first use.
 *   Always prompts the wallet.  Used for: payment / trial activation,
 *   wallet and email linking.
 *
 * Both sign the EIP-4361 (Sign-In with Ethereum) text the server returns, never
 * a locally built string, so the wallet can check the domain against the page.
 *
 * Usage:
 *   import { getAuthCreds, clearAuthCache, getFreshChallenge } from "@/app/lib/auth-client";
 *   const auth = await getAuthCreds(address, signMessage);      // session
 *   const chal = await getFreshChallenge(address, signMessage); // fresh challenge
 */

import { getActiveProvider } from "./wallet";

// Must stay in sync with auth.ts on the server
const CACHE_TTL_MS = 55 * 60 * 1000; // 55 minutes (server TTL: 1h)
// Stop reusing a signature this long before the server-side nonce expires.
const EXPIRY_MARGIN_MS = 2 * 60 * 1000;

interface AuthCache {
  nonce:     string;
  signature: string;
  cachedAt:  number; // Date.now() ms
  expiresAt?: number; // Date.now() ms after which the server nonce is gone
}

// v2 = SIWE (EIP-4361) sign-in. Signatures cached under the old key were made
// over the pre-SIWE text and are rejected by the server, so they're ignored.
function cacheKey(addr: string) {
  return `q402_auth_v2_${addr.toLowerCase()}`;
}

function loadCache(addr: string): AuthCache | null {
  try {
    const raw = sessionStorage.getItem(cacheKey(addr));
    if (!raw) return null;
    const c: AuthCache = JSON.parse(raw);
    const now = Date.now();
    if (now - c.cachedAt > CACHE_TTL_MS || (c.expiresAt !== undefined && now > c.expiresAt)) {
      sessionStorage.removeItem(cacheKey(addr));
      return null;
    }
    return c;
  } catch {
    return null;
  }
}

function saveCache(addr: string, nonce: string, signature: string, expiresAt?: number) {
  try {
    const payload: AuthCache = { nonce, signature, cachedAt: Date.now(), expiresAt };
    sessionStorage.setItem(cacheKey(addr), JSON.stringify(payload));
  } catch { /* storage full or unavailable — non-fatal */ }
}

/**
 * Clear cached credentials for `addr`.
 * Also removes the formats written by previous versions.
 */
export function clearAuthCache(addr: string) {
  try {
    sessionStorage.removeItem(cacheKey(addr));
    // Purge legacy formats from prior versions
    sessionStorage.removeItem(`q402_auth_${addr.toLowerCase()}`);
    sessionStorage.removeItem(`q402_sig_${addr.toLowerCase()}`);
  } catch { /* ignore */ }
}

/**
 * Fetch the session nonce and the exact sign-in message for `addr`.
 * Returns null if the request fails (e.g. KV unavailable) or the server
 * response is not a well-formed sign-in message for this nonce.
 */
export async function fetchNonce(
  addr: string,
): Promise<{ nonce: string; message: string; expiresAt: number } | null> {
  try {
    const resp = await fetch(`/api/auth/nonce?address=${encodeURIComponent(addr)}`, { cache: "no-store" });
    if (!resp.ok) return null;
    const json = await resp.json();
    if (typeof json.nonce !== "string" || typeof json.message !== "string") return null;
    if (!json.message.includes(`\nNonce: ${json.nonce}\n`)) return null;
    const ttlMs = typeof json.expiresIn === "number" ? json.expiresIn * 1000 : CACHE_TTL_MS;
    return { nonce: json.nonce, message: json.message, expiresAt: Date.now() + ttlMs - EXPIRY_MARGIN_MS };
  } catch {
    return null;
  }
}

/**
 * Tagged result from getAuthCreds — callers must switch on `ok` to distinguish
 * the three failure modes from a successful credential pair.
 *
 *   { ok: true, nonce, signature }               — ready to use
 *   { ok: false, reason: "nonce_fetch_failed" }  — server/network error fetching nonce
 *   { ok: false, reason: "no_provider" }         — no wallet extension / provider unlocked
 *   { ok: false, reason: "user_rejected" }       — user dismissed the sign prompt
 */
export type AuthCredsResult =
  | { ok: true; nonce: string; signature: string }
  | { ok: false; reason: "nonce_fetch_failed" | "no_provider" | "user_rejected" };

/**
 * In-flight de-dup. The sessionStorage cache only collapses SEQUENTIAL calls —
 * but on first dashboard load several views call getAuthCreds CONCURRENTLY
 * before any has cached, so each would prompt its OWN wallet signature (the
 * "5 popups on connect" bug). Sharing the first in-flight sign across all
 * concurrent callers for the same address collapses that to one prompt.
 */
const inFlightAuth = new Map<string, Promise<AuthCredsResult>>();

/**
 * Returns a tagged AuthCredsResult for `addr`.
 *
 * 1. Returns cached pair if still fresh.
 * 2. Otherwise fetches a new nonce, asks the wallet to sign, caches result.
 * 3. Returns a tagged failure with one of three reasons so callers can show
 *    the right message without parsing error strings.
 *
 * Concurrent callers during step 2 share ONE signature prompt (see inFlightAuth).
 *
 * @param addr        - wallet address (checksummed or lowercase, normalised internally)
 * @param signMessage - async function that prompts wallet and returns signature string, or null on rejection
 */
export async function getAuthCreds(
  addr: string,
  signMessage: (msg: string) => Promise<string | null>,
): Promise<AuthCredsResult> {
  const cached = loadCache(addr);
  if (cached) return { ok: true, nonce: cached.nonce, signature: cached.signature };

  const key = addr.toLowerCase();
  const pending = inFlightAuth.get(key);
  if (pending) return pending; // a sign is already in flight for this addr

  const task = (async (): Promise<AuthCredsResult> => {
    const issued = await fetchNonce(addr);
    if (!issued) return { ok: false, reason: "nonce_fetch_failed" };
    // Probe the active wallet provider before prompting the user to sign.
    // A null provider means no wallet extension is present or unlocked,
    // which is distinct from the user actively rejecting the sign request.
    if (!getActiveProvider()) return { ok: false, reason: "no_provider" };
    // Sign the server's EIP-4361 text verbatim; the server rebuilds the same
    // bytes from KV, and the wallet checks its domain against this page.
    const signature = await signMessage(issued.message);
    if (!signature) return { ok: false, reason: "user_rejected" };
    saveCache(addr, issued.nonce, signature, issued.expiresAt);
    return { ok: true, nonce: issued.nonce, signature };
  })();
  inFlightAuth.set(key, task);
  try {
    return await task;
  } finally {
    inFlightAuth.delete(key);
  }
}

/**
 * Bind a wallet to the caller's email session. Mints a fresh challenge,
 * prompts the wallet for a signature, POSTs the signed payload to
 * /api/auth/wallet-bind. Returns a tagged result so the caller can render
 * the right UX for each failure mode without parsing error strings.
 *
 *   { ok: true, address }                            — bound, idempotent or first-time
 *   { ok: false, code: "WALLET_ALREADY_BOUND",
 *     boundAddress }                                 — THIS session is already bound to a
 *                                                      different wallet (UI shows hard-block)
 *   { ok: false, code: "WALLET_TAKEN" }              — this wallet is already claimed by a
 *                                                      DIFFERENT email account
 *   { ok: false, code: "EMAIL_ALREADY_BOUND",
 *     boundAddress }                                 — THIS email is already bound to a
 *                                                      different wallet (cross-session bind)
 *   { ok: false, code: "SIGNATURE_CANCELLED" }       — user rejected wallet prompt
 *   { ok: false, code: "NETWORK", error }            — fetch / parse failed
 *   { ok: false, code: "REJECTED", error }           — server returned non-ok with no
 *                                                      bind-specific code (rate limit etc.)
 */
export type BindWalletResult =
  | { ok: true; address: string; idempotent?: boolean }
  | { ok: false; code: "WALLET_ALREADY_BOUND"; boundAddress: string }
  | { ok: false; code: "WALLET_TAKEN" }
  | { ok: false; code: "EMAIL_ALREADY_BOUND"; boundAddress: string }
  | { ok: false; code: "SIGNATURE_CANCELLED"; error: string }
  | { ok: false; code: "NETWORK"; error: string }
  | { ok: false; code: "REJECTED"; error: string };

export async function bindWallet(
  address: string,
  signMessage: (msg: string) => Promise<string | null>,
): Promise<BindWalletResult> {
  const chal = await getFreshChallenge(address, signMessage);
  if (!chal) {
    return {
      ok: false,
      code: "SIGNATURE_CANCELLED",
      error: "Wallet signature was cancelled.",
    };
  }

  try {
    const res = await fetch("/api/auth/wallet-bind", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      credentials: "include",
      body: JSON.stringify({
        address,
        challenge: chal.challenge,
        signature: chal.signature,
      }),
    });
    const data = await res.json();

    if (res.status === 409 && data.code === "WALLET_ALREADY_BOUND") {
      return {
        ok: false,
        code: "WALLET_ALREADY_BOUND",
        boundAddress: typeof data.boundAddress === "string" ? data.boundAddress : "",
      };
    }
    if (res.status === 409 && data.code === "WALLET_TAKEN") {
      return { ok: false, code: "WALLET_TAKEN" };
    }
    if (res.status === 409 && data.code === "EMAIL_ALREADY_BOUND") {
      return {
        ok: false,
        code: "EMAIL_ALREADY_BOUND",
        boundAddress: typeof data.boundAddress === "string" ? data.boundAddress : "",
      };
    }
    if (!res.ok) {
      return {
        ok: false,
        code: "REJECTED",
        error: typeof data.error === "string" ? data.error : "Wallet bind rejected.",
      };
    }
    return {
      ok: true,
      address: typeof data.address === "string" ? data.address : address.toLowerCase(),
      idempotent: data.idempotent === true,
    };
  } catch {
    return { ok: false, code: "NETWORK", error: "Network error." };
  }
}

/**
 * Obtain and sign a fresh one-time challenge for high-risk operations.
 * Always prompts the wallet (no caching).
 * Returns { challenge, signature } or null if the user rejects / network error.
 */
export async function getFreshChallenge(
  addr: string,
  signMessage: (msg: string) => Promise<string | null>,
): Promise<{ challenge: string; signature: string } | null> {
  try {
    const resp = await fetch(`/api/auth/challenge?address=${encodeURIComponent(addr)}`, { cache: "no-store" });
    if (!resp.ok) return null;
    const json = await resp.json();
    const challenge: string = json.challenge;
    const msg: string = json.message;
    if (typeof challenge !== "string" || typeof msg !== "string") return null;
    if (!msg.includes(`\nNonce: ${challenge}\n`)) return null;

    // Server-built EIP-4361 text, signed verbatim (see getAuthCreds).
    const signature = await signMessage(msg);
    if (!signature) return null;

    return { challenge, signature };
  } catch {
    return null;
  }
}

/**
 * Intent-bound, action-scoped authorisation for Agent Wallet
 * fund-moving + destructive routes.
 *
 * Two-step handshake:
 *   1. POST /api/auth/action-challenge with the (address, action, intent)
 *      tuple. Server mints a single-use challenge, builds the canonical
 *      message text, and hands it back.
 *   2. Browser wallet signs that exact message.
 *   3. Caller bundles `{ nonce: challenge, signature, ...intent }` with
 *      the route request. The route rebuilds the same canonical bytes
 *      from server-trusted intent and verifies the signature.
 *
 * Returns null if:
 *   - The server refuses (rate-limit, malformed intent, unknown action)
 *   - The user rejects the wallet popup
 *
 * Each call always triggers exactly one wallet popup — there is no
 * caching by design. Replaying the same returned pair against the
 * same route fails with NONCE_EXPIRED because the challenge is
 * single-use, which doubles as the idempotency guard for single
 * sends.
 */
export async function getActionAuth(
  addr: string,
  action: string,
  intent: Record<string, string | number>,
  signMessage: (msg: string) => Promise<string | null>,
): Promise<{ challenge: string; signature: string } | null> {
  try {
    const resp = await fetch("/api/auth/action-challenge", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ address: addr, action, intent }),
    });
    if (!resp.ok) return null;
    const data = (await resp.json()) as { challenge?: string; message?: string };
    if (typeof data.challenge !== "string" || typeof data.message !== "string") return null;

    const signature = await signMessage(data.message);
    if (!signature) return null;
    return { challenge: data.challenge, signature };
  } catch {
    return null;
  }
}
