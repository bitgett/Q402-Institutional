/**
 * request-pay-route.test.ts
 *
 * Guards on POST /api/request/[id]/pay (creator-sponsored settlement):
 *  - rejects a non-open request (409)
 *  - rejects when a settlement lock is already held (409)
 *  - TAMPER-SAFETY: forwards the SERVER-derived raw amount + stored recipient
 *    to the relay, injects the creator's apiKey + source:"request", and never
 *    trusts a client-supplied amount/recipient
 *  - on relay success, flips the request to "paid"
 */
import { describe, it, expect, beforeEach, vi } from "vitest";

const store = new Map<string, unknown>();

vi.mock("@vercel/kv", () => ({
  kv: {
    get: vi.fn(async (k: string) => (store.has(k) ? store.get(k) : null)),
    set: vi.fn(async (k: string, v: unknown, opts?: { nx?: boolean }) => {
      if (opts?.nx && store.has(k)) return null;
      store.set(k, v);
      return "OK";
    }),
    del: vi.fn(async (k: string) => {
      store.delete(k);
      return 1;
    }),
    rpush: vi.fn(async (k: string, ...vals: unknown[]) => {
      const arr = (store.get(k) as unknown[]) ?? [];
      arr.push(...vals);
      store.set(k, arr);
      return arr.length;
    }),
    lrange: vi.fn(async () => []),
    ltrim: vi.fn(async () => "OK"),
  },
}));

vi.mock("@/app/lib/db", () => ({
  getSubscription: vi.fn(async () => ({
    paidAt: "",
    apiKey: "q402_live_creatorpaid",
    trialApiKey: "q402_live_creatortrial",
    plan: "pro",
    txHash: "",
    amountUSD: 0,
  })),
  hasMultichainScope: vi.fn(() => true),
  // Each test key belongs to its own owner; "q402_live_fake" doesn't exist.
  getApiKeyRecord: vi.fn(async (k: string) => (k === "q402_live_fake" ? null : { address: `owner:${k}`, active: true, plan: "pro", createdAt: "" })),
}));

const defaults = new Map<string, string>();
const walletOf = (owner: string) => "0x" + Buffer.from(owner).toString("hex").slice(-40).padStart(40, "0");
vi.mock("@/app/lib/agentic-wallet", () => ({
  resolveWallet: vi.fn(async (owner: string, id?: string | null) => (id === "0xnone" ? null : { address: id ?? defaults.get(owner) ?? walletOf(owner) })),
}));

vi.mock("@/app/lib/ratelimit", () => ({
  rateLimit: vi.fn(async () => true),
  getClientIP: vi.fn(() => "1.2.3.4"),
}));

import { POST } from "@/app/api/request/[id]/pay/route";
import {
  payreqKey,
  payreqLockKey,
  type PaymentRequest,
} from "@/app/lib/payment-request";

const RECIPIENT = "0x1111111111111111111111111111111111111111";
const PAYER = "0x2222222222222222222222222222222222222222";

function openRequest(id: string, over: Partial<PaymentRequest> = {}): PaymentRequest {
  return {
    id,
    creatorOwner: "0xcreator000000000000000000000000000000aa",
    recipient: RECIPIENT,
    chain: "eth",
    token: "USDC",
    amount: "2.5",
    status: "open",
    createdAt: new Date().toISOString(),
    expiresAt: new Date(Date.now() + 86_400_000).toISOString(),
    sandbox: false,
    ...over,
  };
}

function payReq(body: Record<string, unknown>) {
  return { json: async () => body } as unknown as Parameters<typeof POST>[0];
}
function payCtx(id: string) {
  return { params: Promise.resolve({ id }) };
}
const VALID_BODY = {
  from: PAYER,
  witnessSig: "0x" + "1".repeat(130),
  authorization: { chainId: 1, address: "0xabc", nonce: 0, yParity: 0, r: "0x1", s: "0x2" },
  nonce: "12345",
  deadline: Math.floor(Date.now() / 1000) + 600,
};

beforeEach(() => {
  store.clear();
  vi.unstubAllGlobals();
});

