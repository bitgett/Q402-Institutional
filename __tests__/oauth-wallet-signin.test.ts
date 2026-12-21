/**
 * Wallet sign-in for connecting apps, through the real routes with real
 * ethers signatures.
 *
 * W-1 a wallet with no email connects Claude and approves its own payment
 * W-2 the signature must be this wallet's, for this message, once, in time
 * W-3 the last sign-in wins; sign-out ends the wallet session
 * W-4 a wallet session reaches only its own account, and only /oauth pages
 * W-5 wallet-bind puts an already linked wallet on a new session
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createHash, randomBytes } from "node:crypto";
import { ethers } from "ethers";

const store = new Map<string, unknown>();
const sets = new Map<string, Set<string>>();
const kvMock = vi.hoisted(() => ({ get: vi.fn(), set: vi.fn(), del: vi.fn(), getdel: vi.fn(), sadd: vi.fn(), srem: vi.fn(), smembers: vi.fn(), expire: vi.fn() }));
vi.mock("@vercel/kv", () => ({ kv: kvMock }));
vi.mock("@/app/lib/ratelimit", () => ({ rateLimit: async () => true, getClientIP: () => "203.0.113.9" }));
const subs = new Map<string, Record<string, unknown>>();
const keyRecs = new Map<string, unknown>();
vi.mock("@/app/lib/db", () => ({
  getSubscription: async (a: string) => subs.get(a) ?? null,
  setSubscription: async (a: string, s: Record<string, unknown>) => { subs.set(a, s); },
  getApiKeyRecord: async (k: string) => keyRecs.get(k) ?? null,
  getScopedCredits: async () => 0, addScopedCredits: async () => 0, addTrialSubscriptionToIndex: async () => {},
  generateApiKey: async () => { throw new Error("no new keys expected"); },
  generateSandboxKey: async () => { throw new Error("no new keys expected"); },
}));
const EMAIL = "alice@example.com";
// These tests are about who may approve; running a request is in mcp-approve.test.ts.
const ran = vi.hoisted(() => vi.fn(async (_id: string, _h: unknown, _c: unknown, _r: unknown, _v: unknown, title: string) => ({ state: "sent", at: 0, title, chain: "bnb", tx: [], receiptId: null, message: null })));
vi.mock("@/app/lib/oauth/mcp-run", () => ({ runApproved: ran, getRun: async () => null, recentRun: async () => null }));
vi.mock("@/app/lib/google-auth", () => ({ verifyGoogleIdToken: async () => ({ ok: true, identity: { email: "alice@example.com", sub: "g-1", name: "A", picture: "" } }) }));
vi.mock("@/app/lib/agentic-wallet", () => ({ getDefaultAgenticWallet: async () => null, listAgenticWallets: async () => [], migrateCustodialWalletsToEoa: async () => ({ ok: true }) }));

import { NextRequest, type NextResponse } from "next/server";
import { DELETE as walletEnd, GET as walletStart, POST as walletFinish } from "@/app/oauth/wallet/route";
import { GET as signin } from "@/app/oauth/signin/route";
import { POST as signout } from "@/app/oauth/signout/route";
import { GET as authorizeGet, POST as authorizePost } from "@/app/oauth/authorize/route";
import { POST as tokenPost } from "@/app/oauth/token/route";
import { GET as approveGet, POST as approvePost } from "@/app/oauth/approve/[id]/route";
import { GET as connectionsGet } from "@/app/oauth/connections/route";
import { POST as google } from "@/app/api/auth/google/route";
import { POST as logout } from "@/app/api/auth/logout/route";
import { GET as me } from "@/app/api/auth/me/route";
import { POST as walletBind } from "@/app/api/auth/wallet-bind/route";
import { createFreshChallenge } from "@/app/lib/auth";
import { registerClient, verifyAccessToken } from "@/app/lib/oauth/store";
import { consentBackendFor } from "@/app/lib/oauth/mcp-consent";
import { MCP_RESOURCE, RETURN_COOKIE, WALLET_COOKIE } from "@/app/lib/oauth/config";

const O = "https://q402.quackai.ai";
const CB = "https://claude.ai/api/mcp/auth_callback";
const FRIEND = "0x" + "f".repeat(40);
const wallet = new ethers.Wallet("0x" + "11".repeat(32));
const W = wallet.address.toLowerCase();
const other = new ethers.Wallet("0x" + "22".repeat(32));

type Jar = Record<string, string>;
// Encoded, like the Set-Cookie value a browser sends back.
const cookie = (j: Jar) => Object.entries(j).map(([k, v]) => `${k}=${encodeURIComponent(v)}`).join("; ");
const get = (path: string, j: Jar = {}) => new NextRequest(O + path, { headers: { cookie: cookie(j) } });
const post = (path: string, body: string, j: Jar, type = "application/x-www-form-urlencoded", origin = O) =>
  new NextRequest(O + path, { method: "POST", body, headers: { origin, "content-type": type, cookie: cookie(j) } });
const ctx = (id: string) => ({ params: Promise.resolve({ id }) });
/** Apply a response's cookies to the jar, like a browser. */
const absorb = (j: Jar, r: Response) => { for (const c of (r as NextResponse).cookies.getAll()) { if (c.value) j[c.name] = c.value; else delete j[c.name]; } return j; };

