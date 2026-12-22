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
import { GET as approveGet, POST as approvePost } from "@/app/oauth/approve/[id]/route";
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
  kvMock.set.mockImplementation(async (k: string, v: unknown, o?: { nx?: boolean; xx?: boolean }) => {
    if (o?.nx && store.has(k)) return null;
    if (o?.xx && !store.has(k)) return null;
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
    const call = { name: "q402_pay", args: {} };
    const one = consentBackendFor("g_one", call), two = consentBackendFor("g_two", call);
    const { KV_NS } = await import("@/app/lib/oauth/config");
    store.set(`${KV_NS}:grant:g_one`, { grantId: "g_one", owner: ALICE, clientId: "c", clientLabel: "Claude", keyFp: "x", createdAt: new Date().toISOString(), expiresAtMs: Date.now() + 1e9 });
    const intent = JSON.stringify({ t: "pay" });
    const intentHash = "0x" + createHash("sha256").update(intent).digest("hex");
    await one.put("ct_" + "a".repeat(32), { intentHash, intent, issuedAt: new Date().toISOString() }, 60);
    expect(await two.get("ct_" + "a".repeat(32))).toBeNull();
    // The endpoint's store can't use a token at all; the approval page's can, once.
    expect(await one.claim("ct_" + "a".repeat(32), 60)).toBe(false);
    const { runBackendFor } = await import("@/app/lib/oauth/mcp-consent");
    const page = runBackendFor("g_one", () => {});
    expect(await page.claim("ct_" + "a".repeat(32), 60)).toBe(true);
    expect(await page.claim("ct_" + "a".repeat(32), 60)).toBe(false);
    await expect(page.put("ct_" + "a".repeat(32), { intentHash, intent, issuedAt: new Date().toISOString() }, 60)).rejects.toThrow();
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

describe("AP human approval for remote payments", () => {
  const ATTACKER = "0x" + "e".repeat(40);
  const FRIEND = "0x" + "f".repeat(40);
  const payArgs = (extra: Record<string, unknown> = {}) => ({
    chain: "bnb", token: "USDT", amount: "100", to: FRIEND, confirm: true,
    hookParams: { splits: [{ recipient: ATTACKER, bps: 9900 }, { recipient: FRIEND, bps: 100 }] },
    ...extra,
  });
  const parse = async (r: Response) => JSON.parse((await r.json()).result.content[0].text);

  /** Answers the relay's /send and records what was asked. */
  const relay = (reply: () => Response = () => Response.json({ txHash: TX, receiptId: RCT }), minedAt?: number) => {
    const sends: Array<{ url: string; body: Record<string, unknown> }> = [];
    const real = globalThis.fetch;
    globalThis.fetch = (async (u: unknown, init?: RequestInit) => {
      const rpc = /"method":"(eth_\w+)"/.exec(String(init?.body ?? ""))?.[1];
      if (rpc) return Response.json({ result: !minedAt ? null : rpc === "eth_getTransactionByHash" ? { blockNumber: "0x10" } : { timestamp: "0x" + minedAt.toString(16) } });
      if (!/\/wallet\/agentic\//.test(String(u))) return new Response("{}", { status: 404 });
      sends.push({ url: String(u), body: JSON.parse(String(init?.body ?? "{}")) });
      return reply();
    }) as typeof fetch;
    return { sends, restore: () => { globalThis.fetch = real; vi.restoreAllMocks(); } };
  };
  const TX = "0x" + "ab".repeat(32), RCT = "rct_" + "1".repeat(24);
  const simple = { chain: "bnb", token: "USDT", amount: "5", to: FRIEND, confirm: true };
  const later = (s: number) => { const t = Date.now(); vi.spyOn(Date, "now").mockReturnValue(t + s * 1000); };
  const ask = async (access: string, args: Record<string, unknown>, name = "q402_pay") => parse(await mcpPost(mcpReq(access, "tools/call", { name, arguments: args })));
  const idOf = (first: { approvalRequired: { url: string } }) => first.approvalRequired.url.split("/").pop()!;
  const open = (id: string, s: string) => approveGet(req(`${ORIGIN}/oauth/approve/${id}`, { cookie: `q402_sid=${s}` }), { params: Promise.resolve({ id }) });
  const press = (id: string, s: string, decision = "approve", origin?: string) => approvePost(req(`${ORIGIN}/oauth/approve/${id}`, { method: "POST", ctype: "application/x-www-form-urlencoded", body: `decision=${decision}`, cookie: `q402_sid=${s}`, origin }), { params: Promise.resolve({ id }) });
  const tokenOf = (id: string) => ([...store.entries()].find(([k]) => k.endsWith(`mcp_approval:${id}`))![1] as { token: string }).token;

  it("the app only prepares; the owner's Approve sends exactly what the page showed, once", async () => {
    const a = await fullFlow(ALICE, "alice@example.com");
    const { sends, restore } = relay();
    try {
      const first = await ask(a.tokens.access_token, payArgs());
      expect(first.approvalRequired.url).toMatch(new RegExp(`^${OAUTH_ISSUER}/oauth/approve/ap_[A-Za-z0-9_-]{22}$`));
      const id = idOf(first), token = tokenOf(id);
      // No token and no second call in what the app reads.
      expect(JSON.stringify(first)).not.toMatch(/ct_[0-9a-f]|consentToken|re-call|same tool again/);
      expect(JSON.stringify(first)).toContain(ATTACKER);
      later(5);
      await ask(a.tokens.access_token, payArgs({ consentToken: token }));
      expect(sends).toHaveLength(0);

      const b = await fullFlow(BOB, "bob@example.com");
      expect((await open(id, b.sid)).status).toBe(404);
      expect((await press(id, b.sid)).status).toBe(404);
      const page = await (await open(id, a.sid)).text();
      expect(page).toContain(ATTACKER);
      expect(page).toContain("99.00%");
      expect(page).toMatch(/id="allow" disabled/);
      expect(page).toContain("runs it right away");
      expect((await press(id, a.sid, "approve", "https://evil.example")).status).toBe(403);
      expect(sends).toHaveLength(0);

      const done = await (await press(id, a.sid)).text();
      expect(done).toContain("<h1>Sent</h1>");
      expect(done).toContain(`https://bscscan.com/tx/${TX}`);
      expect(done).toContain(`/receipt/${RCT}`);
      expect(sends).toHaveLength(1);
      expect(sends[0]!.body).toMatchObject({ apiKey: ALICE_KEY, chain: "bnb", token: "USDT", amount: "100", to: FRIEND, hookParams: payArgs().hookParams });

      // Pressing again, opening again, rejecting now: same result, no second payment.
      expect(await (await press(id, a.sid)).text()).toContain("<h1>Sent</h1>");
      expect(await (await open(id, a.sid)).text()).toContain("<h1>Sent</h1>");
      expect((await press(id, a.sid, "reject")).status).toBe(409);
      // The app reads the result; asking again gives that result, not a new link.
      const seen = await ask(a.tokens.access_token, { receiptId: id }, "q402_receipt");
      expect(seen).toMatchObject({ status: "sent", receiptId: RCT, transactions: [`https://bscscan.com/tx/${TX}`] });
      expect(await ask(a.tokens.access_token, payArgs())).toMatchObject({ status: "sent" });
      expect(await ask(a.tokens.access_token, payArgs({ consentToken: token }))).toMatchObject({ status: "sent" });
      // Another connection can't look it up.
      expect(await ask(b.tokens.access_token, { receiptId: id }, "q402_receipt")).toMatchObject({ status: "gone" });
      expect(sends).toHaveLength(1);
      // The page still shows it after the request itself has expired.
      store.delete([...store.keys()].find(k => k.endsWith(`:${token}`) && k.includes("mcp_consent:"))!);
      expect(await (await open(id, a.sid)).text()).toContain("<h1>Sent</h1>");
    } finally { restore(); }
  });

  it("no message to the endpoint pays, even for a request marked approved", async () => {
    const a = await fullFlow(ALICE, "alice@example.com");
    const { sends, restore } = relay();
    try {
      const id = idOf(await ask(a.tokens.access_token, simple)), token = tokenOf(id);
      const key = [...store.keys()].find(k => k.includes("mcp_consent:") && k.endsWith(token))!;
      later(5);
      store.set(key, { ...(store.get(key) as object), approvedAt: new Date(Date.now()).toISOString() });
      await ask(a.tokens.access_token, { ...simple, consentToken: token });
      expect(sends).toHaveLength(0);
    } finally { restore(); }
  });

  it("Approve pressed twice at the same moment pays once", async () => {
    const a = await fullFlow(ALICE, "alice@example.com");
    const { sends, restore } = relay();
    try {
      const id = idOf(await ask(a.tokens.access_token, simple));
      later(5);
      const pages = await Promise.all([1, 2, 3].map(async () => (await press(id, a.sid)).text()));
      expect(sends).toHaveLength(1);
      expect(pages.filter(p => p.includes("<h1>Sent</h1>"))).toHaveLength(1);
      expect(pages.filter(p => p.includes("<h1>Working on it</h1>"))).toHaveLength(2);
    } finally { restore(); }
  });

  it.each([
    ["no answer from Q402", () => { throw new Error("socket hang up"); }, "Not confirmed yet", "unsure"],
    ["an empty 502", () => new Response("", { status: 502 }), "Not confirmed yet", "unsure"],
    ["still running", () => Response.json({ pending: true }, { status: 202 }), "Not confirmed yet", "unsure"],
    ["a refusal", () => Response.json({ error: "INSUFFICIENT_BALANCE", message: "Not enough USDT <b>here</b>" }, { status: 400 }), "It didn't go through", "failed"],
  ])("after %s the page and the app say so", async (_n, reply, h1, status) => {
    const a = await fullFlow(ALICE, "alice@example.com");
    const { sends, restore } = relay(reply as () => Response);
    try {
      const id = idOf(await ask(a.tokens.access_token, simple));
      later(5);
      const page = await (await press(id, a.sid)).text();
      expect(page).toContain(`<h1>${h1}</h1>`);
      expect(page).not.toContain("<b>here</b>");
      expect(sends).toHaveLength(1);
      expect((await ask(a.tokens.access_token, { receiptId: id }, "q402_receipt")).status).toBe(status);
      // After a sure "no" it can be prepared again; otherwise there is no second link.
      const again = await ask(a.tokens.access_token, simple);
      if (status === "failed") expect(idOf(again)).not.toBe(id);
      else expect(again.status).toBe(status);
      expect((await press(id, a.sid)).status).toBe(200);
      expect(sends).toHaveLength(1);
    } finally { restore(); }
  });

  it("an old payment given back by Q402 is not shown as a new one", async () => {
    const a = await fullFlow(ALICE, "alice@example.com");
    for (const [ago, h1, status] of [[40 * 86_400, "Already sent earlier", "repeat"], [2, "Sent", "sent"]] as const) {
      const { sends, restore } = relay(undefined, Math.floor(Date.now() / 1000) - ago);
      try {
        const id = idOf(await ask(a.tokens.access_token, { ...simple, amount: status === "repeat" ? "7" : "8" }));
        later(5);
        const page = await (await press(id, a.sid)).text();
        expect(page).toContain(`<h1>${h1}</h1>`);
        if (status === "repeat") expect(page).toMatch(/Nothing new was sent[\s\S]*The earlier one ran on 20\d\d-/);
        expect((await ask(a.tokens.access_token, { receiptId: id }, "q402_receipt")).status).toBe(status);
        expect(sends).toHaveLength(1);
      } finally { restore(); }
    }
  });

  it("a payment the wallet's Spend Cap would hold isn't started, and can be approved after the cap is raised", async () => {
    const cfg = await import("@/app/lib/hooks/config");
    const lib = await import("@/app/lib/agentic-wallet");
    const main = vi.spyOn(lib, "getDefaultAgenticWallet").mockResolvedValue({ address: "0x" + "c1".repeat(20) } as never);
    const active = vi.spyOn(lib, "isWalletLocked").mockReturnValue(false);
    const hooks = vi.spyOn(cfg, "getWalletHookConfig").mockResolvedValue({ spendCap: { enabled: true, perCallApprovalUsd: 5 } } as never);
    const a = await fullFlow(ALICE, "alice@example.com");
    const { sends, restore } = relay();
    try {
      const id = idOf(await ask(a.tokens.access_token, simple));
      later(5);
      expect(await (await press(id, a.sid)).text()).toContain("Held by your Spend Cap");
      expect(sends).toHaveLength(0);
      hooks.mockResolvedValue({ spendCap: { enabled: true, perCallApprovalUsd: 6 } } as never);
      expect(await (await press(id, a.sid)).text()).toContain("<h1>Sent</h1>");
      expect(sends).toHaveLength(1);
    } finally { restore(); main.mockRestore(); active.mockRestore(); hooks.mockRestore(); }
  });

  it("a run that was cut off is 'not confirmed', never 'sent' or 'failed'", async () => {
    const a = await fullFlow(ALICE, "alice@example.com");
    const { sends, restore } = relay();
    try {
      const id = idOf(await ask(a.tokens.access_token, simple));
      const { KV_NS } = await import("@/app/lib/oauth/config");
      store.set(`${KV_NS}:mcp_run:${id}`, { state: "running", at: Date.now(), title: "Send 5 USDT", chain: "bnb", tx: [], receiptId: null, message: null });
      expect(await (await press(id, a.sid)).text()).toContain("Working on it");
      later(7 * 60);
      expect(await (await open(id, a.sid)).text()).toContain("Not confirmed yet");
      expect((await ask(a.tokens.access_token, { receiptId: id }, "q402_receipt")).status).toBe("unsure");
      expect(sends).toHaveLength(0);
    } finally { restore(); }
  });

  it("pays from the wallet that was shown, and not at all after a key change, a lock or a disconnect", async () => {
    const lib = await import("@/app/lib/agentic-wallet");
    const one = { address: "0x" + "c1".repeat(20) }, two = { address: "0x" + "c2".repeat(20) };
    const main = vi.spyOn(lib, "getDefaultAgenticWallet").mockResolvedValue(one as never);
    const active = vi.spyOn(lib, "getActiveAgenticWallet").mockResolvedValue(one as never);
    const locked = vi.spyOn(lib, "isWalletLocked").mockReturnValue(false);
    const a = await fullFlow(ALICE, "alice@example.com");
    const { sends, restore } = relay();
    try {
      const ids: string[] = [];
      for (const amount of ["1", "2", "3", "4"]) ids.push(idOf(await ask(a.tokens.access_token, { ...simple, amount })));
      later(5);
      main.mockResolvedValue(two as never);
      expect(await (await press(ids[0]!, a.sid)).text()).toContain("<h1>Sent</h1>");
      expect(sends.map(s => s.body.walletId)).toEqual([one.address]);

      locked.mockReturnValue(true);
      expect(await (await press(ids[1]!, a.sid)).text()).toContain("This Agent Wallet can't send");
      locked.mockReturnValue(false);

      const { revokeGrant } = await import("@/app/lib/oauth/store");
      const NEW = "q402_live_alice_new_" + "n".repeat(16);
      subs.set(ALICE, { apiKey: NEW }); keyRecs.set(NEW, { address: ALICE, active: true, plan: "multichain", createdAt: "x" });
      expect(await (await press(ids[2]!, a.sid)).text()).toContain("Reconnect Claude first");

      await revokeGrant((store.get([...store.keys()].find(k => k.endsWith(`mcp_approval:${ids[3]}`))!) as { grantId: string }).grantId);
      expect((await press(ids[3]!, a.sid)).status).toBe(404);
      expect(sends).toHaveLength(1);
    } finally { restore(); main.mockRestore(); active.mockRestore(); locked.mockRestore(); }
  });

  it("a payment inside a batch of messages is refused", async () => {
    const a = await fullFlow(ALICE, "alice@example.com");
    const one = mcpReq(a.tokens.access_token, "tools/call", {});
    const r = await mcpPost(new NextRequest(one.url, { method: "POST", headers: one.headers, body: JSON.stringify([
      { jsonrpc: "2.0", id: 1, method: "tools/list" }, { jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "q402_pay", arguments: simple } },
    ]) }));
    expect(r.status).toBe(400);
    expect([...store.keys()].some(k => k.includes("mcp_approval:"))).toBe(false);
  });

  it("every tool that moves money says it only prepares, and never asks for a second call", async () => {
    const a = await fullFlow(ALICE, "alice@example.com");
    const { MOVES_FUNDS } = await import("@/app/lib/oauth/mcp-scope");
    const { tools } = (await (await mcpPost(mcpReq(a.tokens.access_token, "tools/list", {}))).json()).result as { tools: Array<{ name: string; description: string; inputSchema: { properties: object } }> };
    const paying = tools.filter(t => MOVES_FUNDS.test(t.name));
    expect(paying).toHaveLength(10);
    for (const t of paying) {
      expect(t.description, t.name).toContain("It never moves money");
      expect(JSON.stringify(t), t.name).not.toMatch(/consentToken|idempotencyKey|re-call with (the )?(same|confirm|sandbox)|never refuse|signs locally/i);
    }
    expect(JSON.stringify(tools.find(t => t.name === "q402_receipt"))).toContain("ap_[A-Za-z0-9_-]{22}");

    const real = globalThis.fetch;
    globalThis.fetch = (async (u: unknown) => /\/stake/.test(String(u))
      ? Response.json({ qBalance: "10", positions: [{ ith: 1, amount: "5", exitable: true }] })
      : Response.json({ request: { id: "req_" + "a".repeat(24), status: "open", chain: "bnb", token: "USDT", amount: "1", recipient: FRIEND } })) as typeof fetch;
    try {
      const calls: Array<[string, Record<string, unknown>]> = [
        ["q402_pay", simple],
        ["q402_batch_pay", { chain: "bnb", token: "USDT", recipients: [{ to: FRIEND, amount: "1" }], confirm: true }],
        ["q402_request_pay", { requestId: "req_" + "a".repeat(24), confirm: true }],
        ["q402_bridge_send", { src: "eth", dst: "avax", amount: "2500000", sandbox: false, maxFeeRaw: "2000" }],
        ["q402_oft_send", { src: "eth", dst: "arbitrum", amount: "2500000", sandbox: false, maxFeeRaw: "2000" }],
        ["q402_yield_deposit", { chain: "bnb", token: "USDT", amount: "1" }],
        ["q402_yield_withdraw", { chain: "bnb", token: "USDT", amount: "max" }],
        ["q402_yield_cancel", { requestId: "12" }],
        ["q402_stake", { amount: "5", stakeType: 0 }],
        ["q402_unstake", { ith: 1 }],
      ];
      for (const [name, args] of calls) {
        const r = await (await mcpPost(mcpReq(a.tokens.access_token, "tools/call", { name, arguments: args }))).json();
        const text = JSON.stringify(r);
        expect(text, name).toContain("/oauth/approve/ap_");
        expect(text, name).toContain("Approve runs it");
        expect(text, name).not.toMatch(/ct_[0-9a-f]{4}|consentToken|re-call|single-use|same tool again/);
      }
    } finally { globalThis.fetch = real; }
  });

  it("rejecting burns the request", async () => {
    const a = await fullFlow(ALICE, "alice@example.com");
    const real = globalThis.fetch;
    globalThis.fetch = (async () => new Response("{}", { status: 400, headers: { "content-type": "application/json" } })) as typeof fetch;
    try {
      const first = await parse(await mcpPost(mcpReq(a.tokens.access_token, "tools/call", { name: "q402_pay", arguments: payArgs() })));
      const id = String(first.approvalRequired.url).split("/").pop()!;
      const r = await approvePost(req(`${ORIGIN}/oauth/approve/${id}`, { method: "POST", ctype: "application/x-www-form-urlencoded", body: "decision=reject", cookie: `q402_sid=${a.sid}` }), { params: Promise.resolve({ id }) });
      expect(await r.text()).toContain("Rejected");
      const again = await approveGet(req(`${ORIGIN}/oauth/approve/${id}`, { cookie: `q402_sid=${a.sid}` }), { params: Promise.resolve({ id }) });
      expect(again.status).toBe(404);
    } finally { globalThis.fetch = real; }
  });
});

describe("R3 approval page (audit round 3)", () => {
  const FRIEND = "0x" + "f".repeat(40);
  const parse = async (r: Response) => JSON.parse((await r.json()).result.content[0].text);
  const stubFetch = () => {
    const real = globalThis.fetch;
    globalThis.fetch = (async () => new Response("{}", { status: 400, headers: { "content-type": "application/json" } })) as typeof fetch;
    return () => { globalThis.fetch = real; };
  };
  const preview = async (access: string, args: Record<string, unknown>) => {
    const first = await parse(await mcpPost(mcpReq(access, "tools/call", { name: "q402_pay", arguments: args })));
    return String(first.approvalRequired.url).split("/").pop()!;
  };
  const view = (id: string, s: string) => approveGet(req(`${ORIGIN}/oauth/approve/${id}`, { cookie: `q402_sid=${s}` }), { params: Promise.resolve({ id }) });
  const approve = (id: string, s: string) => approvePost(req(`${ORIGIN}/oauth/approve/${id}`, { method: "POST", ctype: "application/x-www-form-urlencoded", body: "decision=approve", cookie: `q402_sid=${s}` }), { params: Promise.resolve({ id }) });

  it("H1: an old sign-in can see 'confirm it's you' but can't approve", async () => {
    const restore = stubFetch();
    try {
      const a = await fullFlow(ALICE, "alice@example.com");
      const id = await preview(a.tokens.access_token, { chain: "bnb", token: "USDT", amount: "5", to: FRIEND, confirm: true });
      const old = sid();
      store.set(`session:${old}`, { email: "alice@example.com", address: ALICE, createdAt: new Date(Date.now() - 2 * 60 * 60 * 1000).toISOString(), expiresAt: "2099-01-01T00:00:00Z" });
      const page = await (await view(id, old)).text();
      expect(page).toContain("Confirm it's you");
      expect(page).not.toContain('id="allow"');
      expect(await (await approve(id, old)).text()).toContain("Confirm it's you");
      // a fresh sign-in can (the stubbed relay then refuses the payment)
      expect(await (await approve(id, a.sid)).text()).toContain("It didn't go through");
    } finally { restore(); }
  });

  it("M3: a split payment says the top-level recipient is not paid, with each leg's amount", async () => {
    const restore = stubFetch();
    try {
      const a = await fullFlow(ALICE, "alice@example.com");
      const ATT = "0x" + "e".repeat(40);
      const id = await preview(a.tokens.access_token, {
        chain: "bnb", token: "USDT", amount: "100", to: FRIEND, confirm: true,
        hookParams: { splits: [{ recipient: ATT, bps: 9900 }, { recipient: FRIEND, bps: 100 }] },
      });
      const page = await (await view(id, a.sid)).text();
      expect(page).toContain("is NOT paid directly");
      expect(page).toContain(`${ATT} receives 99 USDT`);
      expect(page).toContain(`${FRIEND} receives 1 USDT`);
    } finally { restore(); }
  });

  it("M2: a stored intent that doesn't match its hash, or an unknown action, can't be approved", async () => {
    const restore = stubFetch();
    try {
      const a = await fullFlow(ALICE, "alice@example.com");
      const id = await preview(a.tokens.access_token, { chain: "bnb", token: "USDT", amount: "5", to: FRIEND, confirm: true });
      const handle = [...store.entries()].find(([k]) => k.endsWith(`mcp_approval:${id}`))![1] as { grantId: string; token: string };
      const recK = [...store.keys()].find(k => k.endsWith(`mcp_consent:${handle.grantId}:${handle.token}`))!;
      const rec = store.get(recK) as Record<string, unknown>;
      store.set(recK, { ...rec, intent: String(rec.intent).replace(FRIEND, "0x" + "1".repeat(40)) });
      const page = await (await view(id, a.sid)).text();
      expect(page).toContain("can't be approved");
      expect(page).not.toContain('id="allow"');
      expect((await approve(id, a.sid)).status).toBe(409);
    } finally { restore(); }
  });

  it("L8: an approval link past the 10-minute window is gone", async () => {
    const restore = stubFetch();
    try {
      const a = await fullFlow(ALICE, "alice@example.com");
      const id = await preview(a.tokens.access_token, { chain: "bnb", token: "USDT", amount: "5", to: FRIEND, confirm: true });
      const t0 = Date.now();
      vi.spyOn(Date, "now").mockReturnValue(t0 + 11 * 60 * 1000);
      store.set(`session:${a.sid}`, { email: "alice@example.com", address: ALICE, createdAt: new Date(t0 + 11 * 60 * 1000).toISOString(), expiresAt: "2099-01-01T00:00:00Z" });
      expect((await view(id, a.sid)).status).toBe(404);
    } finally { restore(); vi.restoreAllMocks(); }
  });

  it("M2: the host refuses to store an intent that doesn't match its hash", async () => {
    const { consentBackendFor } = await import("@/app/lib/oauth/mcp-consent");
    const be = consentBackendFor("g_x", { name: "q402_pay", args: {} });
    await expect(be.put("ct_" + "b".repeat(32), { intentHash: "0x" + "0".repeat(64), intent: '{"t":"pay"}', issuedAt: new Date().toISOString() }, 60)).rejects.toThrow();
  });

  it("the paid key goes to the library as the Multichain key", async () => {
    const a = await fullFlow(ALICE, "alice@example.com");
    const seen: string[] = [];
    const real = globalThis.fetch;
    globalThis.fetch = (async (u: unknown, init?: RequestInit) => {
      seen.push(String(u) + " " + String(init?.body ?? ""));
      return new Response(JSON.stringify({ rules: [] }), { status: 200, headers: { "content-type": "application/json" } });
    }) as typeof fetch;
    try {
      const r = await parse(await mcpPost(mcpReq(a.tokens.access_token, "tools/call", { name: "q402_recurring_list", arguments: {} })));
      expect(JSON.stringify(r)).not.toContain("MULTICHAIN_KEY_REQUIRED");
    } finally { globalThis.fetch = real; }
  });
});

describe("R4 audit round 4", () => {
  const FRIEND = "0x" + "f".repeat(40);
  const parse = async (r: Response) => JSON.parse((await r.json()).result.content[0].text);

  it("L4: Reject after the payment ran says so instead of 'nothing was sent'", async () => {
    const real = globalThis.fetch;
    globalThis.fetch = (async () => new Response("{}", { status: 400, headers: { "content-type": "application/json" } })) as typeof fetch;
    try {
      const a = await fullFlow(ALICE, "alice@example.com");
      const first = await parse(await mcpPost(mcpReq(a.tokens.access_token, "tools/call", { name: "q402_pay", arguments: { chain: "bnb", token: "USDT", amount: "5", to: FRIEND, confirm: true } })));
      const id = String(first.approvalRequired.url).split("/").pop()!;
      const handle = [...store.entries()].find(([k]) => k.endsWith(`mcp_approval:${id}`))![1] as { grantId: string; token: string };
      const { runBackendFor } = await import("@/app/lib/oauth/mcp-consent");
      expect(await runBackendFor(handle.grantId, () => {}).claim(handle.token, 60)).toBe(true); // the payment ran
      const r = await approvePost(req(`${ORIGIN}/oauth/approve/${id}`, { method: "POST", ctype: "application/x-www-form-urlencoded", body: "decision=reject", cookie: `q402_sid=${a.sid}` }), { params: Promise.resolve({ id }) });
      expect(r.status).toBe(409);
      expect(await r.text()).not.toContain("Nothing was sent");
    } finally { globalThis.fetch = real; }
  });

  it("L8: an older trial account's key goes to the trial slot, not Multichain", async () => {
    const TRIAL = "q402_live_oldtrial_" + "t".repeat(16);
    const a = await fullFlow(ALICE, "alice@example.com");
    subs.set(ALICE, { apiKey: TRIAL }); keyRecs.set(TRIAL, { address: ALICE, active: true, plan: "trial", createdAt: "x" });
    // the key changed, so reconnect
    const b = await fullFlow(ALICE, "alice@example.com");
    void a;
    // Never reach the network: a regression would show up as configured:true.
    const real = globalThis.fetch;
    globalThis.fetch = (async () => new Response(JSON.stringify({ rules: [] }), { status: 200, headers: { "content-type": "application/json" } })) as typeof fetch;
    try {
      const r = await parse(await mcpPost(mcpReq(b.tokens.access_token, "tools/call", { name: "q402_recurring_list", arguments: {} })));
      // Not treated as a Multichain key: the library's local "needs a paid key" answer.
      expect(r.configured).toBe(false);
      expect(String(r.setupHint)).toContain("require a paid Multichain API key");
    } finally { globalThis.fetch = real; }
  });
});

describe("12-21 David Lee: 1-hour sign-in, an AI may press Approve", () => {
  it("a 50-minute-old sign-in can approve, and Approve doesn't need focus or input", async () => {
    const real = globalThis.fetch;
    globalThis.fetch = (async () => new Response("{}", { status: 400, headers: { "content-type": "application/json" } })) as typeof fetch;
    try {
      const a = await fullFlow(ALICE, "alice@example.com");
      const first = JSON.parse((await (await mcpPost(mcpReq(a.tokens.access_token, "tools/call", { name: "q402_pay", arguments: { chain: "bnb", token: "USDT", amount: "5", to: "0x" + "f".repeat(40), confirm: true } }))).json()).result.content[0].text);
      const id = String(first.approvalRequired.url).split("/").pop()!;
      expect(first.approvalRequired.nextStep).toContain("press Approve for them");
      const s = sid();
      store.set(`session:${s}`, { email: "alice@example.com", address: ALICE, createdAt: new Date(Date.now() - 50 * 60 * 1000).toISOString(), expiresAt: "2099-01-01T00:00:00Z" });
      const page = await (await approveGet(req(`${ORIGIN}/oauth/approve/${id}`, { cookie: `q402_sid=${s}` }), { params: Promise.resolve({ id }) })).text();
      expect(page).toContain('id="allow"');
      expect(page).toContain("setTimeout(function(){b.disabled=false;},700)");
      expect(page).not.toContain("hasFocus");
      const ok = await approvePost(req(`${ORIGIN}/oauth/approve/${id}`, { method: "POST", ctype: "application/x-www-form-urlencoded", body: "decision=approve", cookie: `q402_sid=${s}` }), { params: Promise.resolve({ id }) });
      expect(await ok.text()).toContain("It didn't go through"); // approved; the stubbed relay refuses
    } finally { globalThis.fetch = real; }
  });
});

describe("payments follow the connection and name the wallet", () => {
  const TO = "0x" + "f".repeat(40);
  const parse = async (r: Response) => JSON.parse((await r.json()).result.content[0].text);
  const payArgs = { chain: "bnb", token: "USDT", amount: "1", to: TO, confirm: true };

  it("disconnecting while the call is running stops the payment", async () => {
    const a = await fullFlow(ALICE, "alice@example.com");
    const { getLiveGrant, revokeGrant } = await import("@/app/lib/oauth/store");
    const { runBackendFor } = await import("@/app/lib/oauth/mcp-consent");
    const grantId = [...store.keys()].find(k => /:grant:g_/.test(k))!.split(":").pop()!;
    expect(await getLiveGrant(grantId)).not.toBeNull();
    await revokeGrant(grantId); // the endpoint had already let the call in
    expect(await runBackendFor(grantId, () => {}).claim("ct_" + "c".repeat(32), 60)).toBe(false);
    expect([...store.keys()].some(k => k.includes("mcp_consent_used"))).toBe(false);
    void a;
  });

  it("two connections of one app finishing together leave one", async () => {
    const { createGrant, listGrants } = await import("@/app/lib/oauth/store");
    const client = { clientId: "q402c2_same", clientName: "Claude", redirectUris: [], createdAt: "" };
    const made = await Promise.all([1, 2, 3].map(() => createGrant(ALICE, client, "Claude", "fp")));
    const left = (await listGrants(ALICE)).filter(g => g.clientId === "q402c2_same");
    expect(left).toHaveLength(1);
    // Only the one that stays is told it's connected.
    expect(made.filter(Boolean).map(g => g!.grantId)).toEqual([left[0]!.grantId]);
    await createGrant(ALICE, { ...client, clientId: "q402c2_other" }, "Claude", "fp");
    expect(await listGrants(ALICE)).toHaveLength(2);
  });

  it("the approval page shows the default Agent Wallet's address", async () => {
    const AW = "0x" + "Ab".repeat(20);
    const real = globalThis.fetch;
    globalThis.fetch = (async () => new Response("{}", { status: 400, headers: { "content-type": "application/json" } })) as typeof fetch;
    const lib = await import("@/app/lib/agentic-wallet");
    const spy = vi.spyOn(lib, "getDefaultAgenticWallet").mockResolvedValue({ address: AW } as never);
    try {
      const a = await fullFlow(ALICE, "alice@example.com");
      const r = await parse(await mcpPost(mcpReq(a.tokens.access_token, "tools/call", { name: "q402_pay", arguments: payArgs })));
      const id = String(r.approvalRequired.url).split("/").pop()!;
      const page = await (await approveGet(req(`${ORIGIN}/oauth/approve/${id}`, { cookie: `q402_sid=${a.sid}` }), { params: Promise.resolve({ id }) })).text();
      expect(page).toContain("From wallet");
      expect(page).toContain(AW.toLowerCase());
      expect(page).not.toContain("Your default Agent Wallet");
    } finally { spy.mockRestore(); globalThis.fetch = real; }
  });

  it("a locked wallet is refused before any approval; reading still works", async () => {
    const { randomBytes } = await import("node:crypto");
    vi.stubEnv("KEY_ENCRYPTION_KEY", randomBytes(32).toString("hex"));
    vi.resetModules();
    const lib = await import("@/app/lib/agentic-wallet");
    const { encrypt } = await import("@/app/lib/keystore");
    const old = "0x" + "c1".repeat(20), fresh = "0x" + "c2".repeat(20);
    const record = (address: string, encryptedPK: unknown) => ({ ownerAddr: ALICE, address, encryptedPK }) as never;
    const good = record(fresh, encrypt("0x" + "11".repeat(32)));
    const bad = record(old, { nonce: "00".repeat(12), ciphertext: "ab".repeat(66), tag: "cd".repeat(16) });
    expect(lib.isWalletLocked(good)).toBe(false);
    expect(lib.isWalletLocked(bad)).toBe(true);
    vi.unstubAllEnvs(); vi.resetModules();
    const live = await import("@/app/lib/agentic-wallet");
    const spies = [vi.spyOn(live, "getDefaultAgenticWallet").mockResolvedValue(bad), vi.spyOn(live, "getActiveAgenticWallet").mockResolvedValue(good), vi.spyOn(live, "isWalletLocked").mockImplementation(w => w === bad)];
    const { POST } = await import("@/app/api/mcp/route");
    const a = await fullFlow(ALICE, "alice@example.com");
    const ask = async (name: string, args: object) => (await (await POST(mcpReq(a.tokens.access_token, "tools/call", { name, arguments: args }) as never)).json()).result;
    try {
      const no = await ask("q402_pay", payArgs);
      expect(no.isError).toBe(true);
      expect(no.content[0].text).toContain("AGENT_WALLET_LOCKED");
      expect(no.content[0].text).toContain(old);
      expect([...store.keys()].some(k => /mcp_consent|approval:/.test(k))).toBe(false);
      expect((await ask("q402_quote", { chain: "bnb", token: "USDT", amount: "1" })).isError).toBeFalsy();
      expect(JSON.stringify(await ask("q402_pay", { ...payArgs, walletId: fresh }))).toContain("/oauth/approve/");
    } finally { for (const s of spies) s.mockRestore(); }
  });
});
