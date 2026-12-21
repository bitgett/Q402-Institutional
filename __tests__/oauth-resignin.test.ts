/**
 * "Confirm it's you" for wallet accounts, through the real routes:
 * stale wallet session -> /oauth/reauth -> Google sign-in -> back to the page.
 *
 * S-1 the same email gets its proven wallet back, once, and can approve
 * S-2 another email, a broken link or a missing / reused note gets no wallet
 * S-3 an email sign-in on its own never gains a wallet: the consent screen
 *     says which account it connects, the approval page explains, details hidden
 * S-4 signed-out visitors are sent to the page that opens the sign-in dialog
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createHash, randomBytes } from "node:crypto";

const store = new Map<string, unknown>();
const kvMock = vi.hoisted(() => ({ get: vi.fn(), set: vi.fn(), del: vi.fn(), getdel: vi.fn(), sadd: vi.fn(), srem: vi.fn(), smembers: vi.fn(), expire: vi.fn() }));
vi.mock("@vercel/kv", () => ({ kv: kvMock }));
vi.mock("@/app/lib/ratelimit", () => ({ rateLimit: async () => true, getClientIP: () => "203.0.113.9" }));
const subs = new Map<string, Record<string, unknown>>();
const keyRecs = new Map<string, unknown>();
vi.mock("@/app/lib/db", () => ({
  getSubscription: async (a: string) => subs.get(a) ?? null,
  setSubscription: async (a: string, s: Record<string, unknown>) => { subs.set(a, s); },
  getApiKeyRecord: async (k: string) => keyRecs.get(k) ?? null,
  getScopedCredits: async () => 0,
  addScopedCredits: async () => 0,
  addTrialSubscriptionToIndex: async () => {},
  generateApiKey: async () => { throw new Error("no new keys expected"); },
  generateSandboxKey: async () => { throw new Error("no new keys expected"); },
}));
let googleEmail = "alice@example.com";
// These tests are about who may approve; running a request is in mcp-approve.test.ts.
const ran = vi.hoisted(() => vi.fn(async (_id: string, _h: unknown, _c: unknown, _r: unknown, _v: unknown, title: string) => ({ state: "sent", at: 0, title, chain: "bnb", tx: [], receiptId: null, message: null })));
vi.mock("@/app/lib/oauth/mcp-run", () => ({ runApproved: ran, getRun: async () => null, recentRun: async () => null }));
vi.mock("@/app/lib/google-auth", () => ({ verifyGoogleIdToken: async () => ({ ok: true, identity: { email: googleEmail, sub: "g-1", name: "A", picture: "" } }) }));

import { NextRequest, type NextResponse } from "next/server";
import { POST as google } from "@/app/api/auth/google/route";
import { POST as reauth } from "@/app/oauth/reauth/route";
import { GET as authorizeGet } from "@/app/oauth/authorize/route";
import { GET as approveGet, POST as approvePost } from "@/app/oauth/approve/[id]/route";
import { registerClient } from "@/app/lib/oauth/store";
import { consentBackendFor } from "@/app/lib/oauth/mcp-consent";
import { KV_NS, MCP_RESOURCE, REBIND_COOKIE } from "@/app/lib/oauth/config";

const O = "https://q402.quackai.ai";
const EMAIL = "alice@example.com";
const WALLET = "0x" + "a1".repeat(20);
const PSEUDO = "email:g-1";
const FRIEND = "0x" + "f".repeat(40);

function session(over: Record<string, unknown> = {}, ageMs = 0) {
  const sid = randomBytes(32).toString("hex");
  store.set(`session:${sid}`, { email: EMAIL, address: WALLET, createdAt: new Date(Date.now() - ageMs).toISOString(), expiresAt: "2099-01-01T00:00:00Z", ...over });
  return sid;
}
const post = (path: string, body: string, cookies: Record<string, string>, type = "application/x-www-form-urlencoded") =>
  new NextRequest(O + path, { method: "POST", body, headers: { origin: O, "content-type": type, cookie: Object.entries(cookies).map(([k, v]) => `${k}=${v}`).join("; ") } });
const get = (path: string, sid?: string) => new NextRequest(O + path, { headers: sid ? { cookie: `q402_sid=${sid}` } : {} });
const cookiesOf = (r: Response) => Object.fromEntries((r as NextResponse).cookies.getAll().filter(c => c.value).map(c => [c.name, c.value]));
const ctx = (id: string) => ({ params: Promise.resolve({ id }) });

async function signInAgain(cookies: Record<string, string>) {
  const r = await google(post("/api/auth/google", JSON.stringify({ idToken: "t" }), cookies, "application/json"));
  const sid = cookiesOf(r).q402_sid!;
  return { sid, body: await r.json(), session: store.get(`session:${sid}`) as { address?: string } };
}
/** A payment waiting for approval on the wallet account. */
async function pendingApproval(): Promise<string> {
  store.set(`${KV_NS}:grant:g1`, { grantId: "g1", owner: WALLET, clientId: "c", clientLabel: "Claude", keyFp: createHash("sha256").update("q402-grant-key|q402_live_paid|").digest("hex"), createdAt: new Date().toISOString(), expiresAtMs: Date.now() + 1e9 });
  const intent = JSON.stringify({ amount: "1", chain: "bnb", ks: "auto", rail: "q402", t: "pay", to: FRIEND, token: "USDT", wid: "", wm: "agentic-server" });
  const { approvalUrl } = (await consentBackendFor("g1", { name: "q402_pay", args: { chain: "bnb", token: "USDT", amount: "1", to: FRIEND, confirm: true } }).put("ct_" + "a".repeat(32), { intent, intentHash: "0x" + createHash("sha256").update(intent).digest("hex"), issuedAt: new Date().toISOString() }, 780)) as { approvalUrl: string };
  return approvalUrl.split("/").pop()!;
}

