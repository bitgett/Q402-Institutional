/**
 * KV storage for the OAuth server.
 *
 * Every secret (consent ticket, authorization code, access token, refresh
 * token) is stored ONLY under its SHA-256, so a KV read leak does not leak
 * usable credentials. One-time values (tickets, codes, refresh tokens) are
 * taken with GETDEL, which is atomic in Redis: two concurrent redemptions of
 * the same value can never both succeed.
 *
 * A token is only valid while its grant exists. Revoking a grant (user
 * disconnect, refresh-token reuse) therefore kills every token minted under
 * it on the next request, without having to enumerate tokens.
 */

import { kv } from "@vercel/kv";
import {
  ACCESS_TTL_SEC,
  CLIENT_TTL_SEC,
  CODE_TTL_SEC,
  CONSENT_TICKET_TTL_SEC,
  MAX_GRANTS_PER_OWNER,
  REFRESH_TTL_SEC,
} from "./config";
import { randomToken, sha256Hex } from "./util";

const clientKey = (id: string) => `oauth:client:${id}`;
const ticketKey = (t: string) => `oauth:ticket:${sha256Hex(t)}`;
const codeKey = (c: string) => `oauth:code:${sha256Hex(c)}`;
const grantKey = (id: string) => `oauth:grant:${id}`;
const grantsIndexKey = (owner: string) => `oauth:grants:${owner}`;
const accessKey = (t: string) => `oauth:at:${sha256Hex(t)}`;
const refreshKey = (t: string) => `oauth:rt:${sha256Hex(t)}`;
const refreshUsedKey = (t: string) => `oauth:rt_used:${sha256Hex(t)}`;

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
  clientName: string;
  createdAt: string;
}

export interface TokenRecord {
  grantId: string;
  owner: string;
  clientId: string;
  scope: string;
  resource: string;
}

// ── clients ────────────────────────────────────────────────────────────

export async function registerClient(clientName: string, redirectUris: string[]): Promise<OAuthClient> {
  const client: OAuthClient = {
    clientId: "q402c_" + randomToken(16),
    clientName,
    redirectUris,
    createdAt: new Date().toISOString(),
  };
  await kv.set(clientKey(client.clientId), client, { ex: CLIENT_TTL_SEC });
  return client;
}

export async function getClient(clientId: unknown): Promise<OAuthClient | null> {
  if (typeof clientId !== "string" || !/^q402c_[A-Za-z0-9_-]{22}$/.test(clientId)) return null;
  return (await kv.get<OAuthClient>(clientKey(clientId))) ?? null;
}

// ── consent tickets (one per rendered consent screen) ───────────────────

export async function createTicket(t: ConsentTicket): Promise<string> {
  const ticket = randomToken(32);
  await kv.set(ticketKey(ticket), t, { ex: CONSENT_TICKET_TTL_SEC });
  return ticket;
}

export async function takeTicket(ticket: unknown): Promise<ConsentTicket | null> {
  if (typeof ticket !== "string" || !/^[A-Za-z0-9_-]{43}$/.test(ticket)) return null;
  return (await kv.getdel<ConsentTicket>(ticketKey(ticket))) ?? null;
}

// ── authorization codes ─────────────────────────────────────────────────

export async function createCode(c: AuthCode): Promise<string> {
  const code = randomToken(32);
  await kv.set(codeKey(code), c, { ex: CODE_TTL_SEC });
  return code;
}

export async function takeCode(code: unknown): Promise<AuthCode | null> {
  if (typeof code !== "string" || !/^[A-Za-z0-9_-]{43}$/.test(code)) return null;
  return (await kv.getdel<AuthCode>(codeKey(code))) ?? null;
}

// ── grants ──────────────────────────────────────────────────────────────