describe("pay route - state guards", () => {
  it("rejects a non-open request with 409", async () => {
    const id = `req_${"c".repeat(24)}`;
    store.set(payreqKey(id), openRequest(id, { status: "paid" }));
    const res = await POST(payReq(VALID_BODY), payCtx(id));
    expect(res.status).toBe(409);
  });

  it("rejects when a settlement lock is already held", async () => {
    const id = `req_${"d".repeat(24)}`;
    store.set(payreqKey(id), openRequest(id));
    store.set(payreqLockKey(id), "1"); // pre-held lock
    const res = await POST(payReq(VALID_BODY), payCtx(id));
    expect(res.status).toBe(409);
  });

  it("rejects a missing-field body with 400", async () => {
    const id = `req_${"e".repeat(24)}`;
    store.set(payreqKey(id), openRequest(id));
    const res = await POST(payReq({ from: PAYER }), payCtx(id));
    expect(res.status).toBe(400);
  });
});

describe("pay route - tamper-safety + settlement", () => {
  it("forwards the server amount + creator key + source, then marks paid", async () => {
    const id = `req_${"f".repeat(24)}`;
    store.set(payreqKey(id), openRequest(id)); // eth USDC, amount 2.5 (6 decimals)

    let captured: Record<string, unknown> | null = null;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: string, init: { body: string }) => {
        captured = JSON.parse(init.body);
        return new Response(
          JSON.stringify({ success: true, txHash: "0xfeed", receiptId: "rct_x" }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }),
    );

    // Client tries to under-pay by sending its own amount/recipient - both must be ignored.
    const res = await POST(
      payReq({ ...VALID_BODY, amount: "0.01", to: "0xattacker000000000000000000000000000000ff" }),
      payCtx(id),
    );
    const json = await res.json();

    expect(res.status).toBe(200);
    expect(json.status).toBe("paid");
    expect(json.txHash).toBe("0xfeed");

    // Server-derived raw amount: 2.5 USDC at 6 decimals = 2500000 (not the client's 0.01).
    expect(captured!.amount).toBe("2500000");
    expect(captured!.to).toBe(RECIPIENT);
    expect(captured!.source).toBe("request");
    expect(captured!.apiKey).toBe("q402_live_creatorpaid"); // eth -> multichain key
    expect(captured!.nonce).toBe("12345");

    // Request is now paid in the store.
    expect((store.get(payreqKey(id)) as PaymentRequest).status).toBe("paid");
  });
});

describe("pay route - server mode (agent pays from own wallet)", () => {
  it("forwards payerApiKey + a request-bound idempotencyKey + the human amount to the send route, then marks paid", async () => {
    const id = `req_${"a".repeat(24)}`;
    store.set(payreqKey(id), openRequest(id)); // eth USDC, amount "2.5"

    let captured: Record<string, unknown> | null = null;
    let capturedUrl = "";
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init: { body: string }) => {
        capturedUrl = String(url);
        captured = JSON.parse(init.body);
        return new Response(JSON.stringify({ txHash: "0xbeef", receiptId: "rct_y" }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }),
    );

    const res = await POST(payReq({ payerApiKey: "q402_live_payer", confirm: true }), payCtx(id));
    const json = await res.json();

    expect(res.status).toBe(200);
    expect(json.status).toBe("paid");
    expect(capturedUrl).toContain("/api/wallet/agentic/send"); // server-mode routes through send
    expect(captured!.apiKey).toBe("q402_live_payer"); // payer's own key, not the creator's
    // Idempotency bound to the request (not the call) so a re-pay can't double-settle.
    expect(captured!.idempotencyKey).toBe(`payreq-${id}`);
    // Server mode passes the HUMAN amount (the send route does its own parseUnits).
    expect(captured!.amount).toBe("2.5");
    expect(captured!.to).toBe(RECIPIENT);
    expect(captured!.witnessSig).toBeUndefined();

    expect((store.get(payreqKey(id)) as PaymentRequest).status).toBe("paid");
  });
});

