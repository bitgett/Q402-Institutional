/**
 * KV storage for the OAuth server.
 *
 * Every secret (consent ticket, authorization code, access token, refresh
 * token) is stored ONLY under its SHA-256, so a KV read leak does not leak
 * usable credentials. One-time values (tickets, codes, refresh tokens) are
 * taken with GETDEL, which is atomic in Redis: two concurrent redemptions of
 * the same value can never both succeed.
 *
 * A token is valid only while its grant (one connected app on one account)
 * is live: not revoked (tombstone), not past its absolute end, and still
 * pointing at the same account key it was approved with. Revoking a grant
 * therefore kills every token minted under it on the next request.
 */

import { kv } from "@vercel/kv";
import {
  ACCESS_TTL_SEC,
  CLIENT_PENDING_TTL_SEC,
  CLIENT_TTL_SEC,
  CODE_TTL_SEC,
  CONSENT_TICKET_TTL_SEC,
  GRANT_MAX_AGE_SEC,
  KV_NS,
  MAX_GRANTS_PER_OWNER,
  REFRESH_REUSE_GRACE_SEC,
  REFRESH_TTL_SEC,
} from "./config";
import { randomToken, sha256Hex } from "./util";

const k = (s: string) => `${KV_NS}:${s}`;
const clientKey = (id: string) => k(`client:${id}`);
const ticketKey = (t: string) => k(`ticket:${sha256Hex(t)}`);
const codeKey = (c: string) => k(`code:${sha256Hex(c)}`);
const codeUsedKey = (c: string) => k(`code_used:${sha256Hex(c)}`);
const grantKey = (id: string) => k(`grant:${id}`);
const grantRevokedKey = (id: string) => k(`grant_revoked:${id}`);
const grantsIndexKey = (owner: string) => k(`grants:${owner}`);
const accessKey = (t: string) => k(`at:${sha256Hex(t)}`);
const refreshKey = (t: string) => k(`rt:${sha256Hex(t)}`);
const refreshUsedKey = (t: string) => k(`rt_used:${sha256Hex(t)}`);

const TOKEN_RE = /^[A-Za-z0-9_-]{43}$/;

export interface OAuthClient {
  clientId: string;
  clientName: string;
  redirectUris: string[];
  createdAt: string;
}

export interface ConsentTicket {
  sidHash: string;
  owner: string;
  clientId: string;
  redirectUri: string;
  codeChallenge: string;
  state: string | null;
  scope: string;
  resource: string;
}

export interface AuthCode {
  clientId: string;
  redirectUri: string;
  codeChallenge: string;
  owner: string;
  scope: string;
  resource: string;
}

export interface Grant {
  grantId: string;
  owner: string;
  clientId: string;
  /** What the consent screen called the app (derived from its redirect host). */
  clientLabel: string;
  /** Fingerprint of the account key(s) at approval; a rotation ends the grant. */
  keyFp: string;
  createdAt: string;
  /** Absolute end (ms since epoch). */
  expiresAtMs: number;
}

export interface TokenRecord {
  grantId: string;
  owner: string;
  clientId: string;
  scope: string;
  resource: string;
}

const nowMs = () => Date.now();
const secsLeft = (g: Grant) => Math.floor((g.expiresAtMs - nowMs()) / 1000);

// ── clients ────────────────────────────────────────────────────────────

export async function registerClient(clientName: string, redirectUris: string[]): Promise<OAuthClient> {
  const client: OAuthClient = {
    clientId: "q402c_" + randomToken(16),
    clientName,
    redirectUris,
    createdAt: new Date().toISOString(),
  };
  // Short-lived until the client completes a real connection (anti-flooding).
  await kv.set(clientKey(client.clientId), client, { ex: CLIENT_PENDING_TTL_SEC });
  return client;
}

