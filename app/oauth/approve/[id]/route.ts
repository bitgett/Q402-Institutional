/**
 * /oauth/approve/{id} — the user approves one remote MCP payment.
 *
 * A remote tool call that would move funds stores its exact canonical intent
 * and returns this link. Only the signed-in owner of that connection can see
 * it, and the page renders the STORED intent (every recipient, amount and
 * split), not a summary written by the AI. Approve needs a sign-in from the
 * last hour and an intent that is intact and of a known kind. The user can
 * press it, or an AI they let use their browser can. Approve runs the stored
 * call right here, exactly once, and shows the result; Reject burns it.
 */
import { NextRequest } from "next/server";
import { getClientIP, rateLimit } from "@/app/lib/ratelimit";
import { APPROVAL_WINDOW_SEC, rl, signinLink } from "@/app/lib/oauth/config";
import { getLiveGrant } from "@/app/lib/oauth/store";
import { emailIdentity, isIdentity, otherWalletAccount, walletIdentity } from "@/app/lib/oauth/identity";
import { getHandle, getRecord, intentIsIntact, markRejected } from "@/app/lib/oauth/mcp-consent";
import { getRun, runApproved, type Run } from "@/app/lib/oauth/mcp-run";
import { scopeFor } from "@/app/lib/oauth/mcp-scope";
import { receiptUrl, txUrl } from "@/app/lib/oauth/mcp-text";
import { intentView, type IntentView } from "@/app/lib/oauth/intent-view";
import { ipBucket, safeOAuthReturnPath } from "@/app/lib/oauth/validate";
import { escapeHtml, maskOwner } from "@/app/lib/oauth/util";
import { APPROVE_ARM_SCRIPT, htmlPage, sameOriginPostError } from "@/app/lib/oauth/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
/** Approve waits for the payment; a batch may take minutes. */
export const maxDuration = 300;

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
  const handle = await getHandle(id);
  if (!handle) return { kind: "gone" as const };
  const [grant, run, record] = await Promise.all([getLiveGrant(handle.grantId), getRun(id), getRecord(handle)]);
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
  if (run) return { kind: "run" as const, run, grant };
  if (!record) return { kind: "gone" as const };
  // Past the library's approval window the confirm would be refused anyway;
  // don't show an approval that can't work (audit round 3, L8).
  const issued = Date.parse(String(record.issuedAt ?? ""));
  if (!Number.isFinite(issued) || Date.now() - issued > APPROVAL_WINDOW_SEC * 1000) return { kind: "gone" as const };
  const fresh = owner.fresh;
  const view = intentIsIntact(record) ? intentView(record.intent) : null;
  return { kind: "ok" as const, owner, grant, view, fresh, handle, record };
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

const RESULT: Record<Run["state"], { h1: string; text: string; warn?: boolean }> = {
  running: { h1: "Working on it", text: "Approved. This page updates by itself." },
  sent: { h1: "Done", text: "It went through. You can close this page." },
  partial: { h1: "Only part of it went through", text: "Check the transactions below and your Q402 dashboard before you send the rest.", warn: true },
  repeat: { h1: "Already sent earlier", text: "Nothing new was sent. Q402 doesn't run an identical request twice. To send it again, wait 30 minutes for a single payment, or change an amount.", warn: true },
  unsure: { h1: "Not confirmed yet", text: "Q402 couldn't confirm the result, so it may or may not have gone through. Check your Q402 dashboard before you try again.", warn: true },
  failed: { h1: "It didn't go through", text: "Nothing was sent. You can ask the app to prepare it again.", warn: true },
};

