/**
 * /api/mcp — remote Q402 MCP endpoint (Streamable HTTP, stateless, JSON).
 *
 * Every request must carry an OAuth access token issued by this site
 * (/oauth/*). The token names a grant (one connected app on one account);
 * the account's CURRENT live API key is looked up here on every request and
 * is never sent to the client. The request then runs inside the MCP
 * package's per-user scope with a per-connection consent store, so tools
 * see only this user's key and fund-moving tools still need preview → confirm.
 */
import { NextRequest, NextResponse } from "next/server";
import { handleRemoteMcpRequest } from "@quackai/q402-mcp/remote";
import { getClientIP, rateLimit } from "@/app/lib/ratelimit";
import { MCP_RESOURCE, OAUTH_ISSUER, rl } from "@/app/lib/oauth/config";
import { revokeGrant, verifyAccessToken } from "@/app/lib/oauth/store";
import { getActiveAgenticWallet, getDefaultAgenticWallet, isWalletLocked, walletLocked } from "@/app/lib/agentic-wallet";
import { liveKeysFor } from "@/app/lib/oauth/account";
import { ipBucket } from "@/app/lib/oauth/validate";
import { consentBackendFor } from "@/app/lib/oauth/mcp-consent";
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
  let calls: ToolCall[] = [];
  if (req.method === "POST") {
    const buf = await req.arrayBuffer();
    if (buf.byteLength > MAX_BODY_BYTES) {
      return NextResponse.json({ error: "Request too large" }, { status: 413, headers: CORS });
    }
    calls = toolCalls(buf);
    forward = new Request(req.url, { method: "POST", headers: req.headers, body: buf });
  }

  const values: Record<string, string> = { Q402_ENABLE_REAL_PAYMENTS: "1" };
  // The paid key is the Multichain key; passing it as the legacy slot made the
  // library pick the trial key for BNB/Base batches and memory calls.
  if (keys.paid && !keys.paidIsTrial) values.Q402_MULTICHAIN_API_KEY = keys.paid;
  // Older trial accounts keep the trial key in the paid slot.
  const trialKey = keys.trial ?? (keys.paidIsTrial ? keys.paid : null);
  if (trialKey) values.Q402_TRIAL_API_KEY = trialKey;

  // Name the default Agent Wallet: approvals show its address and stay tied to
  // it. Only tool calls need it.
  if (calls.length) {
    let wallet;
    try {
      wallet = await getDefaultAgenticWallet(rec.owner);
      // A wallet that can't sign: say so now, not after the user approved.
      const pay = calls.length === 1 && MOVES_FUNDS.test(calls[0]!.name) ? calls[0]! : null;
      const payer = pay?.walletId ? await getActiveAgenticWallet(rec.owner, pay.walletId) : wallet;
      if (pay && payer && isWalletLocked(payer)) {
        return NextResponse.json(
          { jsonrpc: "2.0", id: pay.id, result: { isError: true, content: [{ type: "text", text: JSON.stringify(walletLocked(payer.address)) }] } },
          { headers: { ...CORS, ...NO_STORE } },
        );
      }
    } catch {
      return NextResponse.json({ error: "Temporarily unavailable" }, { status: 503, headers: { ...CORS, ...NO_STORE } });
    }
    if (wallet) values.Q402_AGENT_WALLET_ADDRESS = wallet.address.toLowerCase();
  }

  const res = await handleRemoteMcpRequest(forward, {
    values,
    backends: { consent: consentBackendFor(grant.grantId) },
    relayBaseUrl: `${OAUTH_ISSUER}/api`,
  });
  return withCors(res);
}

interface ToolCall { id: string | number | null; name: string; walletId: string | null }
/** Tools paid from an Agent Wallet. */
const MOVES_FUNDS = /^q402_(pay|batch_pay|request_pay|bridge_send|oft_send|yield_(deposit|withdraw|cancel)|stake|unstake)$/;

/** The tool calls in one message or a batch of them; anything unreadable is left to the MCP library to refuse. */
function toolCalls(buf: ArrayBuffer): ToolCall[] {
  try {
    const m: unknown = JSON.parse(Buffer.from(buf).toString("utf8"));
    return (Array.isArray(m) ? m : [m]).flatMap(x => {
      const c = x as { method?: unknown; id?: unknown; params?: { name?: unknown; arguments?: { walletId?: unknown } } } | null;
      if (c?.method !== "tools/call") return [];
      const w = c.params?.arguments?.walletId;
      return [{
        id: typeof c.id === "string" || typeof c.id === "number" ? c.id : null,
        name: String(c.params?.name ?? ""),
        walletId: typeof w === "string" && w ? w : null,
      }];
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