export async function getClient(clientId: unknown): Promise<OAuthClient | null> {
  if (typeof clientId !== "string" || !/^q402c_[A-Za-z0-9_-]{22}$/.test(clientId)) return null;
  return (await kv.get<OAuthClient>(clientKey(clientId))) ?? null;
}

/** Keep an in-use client registered (never re-creates a missing one). */
export async function touchClient(clientId: string): Promise<void> {
  await kv.expire(clientKey(clientId), CLIENT_TTL_SEC);
}

// ── consent tickets (one per rendered consent screen) ───────────────────

export async function createTicket(t: ConsentTicket): Promise<string> {
  const ticket = randomToken(32);
  await kv.set(ticketKey(ticket), t, { ex: CONSENT_TICKET_TTL_SEC });
  return ticket;
}

export async function takeTicket(ticket: unknown): Promise<ConsentTicket | null> {
  if (typeof ticket !== "string" || !TOKEN_RE.test(ticket)) return null;
  return (await kv.getdel<ConsentTicket>(ticketKey(ticket))) ?? null;
}

// ── authorization codes ─────────────────────────────────────────────────

export async function createCode(c: AuthCode): Promise<string> {
  const code = randomToken(32);
  await kv.set(codeKey(code), c, { ex: CODE_TTL_SEC });
  return code;
}

export async function takeCode(code: unknown): Promise<AuthCode | null> {
  if (typeof code !== "string" || !TOKEN_RE.test(code)) return null;
  return (await kv.getdel<AuthCode>(codeKey(code))) ?? null;
}

/** Remember which grant a redeemed code produced, so a replay can revoke it (RFC 6749 §4.1.2). */
export async function markCodeUsed(code: string, grantId: string): Promise<void> {
  await kv.set(codeUsedKey(code), grantId, { ex: 10 * 60 });
}

/** A code presented after it was redeemed: revoke what it produced. */
export async function revokeIfCodeReplayed(code: unknown): Promise<void> {
  if (typeof code !== "string" || !TOKEN_RE.test(code)) return;
  const grantId = await kv.get<string>(codeUsedKey(code));
  if (typeof grantId === "string") await revokeGrant(grantId);
}

// ── grants ──────────────────────────────────────────────────────────────

export async function getGrant(grantId: string): Promise<Grant | null> {
  const g = await kv.get<Grant>(grantKey(grantId));
  return g ?? null;
}

/** Live = exists, not revoked, not past its absolute end. */
export async function getLiveGrant(grantId: string): Promise<Grant | null> {
  if (typeof grantId !== "string" || !grantId) return null;
  const [g, revoked] = await Promise.all([getGrant(grantId), kv.get(grantRevokedKey(grantId))]);
  if (!g || revoked) return null;
  if (typeof g.expiresAtMs !== "number" || g.expiresAtMs <= nowMs()) return null;
  return g;
}

export async function revokeGrant(grantId: string): Promise<void> {
  // Tombstone first: a refresh racing this can't bring the grant back (audit 2, M1).
  await kv.set(grantRevokedKey(grantId), 1, { ex: GRANT_MAX_AGE_SEC + 24 * 60 * 60 });
  const g = await getGrant(grantId);
  await kv.del(grantKey(grantId));
  if (g) await kv.srem(grantsIndexKey(g.owner), grantId);
}

export async function listGrants(owner: string): Promise<Grant[]> {
  const ids = (await kv.smembers(grantsIndexKey(owner))) ?? [];
  const out: Grant[] = [];
  for (const id of ids) {
    const g = await getLiveGrant(id);
    if (g && g.owner === owner) out.push(g);
    else await kv.srem(grantsIndexKey(owner), id);
  }
  return out.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
}

/**
 * New connection for (owner, client). Any earlier connection of the same
 * client on this account is replaced, and beyond the per-account limit the
 * oldest connection is dropped, so reconnecting never locks the user out.
 */
