/**
 * auth.ts — server-side nonce-based authentication
 *
 * Two-tier auth model. Both tiers sign an EIP-4361 ("Sign-In with Ethereum")
 * message, so the wallet itself can see which site the signature is for.
 * Wallets that parse SIWE (MetaMask, Rabby, Coinbase Wallet, ...) warn when
 * the page asking for the signature is not the domain written in the message,
 * which is what stops a look-alike site from harvesting a Q402 sign-in.
 *
 * SESSION NONCE (low-risk actions — read, webhook config, provision):
 *   1. Client calls GET /api/auth/nonce?address=0x...  → server stores
 *      { nonce, issuedAt, expirationTime } in KV (1h TTL) and returns the
 *      exact message to sign.
 *   2. Client signs that message as-is (personal_sign).
 *   3. Same nonce+sig reused within the 1-hour window (one popup per session).
 *
 * FRESH CHALLENGE (high-risk actions — payment / trial activation, wallet and
 * email linking):
 *   1. Client calls GET /api/auth/challenge?address=0x... → server stores a
 *      one-time challenge (5m TTL) and returns the exact message to sign.
 *   2. Server verifies AND consumes the challenge (cannot be replayed).
 *
 * The server always rebuilds the message from what it stored, so a signature
 * over any other text is rejected. Clients must sign the `message` the server
 * hands back instead of building their own.
 */

import { ethers } from "ethers";
import { kv } from "@vercel/kv";
import { timingSafeEqual } from "node:crypto";

// Session nonce lives 1 hour in KV.  Client-side cache is set to 55min.
const NONCE_TTL_SEC = 60 * 60;

// One-time challenge lives 5 minutes in KV.
const CHALLENGE_TTL_SEC = 5 * 60;

// SIWE "Chain ID" field. Sign-in is chain-agnostic; 56 (BNB Chain) is Q402's
// home chain. It is informational only: nothing is sent to any chain.
const SIWE_CHAIN_ID = 56;

const PROD_ORIGIN = "https://q402.quackai.ai";

/**
 * The origin written into every signed message. Production is pinned to the
 * public domain so a misconfigured NEXT_PUBLIC_BASE_URL can never make real
 * users sign for some other host. `Q402_AUTH_ORIGIN` overrides (e.g. a future
 * domain move); previews and local dev fall back to NEXT_PUBLIC_BASE_URL.
 */
export function authOrigin(): { domain: string; uri: string } {
  const raw =
    process.env.Q402_AUTH_ORIGIN ||
    (process.env.VERCEL_ENV === "production" ? PROD_ORIGIN : "") ||
    process.env.NEXT_PUBLIC_BASE_URL ||
    "http://localhost:3000";
  try {
    const u = new URL(raw);
    return { domain: u.host, uri: u.origin };
  } catch {
    return { domain: new URL(PROD_ORIGIN).host, uri: PROD_ORIGIN };
  }
}

/** EIP-4361 statement shown for the 1-hour session sign-in. */
export const SESSION_STATEMENT =
  "Sign in to Q402. This only proves you own this wallet. It does not move funds or approve any transaction.";

/** EIP-4361 statement shown for one-time account-action challenges. */
export const CHALLENGE_STATEMENT =
  "Authorize a Q402 account action: activating a plan or trial, or linking this wallet to an email account.";

/**
 * Build an EIP-4361 message. Field order and wording follow the spec exactly
 * (wallet parsers reject anything else and then skip the domain check).
 * The address line must be EIP-55 checksummed for the same reason.
 */
export function buildSiweMessage(p: {
  address: string;
  statement: string;
  nonce: string;
  issuedAt: string;
  expirationTime: string;
}): string {
  const { domain, uri } = authOrigin();
  return [
    `${domain} wants you to sign in with your Ethereum account:`,
    ethers.getAddress(p.address.toLowerCase()),
    "",
    p.statement,
    "",
    `URI: ${uri}`,
    "Version: 1",
    `Chain ID: ${SIWE_CHAIN_ID}`,
    `Nonce: ${p.nonce}`,
    `Issued At: ${p.issuedAt}`,
    `Expiration Time: ${p.expirationTime}`,
  ].join("\n");
}

/** What KV holds for a session nonce / a one-time challenge (v2 = SIWE). */
interface StoredNonce { v: 2; nonce: string; issuedAt: string; expirationTime: string }
interface StoredChallenge { v: 2; issuedAt: string; expirationTime: string }