async function signIn(j: Jar, signer: ethers.Wallet = wallet, address = signer.address) {
  const s = await (await walletStart(get(`/oauth/wallet?address=${address}`, j))).json();
  const r = await walletFinish(post("/oauth/wallet", JSON.stringify({ nonce: s.nonce, signature: await signer.signMessage(s.message) }), j, "application/json"));
  absorb(j, r);
  return { status: r.status, body: await r.json(), message: s.message as string, nonce: s.nonce as string };
}
/** Press the page's "Sign in" / "Use another account" link. */
async function pressSignin(j: Jar, page: Response) {
  expect(page.headers.getSetCookie()).toEqual([]); // looking at a page remembers nothing
  const href = (await page.text()).match(/href="(\/oauth\/signin\?[^"]+)"/)![1]!.replace(/&amp;/g, "&");
  const r = signin(get(href, j));
  expect(r.headers.get("location")).toBe("/?signin=app");
  absorb(j, r);
}
const verifier = "v".repeat(50);
async function authorizeUrl() {
  const c = await registerClient("Claude", [CB]);
  return { clientId: c.clientId, path: `/oauth/authorize?${new URLSearchParams({ response_type: "code", client_id: c.clientId, redirect_uri: CB, code_challenge: createHash("sha256").update(verifier).digest("base64url"), code_challenge_method: "S256", state: "s", scope: "q402", resource: MCP_RESOURCE })}` };
}
const ticketOf = (html: string) => html.match(/name="ticket" value="([^"]+)"/)![1]!;

beforeEach(() => {
  vi.useRealTimers();
  store.clear(); sets.clear(); subs.clear(); keyRecs.clear();
  kvMock.get.mockImplementation(async (k: string) => (store.has(k) ? structuredClone(store.get(k)) : null));
  kvMock.set.mockImplementation(async (k: string, v: unknown, o?: { nx?: boolean; xx?: boolean }) => {
    if ((o?.nx && store.has(k)) || (o?.xx && !store.has(k))) return null;
    store.set(k, structuredClone(v)); return "OK";
  });
  kvMock.del.mockImplementation(async (k: string) => (store.delete(k) ? 1 : 0));
  kvMock.getdel.mockImplementation(async (k: string) => { const v = store.get(k) ?? null; store.delete(k); return v; });
  kvMock.sadd.mockImplementation(async (k: string, m: string) => { sets.set(k, (sets.get(k) ?? new Set()).add(m)); return 1; });
  kvMock.srem.mockImplementation(async (k: string, m: string) => (sets.get(k)?.delete(m) ? 1 : 0));
  kvMock.smembers.mockImplementation(async (k: string) => [...(sets.get(k) ?? [])]);
  kvMock.expire.mockResolvedValue(1);
  subs.set(W, { apiKey: "q402_live_paid" }); keyRecs.set("q402_live_paid", { address: W, active: true, plan: "multichain" });
  store.set(`email_to_addr:${EMAIL}`, "email:g-1"); store.set(`trial_used_by_email:${EMAIL}`, "email:g-1");
  subs.set("email:g-1", { apiKey: "", trialApiKey: "q402_live_trial", email: EMAIL }); keyRecs.set("q402_live_trial", { address: "email:g-1", active: true, plan: "trial" });
});