beforeEach(() => {
  store.clear(); subs.clear(); keyRecs.clear(); googleEmail = EMAIL; ran.mockClear();
  kvMock.get.mockImplementation(async (k: string) => (store.has(k) ? structuredClone(store.get(k)) : null));
  kvMock.set.mockImplementation(async (k: string, v: unknown, o?: { nx?: boolean; xx?: boolean }) => {
    if ((o?.nx && store.has(k)) || (o?.xx && !store.has(k))) return null;
    store.set(k, structuredClone(v)); return "OK";
  });
  kvMock.del.mockImplementation(async (k: string) => (store.delete(k) ? 1 : 0));
  kvMock.getdel.mockImplementation(async (k: string) => { const v = store.get(k) ?? null; store.delete(k); return v; });
  kvMock.smembers.mockResolvedValue([]); kvMock.sadd.mockResolvedValue(1); kvMock.expire.mockResolvedValue(1);
  store.set(`email_to_wallet:${EMAIL}`, WALLET); store.set(`wallet_email_link:${WALLET}`, EMAIL);
  store.set(`email_to_addr:${EMAIL}`, PSEUDO); store.set(`trial_used_by_email:${EMAIL}`, PSEUDO);
  store.set("email_to_addr:bob@example.com", "email:bob"); store.set("trial_used_by_email:bob@example.com", "email:bob");
  subs.set(PSEUDO, { apiKey: "", trialApiKey: "q402_live_trial", email: EMAIL }); keyRecs.set("q402_live_trial", { address: PSEUDO, active: true, plan: "trial" });
  subs.set(WALLET, { apiKey: "q402_live_paid", email: EMAIL }); keyRecs.set("q402_live_paid", { address: WALLET, active: true, plan: "multichain" });
});

