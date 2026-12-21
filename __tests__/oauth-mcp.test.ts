/**
 * OAuth server for the remote MCP endpoint — security tests.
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
  store.set(`session:${s}`, { email, address: owner, createdAt: "2026-12-21T00:00:00Z", expiresAt: "2027-01-21T00:00:00Z" });
  return s;
}
function pkce() {
  const verifier = randomBytes(32).toString("base64url");
  const challenge = createHash("sha256").update(verifier).digest("base64url");
  return { verifier, challenge };
}
function req(url: string, init: { method?: string; body?: string; ctype?: string; cookie?: string } = {}) {
  const headers: Record<string, string> = {};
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
  subs.set(ALICE, { apiKey: ALICE_KEY }); keyRecs.set(ALICE_KEY, { address: ALICE, active: true, plan: "multichain", createdAt: "x" });
  subs.set(BOB, { apiKey: BOB_KEY }); keyRecs.set(BOB_KEY, { address: BOB, active: true, plan: "multichain", createdAt: "x" });
});

describe("O-1 metadata", () => {
  it("advertises S256-only public clients on the issuer", async () => {
    const m = await (await asMeta()).json();
    expect(m.issuer).toBe(OAUTH_ISSUER);
    expect(m.code_challenge_methods_supported).toEqual(["S256"]);
    expect(m.token_endpoint_auth_methods_supported).toEqual(["none"]);
    expect(m.authorization_endpoint.startsWith(OAUTH_ISSUER + "/")).toBe(true);
    const r = await (await prMeta()).json();
    expect(r.resource).toBe(MCP_RESOURCE);
    expect(r.authorization_servers).toEqual([OAUTH_ISSUER]);
  });
});

describe("O-2 registration", () => {
  it.each([
    ["http non-loopback", "http://evil.example/cb"],
    ["fragment", "https://claude.ai/cb#x"],
    ["credentials", "https://u:p@claude.ai/cb"],
    ["custom scheme", "javascript:alert(1)"],
    ["data", "data:text/html,hi"],
  ])("rejects %s", async (_n, uri) => {
    const r = await registerClient([uri]);
    expect(r.status).toBe(400);
  });
  it("rejects confidential clients and too many redirects", async () => {
    const r1 = await register(req(`${ORIGIN}/oauth/register`, { method: "POST", ctype: "application/json", body: JSON.stringify({ redirect_uris: [REDIRECT], token_endpoint_auth_method: "client_secret_basic" }) }));
    expect(r1.status).toBe(400);
    const r2 = await registerClient(Array.from({ length: 6 }, (_, i) => `https://a${i}.example/cb`));
    expect(r2.status).toBe(400);
  });
  it("accepts https and loopback, returns no secret", async () => {
    const r = await registerClient([REDIRECT, "http://127.0.0.1:33418/callback", "http://localhost:6274/cb"]);
    expect(r.status).toBe(201);
    expect(r.body.client_id).toMatch(/^q402c_/);
    expect(r.body.client_secret).toBeUndefined();
  });
});

describe("O-3 no open redirect", () => {
  it("unknown client → error page, no Location", async () => {
    const { challenge } = pkce();
    const r = await authorizeGet(req(authorizeUrl("q402c_" + "A".repeat(22), challenge)));
    expect(r.status).toBe(400);
    expect(r.headers.get("location")).toBeNull();
  });
  it("redirect_uri not registered → error page, no Location", async () => {
    const { body: c } = await registerClient();
    const { challenge } = pkce();
    const r = await authorizeGet(req(authorizeUrl(c.client_id, challenge, { redirect_uri: "https://evil.example/cb" })));
    expect(r.status).toBe(400);
    expect(r.headers.get("location")).toBeNull();
  });
});

describe("O-4 request shape", () => {
  it.each([
    [{ code_challenge_method: "plain" }, "invalid_request"],
    [{ code_challenge: "short" }, "invalid_request"],
    [{ scope: "q402 admin" }, "invalid_scope"],
    [{ resource: "https://evil.example/mcp" }, "invalid_target"],
    [{ response_type: "token" }, "unsupported_response_type"],
  ])("%j → %s at the client's redirect_uri", async (extra, err) => {
    const { body: c } = await registerClient();
    const { challenge } = pkce();
    const r = await authorizeGet(req(authorizeUrl(c.client_id, challenge, extra as Record<string, string>)));
    expect(r.status).toBe(302);
    const loc = new URL(r.headers.get("location")!);
    expect(loc.origin + loc.pathname).toBe(REDIRECT);
    expect(loc.searchParams.get("error")).toBe(err);
    expect(loc.searchParams.get("state")).toBe("st-123");
  });
});

describe("O-5 sign-in round trip", () => {
  it("not signed in → sign-in page and a same-origin return cookie", async () => {
    const { body: c } = await registerClient();
    const { challenge } = pkce();
    const r = await authorizeGet(req(authorizeUrl(c.client_id, challenge)));
    expect(r.status).toBe(200);
    const ck = r.cookies.get("q402_oauth_return");
    expect(ck?.value.startsWith("/oauth/authorize?")).toBe(true);
    expect(ck?.httpOnly).toBe(true);
  });
});

describe("O-6 consent screen", () => {
  it("escapes a hostile app name", async () => {
    const s = signIn(ALICE, "alice@example.com");
    const { body: c } = await registerClient([REDIRECT], `<img src=x onerror=alert(1)>"Claude`);
    const { challenge } = pkce();
    const html = await (await authorizeGet(req(authorizeUrl(c.client_id, challenge), { cookie: `q402_sid=${s}` }))).text();
    expect(html).not.toContain("<img src=x");
    expect(html).toContain("&lt;img src=x onerror=alert(1)&gt;");
  });
  it("account without an active live key cannot connect", async () => {
    keyRecs.set(ALICE_KEY, { address: ALICE, active: false, plan: "multichain", createdAt: "x" });
    const s = signIn(ALICE, "alice@example.com");
    const { body: c } = await registerClient();
    const { challenge } = pkce();
    const html = await (await authorizeGet(req(authorizeUrl(c.client_id, challenge), { cookie: `q402_sid=${s}` }))).text();
    expect(html).toContain("No active API key");
    expect(html).not.toContain('name="ticket"');
  });
});

describe("O-7 consent POST", () => {
  it("rejects a ticket submitted from another session, and tickets are single-use", async () => {
    const victim = signIn(ALICE, "alice@example.com");
    const attacker = signIn(BOB, "bob@example.com");
    const { body: c } = await registerClient();
    const { challenge } = pkce();
    const html = await (await authorizeGet(req(authorizeUrl(c.client_id, challenge), { cookie: `q402_sid=${victim}` }))).text();
    const t = ticketFrom(html);
    const stolen = await authorizePost(req(`${ORIGIN}/oauth/authorize`, { method: "POST", ctype: "application/x-www-form-urlencoded", body: `ticket=${t}&decision=approve`, cookie: `q402_sid=${attacker}` }));
    expect(stolen.status).toBe(403);
    const again = await authorizePost(req(`${ORIGIN}/oauth/authorize`, { method: "POST", ctype: "application/x-www-form-urlencoded", body: `ticket=${t}&decision=approve`, cookie: `q402_sid=${victim}` }));
    expect(await again.text()).toContain("expired");
  });
  it("deny → access_denied with state", async () => {
    const s = signIn(ALICE, "alice@example.com");
    const { body: c } = await registerClient();
    const { challenge } = pkce();
    const t = ticketFrom(await (await authorizeGet(req(authorizeUrl(c.client_id, challenge), { cookie: `q402_sid=${s}` }))).text());
    const r = await authorizePost(req(`${ORIGIN}/oauth/authorize`, { method: "POST", ctype: "application/x-www-form-urlencoded", body: `ticket=${t}&decision=deny`, cookie: `q402_sid=${s}` }));
    const u = codeFrom(await r.text());
    expect(u.searchParams.get("error")).toBe("access_denied");
    expect(u.searchParams.get("code")).toBeNull();
  });
});

describe("O-8 code exchange", () => {
  it("PKCE, single use, client/redirect binding, no API key in output", async () => {
    const s = signIn(ALICE, "alice@example.com");
    const { body: c } = await registerClient([REDIRECT, "https://other.example/cb"]);
    const { verifier, challenge } = pkce();
    const back = await consentAndApprove(s, c.client_id, challenge);
    expect(back.searchParams.get("state")).toBe("st-123");
    expect(back.searchParams.get("iss")).toBe(OAUTH_ISSUER);
    const code = back.searchParams.get("code")!;

    const wrongVerifier = await exchange(c.client_id, code, pkce().verifier);
    expect(wrongVerifier.body.error).toBe("invalid_grant");
    // the failed attempt burned the code
    const afterBurn = await exchange(c.client_id, code, verifier);
    expect(afterBurn.body.error).toBe("invalid_grant");

    const back2 = await consentAndApprove(s, c.client_id, challenge);
    const wrongRedirect = await exchange(c.client_id, back2.searchParams.get("code")!, verifier, "https://other.example/cb");
    expect(wrongRedirect.body.error).toBe("invalid_grant");

    const back3 = await consentAndApprove(s, c.client_id, challenge);
    const ok = await exchange(c.client_id, back3.searchParams.get("code")!, verifier);
    expect(ok.status).toBe(200);
    expect(ok.body.token_type).toBe("Bearer");
    expect(JSON.stringify(ok.body)).not.toContain("q402_live_");
    expect(await verifyAccessToken(ok.body.access_token, MCP_RESOURCE)).toMatchObject({ owner: ALICE });
  });
  it("two simultaneous exchanges of one code: exactly one succeeds", async () => {
    const s = signIn(ALICE, "alice@example.com");
    const { body: c } = await registerClient();
    const { verifier, challenge } = pkce();
    const code = (await consentAndApprove(s, c.client_id, challenge)).searchParams.get("code")!;
    const rs = await Promise.all(Array.from({ length: 8 }, () => exchange(c.client_id, code, verifier)));
    expect(rs.filter(r => r.status === 200).length).toBe(1);
  });
});

describe("O-9 refresh rotation", () => {
  it("rotates once; replaying an old refresh token revokes the connection", async () => {
    const { clientId, tokens } = await fullFlow();
    const refresh = (rt: string) => token(req(`${ORIGIN}/oauth/token`, { method: "POST", ctype: "application/x-www-form-urlencoded", body: new URLSearchParams({ grant_type: "refresh_token", refresh_token: rt, client_id: clientId }).toString() })).then(r => r.json());
    const r1 = await refresh(tokens.refresh_token);
    expect(r1.access_token).toBeTruthy();
    const replay = await refresh(tokens.refresh_token);
    expect(replay.error).toBe("invalid_grant");
    expect(await verifyAccessToken(r1.access_token, MCP_RESOURCE)).toBeNull();
    const r2 = await refresh(r1.refresh_token);
    expect(r2.error).toBe("invalid_grant");
  });
  it("a refresh token presented by another client revokes the connection", async () => {
    const { tokens } = await fullFlow();
    const { body: other } = await registerClient();
    const r = await (await token(req(`${ORIGIN}/oauth/token`, { method: "POST", ctype: "application/x-www-form-urlencoded", body: new URLSearchParams({ grant_type: "refresh_token", refresh_token: tokens.refresh_token, client_id: other.client_id }).toString() }))).json();
    expect(r.error).toBe("invalid_grant");
    expect(await verifyAccessToken(tokens.access_token, MCP_RESOURCE)).toBeNull();
  });
});

describe("O-10 revocation and isolation", () => {
  it("revoking the access token ends the connection", async () => {
    const { tokens } = await fullFlow();
    await revoke(req(`${ORIGIN}/oauth/revoke`, { method: "POST", ctype: "application/x-www-form-urlencoded", body: `token=${tokens.access_token}` }));
    expect(await verifyAccessToken(tokens.access_token, MCP_RESOURCE)).toBeNull();
  });
  it("tokens are bound to their own account and resource", async () => {
    const a = await fullFlow(ALICE, "alice@example.com");
    const b = await fullFlow(BOB, "bob@example.com");
    expect((await verifyAccessToken(a.tokens.access_token, MCP_RESOURCE))?.owner).toBe(ALICE);
    expect((await verifyAccessToken(b.tokens.access_token, MCP_RESOURCE))?.owner).toBe(BOB);
    expect(await verifyAccessToken(a.tokens.access_token, "https://evil.example/mcp")).toBeNull();
    expect(await verifyAccessToken("garbage", MCP_RESOURCE)).toBeNull();
  });
  it("a deactivated key blocks new tokens on refresh", async () => {
    const { clientId, tokens } = await fullFlow();
    keyRecs.set(ALICE_KEY, { address: ALICE, active: false, plan: "multichain", createdAt: "x" });
    const r = await (await token(req(`${ORIGIN}/oauth/token`, { method: "POST", ctype: "application/x-www-form-urlencoded", body: new URLSearchParams({ grant_type: "refresh_token", refresh_token: tokens.refresh_token, client_id: clientId }).toString() }))).json();
    expect(r.error).toBe("invalid_grant");
  });
});

describe("O-11 return path", () => {
  it.each([
    "//evil.example/oauth/authorize?x",
    "https://evil.example/oauth/authorize?x",
    "/oauth/authorize/../../dashboard?x",
    "/oauth/authorizeX?x",
    "/dashboard",
    "/oauth/authorize?\\evil",
    "",
  ])("rejects %s", v => expect(safeOAuthReturnPath(v)).toBeNull());
  it("accepts the consent path", () => {
    expect(safeOAuthReturnPath("/oauth/authorize?client_id=a&x=1")).toBe("/oauth/authorize?client_id=a&x=1");
  });
});
