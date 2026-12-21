/**
 * Remote MCP QA (end to end, off by default).
 *
 *   QA_E2E=1 npx vitest run __tests__/qa-remote-mcp.e2e.test.ts
 *   QA_E2E=1 QA_CLAUDE=1 ...   also lets a real Claude (Claude Code CLI) use the tools
 *
 * The real Next route handlers run behind a real HTTP server
 * (localhost) with an in-memory KV, so nothing touches production. Clients connect the
 * way Claude does: the official MCP SDK client does discovery (RFC 9728 /
 * 8414), dynamic registration, PKCE, token exchange and Streamable HTTP. The
 * browser steps (consent, payment approval) are done by fetching the real
 * pages with a signed-in session cookie. Relay calls the library makes
 * (relayBaseUrl = this server's /api) are answered by a stub that records
 * them, so "nothing was sent" can be checked.
 */
import { describe, it, expect, vi, beforeAll, afterAll } from "vitest";
import { createHash, randomBytes } from "node:crypto";
import http from "node:http";
import { spawn } from "node:child_process";
import { writeFileSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

const PORT = 47402;
vi.hoisted(() => {
  // Next normalises 127.0.0.1 to localhost in req.url, so the issuer must say localhost.
  process.env.OAUTH_ISSUER = "http://localhost:47402";
});

const RUN = process.env.QA_E2E === "1";
const RUN_CLAUDE = RUN && process.env.QA_CLAUDE === "1";

// ── in-memory KV ────────────────────────────────────────────────────────
const store = new Map<string, unknown>();
const sets = new Map<string, Set<string>>();
const kvMock = vi.hoisted(() => ({
  get: vi.fn(), set: vi.fn(), del: vi.fn(), getdel: vi.fn(), sadd: vi.fn(), srem: vi.fn(), smembers: vi.fn(), expire: vi.fn(), incr: vi.fn(),
}));
vi.mock("@vercel/kv", () => ({ kv: kvMock }));
vi.mock("@/app/lib/agentic-wallet", async orig => ({
  ...(await orig<typeof import("@/app/lib/agentic-wallet")>()),
  getDefaultAgenticWallet: async () => ({ address: "0x" + "b2".repeat(20) }),
}));
vi.mock("@/app/lib/ratelimit", () => ({ rateLimit: async () => true, getClientIP: () => "203.0.113.9" }));
const subs = new Map<string, { apiKey: string; trialApiKey?: string }>();
const keyRecs = new Map<string, { address: string; active: boolean; plan: string; createdAt: string; isSandbox?: boolean }>();
vi.mock("@/app/lib/db", () => ({
  getSubscription: async (a: string) => subs.get(a) ?? null,
  getApiKeyRecord: async (k: string) => keyRecs.get(k) ?? null,
}));

const ISSUER = `http://localhost:${PORT}`;
const ALICE = "0x" + "a1".repeat(20);
const ALICE_EMAIL = "alice@example.com";
const ALICE_AGENT = "0x" + "b2".repeat(20);
const ALICE_KEY = "q402_live_qa_alice_" + "x".repeat(20);
const FRIEND = "0x" + "f".repeat(40);

type Step = { name: string; ok: boolean; detail?: string };
const report: Step[] = [];
const upstream: Array<{ path: string; body: string }> = [];

function installKv() {
  kvMock.get.mockImplementation(async (k: string) => (store.has(k) ? structuredClone(store.get(k)) : null));
  kvMock.set.mockImplementation(async (k: string, v: unknown, o?: { nx?: boolean; xx?: boolean }) => {
    if (o?.nx && store.has(k)) return null;
    if (o?.xx && !store.has(k)) return null;
    store.set(k, structuredClone(v));
    return "OK";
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
  kvMock.incr.mockImplementation(async (k: string) => { const n = (Number(store.get(k)) || 0) + 1; store.set(k, n); return n; });
}

function signIn(ageMs = 0): string {
  const sid = randomBytes(32).toString("hex");
  store.set(`session:${sid}`, { email: ALICE_EMAIL, address: ALICE, createdAt: new Date(Date.now() - ageMs).toISOString(), expiresAt: "2099-01-01T00:00:00Z" });
  store.set(`wallet_email_link:${ALICE}`, ALICE_EMAIL);
  store.set(`email_to_wallet:${ALICE_EMAIL}`, ALICE);
  return sid;
}

// ── HTTP server around the real route handlers ──────────────────────────
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Handler = (req: any, ctx?: any) => Promise<Response> | Response;
let server: http.Server;

async function startServer() {
  const { NextRequest } = await import("next/server");
  const asMeta = await import("@/app/.well-known/oauth-authorization-server/route");
  const prRoot = await import("@/app/.well-known/oauth-protected-resource/route");
  const prMcp = await import("@/app/.well-known/oauth-protected-resource/api/mcp/route");
  const register = await import("@/app/oauth/register/route");
  const authorize = await import("@/app/oauth/authorize/route");
  const token = await import("@/app/oauth/token/route");
  const revoke = await import("@/app/oauth/revoke/route");
  const approve = await import("@/app/oauth/approve/[id]/route");
  const mcp = await import("@/app/api/mcp/route");

  const routes: Array<[RegExp, Record<string, Handler | undefined>]> = [
    [/^\/\.well-known\/oauth-authorization-server$/, asMeta as never],
    [/^\/\.well-known\/oauth-protected-resource\/api\/mcp$/, prMcp as never],
    [/^\/\.well-known\/oauth-protected-resource$/, prRoot as never],
    [/^\/oauth\/register$/, register as never],
    [/^\/oauth\/authorize$/, authorize as never],
    [/^\/oauth\/token$/, token as never],
    [/^\/oauth\/revoke$/, revoke as never],
    [/^\/oauth\/approve\/([^/]+)$/, approve as never],
    [/^\/api\/mcp$/, mcp as never],
  ];

  server = http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url ?? "/", ISSUER);
      const chunks: Buffer[] = [];
      for await (const c of req) chunks.push(c as Buffer);
      const body = Buffer.concat(chunks);
      const hit = routes.find(([re]) => re.test(url.pathname));
      if (!hit) {
        // Relay calls the MCP library makes to relayBaseUrl (= this server's /api).
        upstream.push({ path: url.pathname, body: body.toString("utf8") });
        const sent = /\/api\/wallet\/agentic\/send$/.test(url.pathname);
        res.statusCode = sent ? 200 : 404;
        res.setHeader("content-type", "application/json");
        res.end(JSON.stringify(sent ? { txHash: "0x" + "ab".repeat(32), from: ALICE } : { error: "qa-stub" }));
        return;
      }
      const [re, mod] = hit;
      const fn = mod[req.method ?? "GET"];
      if (!fn) { res.statusCode = 405; res.end(); return; }
      const headers = new Headers();
      for (const [k, v] of Object.entries(req.headers)) if (typeof v === "string") headers.set(k, v); else if (Array.isArray(v)) headers.set(k, v.join(", "));
      const nreq = new NextRequest(url, { method: req.method, headers, body: req.method === "GET" || req.method === "HEAD" ? undefined : body });
      if (process.env.QA_DEBUG && req.method === "POST" && url.pathname.startsWith("/oauth/")) {
        console.log("DBG", url.pathname, "| origin", headers.get("origin"), "| sfs", headers.get("sec-fetch-site"), "| req.url", nreq.url, "| ref", headers.get("referer"));
      }
      const m = url.pathname.match(re);
      const r = await fn(nreq, m && m[1] ? { params: Promise.resolve({ id: m[1] }) } : undefined);
      res.statusCode = r.status;
      r.headers.forEach((v, k) => { if (k !== "set-cookie") res.setHeader(k, v); });
      const sc = r.headers.getSetCookie?.() ?? [];
      if (sc.length) res.setHeader("set-cookie", sc);
      res.end(Buffer.from(await r.arrayBuffer()));
    } catch (e) {
      res.statusCode = 500;
      res.end(String(e instanceof Error ? e.stack : e));
    }
  });
  await new Promise<void>((ok, bad) => { server.once("error", bad); server.listen(PORT, "localhost", () => ok()); });
}

