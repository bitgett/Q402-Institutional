/**
 * /oauth/approve/{id} — the user approves one remote MCP payment.
 *
 * A remote tool call that would move funds stores its exact canonical intent
 * and returns this link. Only the signed-in owner of that connection can see
 * it, and the page renders the STORED intent (every recipient, amount and
 * split), not a summary written by the AI. Approve arms only after real user
 * input on a focused page. After approval the AI's confirm call executes
 * exactly once; Reject burns the token.
 */
import { NextRequest } from "next/server";
import { getSession } from "@/app/lib/session";
import { getClientIP, rateLimit } from "@/app/lib/ratelimit";
import { RETURN_COOKIE, RETURN_COOKIE_TTL_SEC } from "@/app/lib/oauth/config";
import { getLiveGrant } from "@/app/lib/oauth/store";
import { isOwner, resolveOwner } from "@/app/lib/oauth/account";
import { getApproval, markApproved, markRejected } from "@/app/lib/oauth/mcp-consent";
import { ipBucket, safeOAuthReturnPath } from "@/app/lib/oauth/validate";
import { escapeHtml } from "@/app/lib/oauth/util";
import { ARM_SCRIPT, htmlPage, sameOriginPostError } from "@/app/lib/oauth/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

const LABELS: Record<string, string> = {
  t: "Action",
  chain: "Chain",
  token: "Token",
  amount: "Amount",
  to: "To",
  recipients: "Recipients",
  splits: "Split between",
  rail: "Rail",
  wid: "Agent Wallet",
  wm: "Wallet mode",
  ks: "Key",
  cond: "Only if",
  ragent: "Recipient agent",
};
const ORDER = ["t", "amount", "token", "chain", "to", "recipients", "splits", "cond", "ragent", "wid", "wm", "rail", "ks"];

function renderValue(key: string, v: unknown): string {
  if (Array.isArray(v)) {
    const items = v.map(item => {
      if (item && typeof item === "object") {
        const o = item as Record<string, unknown>;
        if (key === "splits" && typeof o.bps !== "undefined") return `${escapeHtml(String(o.r ?? ""))} — ${(Number(o.bps) / 100).toFixed(2)}%`;
        if ("to" in o && "amount" in o) return `${escapeHtml(String(o.to))} — ${escapeHtml(String(o.amount))}`;
        return escapeHtml(JSON.stringify(o));
      }
      return escapeHtml(String(item));
    });
    return `<ul>${items.map(i => `<li>${i}</li>`).join("")}</ul>`;
  }
  if (v && typeof v === "object") return escapeHtml(JSON.stringify(v));
  if (v === "" || v === null || v === undefined) return "<small>default</small>";
  return escapeHtml(String(v));
}

function renderIntent(json: string | undefined): string {
  let o: Record<string, unknown>;
  try {
    o = JSON.parse(json ?? "") as Record<string, unknown>;
    if (!o || typeof o !== "object" || Array.isArray(o)) throw new Error("bad");
  } catch {
    return `<p class="warn">The payment details could not be read. Do not approve.</p>`;
  }
  const keys = [...ORDER.filter(k => k in o), ...Object.keys(o).filter(k => !ORDER.includes(k)).sort()];
  return `<table>${keys.map(k => `<tr><td><small>${escapeHtml(LABELS[k] ?? k)}</small></td><td style="text-align:right;word-break:break-all">${renderValue(k, o[k])}</td></tr>`).join("")}</table>`;
}

async function load(req: NextRequest, id: string) {
  const session = await getSession(req);
  const owner = await resolveOwner(session);
  if (!isOwner(owner)) return { kind: "signin" as const };
  const found = await getApproval(id);
  if (!found) return { kind: "gone" as const };
  const grant = await getLiveGrant(found.handle.grantId);
  // Only the owner of the connection that asked may see or approve it.
  if (!grant || grant.owner !== owner.owner) return { kind: "gone" as const };
  return { kind: "ok" as const, owner, grant, ...found };
}

