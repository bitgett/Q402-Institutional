/**
 * /oauth/connections — the user's connected apps (MCP clients).
 *
 * GET  lists live connections for the signed-in account.
 * POST disconnects one (same-origin form, must belong to this account).
 * Rotating the account's API key also ends every connection.
 */
import { NextRequest, NextResponse } from "next/server";
import { getSession } from "@/app/lib/session";
import { getClientIP, rateLimit } from "@/app/lib/ratelimit";
import { getGrant, listGrants, revokeGrant } from "@/app/lib/oauth/store";
import { isOwner, resolveOwner } from "@/app/lib/oauth/account";
import { ipBucket } from "@/app/lib/oauth/validate";
import { rl } from "@/app/lib/oauth/config";
import { escapeHtml } from "@/app/lib/oauth/util";
import { htmlPage, sameOriginPostError } from "@/app/lib/oauth/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function signInPage(): NextResponse {
  return htmlPage(200, "Connected apps", `<h1>Connected apps</h1><p>Sign in to see the apps connected to your Q402 account.</p>
<div class="row"><a class="btn" href="/dashboard">Sign in</a></div>`);
}

const day = (ms: number) => new Date(ms).toISOString().slice(0, 10);

export async function GET(req: NextRequest) {
  if (!(await rateLimit(ipBucket(getClientIP(req)), rl("connections"), 60, 600))) {
    return htmlPage(429, "Too many requests", "<h1>Too many requests</h1>");
  }
  const owner = await resolveOwner(await getSession(req));
  if (!isOwner(owner)) return signInPage();
  const grants = await listGrants(owner.owner);
  const rows = grants.length === 0
    ? `<p>No apps are connected.</p>`
    : `<table>${grants.map(g => `<tr><td><strong>${escapeHtml(g.clientLabel)}</strong><br><small>Connected ${day(Date.parse(g.createdAt))} · ends ${day(g.expiresAtMs)}</small></td>
<td style="text-align:right"><form method="post" action="/oauth/connections"><input type="hidden" name="grant" value="${escapeHtml(g.grantId)}"><button type="submit">Disconnect</button></form></td></tr>`).join("")}</table>`;
  return htmlPage(200, "Connected apps", `<h1>Connected apps</h1><div class="who">${escapeHtml(owner.label)}</div>${rows}
<p><small>Apps you connect to Q402 (for example Claude) appear here. Disconnecting stops them right away.</small></p>`);
}

export async function POST(req: NextRequest) {
  if (sameOriginPostError(req)) return htmlPage(403, "Blocked", "<h1>Blocked</h1>");
  const owner = await resolveOwner(await getSession(req));
  if (!isOwner(owner)) return signInPage();
  const form = new URLSearchParams((await req.text()).slice(0, 2048));
  const id = form.get("grant") ?? "";
  if (/^g_[A-Za-z0-9_-]{22}$/.test(id)) {
    const g = await getGrant(id);
    if (g && g.owner === owner.owner) await revokeGrant(id);
  }
  return NextResponse.redirect(new URL("/oauth/connections", req.url), 303);
}