function runPage(run: Run, clientLabel: string) {
  const r = { ...RESULT[run.state] };
  if (run.state === "sent") {
    if (/^(Send|Pay|Bridge)/.test(run.title)) r.h1 = "Sent";
    if (/^Bridge/.test(run.title)) r.text = "It left the first chain. Arrival on the other one can take up to half an hour.";
    if (/^Withdraw/.test(run.title)) r.text = "The withdrawal went through. Some markets pay out later.";
  }
  const short = (h: string) => `${h.slice(0, 10)}…${h.slice(-6)}`;
  const links = run.tx.map((h, i) => {
    const label = run.tx.length > 1 ? `Transaction ${i + 1}` : "Transaction";
    const url = txUrl(run.chain, h);
    return `<tr><td style="white-space:nowrap"><small>${label}</small></td><td style="text-align:right">${
      url ? `<a href="${escapeHtml(url)}" target="_blank" rel="noopener noreferrer">${short(h)}</a>` : short(h)
    }</td></tr>`;
  });
  if (run.receiptId) links.push(`<tr><td><small>Receipt</small></td><td style="text-align:right"><a href="${escapeHtml(receiptUrl(run.receiptId))}" target="_blank" rel="noopener noreferrer">View receipt</a></td></tr>`);
  return htmlPage(
    200,
    r.h1,
    `<h1>${r.h1}</h1>
<p><b>${escapeHtml(run.title)}</b></p>
${links.length ? `<table>${links.join("")}</table>` : ""}
<p${r.warn ? ' class="warn"' : ""}>${r.text}</p>
${run.message ? `<p><small>${run.state === "repeat" ? "" : "Q402 said: "}${escapeHtml(run.message)}</small></p>` : ""}
${run.state === "running" ? "" : `<p><small>${escapeHtml(clientLabel)} can look up this result too.</small></p>`}`,
    run.state === "running" ? { extraHead: '<meta http-equiv="refresh" content="4">' } : {},
  );
}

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
  if (r.kind === "run") return runPage(r.run, r.grant.clientLabel);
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
<p class="warn">Approve only if this is what you asked for. Q402 runs it right away, once, and it can't be undone.</p>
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
  const approve = form.get("decision") === "approve";
  if (r.kind === "run" && approve) return runPage(r.run, r.grant.clientLabel);
  if (r.kind === "run") return handledPage();
  if (!approve) {
    // Rejecting only ever stops a payment, so a fresh sign-in isn't needed.
    if (!(await markRejected(r.handle))) return handledPage();
    return htmlPage(200, "Rejected", `<h1>Rejected</h1><p>Nothing was sent. You can close this page.</p>`);
  }
  const call = r.handle.call;
  if (!r.view || !call) return htmlPage(409, "Can't approve", "<h1>This request can't be approved</h1><p>Reject it and ask the app to prepare it again.</p>");
  if (!r.fresh) return stalePage(id, r.owner.label);
  const scope = await scopeFor(r.grant.owner, r.grant.keyFp, call, r.record.intent!);
  if ("error" in scope) {
    const [title, text] =
      scope.error === "key" ? [`Reconnect ${escapeHtml(r.grant.clientLabel)} first`, "Your Q402 API key changed after this request was prepared, so it can't run. Connect the app again and ask for it again."]
      : scope.error === "locked" ? ["This Agent Wallet can't send", `${escapeHtml(maskOwner(scope.wallet))} can't sign payments anymore. Create a new Agent Wallet in your dashboard, add funds and ask for it again.`]
      : ["Held by your Spend Cap", `This Agent Wallet holds payments of $${scope.limit} or more. Raise that threshold or turn Spend Cap off in your dashboard, then open this link again.`];
    return htmlPage(409, "Not sent", `<h1>${title}</h1><p>Nothing was sent. ${text}</p>`);
  }
  const run = await runApproved(id, r.handle, call, r.record, scope.values, r.view.title);
  return run ? runPage(run, r.grant.clientLabel) : gonePage(id);
}

function handledPage() {
  return htmlPage(409, "Already handled", `<h1>Already handled</h1><p>This request was already used or rejected, so Reject changed nothing. Check your Q402 dashboard to see whether it ran.</p>`);
}