async function connect(j: Jar) {
  const { clientId, path } = await authorizeUrl();
  await pressSignin(j, await authorizeGet(get(path, j)));
  const s = await signIn(j);
  expect(s.body.returnTo).toBe(path);
  const page = await (await authorizeGet(get(path, j))).text();
  expect(page).toContain(W);
  const done = await (await authorizePost(post("/oauth/authorize", `ticket=${encodeURIComponent(ticketOf(page))}&decision=approve`, j))).text();
  const code = new URL(done.match(/url=([^"]+)"/)![1]!.replace(/&amp;/g, "&")).searchParams.get("code")!;
  const t = await (await tokenPost(post("/oauth/token", new URLSearchParams({ grant_type: "authorization_code", code, client_id: clientId, redirect_uri: CB, code_verifier: verifier }).toString(), {}))).json();
  return (await verifyAccessToken(t.access_token, MCP_RESOURCE))!.grant;
}
async function pending(grantId: string): Promise<string> {
  const intent = JSON.stringify({ amount: "1", chain: "bnb", ks: "auto", rail: "q402", t: "pay", to: FRIEND, token: "USDT", wid: "", wm: "agentic-server" });
  const { approvalUrl } = (await consentBackendFor(grantId, { name: "q402_pay", args: { chain: "bnb", token: "USDT", amount: "1", to: FRIEND, confirm: true } }).put("ct_" + "a".repeat(32), { intent, intentHash: "0x" + createHash("sha256").update(intent).digest("hex"), issuedAt: new Date().toISOString() }, 780)) as { approvalUrl: string };
  return approvalUrl.split("/").pop()!;
}

describe("W-1 wallet account end to end", () => {
  it("connects with no email anywhere, then approves its payment", async () => {
    const j: Jar = {};
    const grant = await connect(j);
    expect(grant.owner).toBe(W);
    expect([...store.keys()].some(k => /email_to_wallet|wallet_email_link|^session:/.test(k))).toBe(false);
    const id = await pending(grant.grantId);
    expect(await (await approveGet(get(`/oauth/approve/${id}`, j), ctx(id))).text()).toContain("Send 1 USDT");
    expect(await (await approvePost(post(`/oauth/approve/${id}`, "decision=approve", j), ctx(id))).text()).toContain("<h1>Sent</h1>");
    expect(ran).toHaveBeenCalledTimes(1);
    expect(await (await connectionsGet(get("/oauth/connections", j))).text()).toContain("Claude");
  });
  it("signed out, the approval link comes back after wallet sign-in", async () => {
    const id = await pending((await connect({})).grantId);
    const j: Jar = {};
    await pressSignin(j, await approveGet(get(`/oauth/approve/${id}`, j), ctx(id)));
    expect((await signIn(j)).body.returnTo).toBe(`/oauth/approve/${id}`);
    expect(j[RETURN_COOKIE]).toBeUndefined();
  });
});

describe("W-2 the signature", () => {
  it("says what it's for, and that it moves nothing", async () => {
    const { message } = await signIn({});
    expect(message).toContain("to connect an app, such as Claude");
    expect(message).toContain("up to 90 days");
    expect(message).toContain("does not move funds");
    expect(message.startsWith("q402.quackai.ai wants you to sign in") || message.startsWith("localhost")).toBe(true);
  });
  it("someone else's signature, a reused nonce, a late one and a wrong message are refused", async () => {
    const j: Jar = {};
    expect((await signIn(j, other, wallet.address)).status).toBe(401);
    expect(j[WALLET_COOKIE]).toBeUndefined();
    const ok = await signIn({});
    const again = await walletFinish(post("/oauth/wallet", JSON.stringify({ nonce: ok.nonce, signature: await wallet.signMessage(ok.message) }), {}, "application/json"));
    expect(again.status).toBe(401);
    const s = await (await walletStart(get(`/oauth/wallet?address=${W}`))).json();
    const sig = await wallet.signMessage(s.message);
    vi.useFakeTimers({ now: Date.now() + 6 * 60_000, toFake: ["Date"] });
    expect((await walletFinish(post("/oauth/wallet", JSON.stringify({ nonce: s.nonce, signature: sig }), {}, "application/json"))).status).toBe(401);
  });
  it("a signature for another Q402 action doesn't sign in here, and ours doesn't work there", async () => {
    const c = await createFreshChallenge(W);
    const s = await (await walletStart(get(`/oauth/wallet?address=${W}`))).json();
    expect((await walletFinish(post("/oauth/wallet", JSON.stringify({ nonce: s.nonce, signature: await wallet.signMessage(c.message) }), {}, "application/json"))).status).toBe(401);
    const sid = randomBytes(32).toString("hex");
    store.set(`session:${sid}`, { email: EMAIL, createdAt: new Date().toISOString(), expiresAt: "2099-01-01T00:00:00Z" });
    const s2 = await (await walletStart(get(`/oauth/wallet?address=${W}`))).json();
    const bind = await walletBind(post("/api/auth/wallet-bind", JSON.stringify({ address: W, challenge: c.challenge, signature: await wallet.signMessage(s2.message) }), { q402_sid: sid }, "application/json"));
    expect(bind.status).toBe(401);
  });
  it("other sites and bad addresses are blocked", async () => {
    const s = await (await walletStart(get(`/oauth/wallet?address=${W}`))).json();
    const body = JSON.stringify({ nonce: s.nonce, signature: await wallet.signMessage(s.message) });
    expect((await walletFinish(post("/oauth/wallet", body, {}, "application/json", "https://evil.example"))).status).toBe(403);
    expect((await walletFinish(post("/oauth/wallet", body, {}, "text/plain"))).status).toBe(415);
    expect((await walletStart(get("/oauth/wallet?address=vitalik.eth"))).status).toBe(400);
  });
});

describe("W-3 the last sign-in wins", () => {
  it("Google after the wallet: the email account; a consent screen opened before is refused", async () => {
    const j: Jar = {};
    const { path } = await authorizeUrl();
    await signIn(j);
    const page = await (await authorizeGet(get(path, j))).text();
    const oldWallet = j[WALLET_COOKIE]!;
    absorb(j, await google(post("/api/auth/google", JSON.stringify({ idToken: "t" }), j, "application/json")));
    expect(j[WALLET_COOKIE]).toBeUndefined();
    expect(await (await authorizeGet(get(path, j))).text()).toContain(EMAIL);
    expect((await authorizePost(post("/oauth/authorize", `ticket=${encodeURIComponent(ticketOf(page))}&decision=approve`, j))).status).toBe(403);
    // the old cookie is dead on the server too
    expect(await (await authorizeGet(get(path, { [WALLET_COOKIE]: oldWallet }))).text()).toContain("Sign in to Q402");
  });
  it("sign-out ends it, and it ends by itself after an hour", async () => {
    const j: Jar = {};
    const { path } = await authorizeUrl();
    await signIn(j);
    absorb(j, await logout(post("/api/auth/logout", "", j)));
    expect(j[WALLET_COOKIE]).toBeUndefined();
    await signIn(j);
    vi.useFakeTimers({ now: Date.now() + 61 * 60_000, toFake: ["Date"] });
    expect(await (await authorizeGet(get(path, j))).text()).toContain("Sign in to Q402");
  });
});

describe("W-4 limits", () => {
  it("can't see or approve another account's payment", async () => {
    const id = await pending((await connect({})).grantId);
    const j: Jar = {};
    await signIn(j, other);
    expect((await approveGet(get(`/oauth/approve/${id}`, j), ctx(id))).status).toBe(404);
    expect((await approvePost(post(`/oauth/approve/${id}`, "decision=approve", j), ctx(id))).status).toBe(404);
  });
  it("isn't a site login, and a wallet without a Q402 key can't connect", async () => {
    const j: Jar = {};
    await signIn(j, other);
    expect((await (await me(get("/api/auth/me", j))).json()).authenticated).toBe(false);
    expect(await (await authorizeGet(get((await authorizeUrl()).path, j))).text()).toContain("No active API key");
  });
  it("signed in with both, the account that owns the request can approve", async () => {
    const j: Jar = {};
    const id = await pending((await connect(j)).grantId);
    const sid = randomBytes(32).toString("hex");
    store.set(`session:${sid}`, { email: EMAIL, createdAt: new Date().toISOString(), expiresAt: "2099-01-01T00:00:00Z" });
    expect(await (await approveGet(get(`/oauth/approve/${id}`, { ...j, q402_sid: sid }), ctx(id))).text()).toContain("Send 1 USDT");
  });
});

describe("W-5 wallet-bind on a new sign-in", () => {
  it("adds the already linked wallet to the session", async () => {
    store.set(`email_to_wallet:${EMAIL}`, W); store.set(`wallet_email_link:${W}`, EMAIL);
    const sid = randomBytes(32).toString("hex");
    store.set(`session:${sid}`, { email: EMAIL, createdAt: new Date().toISOString(), expiresAt: "2099-01-01T00:00:00Z" });
    const c = await createFreshChallenge(W);
    const r = await walletBind(post("/api/auth/wallet-bind", JSON.stringify({ address: W, challenge: c.challenge, signature: await wallet.signMessage(c.message) }), { q402_sid: sid }, "application/json"));
    expect((await r.json()).bound).toBe(true);
    expect((store.get(`session:${sid}`) as { address?: string }).address).toBe(W);
    expect(await (await authorizeGet(get((await authorizeUrl()).path, { q402_sid: sid }))).text()).toContain(W);
  });
});

describe("W-6 independent review", () => {
  it("disconnecting the wallet or signing out ends the app sign-in on the server", async () => {
    const { path } = await authorizeUrl();
    for (const end of [(j: Jar) => walletEnd(new NextRequest(O + "/oauth/wallet", { method: "DELETE", headers: { origin: O, cookie: cookie(j) } })), (j: Jar) => signout(post("/oauth/signout", "", j))]) {
      const j: Jar = {};
      await signIn(j);
      const kept = { ...j };
      absorb(j, await end(j));
      expect(j[WALLET_COOKIE]).toBeUndefined();
      expect(await (await authorizeGet(get(path, kept))).text()).toContain("Sign in to Q402");
    }
    const j: Jar = {};
    await signIn(j);
    const evil = await walletEnd(new NextRequest(O + "/oauth/wallet", { method: "DELETE", headers: { origin: "https://evil.example", cookie: cookie(j) } }));
    expect(evil.status).toBe(403);
  });
  it("a second wallet ends the first one's session", async () => {
    const j: Jar = {};
    await signIn(j);
    const first = { ...j };
    await signIn(j, other);
    const { path } = await authorizeUrl();
    expect(await (await authorizeGet(get(path, first))).text()).toContain("Sign in to Q402");
  });
  it("finishing the consent screen forgets the page to come back to", async () => {
    const j: Jar = {};
    const { path } = await authorizeUrl();
    await signIn(j);
    const page = await authorizeGet(get(path, j));
    const html = await page.clone().text();
    await pressSignin(j, page); // looked at "use another account", came back
    expect(j[RETURN_COOKIE]).toBeDefined();
    absorb(j, await authorizePost(post("/oauth/authorize", `ticket=${encodeURIComponent(ticketOf(html))}&decision=deny`, j)));
    expect(j[RETURN_COOKIE]).toBeUndefined();
  });
  it("/oauth/signin only remembers /oauth pages", async () => {
    for (const bad of ["https://evil.example", "//evil.example", "/dashboard", "/oauth/authorize", "/oauth/../dashboard"]) {
      const r = signin(get(`/oauth/signin?return=${encodeURIComponent(bad)}`));
      expect(r.headers.get("location")).toBe("/?signin=app");
      expect(r.headers.getSetCookie()).toEqual([]);
    }
  });
  it("the wrong account gets a way to switch, and the same page as an expired link", async () => {
    const id = await pending((await connect({})).grantId);
    const j: Jar = {};
    await signIn(j, other);
    const wrong = await (await approveGet(get(`/oauth/approve/${id}`, j), ctx(id))).text();
    const expired = await (await approveGet(get("/oauth/approve/ap_" + "A".repeat(22), j), ctx("ap_" + "A".repeat(22)))).text();
    const plain = (h: string) => h.replace(/ap_[A-Za-z0-9_-]{22}/g, "ID").replace(/nonce[-=]"?[^"' ;>]+/g, "");
    expect(wrong).toContain("Use another account");
    expect(plain(wrong)).toBe(plain(expired));
  });
  it("wallet-bind replaces an unlinked wallet on the session with the linked one", async () => {
    store.set(`email_to_wallet:${EMAIL}`, W); store.set(`wallet_email_link:${W}`, EMAIL);
    const sid = randomBytes(32).toString("hex");
    store.set(`session:${sid}`, { email: EMAIL, address: other.address.toLowerCase(), createdAt: new Date().toISOString(), expiresAt: "2099-01-01T00:00:00Z" });
    const c = await createFreshChallenge(W);
    await walletBind(post("/api/auth/wallet-bind", JSON.stringify({ address: W, challenge: c.challenge, signature: await wallet.signMessage(c.message) }), { q402_sid: sid }, "application/json"));
    expect((store.get(`session:${sid}`) as { address?: string }).address).toBe(W);
  });
});