function isStoredNonce(x: unknown): x is StoredNonce {
  const o = x as StoredNonce | null;
  return !!o && typeof o === "object" && o.v === 2 &&
    typeof o.nonce === "string" && typeof o.issuedAt === "string" &&
    typeof o.expirationTime === "string";
}

function isStoredChallenge(x: unknown): x is StoredChallenge {
  const o = x as StoredChallenge | null;
  return !!o && typeof o === "object" && o.v === 2 &&
    typeof o.issuedAt === "string" && typeof o.expirationTime === "string";
}

function validityWindow(ttlSec: number): { issuedAt: string; expirationTime: string } {
  const now = Date.now();
  return {
    issuedAt: new Date(now).toISOString(),
    expirationTime: new Date(now + ttlSec * 1000).toISOString(),
  };
}

function nonceKvKey(addr: string) {
  return `auth_nonce:${addr.toLowerCase()}`;
}

/** Session sign-in message. The client signs the copy /api/auth/nonce returns. */
export function buildAuthMessage(
  addr: string,
  nonce: string,
  issuedAt: string,
  expirationTime: string,
): string {
  return buildSiweMessage({ address: addr, statement: SESSION_STATEMENT, nonce, issuedAt, expirationTime });
}

/**
 * Returns the current nonce for `addr` (creating one if none exists) together
 * with the exact message the wallet must sign.
 * Idempotent: returns the same nonce on repeated calls within the TTL window.
 * A pre-SIWE nonce left in KV is replaced, so its old signature stops working.
 */
export async function createOrGetNonce(
  addr: string,
): Promise<{ nonce: string; ttlSec: number; message: string; expirationTime: string }> {
  const key = nonceKvKey(addr);
  const out = (rec: StoredNonce, ttlSec: number) => ({
    nonce: rec.nonce,
    ttlSec,
    expirationTime: rec.expirationTime,
    message: buildAuthMessage(addr, rec.nonce, rec.issuedAt, rec.expirationTime),
  });

  try {
    const existing = await kv.get<unknown>(key);
    if (isStoredNonce(existing) && Date.parse(existing.expirationTime) > Date.now()) {
      const ttl = await kv.ttl(key);
      return out(existing, ttl > 0 ? ttl : NONCE_TTL_SEC);
    }

    const { randomBytes } = await import("crypto");
    const rec: StoredNonce = { v: 2, nonce: randomBytes(16).toString("hex"), ...validityWindow(NONCE_TTL_SEC) };
    if (existing == null) {
      // NX so two tabs asking at once still end up signing the same nonce.
      const won = await kv.set(key, rec, { ex: NONCE_TTL_SEC, nx: true });
      if (!won) {
        const raced = await kv.get<unknown>(key);
        if (isStoredNonce(raced)) {
          const ttl = await kv.ttl(key);
          return out(raced, ttl > 0 ? ttl : NONCE_TTL_SEC);
        }
        await kv.set(key, rec, { ex: NONCE_TTL_SEC });
      }
    } else {
      // Legacy (pre-SIWE), expired or malformed value: replace it.
      await kv.set(key, rec, { ex: NONCE_TTL_SEC });
    }
    return out(rec, NONCE_TTL_SEC);
  } catch {
    // KV unavailable — fail closed so callers know auth is not possible
    throw new Error("Auth service unavailable. Please try again shortly.");
  }
}

/**
 * Verify that:
 *  1. `nonce` matches what's stored in KV for `addr` (and has not expired)
 *  2. `signature` is a valid EIP-191 sig of the SIWE message built from it
 *
 * Returns:
 *  { ok: true }                       — valid
 *  { ok: false, code: "NONCE_EXPIRED" }  — nonce not in KV (expired / never issued / pre-SIWE)
 *  { ok: false, code: "SIG_MISMATCH"  }  — nonce found but sig doesn't match
 */