describe("pay route - H1/H2/M1 regression guards", () => {
  function stubSend(resp: Record<string, unknown>) {
    const captured: { body: Record<string, unknown> | null } = { body: null };
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: string, init: { body: string }) => {
        captured.body = JSON.parse(init.body);
        return new Response(JSON.stringify(resp), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }),
    );
    return captured;
  }

  // H1: server-mode request payments must carry source:"request" so they land
  // in the Activity "Requests" rail (ActivityView filters source==="request"),
  // not "Manual sends". Pre-fix /send hardcoded source:"send".
  it("H1: server mode tags the send with source:'request'", async () => {
    const id = `req_${"1".repeat(24)}`;
    store.set(payreqKey(id), openRequest(id));
    const cap = stubSend({ txHash: "0xb", receiptId: "rct_z", walletId: "0xW" });
    const res = await POST(payReq({ payerApiKey: "q402_live_payer", confirm: true }), payCtx(id));
    expect(res.status).toBe(200);
    expect(cap.body!.source).toBe("request");
  });

  // H2b: a client-supplied idempotencyKey must NOT override the request-bound
  // key — allowing it would weaken the per-request dedup.
  it("H2b: server mode ignores a client-supplied idempotencyKey", async () => {
    const id = `req_${"2".repeat(24)}`;
    store.set(payreqKey(id), openRequest(id));
    const cap = stubSend({ txHash: "0xb", walletId: "0xW" });
    await POST(
      payReq({ payerApiKey: "q402_live_payer", confirm: true, idempotencyKey: "attacker-custom-key-123" }),
      payCtx(id),
    );
    expect(cap.body!.idempotencyKey).toBe(`payreq-${id}`);
  });

  // M1: paidBy must be the RESOLVED wallet address /send echoes back, even when
  // the client pinned no walletId. Pre-fix paidBy was (body.walletId ?? "") = "".
  it("M1: records the resolved wallet address from /send as paidBy", async () => {
    const id = `req_${"3".repeat(24)}`;
    store.set(payreqKey(id), openRequest(id));
    stubSend({ txHash: "0xb", receiptId: "rct_w", walletId: "0xABCdef0000000000000000000000000000000001" });
    await POST(payReq({ payerApiKey: "q402_live_payer", confirm: true }), payCtx(id));
    const rec = store.get(payreqKey(id)) as PaymentRequest;
    expect(rec.paidBy).toBe("0xabcdef0000000000000000000000000000000001");
  });

  // H2: the durable request-scoped settled marker must block a second
  // settlement even if the record reverts to `open` (markRequestPaid failed +
  // lock expired). The per-payer send idempotency marker does NOT cover this
  // cross-payer case — this request-scoped marker is the real guard.
  it("H2: durable settled marker blocks a re-pay after the record reverts to open", async () => {
    const id = `req_${"4".repeat(24)}`;
    store.set(payreqKey(id), openRequest(id));
    stubSend({ txHash: "0xPAID1", walletId: "0xW" });
    const first = await POST(payReq({ payerApiKey: "q402_live_payer", confirm: true }), payCtx(id));
    expect(first.status).toBe(200);

    // Simulate the failure window: force the record back to open and clear the
    // 120s pay lock (as if it expired), leaving only the durable marker.
    const rec = store.get(payreqKey(id)) as PaymentRequest;
    store.set(payreqKey(id), { ...rec, status: "open", paidTxHash: undefined, paidAt: undefined });
    store.delete(payreqLockKey(id));

    const second = await POST(payReq({ payerApiKey: "q402_live_payer", confirm: true }), payCtx(id));
    expect(second.status).toBe(409);
    const body = await second.json();
    expect(body.status).toBe("paid");
    expect(body.txHash).toBe("0xPAID1"); // marker-path 409 (not the lock-held 409)
  });
});