export async function createGrant(owner: string, client: OAuthClient, clientLabel: string, keyFp: string): Promise<Grant> {
  const live = await listGrants(owner);
  for (const g of live) if (g.clientId === client.clientId) await revokeGrant(g.grantId);
  const remaining = live.filter(g => g.clientId !== client.clientId);
  while (remaining.length >= MAX_GRANTS_PER_OWNER) {
    const oldest = remaining.shift()!;
    await revokeGrant(oldest.grantId);
  }
  const created = nowMs();
  const grant: Grant = {
    grantId: "g_" + randomToken(16),
    owner,
    clientId: client.clientId,
    clientLabel,
    keyFp,
    createdAt: new Date(created).toISOString(),
    expiresAtMs: created + GRANT_MAX_AGE_SEC * 1000,
  };
  await kv.set(grantKey(grant.grantId), grant, { ex: GRANT_MAX_AGE_SEC });
  await kv.sadd(grantsIndexKey(owner), grant.grantId);
  return grant;
}

// ── tokens ──────────────────────────────────────────────────────────────

export interface IssuedTokens {
  accessToken: string;
  refreshToken: string;
  expiresIn: number;
}

export async function issueTokens(rec: TokenRecord, grant: Grant): Promise<IssuedTokens | null> {
  const left = secsLeft(grant);
  if (left <= 60) return null;
  const accessTtl = Math.min(ACCESS_TTL_SEC, left);
  const refreshTtl = Math.min(REFRESH_TTL_SEC, left);
  const accessToken = randomToken(32);
  const refreshToken = randomToken(32);
  await kv.set(accessKey(accessToken), rec, { ex: accessTtl });
  await kv.set(refreshKey(refreshToken), rec, { ex: refreshTtl });
  return { accessToken, refreshToken, expiresIn: accessTtl };
}

export type RefreshResult = TokenRecord | "reused" | "retry" | null;

/**
 * Redeem a refresh token (rotation). "retry" = the same token again within a
 * few seconds (a client retry: refused, connection kept). "reused" = an old
 * rotated token much later (theft signal: the connection is revoked).
 */
export async function takeRefreshToken(token: unknown): Promise<RefreshResult> {
  if (typeof token !== "string" || !TOKEN_RE.test(token)) return null;
  const rec = await kv.getdel<TokenRecord>(refreshKey(token));
  if (rec) {
    await kv.set(refreshUsedKey(token), { grantId: rec.grantId, usedAtMs: nowMs() }, { ex: REFRESH_TTL_SEC });
    return rec;
  }
  const used = await kv.get<{ grantId: string; usedAtMs: number }>(refreshUsedKey(token));
  if (used && typeof used.grantId === "string") {
    if (typeof used.usedAtMs === "number" && nowMs() - used.usedAtMs < REFRESH_REUSE_GRACE_SEC * 1000) return "retry";
    await revokeGrant(used.grantId);
    return "reused";
  }
  return null;
}

export interface VerifiedAccess {
  rec: TokenRecord;
  grant: Grant;
}

/** Access-token lookup for the MCP endpoint: valid only while its grant is live. */
export async function verifyAccessToken(token: unknown, resource: string): Promise<VerifiedAccess | null> {
  if (typeof token !== "string" || !TOKEN_RE.test(token)) return null;
  const rec = await kv.get<TokenRecord>(accessKey(token));
  if (!rec || rec.resource !== resource) return null;
  const grant = await getLiveGrant(rec.grantId);
  if (!grant || grant.owner !== rec.owner || grant.clientId !== rec.clientId) return null;
  return { rec, grant };
}

/** RFC 7009: find the record behind any of our tokens (for revocation). */
export async function grantForAnyToken(token: unknown): Promise<TokenRecord | null> {
  if (typeof token !== "string" || !TOKEN_RE.test(token)) return null;
  return (
    (await kv.get<TokenRecord>(accessKey(token))) ??
    (await kv.get<TokenRecord>(refreshKey(token))) ??
    null
  );
}