export async function createGrant(owner: string, client: OAuthClient): Promise<Grant> {
  const existing = (await kv.smembers(grantsIndexKey(owner))) ?? [];
  if (existing.length >= MAX_GRANTS_PER_OWNER) {
    // Drop index entries whose grant is gone before refusing.
    const alive: string[] = [];
    for (const id of existing) {
      if (await kv.get(grantKey(id))) alive.push(id);
      else await kv.srem(grantsIndexKey(owner), id);
    }
    if (alive.length >= MAX_GRANTS_PER_OWNER) throw new Error("TOO_MANY_GRANTS");
  }
  const grant: Grant = {
    grantId: "g_" + randomToken(16),
    owner,
    clientId: client.clientId,
    clientName: client.clientName,
    createdAt: new Date().toISOString(),
  };
  await kv.set(grantKey(grant.grantId), grant, { ex: REFRESH_TTL_SEC });
  await kv.sadd(grantsIndexKey(owner), grant.grantId);
  return grant;
}

export async function getGrant(grantId: string): Promise<Grant | null> {
  return (await kv.get<Grant>(grantKey(grantId))) ?? null;
}

export async function revokeGrant(grantId: string): Promise<void> {
  const g = await getGrant(grantId);
  await kv.del(grantKey(grantId));
  if (g) await kv.srem(grantsIndexKey(g.owner), grantId);
}

export async function listGrants(owner: string): Promise<Grant[]> {
  const ids = (await kv.smembers(grantsIndexKey(owner))) ?? [];
  const out: Grant[] = [];
  for (const id of ids) {
    const g = await getGrant(id);
    if (g && g.owner === owner) out.push(g);
  }
  return out;
}

// ── tokens ──────────────────────────────────────────────────────────────

export interface IssuedTokens {
  accessToken: string;
  refreshToken: string;
  expiresIn: number;
}

export async function issueTokens(rec: TokenRecord): Promise<IssuedTokens> {
  const accessToken = randomToken(32);
  const refreshToken = randomToken(32);
  await kv.set(accessKey(accessToken), rec, { ex: ACCESS_TTL_SEC });
  await kv.set(refreshKey(refreshToken), rec, { ex: REFRESH_TTL_SEC });
  // Keep the grant alive as long as its newest refresh token.
  const g = await getGrant(rec.grantId);
  if (g) await kv.set(grantKey(g.grantId), g, { ex: REFRESH_TTL_SEC });
  return { accessToken, refreshToken, expiresIn: ACCESS_TTL_SEC };
}

/**
 * Redeem a refresh token (rotation). Returns the record, "reused" when the
 * token was already rotated (theft signal: caller revokes the grant), or
 * null when unknown/expired.
 */
export async function takeRefreshToken(token: unknown): Promise<TokenRecord | "reused" | null> {
  if (typeof token !== "string" || !/^[A-Za-z0-9_-]{43}$/.test(token)) return null;
  const rec = await kv.getdel<TokenRecord>(refreshKey(token));
  if (rec) {
    await kv.set(refreshUsedKey(token), rec.grantId, { ex: REFRESH_TTL_SEC });
    return rec;
  }
  const usedFor = await kv.get<string>(refreshUsedKey(token));
  if (usedFor) {
    await revokeGrant(usedFor);
    return "reused";
  }
  return null;
}

/** Access-token lookup for the MCP endpoint: valid only while its grant lives. */
export async function verifyAccessToken(token: unknown, resource: string): Promise<TokenRecord | null> {
  if (typeof token !== "string" || !/^[A-Za-z0-9_-]{43}$/.test(token)) return null;
  const rec = await kv.get<TokenRecord>(accessKey(token));
  if (!rec || rec.resource !== resource) return null;
  const g = await getGrant(rec.grantId);
  if (!g || g.owner !== rec.owner || g.clientId !== rec.clientId) return null;
  return rec;
}

/** RFC 7009: find the grant behind any of our tokens (for revocation). */
export async function grantForAnyToken(token: unknown): Promise<TokenRecord | null> {
  if (typeof token !== "string" || !/^[A-Za-z0-9_-]{43}$/.test(token)) return null;
  return (
    (await kv.get<TokenRecord>(accessKey(token))) ??
    (await kv.get<TokenRecord>(refreshKey(token))) ??
    null
  );
}