describe("pay route - expected terms", () => {
  const okFetch = () =>
    vi.fn(async () => new Response(JSON.stringify({ txHash: "0xbeef", receiptId: "rct_y" }), { status: 200, headers: { "Content-Type": "application/json" } }));

  it("settles when the expected terms match the stored request", async () => {
    const id = `req_${"b".repeat(24)}`;
    const r = openRequest(id);
    store.set(payreqKey(id), r);
    const f = okFetch();
    vi.stubGlobal("fetch", f);
    const expectTerms = { amount: r.amount, token: r.token, chain: r.chain, recipient: r.recipient.toUpperCase().replace("0X", "0x") };
    const res = await POST(payReq({ payerApiKey: "q402_live_payer", expect: expectTerms }), payCtx(id));
    expect(res.status).toBe(200);
    expect(f).toHaveBeenCalledTimes(1);
  });

  it("refuses with 409 and moves nothing when any expected term differs", async () => {
    const id = `req_${"c".repeat(24)}`;
    const r = openRequest(id);
    store.set(payreqKey(id), r);
    const f = okFetch();
    vi.stubGlobal("fetch", f);
    for (const bad of [
      { amount: "999", token: r.token, chain: r.chain, recipient: r.recipient },
      { amount: r.amount, token: r.token, chain: r.chain, recipient: "0x" + "9".repeat(40) },
      { amount: r.amount, token: r.token, chain: r.chain },
      "nope",
    ]) {
      const res = await POST(payReq({ payerApiKey: "q402_live_payer", expect: bad }), payCtx(id));
      expect(res.status).toBe(409);
      expect((await res.json()).termsMismatch).toBe(true);
    }
    expect(f).not.toHaveBeenCalled();
    expect((store.get(payreqKey(id)) as PaymentRequest).status).toBe("open");
  });
});

describe("one payer until the outcome is known", () => {
  const A = { payerApiKey: "q402_live_alice" }, B = { payerApiKey: "q402_live_bob" };
  const paid = () => new Response(JSON.stringify({ txHash: "0xbeef", receiptId: "rct_y" }), { status: 200, headers: { "Content-Type": "application/json" } });
  const status = (s: number, body: unknown = { error: "x" }) => new Response(JSON.stringify(body), { status: s, headers: { "Content-Type": "application/json" } });
  const setup = (letter: string, ...answers: Array<() => Response>) => {
    const id = `req_${letter.repeat(24)}`;
    store.set(payreqKey(id), openRequest(id));
    const f = vi.fn(async (u: unknown) => {
      if (!/agentic\/send|\/api\/relay/.test(String(u))) return status(200, {});
      return (answers.shift() ?? paid)();
    });
    vi.stubGlobal("fetch", f);
    return { id, sends: () => f.mock.calls.filter(c => /agentic\/send|\/api\/relay/.test(String(c[0]))).length };
  };
  const timeout = () => { throw new DOMException("timed out", "TimeoutError"); };

  it.each([
    ["no answer", timeout],
    ["an unclear 502", () => status(502, { status: "relay_unreachable_uncertain" })],
    ["still processing (202)", () => status(202, { pending: true })],
    ["sent but not confirmed", () => status(400, { code: "SETTLEMENT_UNCONFIRMED" })],
    ["a page instead of an answer (504)", () => new Response("<html>timeout</html>", { status: 504 })],
  ])(
    "after %s another payer is refused; the same payer may try again", async (_n, first) => {
      const { id, sends } = setup("d", first as () => Response);
      const r1 = await POST(payReq(A), payCtx(id));
      expect(r1.status).toBe(504);
      expect((await r1.json()).code).toBe("PAYMENT_UNCONFIRMED");
      const other = await POST(payReq(B), payCtx(id));
      expect(other.status).toBe(409);
      expect((await other.json()).code).toBe("PAYMENT_UNCONFIRMED");
      expect((await POST(payReq({ ...A, walletId: "0x" + "9".repeat(40) }), payCtx(id))).status).toBe(409);
      expect(sends()).toBe(1);
      expect((await POST(payReq(A), payCtx(id))).status).toBe(200);
      expect((store.get(payreqKey(id)) as PaymentRequest).status).toBe("paid");
    });

  it("a clear refusal (4xx) lets someone else pay, but not when an earlier try is still unknown", async () => {
    const one = setup("e", () => status(402));
    expect((await POST(payReq(A), payCtx(one.id))).status).toBe(402);
    expect((await POST(payReq(B), payCtx(one.id))).status).toBe(200);
    const two = setup("f", timeout as () => Response, () => status(402));
    await POST(payReq(A), payCtx(two.id));
    expect((await POST(payReq(A), payCtx(two.id))).status).toBe(402);
    expect((await POST(payReq(B), payCtx(two.id))).status).toBe(409);
  });

  it("paid, but neither the marker nor the status could be saved: nobody else can pay", async () => {
    const { kv } = await import("@vercel/kv");
    const { id, sends } = setup("1");
    const set = vi.mocked(kv.set); const real = set.getMockImplementation()!;
    set.mockImplementation(async (k: string, ...rest: unknown[]) => {
      if (k.includes("settled") || k === payreqKey(id)) throw new Error("kv down");
      return (real as (...a: unknown[]) => Promise<unknown>)(k, ...rest) as never;
    });
    try { expect((await POST(payReq(A), payCtx(id))).status).toBe(200); } finally { set.mockImplementation(real); }
    for (const k of [...store.keys()]) if (/lock/.test(k)) store.delete(k); // two minutes later
    expect((await POST(payReq(B), payCtx(id))).status).toBe(409);
    expect(sends()).toBe(1);
  });

  it("a retry after the send route's claim may have ended only asks for the recorded payment", async () => {
    const { id, sends } = setup("0", timeout as () => Response, timeout as () => Response, () => status(409, { code: "PAYMENT_UNCONFIRMED", error: "never recorded" }));
    const bodies = () => vi.mocked(fetch).mock.calls.filter(c => /agentic\/send/.test(String(c[0]))).map(c => JSON.parse(String((c[1] as RequestInit).body)));
    const now = vi.spyOn(Date, "now"); const t0 = Date.now();
    try {
      now.mockReturnValue(t0); await POST(payReq(A), payCtx(id));
      now.mockReturnValue(t0 + 24 * 60_000); await POST(payReq(A), payCtx(id));
      now.mockReturnValue(t0 + 26 * 60_000);
      const r = await POST(payReq(A), payCtx(id));
      expect(r.status).toBe(504);
      expect((await r.json()).code).toBe("PAYMENT_UNCONFIRMED");
      expect(bodies().map(b => b.replayOnly)).toEqual([undefined, undefined, true]);
      expect((await POST(payReq(B), payCtx(id))).status).toBe(409); // still held
      expect((await POST(payReq(A), payCtx(id))).status).toBe(200); // the recorded payment was found
      expect((store.get(payreqKey(id)) as PaymentRequest).status).toBe("paid");
      expect(sends()).toBe(4);
    } finally { now.mockRestore(); }
  });

  it("nothing is sent when the payer can't be recorded first", async () => {
    const { kv } = await import("@vercel/kv");
    const { id, sends } = setup("2");
    const set = vi.mocked(kv.set); const real = set.getMockImplementation()!;
    set.mockImplementation(async (k: string, ...rest: unknown[]) => {
      if (k.startsWith("payreq_payer")) throw new Error("kv down");
      return (real as (...a: unknown[]) => Promise<unknown>)(k, ...rest) as never;
    });
    try { expect((await POST(payReq(A), payCtx(id))).status).toBe(503); } finally { set.mockImplementation(real); }
    expect(sends()).toBe(0);
  });
});

