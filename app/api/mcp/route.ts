/**
 * /api/mcp — remote Q402 MCP endpoint (Streamable HTTP, stateless, JSON).
 *
 * Every request must carry an OAuth access token issued by this site
 * (/oauth/*). The token names a grant (one connected app on one account);
 * the account's CURRENT live API key is looked up here on every request and
 * is never sent to the client. The request then runs inside the MCP
 * package's per-user scope, so tools see only this user's key. A call that
 * would move funds only stores a request here; Approve on /oauth/approve/{id}
 * runs it.
 */
import { NextRequest, NextResponse } from "next/server";
import { handleRemoteMcpRequest } from "@quackai/q402-mcp/remote";
import { getClientIP, rateLimit } from "@/app/lib/ratelimit";
import { APPROVAL_WINDOW_SEC, MCP_RESOURCE, OAUTH_ISSUER, rl } from "@/app/lib/oauth/config";
import { revokeGrant, verifyAccessToken } from "@/app/lib/oauth/store";
import { walletLocked } from "@/app/lib/agentic-wallet";
import { liveKeysFor } from "@/app/lib/oauth/account";
import { ipBucket } from "@/app/lib/oauth/validate";
import { consentBackendFor, getHandle, getRecord } from "@/app/lib/oauth/mcp-consent";
import { getRun, recentRun, type Run } from "@/app/lib/oauth/mcp-run";
import { keyValues, MOVES_FUNDS, payer, type StoredCall } from "@/app/lib/oauth/mcp-scope";
import { preparedContent, remoteTools, runContent } from "@/app/lib/oauth/mcp-text";
import { NO_STORE } from "@/app/lib/oauth/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

const MAX_BODY_BYTES = 1024 * 1024;
const RESOURCE_METADATA = `${OAUTH_ISSUER}/.well-known/oauth-protected-resource/api/mcp`;

const CORS: Record<string, string> = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, DELETE, OPTIONS",
  "Access-Control-Allow-Headers": "Authorization, Content-Type, Accept, Mcp-Session-Id, MCP-Protocol-Version, Last-Event-ID",
  "Access-Control-Expose-Headers": "WWW-Authenticate, Mcp-Session-Id",
  "Access-Control-Max-Age": "600",
};

function unauthorized(error?: "invalid_token"): NextResponse {
  const parts = [`Bearer resource_metadata="${RESOURCE_METADATA}"`];
  if (error) parts.push(`error="${error}"`);
  return NextResponse.json(
    { error: error ?? "unauthorized", error_description: "Connect this server through Q402 sign-in (OAuth)." },
    { status: 401, headers: { ...CORS, ...NO_STORE, "WWW-Authenticate": parts.join(", ") } },
  );
}

function withCors(res: Response): Response {
  const headers = new Headers(res.headers);
  for (const [k, v] of Object.entries(CORS)) headers.set(k, v);
  for (const [k, v] of Object.entries(NO_STORE)) headers.set(k, v);
  return new Response(res.body, { status: res.status, statusText: res.statusText, headers });
}