export async function verifyNonceSignature(
  addr: string,
  nonce: string,
  signature: string,
): Promise<{ ok: true } | { ok: false; code: "NONCE_EXPIRED" | "SIG_MISMATCH" }> {
  const key = nonceKvKey(addr);

  let stored: unknown;
  try {
    stored = await kv.get<unknown>(key);
  } catch {
    // KV unavailable — fail closed
    return { ok: false, code: "NONCE_EXPIRED" };
  }

  if (
    !isStoredNonce(stored) ||
    stored.nonce.length !== nonce.length ||
    !timingSafeEqual(Buffer.from(stored.nonce), Buffer.from(nonce)) ||
    !(Date.parse(stored.expirationTime) > Date.now())
  ) {
    return { ok: false, code: "NONCE_EXPIRED" };
  }

  try {
    const msg = buildAuthMessage(addr, stored.nonce, stored.issuedAt, stored.expirationTime);
    const recovered = ethers.verifyMessage(msg, signature);
    if (recovered.toLowerCase() !== addr.toLowerCase()) {
      return { ok: false, code: "SIG_MISMATCH" };
    }
  } catch {
    return { ok: false, code: "SIG_MISMATCH" };
  }

  return { ok: true };
}

/**
 * Invalidate the current nonce for `addr`, forcing the client to re-sign
 * on the next request.  Call after key rotation for extra security.
 */
export async function invalidateNonce(addr: string): Promise<void> {
  try {
    await kv.del(nonceKvKey(addr));
  } catch { /* best-effort */ }
}

// ── Fresh challenge (high-risk actions) ────────────────────────────────────

// F8: keyed by BOTH the address AND the challenge value, not a single
// per-address slot. The old single-slot key let anyone who knew a victim's
// address mint a fresh challenge that OVERWROTE the victim's pending one, so
// the victim's already-signed challenge would never match on submit — a
// trivially-triggered lockout of every fund-moving action. With the challenge
// in the key, concurrently-issued challenges each live independently and a new
// mint can't evict an outstanding one. The challenge is 128-bit random, so its
// presence in the key is unguessable; single-use is still enforced by the
// separate SET NX "consumed" marker below.
function challengeKvKey(addr: string, challenge: string) {
  return `auth_challenge:${addr.toLowerCase()}:${challenge}`;
}

/** One-time challenge message. The client signs the copy /api/auth/challenge returns. */
export function buildChallengeMessage(
  addr: string,
  challenge: string,
  issuedAt: string,
  expirationTime: string,
): string {
  return buildSiweMessage({
    address: addr,
    statement: CHALLENGE_STATEMENT,
    nonce: challenge,
    issuedAt,
    expirationTime,
  });
}

/**
 * Intent-bound challenge message.
 *
 * Used by fund-moving + destructive Agent Wallet routes (send, batch,
 * export, archive). The signed message embeds the action name + every
 * intent field (chain, token, recipient, amount, wallet, ...) so the
 * signature is provably specific to *this* exact action. Replaying the
 * same signed bytes against a different action or different intent
 * fails verification.
 *
 * Pair with `verifyAndConsumeChallenge` — same atomic single-use
 * semantics as the generic challenge; the only difference is the
 * caller passes the rebuilt action message into the verifier instead
 * of `buildChallengeMessage(addr, challenge)`.
 *
 * Canonical layout: action name as the second line, then the site the
 * request belongs to (so a user on a look-alike page can see it is not
 * that site), intent fields as `Key: value` pairs sorted by key (so client
 * and server build the exact same bytes regardless of object iteration
 * order), address + challenge as the trailing trust block.
 */
export function buildIntentMessage(
  addr: string,
  action: string,
  intent: Record<string, string | number>,
  challenge: string,
): string {
  const intentLines = Object.keys(intent)
    .sort()
    .map((k) => `${k}: ${intent[k]}`)
    .join("\n");
  return [
    "Q402 Agent Wallet",
    `Action: ${action}`,
    `Only sign this on ${authOrigin().uri}`,
    "",
    intentLines,
    "",
    `Address: ${addr.toLowerCase()}`,
    `Challenge: ${challenge}`,
  ].join("\n");
}

/**
 * Verify a signature over a *specific* rebuilt message + consume the
 * challenge atomically. The caller is responsible for rebuilding the
 * expected message from server-trusted intent fields (so a client
 * can't smuggle a signed message that bound to weaker intent).
 *
 * Failure modes mirror `verifyAndConsumeChallenge`.
 */
