/**
 * /oauth/approve/{id} — the user approves one remote MCP payment.
 *
 * A remote tool call that would move funds stores its exact canonical intent
 * and returns this link. Only the signed-in owner of that connection can see
 * it, and the page renders the STORED intent (every recipient, amount and
 * split), not a summary written by the AI. Approve needs a sign-in from the
 * last hour and an intent that is intact and of a known kind. The user can
 * press it, or an AI they let use their browser can. After approval the AI's
 * confirm call executes exactly once; Reject burns the token.
 */
import { NextRequest } from "next/server";
import { getClientIP, rateLimit } from "@/app/lib/ratelimit";
import { APPROVAL_WINDOW_SEC, rl, signinLink } from "@/app/lib/oauth/config";
import { getLiveGrant } from "@/app/lib/oauth/store";
import { emailIdentity, isIdentity, otherWalletAccount, walletIdentity } from "@/app/lib/oauth/identity";
import { getApproval, intentIsIntact, markApproved, markRejected } from "@/app/lib/oauth/mcp-consent";
import { intentView, type IntentView } from "@/app/lib/oauth/intent-view";
import { ipBucket, safeOAuthReturnPath } from "@/app/lib/oauth/validate";
import { escapeHtml, maskOwner } from "@/app/lib/oauth/util";
import { APPROVE_ARM_SCRIPT, htmlPage, sameOriginPostError } from "@/app/lib/oauth/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

function renderView(v: IntentView): string {
  const rows = v.rows
    .map(
      r =>
        `<tr><td style="white-space:nowrap"><small>${escapeHtml(r.label)}</small></td><td style="text-align:right;overflow-wrap:anywhere">${
          r.strong ? `<b>${escapeHtml(r.value)}</b>` : escapeHtml(r.value)
        }</td></tr>`,
    )
    .join("");
  return `<p><b>${escapeHtml(v.title)}</b></p><table>${rows}</table>`;
}

async function load(req: NextRequest, id: string) {
  // Both can be signed in at once: the one that owns the request counts.
  const [wallet, email] = await Promise.all([walletIdentity(req), emailIdentity(req)]);
  const mine = [wallet, email].filter(isIdentity);
  if (mine.length === 0) return { kind: "signin" as const };
  const found = await getApproval(id);
  if (!found) return { kind: "gone" as const };
  const grant = await getLiveGrant(found.handle.grantId);
  // Only the owner of the connection that asked may see or approve it.
  if (!grant) return { kind: "gone" as const };
  const owner = mine.find(i => i.owner === grant.owner);
  if (!owner) {
    // Same person, signed in by email only: the request is on the wallet
    // account linked to this email. Say so; never show the request itself.
    for (const i of mine) {
      if ((await otherWalletAccount(i))?.address === grant.owner) return { kind: "wallet" as const, wallet: grant.owner };
    }
    return { kind: "gone" as const };
  }
  // Past the library's approval window the confirm would be refused anyway;
  // don't show an approval that can't work (audit round 3, L8).
  const issued = Date.parse(String(found.record.issuedAt ?? ""));
  if (!Number.isFinite(issued) || Date.now() - issued > APPROVAL_WINDOW_SEC * 1000) return { kind: "gone" as const };
  const fresh = owner.fresh;
  const view = intentIsIntact(found.record) ? intentView(found.record.intent) : null;
  return { kind: "ok" as const, owner, grant, view, fresh, ...found };
}

const signinHref = (id: string) => escapeHtml(signinLink(safeOAuthReturnPath(`/oauth/approve/${id}`)));

const gonePage = (id: string) =>
  htmlPage(404, "Request not found", `<h1>Request not found</h1><p>This payment request has expired, was already handled, or belongs to another account. Ask Claude to prepare it again, or sign in with the account you connected.</p>
<div class="row"><a class="btn" href="${signinHref(id)}">Use another account</a></div>`);

// Approving money needs a recent sign-in, not a 30-day-old cookie (audit round 3, H1).
const stalePage = (id: string, label: string) =>
  htmlPage(
    200,
    "Confirm it's you",
    `<h1>Confirm it's you</h1>
<p>To approve a payment, please sign in again first. You'll come straight back to this request.</p>
<div class="who">${escapeHtml(label)}</div>
<form method="post" action="/oauth/reauth">
<input type="hidden" name="return" value="${escapeHtml(`/oauth/approve/${id}`)}">
<div class="row"><button type="submit" class="primary">Sign in again</button></div>
</form>`,
  );

const walletPage = (id: string, wallet: string) => {
  const resp = htmlPage(
    403,
    "Sign in with your wallet",
    `<h1>This request is on your wallet account</h1>
<p>You're signed in by email. The request belongs to your wallet account ${escapeHtml(maskOwner(wallet))}. Sign in with that wallet, and you'll come straight back.</p>
<div class="row"><a class="btn" href="${signinHref(id)}">Sign in with wallet</a></div>`,
  );
  return resp;
};

