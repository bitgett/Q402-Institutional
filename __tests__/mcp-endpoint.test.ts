/**
 * /api/mcp endpoint — end-to-end security tests (sign-in → consent → token → MCP).
 *
 * O-1  Metadata: S256 only, public clients only, endpoints on the issuer.
 * O-2  Registration rejects unsafe redirect URIs and secrets-based clients.
 * O-3  Unknown client / unregistered redirect_uri → error page, NEVER a redirect.
 * O-4  PKCE (S256) mandatory; bad scope/resource reported to the client.
 * O-5  Not signed in → sign-in page + same-origin return cookie only.
 * O-6  Consent screen escapes the app name (no XSS) and needs a live key.
 * O-7  Consent POST: single-use ticket, same browser session, same account.
 * O-8  Code exchange: PKCE verified, code single-use (also concurrently),
 *      bound to client_id + redirect_uri; no API key in any response.
 * O-9  Refresh rotation; reuse of a rotated token revokes the connection.
 * O-10 Revocation and cross-account isolation of access tokens.
 * O-11 safeOAuthReturnPath rejects every off-site / off-path value.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { createHash, randomBytes } from "node:crypto";

// ── in-memory KV with atomic GETDEL ─────────────────────────────────────
const store = new Map<string, unknown>();
const sets = new Map<string, Set<string>>();
const kvMock = vi.hoisted(() => ({
  get: vi.fn(),
  set: vi.fn(),
  del: vi.fn(),
  getdel: vi.fn(),
  sadd: vi.fn(),
  srem: vi.fn(),
  smembers: vi.fn(),
  expire: vi.fn(),
}));
vi.mock("@vercel/kv", () => ({ kv: kvMock }));
vi.mock("@/app/lib/ratelimit", () => ({ rateLimit: async () => true, getClientIP: () => "203.0.113.9" }));

const subs = new Map<string, { apiKey: string }>();
const keyRecs = new Map<string, { address: string; active: boolean; plan: string; createdAt: string; isSandbox?: boolean }>();
vi.mock("@/app/lib/db", () => ({
  getSubscription: async (a: string) => subs.get(a) ?? null,
  getApiKeyRecord: async (k: string) => keyRecs.get(k) ?? null,
}));

import { NextRequest } from "next/server";
import { GET as asMeta } from "@/app/.well-known/oauth-authorization-server/route";
import { GET as prMeta } from "@/app/.well-known/oauth-protected-resource/api/mcp/route";
import { POST as register } from "@/app/oauth/register/route";
import { GET as authorizeGet, POST as authorizePost } from "@/app/oauth/authorize/route";
import { POST as token } from "@/app/oauth/token/route";
import { POST as revoke } from "@/app/oauth/revoke/route";
import { POST as mcpPost } from "@/app/api/mcp/route";
import { verifyAccessToken } from "@/app/lib/oauth/store";
import { MCP_RESOURCE, OAUTH_ISSUER } from "@/app/lib/oauth/config";
import { safeOAuthReturnPath } from "@/app/lib/oauth/validate";

const ORIGIN = "https://q402.quackai.ai";
const REDIRECT = "https://claude.ai/api/mcp/auth_callback";
const ALICE = "0x" + "a1".repeat(20);
const BOB = "0x" + "b2".repeat(20);
const ALICE_KEY = "q402_live_alice_" + "x".repeat(20);
const BOB_KEY = "q402_live_bob_" + "y".repeat(20);

function sid(): string { return randomBytes(32).toString("hex"); }
function signIn(owner: string, email: string): string {
  const s = sid();
  store.set(`session:${s}`, { email, address: owner, createdAt: new Date(Date.now()).toISOString(), expiresAt: "2099-01-01T00:00:00Z" });
  store.set(`wallet_email_link:${owner}`, email);
  store.set(`email_to_wallet:${email}`, owner);
  return s;
}
function pkce() {
  const verifier = randomBytes(32).toString("base64url");
  const challenge = createHash("sha256").update(verifier).digest("base64url");
  return { verifier, challenge };
}
function req(url: string, init: { method?: string; body?: string; ctype?: string; cookie?: string; origin?: string | null } = {}) {
  const headers: Record<string, string> = {};
  if ((init.method ?? "GET") === "POST" && init.origin !== null) headers["origin"] = init.origin ?? ORIGIN;
  if (init.ctype) headers["content-type"] = init.ctype;
  if (init.cookie) headers["cookie"] = init.cookie;
  return new NextRequest(url, { method: init.method ?? "GET", body: init.body, headers });
}
async function registerClient(redirects = [REDIRECT], name = "Claude") {
  const r = await register(req(`${ORIGIN}/oauth/register`, { method: "POST", ctype: "application/json", body: JSON.stringify({ client_name: name, redirect_uris: redirects }) }));
  return { status: r.status, body: await r.json() };
}
function authorizeUrl(clientId: string, challenge: string, extra: Record<string, string> = {}) {
  const p = new URLSearchParams({ response_type: "code", client_id: clientId, redirect_uri: REDIRECT, code_challenge: challenge, code_challenge_method: "S256", state: "st-123", scope: "q402", resource: MCP_RESOURCE, ...extra });
  return `${ORIGIN}/oauth/authorize?${p}`;
}
function ticketFrom(html: string): string {
  const m = html.match(/name="ticket" value="([^"]+)"/);
  if (!m) throw new Error("no ticket in consent page");
  return m[1]!;
}
function codeFrom(html: string): URL {
  const m = html.match(/url=([^"]+)"/);
  if (!m) throw new Error("no hand-back url");
  return new URL(m[1]!.replace(/&amp;/g, "&"));
}
async function consentAndApprove(cookieSid: string, clientId: string, challenge: string) {
  const g = await authorizeGet(req(authorizeUrl(clientId, challenge), { cookie: `q402_sid=${cookieSid}` }));
  const t = ticketFrom(await g.text());
  const pst = await authorizePost(req(`${ORIGIN}/oauth/authorize`, { method: "POST", ctype: "application/x-www-form-urlencoded", body: `ticket=${t}&decision=approve`, cookie: `q402_sid=${cookieSid}` }));
  return codeFrom(await pst.text());
}
async function exchange(clientId: string, code: string, verifier: string, redirect = REDIRECT) {
  const body = new URLSearchParams({ grant_type: "authorization_code", client_id: clientId, code, code_verifier: verifier, redirect_uri: redirect, resource: MCP_RESOURCE }).toString();
  const r = await token(req(`${ORIGIN}/oauth/token`, { method: "POST", ctype: "application/x-www-form-urlencoded", body }));
  return { status: r.status, body: await r.json() };
}
async function fullFlow(owner = ALICE, email = "alice@example.com") {
  const s = signIn(owner, email);
  const { body: c } = await registerClient();
  const { verifier, challenge } = pkce();
  const back = await consentAndApprove(s, c.client_id, challenge);
  const ex = await exchange(c.client_id, back.searchParams.get("code")!, verifier);
  return { clientId: c.client_id, tokens: ex.body, sid: s };
}

beforeEach(() => {
  store.clear(); sets.clear(); subs.clear(); keyRecs.clear();
  kvMock.get.mockImplementation(async (k: string) => (store.has(k) ? structuredClone(store.get(k)) : null));
  kvMock.set.mockImplementation(async (k: string, v: unknown, o?: { nx?: boolean }) => {
    if (o?.nx && store.has(k)) return null;
    store.set(k, structuredClone(v)); return "OK";
  });
  kvMock.del.mockImplementation(async (k: string) => (store.delete(k) ? 1 : 0));
  kvMock.getdel.mockImplementation(async (k: string) => {
    if (!store.has(k)) return null;
    const v = store.get(k); store.delete(k); return structuredClone(v);
  });
  kvMock.sadd.mockImplementation(async (k: string, m: string) => { const s = sets.get(k) ?? new Set(); s.add(m); sets.set(k, s); return 1; });
  kvMock.srem.mockImplementation(async (k: string, m: string) => (sets.get(k)?.delete(m) ? 1 : 0));
  kvMock.smembers.mockImplementation(async (k: string) => [...(sets.get(k) ?? [])]);
  kvMock.expire.mockImplementation(async (k: string) => (store.has(k) ? 1 : 0));
  subs.set(ALICE, { apiKey: ALICE_KEY }); keyRecs.set(ALICE_KEY, { address: ALICE, active: true, plan: "multichain", createdAt: "x" });
  subs.set(BOB, { apiKey: BOB_KEY }); keyRecs.set(BOB_KEY, { address: BOB, active: true, plan: "multichain", createdAt: "x" });
});


function mcpReq(accessToken: string | null, method: string, params: unknown, id = 1) {
  const headers: Record<string, string> = {
    "content-type": "application/json",
    accept: "application/json, text/event-stream",
    "mcp-protocol-version": "2025-06-18",
  };
  if (accessToken !== null) headers.authorization = `Bearer ${accessToken}`;
  return new NextRequest(`${ORIGIN}/api/mcp`, { method: "POST", headers, body: JSON.stringify({ jsonrpc: "2.0", id, method, params }) });
}

describe("E-1 no token / bad token", () => {
  it("401 with the protected-resource pointer", async () => {
    const r = await mcpPost(mcpReq(null, "tools/list", {}));
    expect(r.status).toBe(401);
    expect(r.headers.get("www-authenticate")).toContain(`resource_metadata="${OAUTH_ISSUER}/.well-known/oauth-protected-resource/api/mcp"`);
    const bad = await mcpPost(mcpReq("A".repeat(43), "tools/list", {}));
    expect(bad.status).toBe(401);
    expect(bad.headers.get("www-authenticate")).toContain('error="invalid_token"');
  });
});

describe("E-2 valid token", () => {
  it("lists only the remote tools", async () => {
    const { tokens } = await fullFlow();
    const r = await mcpPost(mcpReq(tokens.access_token, "tools/list", {}));
    expect(r.status).toBe(200);
    const body = await r.json();
    const names: string[] = body.result.tools.map((t: { name: string }) => t.name);
    expect(names).toContain("q402_pay");
    expect(names).not.toContain("q402_doctor");
    expect(names).not.toContain("q402_escrow_lock");
    expect(JSON.stringify(body)).not.toContain(ALICE_KEY);
  });
});

describe("E-3 each token uses its own account key upstream", () => {
  it("Alice's and Bob's calls carry only their own keys", async () => {
    const a = await fullFlow(ALICE, "alice@example.com");
    const b = await fullFlow(BOB, "bob@example.com");
    const seen: Array<{ who: string; key: string }> = [];
    const real = globalThis.fetch;
    let who = "";
    globalThis.fetch = (async (_u: unknown, init?: RequestInit) => {
      const s = String(init?.body ?? "") + JSON.stringify(init?.headers ?? {});
      seen.push({ who, key: (s.match(/q402_live_[A-Za-z0-9_]+/) ?? ["none"])[0] });
      return new Response(JSON.stringify({ error: "stub" }), { status: 400, headers: { "content-type": "application/json" } });
    }) as typeof fetch;
    try {
      who = "alice"; await (await mcpPost(mcpReq(a.tokens.access_token, "tools/call", { name: "q402_agentic_info", arguments: {} }))).text();
      who = "bob"; await (await mcpPost(mcpReq(b.tokens.access_token, "tools/call", { name: "q402_agentic_info", arguments: {} }))).text();
    } finally { globalThis.fetch = real; }
    expect(seen.filter(s => s.who === "alice").every(s => s.key === ALICE_KEY)).toBe(true);
    expect(seen.filter(s => s.who === "bob").every(s => s.key === BOB_KEY)).toBe(true);
    expect(seen.length).toBeGreaterThanOrEqual(2);
  });
});

describe("E-4 revoked connection / deactivated key", () => {
  it("revoked token → 401; deactivated key → 403", async () => {
    const { tokens } = await fullFlow();
    await revoke(req(`${ORIGIN}/oauth/revoke`, { method: "POST", ctype: "application/x-www-form-urlencoded", body: `token=${tokens.access_token}` }));
    expect((await mcpPost(mcpReq(tokens.access_token, "tools/list", {}))).status).toBe(401);
    const b = await fullFlow(BOB, "bob@example.com");
    keyRecs.set(BOB_KEY, { address: BOB, active: false, plan: "multichain", createdAt: "x" });
    expect((await mcpPost(mcpReq(b.tokens.access_token, "tools/list", {}))).status).toBe(403);
  });
});

describe("E-5 consent store is per connection and single-use", () => {
  it("a preview token from one connection can't be confirmed in another", async () => {
    const { consentBackendFor } = await import("@/app/lib/oauth/mcp-consent");
    const one = consentBackendFor("g_one"), two = consentBackendFor("g_two");
    await one.put("ct_" + "a".repeat(32), { intentHash: "0x1", issuedAt: new Date().toISOString() }, 60);
    expect(await two.get("ct_" + "a".repeat(32))).toBeNull();
    expect(await one.claim("ct_" + "a".repeat(32), 60)).toBe(true);
    expect(await one.claim("ct_" + "a".repeat(32), 60)).toBe(false);
  });
});

describe("E-6 (audit 2 H5) generic fetch is not reachable remotely", () => {
  it("q402_x402_fetch is refused at /api/mcp", async () => {
    const { tokens } = await fullFlow();
    const r = await mcpPost(mcpReq(tokens.access_token, "tools/call", { name: "q402_x402_fetch", arguments: { url: "http://169.254.169.254/" } }));
    const body = await r.json();
    expect(body.result.isError).toBe(true);
    expect(JSON.stringify(body)).toContain("not available on the remote");
  });
});

describe("E-7 key rotation ends the connection at /api/mcp", () => {
  it("401 after the key changes", async () => {
    const { tokens } = await fullFlow();
    const NEW = "q402_live_alice_new_" + "n".repeat(16);
    subs.set(ALICE, { apiKey: NEW }); keyRecs.set(NEW, { address: ALICE, active: true, plan: "multichain", createdAt: "x" });
    expect((await mcpPost(mcpReq(tokens.access_token, "tools/list", {}))).status).toBe(401);
  });
});

describe("E-8 lower-case bearer accepted", () => {
  it("bearer scheme is case-insensitive", async () => {
    const { tokens } = await fullFlow();
    const r = mcpReq(null, "tools/list", {});
    const h = new Headers(r.headers); h.set("authorization", `bearer ${tokens.access_token}`);
    const res = await mcpPost(new NextRequest(r.url, { method: "POST", headers: h, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} }) }));
    expect(res.status).toBe(200);
  });
});