export async function verifyAndConsumeIntent(
  addr: string,
  challenge: string,
  signature: string,
  expectedMessage: string,
): Promise<{ ok: true } | { ok: false; code: "NONCE_EXPIRED" | "SIG_MISMATCH" }> {
  const key = challengeKvKey(addr, challenge);
  const consumedKey = `auth_challenge_consumed:${addr.toLowerCase()}:${challenge}`;

  try {
    const claimed = await kv.set(consumedKey, "1", { nx: true, ex: CHALLENGE_TTL_SEC });
    if (!claimed) return { ok: false, code: "NONCE_EXPIRED" };
  } catch {
    return { ok: false, code: "NONCE_EXPIRED" };
  }

  // The challenge is embedded in the key, so its mere presence proves the
  // server issued THIS exact challenge for THIS address (no value compare).
  let issued: unknown;
  try {
    issued = await kv.get<unknown>(key);
  } catch {
    return { ok: false, code: "NONCE_EXPIRED" };
  }
  if (!issued) {
    return { ok: false, code: "NONCE_EXPIRED" };
  }

  try {
    const recovered = ethers.verifyMessage(expectedMessage, signature);
    if (recovered.toLowerCase() !== addr.toLowerCase()) {
      return { ok: false, code: "SIG_MISMATCH" };
    }
  } catch {
    return { ok: false, code: "SIG_MISMATCH" };
  }

  kv.del(key).catch(() => { /* best-effort */ });
  return { ok: true };
}

/**
 * Convenience: rebuild + verify in one call. Use this from route
 * handlers so the canonical message stays under server control.
 */
export async function requireIntentAuth(args: {
  address: string | null | undefined;
  challenge: string | null | undefined;
  signature: string | null | undefined;
  action: string;
  intent: Record<string, string | number>;
}): Promise<string | { error: string; code?: string; status: number }> {
  if (!args.address || !args.challenge || !args.signature) {
    return { error: "address, challenge, signature required", status: 400 };
  }
  const addr = args.address.toLowerCase();
  const expected = buildIntentMessage(addr, args.action, args.intent, args.challenge);
  const result = await verifyAndConsumeIntent(addr, args.challenge, args.signature, expected);
  if (!result.ok) {
    if (result.code === "NONCE_EXPIRED") {
      return {
        error: "Challenge expired, already used, or never issued. Request a fresh one and retry.",
        code: "NONCE_EXPIRED",
        status: 401,
      };
    }
    return { error: "Signature does not match intent.", code: "SIG_MISMATCH", status: 401 };
  }
  return addr;
}

/**
 * Issue a one-time challenge for `addr`, plus the SIWE message a wallet signs
 * for the generic account-action flow (intent flows build their own message
 * with `buildIntentMessage` and ignore `message`).
 *
 * F8: stored under a per-challenge key, so issuing a new challenge does NOT
 * evict outstanding ones. Each is independently valid until used or expired —
 * a caller who knows the address can no longer overwrite a victim's pending
 * challenge to lock them out of every fund-moving action.
 */
export async function createFreshChallenge(
  addr: string,
): Promise<{ challenge: string; ttlSec: number; message: string; expirationTime: string }> {
  try {
    const { randomBytes } = await import("crypto");
    const challenge = randomBytes(16).toString("hex");
    const rec: StoredChallenge = { v: 2, ...validityWindow(CHALLENGE_TTL_SEC) };
    await kv.set(challengeKvKey(addr, challenge), rec, { ex: CHALLENGE_TTL_SEC });
    return {
      challenge,
      ttlSec: CHALLENGE_TTL_SEC,
      expirationTime: rec.expirationTime,
      message: buildChallengeMessage(addr, challenge, rec.issuedAt, rec.expirationTime),
    };
  } catch {
    throw new Error("Auth service unavailable. Please try again shortly.");
  }
}

/**
 * Verify a fresh challenge signature AND consume it (truly single-use).
 *
 * Atomicity guarantee:
 *   Step 1 — SET NX on a "consumed" marker (auth_challenge_consumed:{addr}:{challenge}).
 *            Redis SET NX is atomic: only the first concurrent caller wins; the rest see
 *            null immediately and are rejected before any signature work begins.
 *   Step 2 — Read the original challenge to confirm it exists and matches.
 *   Step 3 — Verify EIP-191 signature over the SIWE message rebuilt from KV.
 *   Step 4 — Delete the original challenge key (best-effort; the consumed marker already
 *            blocks any future attempt even if the delete fails).
 *
 * Returns:
 *  { ok: true }                           — valid; challenge permanently consumed
 *  { ok: false, code: "NONCE_EXPIRED" }   — challenge expired/already used/concurrent claim lost
 *  { ok: false, code: "SIG_MISMATCH"  }   — challenge valid but signature wrong
 */