const alreadyPage = (clientLabel: string) =>
  htmlPage(200, "Already approved", `<h1>Already approved</h1><p>Go back to ${escapeHtml(clientLabel)} and tell it to continue.</p>`);

export async function GET(req: NextRequest, ctx: Ctx) {
  if (!(await rateLimit(ipBucket(getClientIP(req)), rl("approve"), 120, 600))) {
    return htmlPage(429, "Too many requests", "<h1>Too many requests</h1>");
  }
  const { id } = await ctx.params;
  const r = await load(req, id);
  if (r.kind === "signin") {
    const resp = htmlPage(200, "Sign in to Q402", `<h1>Sign in to Q402</h1><p>Sign in with the account you connected to review this payment request. You'll come back here.</p>
<div class="row"><a class="btn" href="${signinHref(id)}">Sign in</a></div>`);
    return resp;
  }
  if (r.kind === "gone") return gonePage(id);
  if (r.kind === "wallet") return walletPage(id, r.wallet);
  if (r.record.approvedAt) return alreadyPage(r.grant.clientLabel);
  if (!r.view) {
    // Unknown or unreadable: never offer Approve, only Reject (audit round 3, M2/M3).
    return htmlPage(
      200,
      "Can't approve this request",
      `<h1>This request can't be approved here</h1>
<div class="who">${escapeHtml(r.owner.label)}</div>
<p class="warn">Q402 couldn't show every detail of this request, so it can't be approved. Reject it, and ask ${escapeHtml(r.grant.clientLabel)} to prepare it again.</p>
<form method="post" action="/oauth/approve/${escapeHtml(id)}">
<div class="row"><button type="submit" name="decision" value="reject">Reject</button></div>
</form>`,
    );
  }
  if (!r.fresh) return stalePage(id, r.owner.label);
  return htmlPage(
    200,
    "Approve payment",
    `<h1>${escapeHtml(r.grant.clientLabel)} wants to move funds</h1>
<div class="who">${escapeHtml(r.owner.label)}</div>
<p>Check every line. This is exactly what will run:</p>
${renderView(r.view)}
<p class="warn">Approve only if this is what you asked for. Nothing moves until it's approved and the app continues.</p>
<form method="post" action="/oauth/approve/${escapeHtml(id)}">
<div class="row">
<button type="submit" name="decision" value="reject">Reject</button>
<button type="submit" name="decision" value="approve" class="primary" id="allow" disabled>Approve</button>
</div>
<noscript><p><small>Turn on JavaScript to approve.</small></p></noscript>
</form>`,
    { script: APPROVE_ARM_SCRIPT },
  );
}

export async function POST(req: NextRequest, ctx: Ctx) {
  if (!(await rateLimit(ipBucket(getClientIP(req)), rl("approve-post"), 60, 600))) {
    return htmlPage(429, "Too many requests", "<h1>Too many requests</h1>");
  }
  if (sameOriginPostError(req)) return htmlPage(403, "Blocked", "<h1>Blocked</h1><p>This request didn't come from Q402.</p>");
  const { id } = await ctx.params;
  const r = await load(req, id);
  if (r.kind === "signin") return htmlPage(403, "Sign in", "<h1>Sign in again</h1><p>Open the approval link again after signing in.</p>");
  if (r.kind === "gone") return gonePage(id);
  if (r.kind === "wallet") return walletPage(id, r.wallet);
  const form = new URLSearchParams((await req.text()).slice(0, 1024));
  if (form.get("decision") !== "approve") {
    // Rejecting only ever stops a payment, so a fresh sign-in isn't needed.
    if (!(await markRejected(r.handle))) {
      return htmlPage(409, "Already handled", `<h1>Already handled</h1><p>This request was already used or rejected, so Reject changed nothing. Check your Q402 dashboard to see whether it ran.</p>`);
    }
    return htmlPage(200, "Rejected", `<h1>Rejected</h1><p>Nothing was sent. You can close this page.</p>`);
  }
  if (r.record.approvedAt) return alreadyPage(r.grant.clientLabel);
  if (!r.view) return htmlPage(409, "Can't approve", "<h1>This request can't be approved</h1><p>Reject it and ask the app to prepare it again.</p>");
  if (!r.fresh) return stalePage(id, r.owner.label);
  const ok = await markApproved(r.handle, r.record);
  if (!ok) return gonePage(id);
  return htmlPage(
    200,
    "Approved",
    `<h1>Approved</h1><p>Go back to ${escapeHtml(r.grant.clientLabel)} and tell it to continue. The payment runs once, only with these exact details.</p>`,
  );
}
