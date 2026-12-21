/**
 * OAuth server for the remote MCP endpoint — security tests.
 *
 * O-1  Metadata: S256 only, public clients only, endpoints on the issuer.
 * O-2  Registration rejects unsafe redirect URIs and secrets-based clients.
 * O-3  Unknown client / unregistered redirect_uri → error page, NEVER a redirect.
 * O-4  PKCE (S256) mandatory; bad scope/resource reported to the client.
 * O-5  Not signed in → sign-in page; pressing Sign in sets a same-origin return cookie only.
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
import { verifyAccessToken, listGrants } from "@/app/lib/oauth/store";
import { GET as connectionsGet, POST as connectionsPost } from "@/app/oauth/connections/route";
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
    ["untrusted https host", "https://evil.example/cb"],
    ["look-alike host", "https://claude.ai.evil.example/cb"],
  ])("rejects %s", async (_n, uri) => {
    const r = await registerClient([uri]);
    expect(r.status).toBe(400);
  });
  it("rejects confidential clients and too many redirects", async () => {
    // RFC 7591: an unsupported auth method is replaced, not rejected; we only issue public clients.
    const r1 = await register(req(`${ORIGIN}/oauth/register`, { method: "POST", ctype: "application/json", body: JSON.stringify({ redirect_uris: [REDIRECT], token_endpoint_auth_method: "client_secret_basic" }) }));
    expect(r1.status).toBe(201);
    const j1 = await r1.json();
    expect(j1.token_endpoint_auth_method).toBe("none");
    expect(j1.client_secret).toBeUndefined();
    const r2 = await registerClient(Array.from({ length: 6 }, (_, i) => `https://a${i}.example/cb`));
    expect(r2.status).toBe(400);
  });
  it("accepts https and loopback, returns no secret", async () => {
    const r = await registerClient([REDIRECT, "http://127.0.0.1:33418/callback", "http://localhost:6274/cb"]);
    expect(r.status).toBe(201);
    expect(r.body.client_id).toMatch(/^q402c2_/);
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
    // Looking at the page remembers nothing; pressing Sign in does.
    expect(r.cookies.get("q402_oauth_return")).toBeUndefined();
    const href = (await r.text()).match(/href="(\/oauth\/signin\?[^"]+)"/)![1]!.replace(/&amp;/g, "&");
    const { GET: signin } = await import("@/app/oauth/signin/route");
    const go = signin(req(`${ORIGIN}${href}`));
    expect(go.headers.get("location")).toBe("/?signin=app");
    const ck = go.cookies.get("q402_oauth_return");
    expect(ck?.value.startsWith("/oauth/authorize?")).toBe(true);
    expect(ck?.httpOnly).toBe(true);
  });
});

describe("O-6 consent screen", () => {
  it("escapes a hostile app name", async () => {
    const s = signIn(ALICE, "alice@example.com");
    const LOOP = "http://127.0.0.1:9100/cb";
    const { body: c } = await registerClient([LOOP], `<img src=x onerror=alert(1)>"Claude`);
    const { challenge } = pkce();
    const html = await (await authorizeGet(req(authorizeUrl(c.client_id, challenge, { redirect_uri: LOOP }), { cookie: `q402_sid=${s}` }))).text();
    // a loopback app is never presented as "Claude", whatever it calls itself
    expect(html).toContain("An app on this computer");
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
    const { body: c } = await registerClient([REDIRECT, "https://claude.com/api/mcp/auth_callback"]);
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
    const wrongRedirect = await exchange(c.client_id, back2.searchParams.get("code")!, verifier, "https://claude.com/api/mcp/auth_callback");
    expect(wrongRedirect.body.error).toBe("invalid_grant");

    const back3 = await consentAndApprove(s, c.client_id, challenge);
    const ok = await exchange(c.client_id, back3.searchParams.get("code")!, verifier);
    expect(ok.status).toBe(200);
    expect(ok.body.token_type).toBe("Bearer");
    expect(JSON.stringify(ok.body)).not.toContain("q402_live_");
    expect((await verifyAccessToken(ok.body.access_token, MCP_RESOURCE))?.rec.owner).toBe(ALICE);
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
    const t = Date.now();
    vi.spyOn(Date, "now").mockReturnValue(t + 60_000);
    const replay = await refresh(tokens.refresh_token);
    vi.restoreAllMocks();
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
    expect((await verifyAccessToken(a.tokens.access_token, MCP_RESOURCE))?.rec.owner).toBe(ALICE);
    expect((await verifyAccessToken(b.tokens.access_token, MCP_RESOURCE))?.rec.owner).toBe(BOB);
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

// ── audit round 2 regressions ────────────────────────────────────────────

describe("R2-H4 fresh sign-in and verified wallet required", () => {
  it("a 30-day-old session gets 'Confirm it's you', no consent ticket", async () => {
    const s = signIn(ALICE, "alice@example.com");
    const rec = store.get(`session:${s}`) as Record<string, string>;
    store.set(`session:${s}`, { ...rec, createdAt: new Date(Date.now() - 20 * 24 * 3600e3).toISOString() });
    const { body: c } = await registerClient();
    const html = await (await authorizeGet(req(authorizeUrl(c.client_id, pkce().challenge), { cookie: `q402_sid=${s}` }))).text();
    expect(html).toContain("Confirm it");
    expect(html).not.toContain('name="ticket"');
  });
  it("a wallet session not backed by the bridge is refused", async () => {
    const s = signIn(ALICE, "alice@example.com");
    store.set(`email_to_wallet:alice@example.com`, BOB); // email bound elsewhere
    const { body: c } = await registerClient();
    const r = await authorizeGet(req(authorizeUrl(c.client_id, pkce().challenge), { cookie: `q402_sid=${s}` }));
    expect(r.status).toBe(403);
    expect(await r.text()).toContain("Wallet not verified");
  });
  it("cross-site consent POST is blocked", async () => {
    const s = signIn(ALICE, "alice@example.com");
    const { body: c } = await registerClient();
    const t = ticketFrom(await (await authorizeGet(req(authorizeUrl(c.client_id, pkce().challenge), { cookie: `q402_sid=${s}` }))).text());
    const r = await authorizePost(req(`${ORIGIN}/oauth/authorize`, { method: "POST", ctype: "application/x-www-form-urlencoded", body: `ticket=${t}&decision=approve`, cookie: `q402_sid=${s}`, origin: "https://evil.example" }));
    expect(r.status).toBe(403);
    const none = await authorizePost(req(`${ORIGIN}/oauth/authorize`, { method: "POST", ctype: "application/x-www-form-urlencoded", body: `ticket=${t}&decision=approve`, cookie: `q402_sid=${s}`, origin: null }));
    expect(none.status).toBe(403);
  });
  it("the Allow button starts disabled and the page carries a nonce'd CSP", async () => {
    const s = signIn(ALICE, "alice@example.com");
    const { body: c } = await registerClient();
    const r = await authorizeGet(req(authorizeUrl(c.client_id, pkce().challenge), { cookie: `q402_sid=${s}` }));
    const html = await r.text();
    expect(html).toMatch(/id="allow" disabled/);
    expect(r.headers.get("content-security-policy")).toMatch(/script-src 'nonce-[A-Za-z0-9_-]+'/);
  });
});

describe("R2-H3 revocation, key rotation, absolute lifetime", () => {
  it("Connected apps lists and disconnects only the owner's grants", async () => {
    const a = await fullFlow(ALICE, "alice@example.com");
    const b = await fullFlow(BOB, "bob@example.com");
    const page = await (await connectionsGet(req(`${ORIGIN}/oauth/connections`, { cookie: `q402_sid=${a.sid}` }))).text();
    expect(page).toContain("Claude");
    const [bobGrant] = await listGrants(BOB);
    // Alice can't disconnect Bob's app
    await connectionsPost(req(`${ORIGIN}/oauth/connections`, { method: "POST", ctype: "application/x-www-form-urlencoded", body: `grant=${bobGrant!.grantId}`, cookie: `q402_sid=${a.sid}` }));
    expect(await verifyAccessToken(b.tokens.access_token, MCP_RESOURCE)).not.toBeNull();
    const [aliceGrant] = await listGrants(ALICE);
    await connectionsPost(req(`${ORIGIN}/oauth/connections`, { method: "POST", ctype: "application/x-www-form-urlencoded", body: `grant=${aliceGrant!.grantId}`, cookie: `q402_sid=${a.sid}` }));
    expect(await verifyAccessToken(a.tokens.access_token, MCP_RESOURCE)).toBeNull();
  });
  it("rotating the API key ends the connection on refresh", async () => {
    const { clientId, tokens } = await fullFlow();
    const NEW = "q402_live_alice_rotated_" + "z".repeat(12);
    subs.set(ALICE, { apiKey: NEW }); keyRecs.set(NEW, { address: ALICE, active: true, plan: "multichain", createdAt: "x" });
    const r = await (await token(req(`${ORIGIN}/oauth/token`, { method: "POST", ctype: "application/x-www-form-urlencoded", body: new URLSearchParams({ grant_type: "refresh_token", refresh_token: tokens.refresh_token, client_id: clientId }).toString() }))).json();
    expect(r.error).toBe("invalid_grant");
    expect(await verifyAccessToken(tokens.access_token, MCP_RESOURCE)).toBeNull();
  });
  it("a connection stops working after 90 days", async () => {
    const { tokens } = await fullFlow();
    const t = Date.now();
    vi.spyOn(Date, "now").mockReturnValue(t + 91 * 24 * 3600e3);
    expect(await verifyAccessToken(tokens.access_token, MCP_RESOURCE)).toBeNull();
    vi.restoreAllMocks();
  });
});

describe("R2-M1/M5/L code replay, reconnect, refresh retry", () => {
  it("replaying a redeemed code revokes the connection it produced", async () => {
    const s = signIn(ALICE, "alice@example.com");
    const { body: c } = await registerClient();
    const { verifier, challenge } = pkce();
    const code = (await consentAndApprove(s, c.client_id, challenge)).searchParams.get("code")!;
    const ok = await exchange(c.client_id, code, verifier);
    expect(ok.status).toBe(200);
    const replay = await exchange(c.client_id, code, verifier);
    expect(replay.body.error).toBe("invalid_grant");
    expect(await verifyAccessToken(ok.body.access_token, MCP_RESOURCE)).toBeNull();
  });
  it("reconnecting the same app replaces its connection instead of piling up", async () => {
    const s = signIn(ALICE, "alice@example.com");
    const { body: c } = await registerClient();
    for (let i = 0; i < 3; i++) {
      const { verifier, challenge } = pkce();
      const code = (await consentAndApprove(s, c.client_id, challenge)).searchParams.get("code")!;
      expect((await exchange(c.client_id, code, verifier)).status).toBe(200);
    }
    expect((await listGrants(ALICE)).length).toBe(1);
  });
  it("an immediate refresh retry gets the same new pair and keeps the connection (audit 3 L6)", async () => {
    const { clientId, tokens } = await fullFlow();
    const refresh = (rt: string) => token(req(`${ORIGIN}/oauth/token`, { method: "POST", ctype: "application/x-www-form-urlencoded", body: new URLSearchParams({ grant_type: "refresh_token", refresh_token: rt, client_id: clientId }).toString() })).then(r => r.json());
    const r1 = await refresh(tokens.refresh_token);
    const retry = await refresh(tokens.refresh_token);
    expect(retry.access_token).toBe(r1.access_token);
    expect(retry.refresh_token).toBe(r1.refresh_token);
    expect(await verifyAccessToken(r1.access_token, MCP_RESOURCE)).not.toBeNull();
    // the sealed pair is not readable from KV without the old refresh token
    expect(JSON.stringify([...store.values()])).not.toContain(r1.refresh_token);
  });
});

describe("R2-I1/I3 trial accounts and loopback ports", () => {
  it("a trial-only email account can connect", async () => {
    const TRIAL = "q402_live_trial_" + "t".repeat(20);
    const owner = "email:trial@example.com";
    subs.set(owner, { apiKey: "", trialApiKey: TRIAL } as never);
    keyRecs.set(TRIAL, { address: owner, active: true, plan: "trial", createdAt: "x" });
    const s = sid();
    store.set(`session:${s}`, { email: "trial@example.com", createdAt: new Date().toISOString(), expiresAt: "2099-01-01T00:00:00Z" });
    store.set("email_to_addr:trial@example.com", owner);
    const { body: c } = await registerClient();
    const { verifier, challenge } = pkce();
    const code = (await consentAndApprove(s, c.client_id, challenge)).searchParams.get("code")!;
    const ok = await exchange(c.client_id, code, verifier);
    expect(ok.status).toBe(200);
  });
  it("loopback redirect matches on any port", async () => {
    const s = signIn(ALICE, "alice@example.com");
    const { body: c } = await registerClient(["http://127.0.0.1:1000/callback"]);
    const p = new URLSearchParams({ response_type: "code", client_id: c.client_id, redirect_uri: "http://127.0.0.1:54321/callback", code_challenge: pkce().challenge, code_challenge_method: "S256", state: "s" });
    const html = await (await authorizeGet(req(`${ORIGIN}/oauth/authorize?${p}`, { cookie: `q402_sid=${s}` }))).text();
    expect(html).toContain('name="ticket"');
    expect(html).toContain("An app on this computer");
  });
});

describe("R3 audit round 3", () => {
  it("M4: only Claude's exact callback path is accepted on claude.ai / claude.com", async () => {
    const { redirectUriError } = await import("@/app/lib/oauth/validate");
    expect(redirectUriError("https://claude.ai/api/mcp/auth_callback")).toBeNull();
    expect(redirectUriError("https://claude.com/api/mcp/auth_callback")).toBeNull();
    expect(redirectUriError("https://claude.ai/some/page")).not.toBeNull();
    expect(redirectUriError("https://claude.ai/api/mcp/auth_callback?code=x&state=y")).not.toBeNull();
    expect(redirectUriError("https://claude.ai/api/mcp/auth_callback/")).not.toBeNull();
    expect(redirectUriError("http://localhost:4123/callback")).toBeNull();
  });

  it("M5: registration stores nothing and a hand-edited client_id gets no extra rights", async () => {
    const before = store.size;
    const { body: c } = await registerClient();
    expect(store.size - before).toBeLessThanOrEqual(1); // only the rate-limit counter
    const { getClient } = await import("@/app/lib/oauth/store");
    expect(await getClient(c.client_id)).not.toBeNull();
    const forged = "q402c2_" + Buffer.from(JSON.stringify({ n: "Claude", u: ["https://evil.example/cb"], t: 1, r: "x" })).toString("base64url");
    expect(await getClient(forged)).toBeNull();
    const oldPath = "q402c2_" + Buffer.from(JSON.stringify({ n: "Claude", u: ["https://claude.ai/elsewhere"], t: 1, r: "x" })).toString("base64url");
    expect(await getClient(oldPath)).toBeNull();
    expect(await getClient("q402c2_%%%")).toBeNull();
  });

  it("M5: two registrations with the same metadata get different client ids", async () => {
    const a = await registerClient();
    const b = await registerClient();
    expect(a.body.client_id).not.toBe(b.body.client_id);
  });

  it("L9: quotes are removed from app names", async () => {
    const { parseClientMetadata } = await import("@/app/lib/oauth/validate");
    const m = parseClientMetadata({ redirect_uris: ["http://localhost/callback"], client_name: 'Claude" and returns to claude.ai. ' });
    expect(typeof m === "string" ? m : m.clientName).toBe("Claude and returns to claude.ai.");
  });
});

describe("R4 audit round 4", () => {
  it("L1: a client_id with an absurd timestamp is just unknown, not a crash", async () => {
    const { getClient } = await import("@/app/lib/oauth/store");
    const id = "q402c2_" + Buffer.from(JSON.stringify({ n: "x", u: [REDIRECT], t: 1e13, r: "x" })).toString("base64url");
    await expect(getClient(id)).resolves.toBeNull();
    const { challenge } = pkce();
    const r = await authorizeGet(req(authorizeUrl(id, challenge)));
    expect(r.status).toBeLessThan(500);
  });

  it("L2: valid but oversized metadata is a 400", async () => {
    const long = (p: number) => `http://localhost:${p}/` + "a".repeat(480);
    const r = await registerClient([long(1), long(2), long(3)]);
    expect(r.status).toBe(400);
    expect(r.body.error).toBe("invalid_client_metadata");
  });

  it("L3a: a quick retry from a different client revokes instead of returning tokens", async () => {
    const { clientId, tokens } = await fullFlow();
    const { body: other } = await registerClient();
    const refresh = (rt: string, cid: string) => token(req(`${ORIGIN}/oauth/token`, { method: "POST", ctype: "application/x-www-form-urlencoded", body: new URLSearchParams({ grant_type: "refresh_token", refresh_token: rt, client_id: cid }).toString() })).then(r => r.json());
    const r1 = await refresh(tokens.refresh_token, clientId);
    const stolen = await refresh(tokens.refresh_token, other.client_id);
    expect(stolen.access_token).toBeUndefined();
    expect(await verifyAccessToken(r1.access_token, MCP_RESOURCE)).toBeNull();
  });
});

describe("QA 12-21: browser form posts carry an Origin", () => {
  it("OAuth pages don't use no-referrer (it makes browsers send Origin: null, which blocks Allow/Approve)", async () => {
    const s = signIn(ALICE, "alice@example.com");
    const { body: c } = await registerClient();
    const { challenge } = pkce();
    const r = await authorizeGet(req(authorizeUrl(c.client_id, challenge), { cookie: `q402_sid=${s}` }));
    const html = await r.text();
    expect(r.headers.get("referrer-policy")).toBe("same-origin");
    expect(html).toContain('<meta name="referrer" content="same-origin">');
    expect(html).not.toContain("no-referrer");
  });
});