export async function verifyAndConsumeChallenge(
  addr: string,
  challenge: string,
  signature: string,
): Promise<{ ok: true } | { ok: false; code: "NONCE_EXPIRED" | "SIG_MISMATCH" }> {
  const key         = challengeKvKey(addr, challenge);
  // Consumed marker includes both addr and the challenge value so different challenges
  // don't interfere with each other.
  const consumedKey = `auth_challenge_consumed:${addr.toLowerCase()}:${challenge}`;

  // ── Step 1: Atomically claim this challenge ───────────────────────────────
  // SET NX returns "OK" (truthy) if the key was set (we own it), null if it already existed.
  // TTL matches the challenge window — consumed markers auto-expire with challenges.
  try {
    const claimed = await kv.set(consumedKey, "1", { nx: true, ex: CHALLENGE_TTL_SEC });
    if (!claimed) {
      // Another concurrent request already claimed this challenge.
      return { ok: false, code: "NONCE_EXPIRED" };
    }
  } catch {
    return { ok: false, code: "NONCE_EXPIRED" };
  }

  // ── Step 2: Confirm the challenge was issued ─────────────────────────────
  // The challenge is part of the key (F8), so a present key proves the server
  // minted THIS exact challenge for THIS address. Pre-SIWE values ("1") are
  // treated as expired: the client just asks for a new challenge.
  let issued: unknown;
  try {
    issued = await kv.get<unknown>(key);
  } catch {
    return { ok: false, code: "NONCE_EXPIRED" };
  }
  if (!isStoredChallenge(issued) || !(Date.parse(issued.expirationTime) > Date.now())) {
    return { ok: false, code: "NONCE_EXPIRED" };
  }

  // ── Step 3: Verify EIP-191 signature ─────────────────────────────────────
  try {
    const msg = buildChallengeMessage(addr, challenge, issued.issuedAt, issued.expirationTime);
    const recovered = ethers.verifyMessage(msg, signature);
    if (recovered.toLowerCase() !== addr.toLowerCase()) {
      return { ok: false, code: "SIG_MISMATCH" };
    }
  } catch {
    return { ok: false, code: "SIG_MISMATCH" };
  }

  // ── Step 4: Delete original challenge (best-effort) ──────────────────────
  // The consumed marker already makes this key unreachable for any future attempt.
  kv.del(key).catch(() => { /* best-effort */ });

  return { ok: true };
}

/**
 * requireFreshAuth — same interface as requireAuth but verifies a one-time challenge.
 * Use for high-risk operations: payment / trial activation, wallet and email linking.
 */
export async function requireFreshAuth(
  rawAddress: string | undefined | null,
  rawChallenge: string | undefined | null,
  rawSignature: string | undefined | null,
): Promise<string | { error: string; code?: string; status: number }> {
  if (!rawAddress || !rawChallenge || !rawSignature) {
    return { error: "address, challenge, and signature are required", status: 400 };
  }

  const addr = rawAddress.toLowerCase();
  const result = await verifyAndConsumeChallenge(addr, rawChallenge, rawSignature);

  if (!result.ok) {
    if (result.code === "NONCE_EXPIRED") {
      return {
        error: "Challenge expired or invalid. Please re-authenticate.",
        code: "NONCE_EXPIRED",
        status: 401,
      };
    }
    return {
      error: "Signature does not match address",
      code: "SIG_MISMATCH",
      status: 401,
    };
  }

  return addr;
}

/**
 * Shared helper used by all protected route handlers.
 * Extracts { address, nonce, signature } from body or query params,
 * verifies, and returns the lowercase address or a NextResponse error.
 *
 * Usage:
 *   const result = await requireAuth(req, body);
 *   if (result instanceof NextResponse) return result;
 *   const addr = result; // verified lowercase address
 */
export async function requireAuth(
  rawAddress: string | undefined | null,
  rawNonce: string | undefined | null,
  rawSignature: string | undefined | null,
): Promise<string | { error: string; code?: string; status: number }> {
  if (!rawAddress || !rawNonce || !rawSignature) {
    return { error: "address, nonce, and signature are required", status: 400 };
  }

  const addr = rawAddress.toLowerCase();
  const result = await verifyNonceSignature(addr, rawNonce, rawSignature);

  if (!result.ok) {
    if (result.code === "NONCE_EXPIRED") {
      return {
        error: "Nonce expired or invalid. Please re-authenticate.",
        code: "NONCE_EXPIRED",
        status: 401,
      };
    }
    return {
      error: "Signature does not match address",
      code: "SIG_MISMATCH",
      status: 401,
    };
  }

  return addr;
}