const gonePage = () =>
  htmlPage(404, "Request not found", `<h1>Request not found</h1><p>This payment request has expired, was already handled, or belongs to another account. Ask Claude to prepare it again.</p>`);

export async function GET(req: NextRequest, ctx: Ctx) {
  if (!(await rateLimit(ipBucket(getClientIP(req)), "oauth-approve", 120, 600))) {
    return htmlPage(429, "Too many requests", "<h1>Too many requests</h1>");
  }
  const { id } = await ctx.params;
  const r = await load(req, id);
  if (r.kind === "signin") {
    const resp = htmlPage(200, "Sign in to Q402", `<h1>Sign in to Q402</h1><p>Sign in to review this payment request. You'll come back here.</p>
<div class="row"><a class="btn" href="/dashboard?oauth=signin">Sign in</a></div>`);
    const back = safeOAuthReturnPath(`/oauth/approve/${id}`);
    if (back) {
      resp.cookies.set(RETURN_COOKIE, back, {
        httpOnly: true, secure: process.env.NODE_ENV === "production", sameSite: "lax", path: "/", maxAge: RETURN_COOKIE_TTL_SEC,
      });
    }
    return resp;
  }
  if (r.kind === "gone") return gonePage();
  if (r.record.approvedAt) {
    return htmlPage(200, "Already approved", `<h1>Already approved</h1><p>Go back to ${escapeHtml(r.grant.clientLabel)} and tell it to continue.</p>`);
  }
  return htmlPage(
    200,
    "Approve payment",
    `<h1>${escapeHtml(r.grant.clientLabel)} wants to move funds</h1>
<div class="who">${escapeHtml(r.owner.label)}</div>
<p>Check every line. This is exactly what will run:</p>
${renderIntent(r.record.intent)}
<p class="warn">Approve only if you asked for this. Nothing moves until you approve and the app continues.</p>
<form method="post" action="/oauth/approve/${escapeHtml(id)}">
<div class="row">
<button type="submit" name="decision" value="reject">Reject</button>
<button type="submit" name="decision" value="approve" class="primary" id="allow" disabled>Approve</button>
</div>
<noscript><p><small>Turn on JavaScript to approve.</small></p></noscript>
</form>`,
    { script: ARM_SCRIPT },
  );
}

export async function POST(req: NextRequest, ctx: Ctx) {
  if (!(await rateLimit(ipBucket(getClientIP(req)), "oauth-approve-post", 60, 600))) {
    return htmlPage(429, "Too many requests", "<h1>Too many requests</h1>");
  }
  if (sameOriginPostError(req)) return htmlPage(403, "Blocked", "<h1>Blocked</h1><p>This request didn't come from Q402.</p>");
  const { id } = await ctx.params;
  const r = await load(req, id);
  if (r.kind === "signin") return htmlPage(403, "Sign in", "<h1>Sign in again</h1><p>Open the approval link again after signing in.</p>");
  if (r.kind === "gone") return gonePage();
  const form = new URLSearchParams((await req.text()).slice(0, 1024));
  if (form.get("decision") !== "approve") {
    await markRejected(r.handle);
    return htmlPage(200, "Rejected", `<h1>Rejected</h1><p>Nothing was sent. You can close this page.</p>`);
  }
  if (r.record.approvedAt) {
    return htmlPage(200, "Already approved", `<h1>Already approved</h1><p>Go back to ${escapeHtml(r.grant.clientLabel)} and tell it to continue.</p>`);
  }
  const ok = await markApproved(r.handle, r.record);
  if (!ok) return gonePage();
  return htmlPage(
    200,
    "Approved",
    `<h1>Approved</h1><p>Go back to ${escapeHtml(r.grant.clientLabel)} and tell it to continue. The payment runs once, only with these exact details.</p>`,
  );
}