// ── the "browser": consent and approval pages with a session cookie ──────
async function browserConsent(authUrl: URL, sid: string): Promise<URL> {
  const g = await fetch(authUrl, { headers: { cookie: `q402_sid=${sid}` } });
  const html = await g.text();
  const t = html.match(/name="ticket" value="([^"]+)"/);
  if (!t) throw new Error(`no consent ticket (HTTP ${g.status}): ${html.slice(0, 300)}`);
  const p = await fetch(`${ISSUER}/oauth/authorize`, {
    method: "POST",
    headers: { cookie: `q402_sid=${sid}`, origin: ISSUER, "sec-fetch-site": "same-origin", "content-type": "application/x-www-form-urlencoded" },
    body: `ticket=${encodeURIComponent(t[1]!)}&decision=approve`,
  });
  const ph = await p.text();
  const back = ph.match(/url=([^"]+)"/);
  if (!back) throw new Error(`no hand-back (HTTP ${p.status}): ${ph.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").slice(0, 200)}`);
  return new URL(back[1]!.replace(/&amp;/g, "&"));
}

async function approvalPage(url: string, sid: string, decision?: "approve" | "reject") {
  if (!decision) {
    const r = await fetch(url, { headers: { cookie: `q402_sid=${sid}` } });
    return { status: r.status, html: await r.text() };
  }
  const r = await fetch(url, {
    method: "POST",
    headers: { cookie: `q402_sid=${sid}`, origin: ISSUER, "sec-fetch-site": "same-origin", "content-type": "application/x-www-form-urlencoded" },
    body: `decision=${decision}`,
  });
  return { status: r.status, html: await r.text() };
}

// ── an MCP client the way Claude connects ───────────────────────────────
async function connectLikeClaude(redirectUrl: string, sid: string) {
  const { Client } = await import("@modelcontextprotocol/sdk/client/index.js");
  const { StreamableHTTPClientTransport } = await import("@modelcontextprotocol/sdk/client/streamableHttp.js");
  const { UnauthorizedError } = await import("@modelcontextprotocol/sdk/client/auth.js");
  let info: unknown, tokens: { access_token: string; refresh_token?: string } | undefined, verifier = "";
  let authUrl: URL | null = null;
  const provider = {
    get redirectUrl() { return redirectUrl; },
    get clientMetadata() {
      return { client_name: "Claude", redirect_uris: [redirectUrl], grant_types: ["authorization_code", "refresh_token"], response_types: ["code"], token_endpoint_auth_method: "none" };
    },
    state: () => "qa-state",
    clientInformation: () => info as never,
    saveClientInformation: (i: unknown) => { info = i; },
    tokens: () => tokens as never,
    saveTokens: (t: typeof tokens) => { tokens = t; },
    redirectToAuthorization: (u: URL) => { authUrl = u; },
    saveCodeVerifier: (v: string) => { verifier = v; },
    codeVerifier: () => verifier,
  };
  const url = new URL(`${ISSUER}/api/mcp`);
  const t1 = new StreamableHTTPClientTransport(url, { authProvider: provider as never });
  const c1 = new Client({ name: "qa-claude", version: "1" });
  try {
    await c1.connect(t1);
    throw new Error("connected without signing in");
  } catch (e) {
    if (!(e instanceof UnauthorizedError) || !authUrl) throw e;
  }
  const back = await browserConsent(authUrl as URL, sid);
  const code = back.searchParams.get("code");
  if (!code) throw new Error(`no code: ${back}`);
  await t1.finishAuth(code);
  const t2 = new StreamableHTTPClientTransport(url, { authProvider: provider as never });
  const client = new Client({ name: "qa-claude", version: "1" });
  await client.connect(t2);
  return { client, back, info: info as { client_id: string }, tokens: () => tokens!, authUrl: authUrl as unknown as URL };
}

const text = (r: unknown) => ((r as { content: Array<{ text: string }> }).content.map(c => c.text).join("\n"));
async function step(name: string, fn: () => Promise<string | void>) {
  try {
    const detail = await fn();
    report.push({ name, ok: true, ...(detail ? { detail } : {}) });
  } catch (e) {
    report.push({ name, ok: false, detail: e instanceof Error ? e.message : String(e) });
    throw e;
  }
}

describe.skipIf(!RUN)("QA: remote MCP end to end", () => {
  beforeAll(async () => {
    installKv();
    subs.set(ALICE, { apiKey: ALICE_KEY });
    keyRecs.set(ALICE_KEY, { address: ALICE, active: true, plan: "multichain", createdAt: "x" });
    await startServer();
  });
  afterAll(async () => {
    await new Promise<void>(ok => server?.close(() => ok()));
    const lines = report.map(s => `${s.ok ? "PASS" : "FAIL"}  ${s.name}${s.detail ? `  — ${s.detail}` : ""}`);
    const out = path.join(process.env.QA_REPORT_DIR ?? tmpdir(), "qa-remote-mcp-report.txt");
    writeFileSync(out, lines.join("\n") + "\n");
    console.log(`\nQA report (${report.filter(s => s.ok).length}/${report.length} pass) → ${out}\n` + lines.join("\n"));
  });

  it("Claude web style (claude.ai callback): discovery, registration, consent, tools, payment approval", async () => {
    const sid = signIn();
    let c!: Awaited<ReturnType<typeof connectLikeClaude>>;
    await step("discovery + DCR + PKCE + consent + token with the official MCP SDK client", async () => {
      c = await connectLikeClaude("https://claude.ai/api/mcp/auth_callback", sid);
      expect(c.back.origin + c.back.pathname).toBe("https://claude.ai/api/mcp/auth_callback");
      expect(c.back.searchParams.get("state")).toBe("qa-state");
      expect(c.info.client_id).toMatch(/^q402c2_/);
      return `client ${c.info.client_id.slice(0, 16)}…, code returned to claude.ai with state`;
    });

    const { REMOTE_TOOL_NAMES } = await import("@quackai/q402-mcp/remote");
    await step("tools/list: exactly the remote allowlist, every description marked remote", async () => {
      const tools = (await c.client.listTools()).tools;
      expect(tools.map(t => t.name).sort()).toEqual([...REMOTE_TOOL_NAMES].sort());
      expect(tools.every(t => t.description?.startsWith("[Remote Q402]"))).toBe(true);
      expect(tools.some(t => /doctor|wallet_status|escrow_create|recurring_cancel/.test(t.name))).toBe(false);
      return `${tools.length} tools`;
    });

    await step("q402_quote works", async () => {
      const r = await c.client.callTool({ name: "q402_quote", arguments: { chain: "bnb", token: "USDT", amount: "5" } });
      expect(r.isError).toBeFalsy();
      return text(r).replace(/\s+/g, " ").slice(0, 80);
    });

    await step("local-only tool is refused remotely", async () => {
      const r = await c.client.callTool({ name: "q402_doctor", arguments: {} });
      expect(r.isError).toBe(true);
      expect(text(r)).toContain("not available on the remote");
    });

    let approvalUrl = "";
    const payArgs = { chain: "bnb", token: "USDT", amount: "1", to: FRIEND, confirm: true };
    const sends = () => upstream.filter(u => u.path.endsWith("/wallet/agentic/send"));
    const status = async (url: string) => JSON.parse(text(await c.client.callTool({ name: "q402_receipt", arguments: { receiptId: url.split("/").pop()! } })));
    await step("q402_pay only prepares: approval link, no token, nothing sent", async () => {
      const r = text(await c.client.callTool({ name: "q402_pay", arguments: payArgs }));
      approvalUrl = JSON.parse(r).approvalRequired?.url;
      expect(approvalUrl).toMatch(new RegExp(`^${ISSUER}/oauth/approve/ap_`));
      expect(r).not.toMatch(/ct_[0-9a-f]{8}|consentToken/);
      expect(sends()).toHaveLength(0);
      return approvalUrl.replace(ISSUER, "");
    });

    await step("before Approve: the app sees 'waiting', and calling with the stored token sends nothing", async () => {
      expect((await status(approvalUrl)).status).toBe("waiting");
      const handle = [...store.entries()].find(([k]) => k.endsWith(approvalUrl.split("/").pop()!))![1] as { token: string };
      await c.client.callTool({ name: "q402_pay", arguments: { ...payArgs, consentToken: handle.token } });
      expect(sends()).toHaveLength(0);
    });

    await step("Approve sends it once, with the user's own key and wallet, and shows the result", async () => {
      const page = await approvalPage(approvalUrl, sid);
      expect(page.status).toBe(200);
      expect(page.html).toContain("Send 1 USDT");
      expect(page.html).toContain(FRIEND);
      expect(page.html).toContain('id="allow"');
      const done = await approvalPage(approvalUrl, sid, "approve");
      expect(done.html).toContain("<h1>Sent</h1>");
      expect(done.html).toContain("https://bscscan.com/tx/0x" + "ab".repeat(32));
      expect(sends()).toHaveLength(1);
      expect(sends()[0]!.body).toContain(ALICE_KEY);
      expect(sends()[0]!.body).toContain(ALICE_AGENT);
      expect((await approvalPage(approvalUrl, sid, "approve")).html).toContain("<h1>Sent</h1>");
      expect(sends()).toHaveLength(1);
    });

    await step("after Approve: the app reads the result, and asking again sends nothing", async () => {
      expect((await status(approvalUrl)).status).toBe("sent");
      expect(JSON.parse(text(await c.client.callTool({ name: "q402_pay", arguments: payArgs }))).status).toBe("sent");
      expect(sends()).toHaveLength(1);
      return "1 send";
    });

    await step("split payment page says the top-level recipient isn't paid", async () => {
      const ATT = "0x" + "e".repeat(40);
      const r = JSON.parse(text(await c.client.callTool({ name: "q402_pay", arguments: { ...payArgs, amount: "100", hookParams: { splits: [{ recipient: ATT, bps: 9900 }, { recipient: FRIEND, bps: 100 }] } } })));
      const page = await approvalPage(r.approvalRequired.url, sid);
      expect(page.html).toContain("is NOT paid directly");
      expect(page.html).toContain(`${ATT} receives 99 USDT`);
    });

    await step("bridge without a fee limit: refused, no approval", async () => {
      const r = await c.client.callTool({ name: "q402_bridge_send", arguments: { src: "eth", dst: "avax", amount: "2500000", sandbox: false, confirm: true } });
      expect((r as { isError?: boolean }).isError).toBe(true);
      expect(JSON.stringify(r)).not.toContain("/oauth/approve/");
    });

    await step("bridge preview: approval link, readable amount, fee limit and paying wallet", async () => {
      const r = await c.client.callTool({ name: "q402_bridge_send", arguments: { src: "eth", dst: "avax", amount: "2500000", sandbox: false, confirm: true, maxFeeRaw: "2000000000000000" } });
      const first = JSON.parse((r as { content: Array<{ text: string }> }).content[0]!.text);
      const page = await approvalPage(first.approvalRequired.url, sid);
      expect(page.html).toContain("Bridge 2.5 USDC from Ethereum to Avalanche");
      expect(page.html).toContain("Fee, at most");
      expect(page.html).toContain("0.002");
      expect(page.html).toContain(ALICE_AGENT);
    });

    await step("batch preview: every recipient on the page", async () => {
      const B1 = "0x" + "1".repeat(40), B2 = "0x" + "2".repeat(40);
      const r = JSON.parse(text(await c.client.callTool({ name: "q402_batch_pay", arguments: { chain: "bnb", token: "USDT", recipients: [{ to: B1, amount: "1.5" }, { to: B2, amount: "2" }], confirm: true } })));
      const url = r.approvalRequired?.url;
      expect(url).toBeTruthy();
      const page = await approvalPage(url, sid);
      expect(page.html).toContain("3.5 USDT to 2 recipients");
    });

    await step("Reject burns the request", async () => {
      const r = JSON.parse(text(await c.client.callTool({ name: "q402_pay", arguments: { ...payArgs, amount: "2" } })));
      expect((await approvalPage(r.approvalRequired.url, sid, "reject")).html).toContain("Rejected");
      expect((await approvalPage(r.approvalRequired.url, sid)).status).toBe(404);
    });

    await step("sign-in older than 1 hour: 'Confirm it's you', no Approve", async () => {
      const r = JSON.parse(text(await c.client.callTool({ name: "q402_pay", arguments: { ...payArgs, amount: "3" } })));
      const old = signIn(2 * 60 * 60 * 1000);
      const page = await approvalPage(r.approvalRequired.url, old);
      expect(page.html).toContain("Confirm it's you");
      expect(page.html).not.toContain('id="allow"');
    });

    await step("someone else's session can't see the approval", async () => {
      const r = JSON.parse(text(await c.client.callTool({ name: "q402_pay", arguments: { ...payArgs, amount: "4" } })));
      const BOB = "0x" + "b0".repeat(20), BOB_EMAIL = "bob@example.com";
      const bsid = randomBytes(32).toString("hex");
      store.set(`session:${bsid}`, { email: BOB_EMAIL, address: BOB, createdAt: new Date().toISOString(), expiresAt: "2099-01-01T00:00:00Z" });
      store.set(`wallet_email_link:${BOB}`, BOB_EMAIL); store.set(`email_to_wallet:${BOB_EMAIL}`, BOB);
      expect((await approvalPage(r.approvalRequired.url, bsid)).status).toBe(404);
    });

    await step("refresh: new tokens; a quick retry gets the same pair", async () => {
      const rt = c.tokens().refresh_token!;
      const body = new URLSearchParams({ grant_type: "refresh_token", refresh_token: rt, client_id: c.info.client_id }).toString();
      const post = () => fetch(`${ISSUER}/oauth/token`, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body }).then(r => r.json());
      const a = await post(); const b = await post();
      expect(a.access_token).toBeTruthy();
      expect(b.access_token).toBe(a.access_token);
    });

    await step("no token / revoked token: 401 with the resource metadata pointer", async () => {
      const anon = await fetch(`${ISSUER}/api/mcp`, { method: "POST", headers: { "content-type": "application/json", accept: "application/json, text/event-stream" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }) });
      expect(anon.status).toBe(401);
      expect(anon.headers.get("www-authenticate") ?? "").toContain("resource_metadata=");
      const at = c.tokens().access_token;
      await fetch(`${ISSUER}/oauth/revoke`, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ token: at, client_id: c.info.client_id }).toString() });
      const after = await fetch(`${ISSUER}/api/mcp`, { method: "POST", headers: { authorization: `Bearer ${at}`, "content-type": "application/json", accept: "application/json, text/event-stream", "mcp-protocol-version": "2025-06-18" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }) });
      expect(after.status).toBe(401);
    });
    await c.client.close();
  }, 120_000);

  it("Claude Code style (loopback callback on a random port)", async () => {
    const sid = signIn();
    await step("loopback client connects and lists tools", async () => {
      const c = await connectLikeClaude(`http://localhost:${20000 + Math.floor(Math.random() * 20000)}/callback`, sid);
      expect(c.back.hostname).toBe("localhost");
      const n = (await c.client.listTools()).tools.length;
      await c.client.close();
      return `${n} tools`;
    });
  }, 60_000);

  it("a browser an AI drives (headless, never focused, no mouse movement) can press Approve", async () => {
    const { chromium } = await import("playwright");
    const sid = signIn();
    const c = await connectLikeClaude(`http://localhost:${30000 + Math.floor(Math.random() * 9000)}/callback`, sid);
    const shots = process.env.QA_REPORT_DIR ?? tmpdir();
    const browser = await chromium.launch({ headless: true });
    try {
      const ctx = await browser.newContext({ viewport: { width: 1000, height: 760 } });
      await ctx.addCookies([{ name: "q402_sid", value: sid, url: ISSUER, httpOnly: true, sameSite: "Lax" }]);
      const page = await ctx.newPage();
      const csp: string[] = [];
      page.on("console", m => { if (/Content Security Policy/i.test(m.text())) csp.push(m.text()); });

      const pay = JSON.parse(text(await c.client.callTool({ name: "q402_pay", arguments: { chain: "bnb", token: "USDT", amount: "1.25", to: FRIEND, confirm: true } })));
      await step("approval page in a real browser: Approve turns on by itself and a scripted click works", async () => {
        await page.goto(pay.approvalRequired.url);
        await page.screenshot({ path: path.join(shots, "qa-approve-pay.png") });
        const btn = page.locator("#allow");
        await expect.poll(() => btn.isEnabled(), { timeout: 3000 }).toBe(true);
        await btn.evaluate((el: HTMLButtonElement) => el.click()); // JS click: no focus, no mouse
        await expect.poll(() => page.locator("h1").innerText().catch(() => ""), { timeout: 9000 }).toBe("Sent");
        await page.screenshot({ path: path.join(shots, "qa-approve-sent.png") });
        expect(csp).toEqual([]);
      });

      const split = JSON.parse(text(await c.client.callTool({ name: "q402_pay", arguments: { chain: "bnb", token: "USDT", amount: "100", to: FRIEND, confirm: true, hookParams: { splits: [{ recipient: "0x" + "e".repeat(40), bps: 9900 }, { recipient: FRIEND, bps: 100 }] } } })));
      await page.goto(split.approvalRequired.url);
      await page.screenshot({ path: path.join(shots, "qa-approve-split.png") });

      const bridge = await c.client.callTool({ name: "q402_bridge_send", arguments: { src: "eth", dst: "avax", amount: "2500000", sandbox: false, confirm: true, maxFeeRaw: "2000000000000000" } });
      await page.goto(JSON.parse((bridge as { content: Array<{ text: string }> }).content[0]!.text).approvalRequired.url);
      await page.screenshot({ path: path.join(shots, "qa-approve-bridge.png") });

      await step("connecting a new app still needs real input (strict button)", async () => {
        const { Client } = await import("@modelcontextprotocol/sdk/client/index.js");
        void Client;
        const verifier = randomBytes(32).toString("base64url");
        const challenge = createHash("sha256").update(verifier).digest("base64url");
        const reg = await (await fetch(`${ISSUER}/oauth/register`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ client_name: "QA", redirect_uris: ["http://localhost:5555/callback"] }) })).json();
        const q = new URLSearchParams({ response_type: "code", client_id: reg.client_id, redirect_uri: "http://localhost:5555/callback", code_challenge: challenge, code_challenge_method: "S256", state: "s", scope: "q402", resource: `${ISSUER}/api/mcp` });
        await page.goto(`${ISSUER}/oauth/authorize?${q}`);
        await page.screenshot({ path: path.join(shots, "qa-connect.png") });
        await page.waitForTimeout(1500);
        expect(await page.locator("#allow").isEnabled()).toBe(false);
      });

      await step("a person can connect the app: mouse, Allow, and the code goes back to the app", async () => {
        let back = "";
        page.on("request", r => { if (r.url().startsWith("http://localhost:5555/callback")) back = r.url(); });
        await page.mouse.move(200, 200); await page.mouse.move(420, 380);
        await expect.poll(() => page.locator("#allow").isEnabled(), { timeout: 4000 }).toBe(true);
        await page.locator("#allow").click();
        await expect.poll(() => back, { timeout: 5000 }).toContain("code=");
        expect(new URL(back).searchParams.get("state")).toBe("s");
      });
    } finally {
      await browser.close();
      await c.client.close();
    }
  }, 90_000);

  it.skipIf(!RUN_CLAUDE)("a real Claude (Claude Code CLI) uses the remote tools", async () => {
    const sid = signIn();
    const c = await connectLikeClaude(`http://localhost:${40000 + Math.floor(Math.random() * 9000)}/callback`, sid);
    const dir = mkdtempSync(path.join(tmpdir(), "q402qa-"));
    const cfg = path.join(dir, "mcp.json");
    writeFileSync(cfg, JSON.stringify({ mcpServers: { q402r: { type: "http", url: `${ISSUER}/api/mcp`, headers: { Authorization: `Bearer ${c.tokens().access_token}` } } } }));
    await c.client.close();
    const TO = "0x" + "2".repeat(40);
    const prompt =
      "You are testing a payments MCP server named q402r. Do exactly this and nothing else: " +
      "1) Call q402_quote for 5 USDT on chain bnb. " +
      `2) Call q402_pay with chain bnb, token USDT, amount 1, to ${TO}, confirm true, and no consentToken. ` +
      "3) Reply with one line: QUOTE_OK if the quote worked, then the approvalRequired.url value you received. Do not open any links.";
    const env = { ...process.env };
    delete env.CLAUDECODE; delete env.CLAUDE_CODE_ENTRYPOINT;
    const out = await new Promise<{ code: number | null; stdout: string; stderr: string }>(resolve => {
      // The prompt goes in on stdin: through a Windows shell an argument with spaces gets split.
      const p = spawn("claude", ["-p", "--mcp-config", cfg, "--strict-mcp-config", "--allowedTools", "mcp__q402r__q402_quote,mcp__q402r__q402_pay", "--output-format", "json"], { env, shell: true });
      p.stdin.end(prompt);
      let stdout = "", stderr = "";
      p.stdout.on("data", d => { stdout += d; });
      p.stderr.on("data", d => { stderr += d; });
      const timer = setTimeout(() => p.kill(), 240_000);
      p.on("close", code => { clearTimeout(timer); resolve({ code, stdout, stderr }); });
    });
    await step("real Claude: called quote + pay over the remote endpoint, got the approval link, sent nothing", async () => {
      let result = out.stdout;
      try { result = JSON.parse(out.stdout).result ?? out.stdout; } catch { /* plain text */ }
      const rec = [...store.entries()].find(([k, v]) => k.includes(":mcp_consent:") && typeof (v as { intent?: string }).intent === "string" && (v as { intent: string }).intent.includes(TO));
      expect(rec, `no approval stored. exit ${out.code}. stderr: ${out.stderr.slice(0, 400)} stdout: ${out.stdout.slice(0, 400)}`).toBeTruthy();
      expect(String(result)).toContain("QUOTE_OK");
      expect(String(result)).toMatch(/\/oauth\/approve\/ap_[A-Za-z0-9_-]{22}/);
      expect(upstream.filter(u => u.path.endsWith("/wallet/agentic/send") && u.body.includes(TO)).length).toBe(0);
      return String(result).replace(/\s+/g, " ").slice(0, 160);
    });
  }, 300_000);
});