describe("S-1 same person signs in again", () => {
  it("keeps the wallet account and can approve the pending payment", async () => {
    const id = await pendingApproval();
    const old = session({}, 3 * 60 * 60 * 1000);
    expect(await (await approveGet(get(`/oauth/approve/${id}`, old), ctx(id))).text()).toContain("Confirm it's you");
    const re = await reauth(post("/oauth/reauth", `return=${encodeURIComponent(`/oauth/approve/${id}`)}`, { q402_sid: old }));
    expect(store.has(`session:${old}`)).toBe(false);
    const ck = cookiesOf(re);
    const again = await signInAgain(ck);
    expect(again.body.returnTo).toBe(`/oauth/approve/${id}`);
    expect(again.session.address).toBe(WALLET);
    const page = await (await approveGet(get(`/oauth/approve/${id}`, again.sid), ctx(id))).text();
    expect(page).toContain("Send 1 USDT");
    const ok = await approvePost(post(`/oauth/approve/${id}`, "decision=approve", { q402_sid: again.sid }), ctx(id));
    expect(await ok.text()).toContain("<h1>Sent</h1>");
    expect(ran).toHaveBeenCalledTimes(1);
    // the note works once
    expect((await signInAgain(ck)).session.address).toBeUndefined();
  });
});

describe("S-2 no wallet without proof", () => {
  const note = async () => cookiesOf(await reauth(post("/oauth/reauth", "", { q402_sid: session() })));
  it("another email", async () => {
    const ck = await note();
    googleEmail = "bob@example.com";
    expect((await signInAgain(ck)).session.address).toBeUndefined();
  });
  it("the wallet-email link changed in between", async () => {
    const ck = await note();
    store.set(`wallet_email_link:${WALLET}`, "mallory@example.com");
    expect((await signInAgain(ck)).session.address).toBeUndefined();
  });
  it("a made-up note", async () => {
    expect((await signInAgain({ [REBIND_COOKIE]: "A".repeat(43) })).session.address).toBeUndefined();
  });
  it("an email-only or unlinked session leaves no note", async () => {
    expect(cookiesOf(await reauth(post("/oauth/reauth", "", { q402_sid: session({ address: undefined }) })))[REBIND_COOKIE]).toBeUndefined();
    store.delete(`email_to_wallet:${EMAIL}`);
    expect(cookiesOf(await reauth(post("/oauth/reauth", "", { q402_sid: session() })))[REBIND_COOKIE]).toBeUndefined();
  });
});

describe("S-3 signed in by email only", () => {
  const authorizePath = async () => {
    const c = await registerClient("Claude", ["https://claude.ai/api/mcp/auth_callback"]);
    return `/oauth/authorize?${new URLSearchParams({ response_type: "code", client_id: c.clientId, redirect_uri: "https://claude.ai/api/mcp/auth_callback", code_challenge: "a".repeat(43), code_challenge_method: "S256", state: "s", scope: "q402", resource: MCP_RESOURCE })}`;
  };
  it("consent names the email account and points to the wallet account", async () => {
    const p = await authorizePath();
    const page = await (await authorizeGet(get(p, session({ address: undefined })))).text();
    expect(page).toContain("This connects your email account");
    expect(page).toContain(`${WALLET.slice(0, 6)}…${WALLET.slice(-4)}`);
    expect(await (await authorizeGet(get(p, session()))).text()).not.toContain("This connects your email account");
  });
  it("the approval page explains, and shows none of the payment", async () => {
    const id = await pendingApproval();
    const sid = session({ address: undefined });
    const r = await approveGet(get(`/oauth/approve/${id}`, sid), ctx(id));
    const page = await r.text();
    expect(r.status).toBe(403);
    expect(page).toContain("on your wallet account");
    expect(page).not.toContain(FRIEND);
    expect((await approvePost(post(`/oauth/approve/${id}`, "decision=approve", { q402_sid: sid }), ctx(id))).status).toBe(403);
    // a stranger still learns nothing
    store.set("email_to_addr:bob@example.com", "email:bob");
    expect((await approveGet(get(`/oauth/approve/${id}`, session({ email: "bob@example.com", address: undefined })), ctx(id))).status).toBe(404);
  });
});

describe("S-4 signed out", () => {
  it("the Sign in button opens the dialog, not the dashboard (which bounces home)", async () => {
    const id = await pendingApproval();
    const page = await (await approveGet(get(`/oauth/approve/${id}`), ctx(id))).text();
    expect(page).toContain(`href="/oauth/signin?return=${encodeURIComponent(`/oauth/approve/${id}`)}"`);
  });
});
