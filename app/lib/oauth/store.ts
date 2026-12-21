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
import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";
import {
  ACCESS_TTL_SEC,
  CODE_TTL_SEC,
  CONSENT_TICKET_TTL_SEC,
  GRANT_MAX_AGE_SEC,
  KV_NS,
  MAX_GRANTS_PER_OWNER,
  REFRESH_REUSE_GRACE_SEC,
  REFRESH_TTL_SEC,
} from "./config";
import { randomToken, sha256Hex } from "./util";
import { parseClientMetadata } from "./validate";

const k = (s: string) => `${KV_NS}:${s}`;
const ticketKey = (t: string) => k(`ticket:${sha256Hex(t)}`);
const codeKey = (c: string) => k(`code:${sha256Hex(c)}`);
const codeUsedKey = (c: string) => k(`code_used:${sha256Hex(c)}`);
const grantKey = (id: string) => k(`grant:${id}`);
const grantRevokedKey = (id: string) => k(`grant_revoked:${id}`);
const grantsIndexKey = (owner: string) => k(`grants:${owner}`);
const accessKey = (t: string) => k(`at:${sha256Hex(t)}`);
const refreshKey = (t: string) => k(`rt:${sha256Hex(t)}`);
const refreshUsedKey = (t: string) => k(`rt_used:${sha256Hex(t)}`);
const refreshRetryKey = (t: string) => k(`rt_retry:${sha256Hex(t)}`);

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

/*
 * Stateless clients (audit round 3, M5). Registration is open to anyone, so a
 * stored client record protects nothing, and storing one let a flood of
 * registrations fill KV or use up a global cap. The client_id now carries its
 * own metadata. Every read runs it through the same validation as a fresh
 * registration, so a hand-made client_id gets exactly what registering would
 * have given it, and tightening the rules applies to old clients too. A random
 * part keeps two registrations with the same metadata apart (grants are
 * replaced per client).
 */
const CLIENT_PREFIX = "q402c2_";
const MAX_CLIENT_ID = 2048;

export async function registerClient(clientName: string, redirectUris: string[]): Promise<OAuthClient> {
  const createdAt = new Date().toISOString();
  const payload = { n: clientName, u: redirectUris, t: Math.floor(Date.parse(createdAt) / 1000), r: randomToken(9) };
  const clientId = CLIENT_PREFIX + Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
  if (clientId.length > MAX_CLIENT_ID) throw new Error("client metadata too large");
  return { clientId, clientName, redirectUris, createdAt };
}