async function handle(req: NextRequest): Promise<Response> {
  // Generous per IP (claude.ai shares egress IPs across users); the real limit is per connection.
  if (!(await rateLimit(ipBucket(getClientIP(req)), rl("mcp-ip"), 6000, 60))) {
    return NextResponse.json({ error: "Too many requests" }, { status: 429, headers: { ...CORS, "Retry-After": "60" } });
  }

  const auth = req.headers.get("authorization") ?? "";
  const m = /^bearer ([A-Za-z0-9_-]{43})$/i.exec(auth.trim());
  if (!m) return unauthorized(auth ? "invalid_token" : undefined);
  const access = await verifyAccessToken(m[1], MCP_RESOURCE);
  if (!access) return unauthorized("invalid_token");
  const { rec, grant } = access;

  if (!(await rateLimit(grant.grantId, rl("mcp-grant"), 120, 60))) {
    return NextResponse.json({ error: "Too many requests" }, { status: 429, headers: { ...CORS, "Retry-After": "60" } });
  }

  const keys = await liveKeysFor(rec.owner);
  if (!keys) {
    return NextResponse.json(
      { error: "no_active_key", error_description: "This Q402 account has no active live API key." },
      { status: 403, headers: { ...CORS, ...NO_STORE } },
    );
  }
  if (keys.fp !== grant.keyFp) {
    // The account key was rotated or replaced since the user approved this app.
    await revokeGrant(grant.grantId);
    return unauthorized("invalid_token");
  }

  // Read the body ourselves so the size cap holds for chunked requests too.
  let forward: Request = req;
  let msgs: Message[] = [];
  if (req.method === "POST") {
    const buf = await req.arrayBuffer();
    if (buf.byteLength > MAX_BODY_BYTES) {
      return NextResponse.json({ error: "Request too large" }, { status: 413, headers: CORS });
    }
    msgs = messages(buf);
    forward = new Request(req.url, { method: "POST", headers: req.headers, body: buf });
  }
  const calls = msgs.filter(m => m.call);
  const only = msgs.length === 1 ? msgs[0]! : null;
  const answer = (result: object) => NextResponse.json({ jsonrpc: "2.0", id: only?.id ?? null, result }, { headers: { ...CORS, ...NO_STORE } });
  if (!only && calls.some(m => MOVES_FUNDS.test(m.call!.name))) {
    return NextResponse.json({ jsonrpc: "2.0", id: null, error: { code: -32600, message: "Send a payment request on its own, not in a batch of messages." } }, { status: 400, headers: { ...CORS, ...NO_STORE } });
  }

  const values = keyValues(keys);
  let earlier: Run | null = null;
  let pay: StoredCall | null = null;
  if (calls.length) {
    try {
      const approvalId = only?.call?.name === "q402_receipt" ? only.call.args.receiptId : null;
      if (typeof approvalId === "string" && approvalId.startsWith("ap_")) return answer(await approvalStatus(grant.grantId, approvalId));
      // Name the default Agent Wallet: approvals show its address and stay tied
      // to it. A wallet that can't sign: say so now, not after the user approved.
      if (only?.call && MOVES_FUNDS.test(only.call.name)) pay = only.call;
      const { wallet, locked } = await payer(rec.owner, pay);
      if (locked) return answer({ isError: true, content: [{ type: "text", text: JSON.stringify(walletLocked(locked)) }] });
      if (wallet) values.Q402_AGENT_WALLET_ADDRESS = wallet;
      // Approve runs what was shown, even if the default wallet changes meanwhile.
      if (pay) {
        const { consentToken: _token, idempotencyKey: _key, ...args } = pay.args;
        pay = { name: pay.name, args: wallet && !args.walletId ? { ...args, walletId: wallet } : args };
      }
    } catch {
      return NextResponse.json({ error: "Temporarily unavailable" }, { status: 503, headers: { ...CORS, ...NO_STORE } });
    }
  }

  const res = await handleRemoteMcpRequest(forward, {
    values,
    backends: {
      // An app that asks again after the approval gets the result, not a
      // second link for the same payment.
      consent: consentBackendFor(grant.grantId, pay, async hash => !!(earlier = await recentRun(grant.grantId, hash))),
    },
    relayBaseUrl: `${OAUTH_ISSUER}/api`,
  });
  if (earlier) return answer({ content: runContent(earlier, true) });
  if (only?.method === "tools/list") return withCors(await edited(res, remoteTools));
  if (pay) return withCors(await edited(res, r => { r.content = preparedContent(r.content); }));
  return withCors(res);
}

/** The JSON-RPC answer with its result changed. */
async function edited(res: Response, change: (result: Record<string, unknown>) => void): Promise<Response> {
  if (!res.ok || !(res.headers.get("content-type") ?? "").includes("application/json")) return res;
  const body = (await res.json()) as { result?: Record<string, unknown> };
  if (body.result) change(body.result);
  const headers = new Headers(res.headers);
  headers.delete("content-length");
  return new Response(JSON.stringify(body), { status: res.status, headers });
}

/** What became of a prepared request, for the app that prepared it. */
async function approvalStatus(grantId: string, approvalId: string): Promise<object> {
  const handle = await getHandle(approvalId);
  const mine = handle?.grantId === grantId ? handle : null;
  const run = mine && (await getRun(approvalId));
  if (run) return { content: runContent(run) };
  const record = mine && (await getRecord(mine));
  const waiting = record && Date.now() - Date.parse(record.issuedAt) <= APPROVAL_WINDOW_SEC * 1000;
  return {
    content: [{
      type: "text",
      text: JSON.stringify(waiting
        ? { status: "waiting", whatHappened: "Not approved yet, so nothing was sent. The user can still press Approve on the link." }
        : { status: "gone", whatHappened: "This request was rejected, or it expired before anyone approved it. Nothing was sent." }, null, 2),
    }],
  };
}

interface Message { id: string | number | null; method: string; call: StoredCall | null }

/** The JSON-RPC messages in the body; anything unreadable is left to the MCP library to refuse. */
function messages(buf: ArrayBuffer): Message[] {
  try {
    const m: unknown = JSON.parse(Buffer.from(buf).toString("utf8"));
    return (Array.isArray(m) ? m : [m]).map(x => {
      const c = (x ?? {}) as { method?: unknown; id?: unknown; params?: { name?: unknown; arguments?: unknown } };
      const args = c.params?.arguments;
      return {
        id: typeof c.id === "string" || typeof c.id === "number" ? c.id : null,
        method: String(c.method ?? ""),
        call: c.method === "tools/call"
          ? { name: String(c.params?.name ?? ""), args: args && typeof args === "object" && !Array.isArray(args) ? (args as Record<string, unknown>) : {} }
          : null,
      };
    });
  } catch {
    return [];
  }
}

export const POST = handle;
export const GET = handle;
export const DELETE = handle;

export function OPTIONS() {
  return new NextResponse(null, { status: 204, headers: CORS });
}