describe("who holds a request", () => {
  const ok = () => new Response(JSON.stringify({ txHash: "0xbeef" }), { status: 200, headers: { "Content-Type": "application/json" } });
  const lose = () => { throw new DOMException("timed out", "TimeoutError"); };
  const open = (letter: string) => { const id = `req_${letter.repeat(24)}`; store.set(payreqKey(id), openRequest(id)); return id; };
  const sent = (f: ReturnType<typeof vi.fn>) => f.mock.calls.filter(c => /agentic\/send/.test(String(c[0]))).map(c => JSON.parse((c[1] as { body: string }).body));

  it("an unknown key or wallet can't hold someone else's request", async () => {
    const id = open("3");
    const f = vi.fn(async () => lose());
    vi.stubGlobal("fetch", f);
    expect((await POST(payReq({ payerApiKey: "q402_live_fake" }), payCtx(id))).status).toBe(401);
    expect((await POST(payReq({ payerApiKey: "q402_live_a", walletId: "0xnone" }), payCtx(id))).status).toBe(404);
    expect(f).not.toHaveBeenCalled();
    vi.stubGlobal("fetch", vi.fn(async () => ok()));
    expect((await POST(payReq({ payerApiKey: "q402_live_b" }), payCtx(id))).status).toBe(200);
  });

  it("a retry stays on the first wallet when the default changed", async () => {
    const id = open("4");
    const first = walletOf("owner:q402_live_a");
    let n = 0;
    const f = vi.fn(async (u: unknown) => (/agentic\/send/.test(String(u)) && n++ === 0 ? lose() : ok()));
    vi.stubGlobal("fetch", f);
    await POST(payReq({ payerApiKey: "q402_live_a" }), payCtx(id));
    defaults.set("owner:q402_live_a", "0x" + "7".repeat(40));
    try { expect((await POST(payReq({ payerApiKey: "q402_live_a" }), payCtx(id))).status).toBe(200); } finally { defaults.clear(); }
    expect(sent(f).map(b => b.walletId)).toEqual([first, first]);
  });

  it("cancelled between opening the page and paying: nothing is sent", async () => {
    const id = open("5");
    const { kv } = await import("@vercel/kv");
    const f = vi.fn(async () => ok());
    vi.stubGlobal("fetch", f);
    const set = vi.mocked(kv.set); const real = set.getMockImplementation()!;
    set.mockImplementation(async (k: string, ...rest: unknown[]) => {
      const r = await (real as (...a: unknown[]) => Promise<unknown>)(k, ...rest);
      if (/lock/.test(k)) store.set(payreqKey(id), { ...(store.get(payreqKey(id)) as object), status: "cancelled" });
      return r as never;
    });
    try { expect((await POST(payReq({ payerApiKey: "q402_live_a" }), payCtx(id))).status).toBe(409); } finally { set.mockImplementation(real); }
    expect(f).not.toHaveBeenCalled();
    expect((store.get(payreqKey(id)) as PaymentRequest).status).toBe("cancelled");
  });
});