export async function getClient(clientId: unknown): Promise<OAuthClient | null> {
  if (typeof clientId !== "string" || clientId.length > MAX_CLIENT_ID || !clientId.startsWith(CLIENT_PREFIX)) return null;
  const body = clientId.slice(CLIENT_PREFIX.length);
  if (!/^[A-Za-z0-9_-]+$/.test(body)) return null;
  let p: { n?: unknown; u?: unknown; t?: unknown; r?: unknown };
  try {
    p = JSON.parse(Buffer.from(body, "base64url").toString("utf8"));
  } catch {
    return null;
  }
  if (!p || typeof p !== "object" || typeof p.r !== "string") return null;
  if (typeof p.t !== "number" || !Number.isSafeInteger(p.t) || p.t <= 0 || p.t > 1e11) return null;
  const meta = parseClientMetadata({ redirect_uris: p.u, client_name: p.n });
  if (typeof meta === "string") return null;
  return { clientId, clientName: meta.clientName, redirectUris: meta.redirectUris, createdAt: new Date(p.t * 1000).toISOString() };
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
 * null: another connection of the same app finished at the same moment and won.
 */
export async function createGrant(owner: string, client: OAuthClient, clientLabel: string, keyFp: string): Promise<Grant | null> {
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
  // Two connections of the same app finishing together don't see each other
  // above. Whoever looks last keeps the newest and ends the rest.
  const same = (await listGrants(owner))
    .filter(g => g.clientId === client.clientId)
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.grantId.localeCompare(b.grantId));
  for (const g of same.slice(0, -1)) await revokeGrant(g.grantId);
  return same.at(-1)?.grantId === grant.grantId ? grant : null;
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

export type RefreshResult = TokenRecord | { retry: IssuedTokens } | "reused" | "retry" | null;

/*
 * Refresh retries (audit round 3, L6). The pair issued for a refresh token is
 * kept for a few seconds, sealed with a key derived from that refresh token,
 * so only someone presenting it can read the pair (a KV read leak can't). A
 * retry gets the SAME pair back instead of an error, so a thief who refreshes
 * first can't knock the real client off while keeping the connection.
 */
const sealKey = (refreshToken: string) => createHash("sha256").update(`q402-rt-retry|${refreshToken}`, "utf8").digest();

function seal(refreshToken: string, tokens: IssuedTokens): string {
  const iv = randomBytes(12);
  const c = createCipheriv("aes-256-gcm", sealKey(refreshToken), iv);
  const ct = Buffer.concat([c.update(JSON.stringify(tokens), "utf8"), c.final()]);
  return Buffer.concat([iv, c.getAuthTag(), ct]).toString("base64url");
}

function unseal(refreshToken: string, blob: string): IssuedTokens | null {
  try {
    const raw = Buffer.from(blob, "base64url");
    const d = createDecipheriv("aes-256-gcm", sealKey(refreshToken), raw.subarray(0, 12));
    d.setAuthTag(raw.subarray(12, 28));
    const t = JSON.parse(Buffer.concat([d.update(raw.subarray(28)), d.final()]).toString("utf8")) as IssuedTokens;
    return typeof t.accessToken === "string" && typeof t.refreshToken === "string" ? t : null;
  } catch {
    return null;
  }
}

/** After a successful rotation: remember the new pair for a quick retry of the old token. */
export async function rememberRotation(oldRefreshToken: string, tokens: IssuedTokens): Promise<void> {
  try {
    await kv.set(refreshRetryKey(oldRefreshToken), seal(oldRefreshToken, tokens), { ex: REFRESH_REUSE_GRACE_SEC });
  } catch {
    // Best effort: without it a quick retry is refused, the new pair still works.
  }
}

/**
 * Redeem a refresh token (rotation). { retry } = the same token again within
 * a few seconds: the pair it already got. "retry" = a retry whose pair isn't
 * available (refused, connection kept). "reused" = an old rotated token later
 * on (theft signal: the connection is revoked).
 */
export async function takeRefreshToken(token: unknown, clientId?: string): Promise<RefreshResult> {
  if (typeof token !== "string" || !TOKEN_RE.test(token)) return null;
  const rec = await kv.getdel<TokenRecord>(refreshKey(token));
  if (rec) {
    await kv.set(refreshUsedKey(token), { grantId: rec.grantId, clientId: rec.clientId, usedAtMs: nowMs() }, { ex: REFRESH_TTL_SEC });
    return rec;
  }
  const used = await kv.get<{ grantId: string; clientId?: string; usedAtMs: number }>(refreshUsedKey(token));
  if (used && typeof used.grantId === "string") {
    // Another client presenting this token: treat as theft, like the normal path does.
    if (clientId !== undefined && used.clientId !== clientId) {
      await revokeGrant(used.grantId);
      return "reused";
    }
    if (typeof used.usedAtMs === "number" && nowMs() - used.usedAtMs < REFRESH_REUSE_GRACE_SEC * 1000) {
      // The first request may still be rotating: give it a moment to save the pair.
      let pair: IssuedTokens | null = null;
      for (let i = 0; i < 4 && !pair; i++) {
        const blob = await kv.get<string>(refreshRetryKey(token));
        pair = typeof blob === "string" ? unseal(token, blob) : null;
        if (!pair && i < 3) await new Promise(r => setTimeout(r, 400));
      }
      // Only while the grant is still live: a revoke in between wins.
      if (pair && (await getLiveGrant(used.grantId))) return { retry: pair };
      return "retry";
    }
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