describe("definite failures and cancelling", () => {
  const answer = (s: number, b: unknown) => vi.fn(async () => new Response(JSON.stringify(b), { status: s, headers: { "Content-Type": "application/json" } }));
  const open = (letter: string) => { const id = `req_${letter.repeat(24)}`; store.set(payreqKey(id), openRequest(id)); return id; };
  it("a failure before anything was signed doesn't hold the request", async () => {
    const id = open("6");
    vi.stubGlobal("fetch", answer(500, { error: "sign_failed" }));
    expect((await POST(payReq({ payerApiKey: "q402_live_a" }), payCtx(id))).status).toBe(500);
    vi.stubGlobal("fetch", answer(200, { txHash: "0xbeef" }));
    expect((await POST(payReq({ payerApiKey: "q402_live_b" }), payCtx(id))).status).toBe(200);
  });
  it("a replayed unknown outcome (500 with a status) keeps it held", async () => {
    const id = open("7");
    vi.stubGlobal("fetch", answer(500, { status: "relay_unreachable_uncertain", sendId: "x" }));
    expect((await POST(payReq({ payerApiKey: "q402_live_a" }), payCtx(id))).status).toBe(504);
    vi.stubGlobal("fetch", answer(200, { txHash: "0xbeef" }));
    expect((await POST(payReq({ payerApiKey: "q402_live_b" }), payCtx(id))).status).toBe(409);
  });
  it("the creator can't cancel while a payment is unconfirmed, and can otherwise", async () => {
    const { POST: cancel } = await import("@/app/api/request/[id]/cancel/route");
    const creator = (id: string) => ({ ...(openRequest(id) as object), creatorOwner: "owner:q402_live_c" });
    const go = (id: string) => cancel({ json: async () => ({ apiKey: "q402_live_c" }) } as never, payCtx(id));
    const held = `req_${"8".repeat(24)}`; store.set(payreqKey(held), creator(held));
    vi.stubGlobal("fetch", vi.fn(async () => { throw new DOMException("timed out", "TimeoutError"); }));
    await POST(payReq({ payerApiKey: "q402_live_a" }), payCtx(held));
    const r = await go(held);
    expect(r.status).toBe(409);
    expect((await r.json()).code).toBe("PAYMENT_UNCONFIRMED");
    const free = `req_${"9".repeat(24)}`; store.set(payreqKey(free), creator(free));
    expect((await (await go(free)).json()).request.status).toBe("cancelled");
  });
});
