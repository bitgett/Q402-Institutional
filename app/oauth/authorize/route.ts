/**
 * /oauth/authorize — the browser leg of the OAuth flow.
 *
 * GET  validates the request, makes sure the user is signed in, and renders
 *      a consent screen bound to this browser session (one-time ticket).
 * POST receives the user's decision for that ticket and hands the browser
 *      back to the client with a one-time code (or access_denied).
 *
 * Order matters (RFC 6749 §4.1.2.1): an unknown client or a redirect_uri
 * that isn't registered is shown as an error page and NEVER redirected, so
 * this endpoint can't be used as an open redirect. Everything after that is
 * reported to the client's own redirect_uri.
 */
import { NextRequest, NextResponse } from "next/server";
import { getSession, SESSION_COOKIE, type SessionRecord } from "@/app/lib/session";
import { getClientIP, rateLimit } from "@/app/lib/ratelimit";
import {
  MCP_RESOURCE,
  OAUTH_ISSUER,
  OAUTH_SCOPE,
  RETURN_COOKIE,
  RETURN_COOKIE_TTL_SEC,
} from "@/app/lib/oauth/config";
import { createCode, createTicket, getClient, takeTicket } from "@/app/lib/oauth/store";
import { liveApiKeyFor, resolveOwner } from "@/app/lib/oauth/account";
import { isValidS256Challenge, safeOAuthReturnPath } from "@/app/lib/oauth/validate";
import { escapeHtml, sha256Hex } from "@/app/lib/oauth/util";
import { handBack, htmlPage, withParams } from "@/app/lib/oauth/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function errorPage(title: string, message: string, status = 400): NextResponse {
  return htmlPage(status, title, `<h1>${escapeHtml(title)}</h1><p>${escapeHtml(message)}</p>`);
}

function sessionHash(req: NextRequest): string | null {
  const sid = req.cookies.get(SESSION_COOKIE)?.value;
  return sid && /^[0-9a-f]{64}$/.test(sid) ? sha256Hex(sid) : null;
}

export async function GET(req: NextRequest) {
  if (!(await rateLimit(getClientIP(req), "oauth-authorize", 60, 600))) {
    return errorPage("Too many requests", "Please wait a minute and try again.", 429);
  }
  const p = req.nextUrl.searchParams;

  // 1) client + redirect_uri: never redirect when these are wrong.
  const client = await getClient(p.get("client_id"));
  if (!client) return errorPage("Unknown app", "This app is not registered with Q402. Try connecting again from the app.");
  const redirectUri = p.get("redirect_uri");
  if (!redirectUri || !client.redirectUris.includes(redirectUri)) {
    return errorPage("Invalid redirect", "The return address does not match what this app registered.");
  }

  const state = p.get("state");
  const back = (error: string, description: string) =>
    NextResponse.redirect(withParams(redirectUri, { error, error_description: description, state, iss: OAUTH_ISSUER }), 302);

  // 2) request shape → errors go back to the (now trusted) redirect_uri.
  if (state !== null && state.length > 512) return back("invalid_request", "state is too long");
  if (p.get("response_type") !== "code") return back("unsupported_response_type", "response_type must be code");
  const challenge = p.get("code_challenge");
  if (p.get("code_challenge_method") !== "S256" || !isValidS256Challenge(challenge)) {
    return back("invalid_request", "PKCE with code_challenge_method=S256 is required");
  }
  const scopeParam = (p.get("scope") ?? "").trim();
  const scopes = scopeParam ? scopeParam.split(/\s+/) : [OAUTH_SCOPE];
  if (scopes.some(s => s !== OAUTH_SCOPE)) return back("invalid_scope", `only "${OAUTH_SCOPE}" is supported`);
  const resource = p.get("resource");
  if (resource !== null && resource !== MCP_RESOURCE) return back("invalid_target", "unknown resource");

  // 3) signed in? If not, remember this exact consent URL and go sign in.
  const session = await getSession(req);
  const sidHash = sessionHash(req);
  if (!session || !sidHash || session.synthetic === true) {
    const returnPath = safeOAuthReturnPath(req.nextUrl.pathname + req.nextUrl.search);
    const resp = htmlPage(
      200,
      "Sign in to Q402",
      `<h1>Sign in to Q402</h1>
<p>${escapeHtml(client.clientName)} wants to connect to your Q402 account. Sign in first, and you'll come back here to approve it.</p>
<div class="row"><a class="btn" href="/dashboard?oauth=signin">Sign in</a></div>`,
    );
    if (returnPath) {
      resp.cookies.set(RETURN_COOKIE, returnPath, {
        httpOnly: true,
        secure: process.env.NODE_ENV === "production",
        sameSite: "lax",
        path: "/",
        maxAge: RETURN_COOKIE_TTL_SEC,
      });
    }
    return resp;
  }

  // 4) which account, and does it have a usable live key?
  const owner = await resolveOwner(session);
  if (!owner) return errorPage("Account not ready", "Finish setting up your Q402 account in the dashboard, then try again.");
  if (!(await liveApiKeyFor(owner.owner))) {
    return errorPage("No active API key", "This Q402 account has no active live API key. Open the dashboard to set one up, then try again.");
  }

  // 5) consent screen bound to this browser session.
  const ticket = await createTicket({
    sidHash,
    owner: owner.owner,
    clientId: client.clientId,
    redirectUri,
    codeChallenge: challenge,
    state,
    scope: OAUTH_SCOPE,
    resource: MCP_RESOURCE,
  });
  const host = new URL(redirectUri).host;
  return htmlPage(
    200,
    "Connect to Q402",
    `<h1>Allow ${escapeHtml(client.clientName)} to use Q402?</h1>
<p>It will connect to this account:</p>
<div class="who">${escapeHtml(owner.label)}</div>
<ul>
<li>See balances, payment history, receipts and Agent Wallet details</li>
<li>Prepare payments, escrow, recurring and yield actions from your Agent Wallet</li>
<li>Every payment still shows you a preview and needs your confirmation in the chat, and your wallet caps still apply</li>
</ul>
<p><small>Returns to ${escapeHtml(host)}. You can disconnect it any time.</small></p>
<form method="post" action="/oauth/authorize">
<input type="hidden" name="ticket" value="${escapeHtml(ticket)}">
<div class="row">
<button type="submit" name="decision" value="deny">Cancel</button>
<button type="submit" name="decision" value="approve" class="primary">Allow</button>
</div>
</form>`,
  );
}

export async function POST(req: NextRequest) {
  if (!(await rateLimit(getClientIP(req), "oauth-authorize-post", 30, 600))) {
    return errorPage("Too many requests", "Please wait a minute and try again.", 429);
  }
  const ctype = req.headers.get("content-type") ?? "";
  if (!ctype.startsWith("application/x-www-form-urlencoded")) {
    return errorPage("Bad request", "Unsupported form.");
  }
  const form = new URLSearchParams((await req.text()).slice(0, 4096));
  const decision = form.get("decision");

  // The ticket is single-use (GETDEL) whatever happens next.
  const ticket = await takeTicket(form.get("ticket"));
  if (!ticket) return errorPage("This screen has expired", "Go back to your app and connect again.");

  // Same browser session that saw the consent screen, same account.
  const session: SessionRecord | null = await getSession(req);
  const sidHash = sessionHash(req);
  if (!session || !sidHash || sidHash !== ticket.sidHash) {
    return errorPage("Session changed", "Please sign in again and reconnect from your app.", 403);
  }
  const owner = await resolveOwner(session);
  if (!owner || owner.owner !== ticket.owner) {
    return errorPage("Account changed", "Please reconnect from your app.", 403);
  }

  if (decision !== "approve") {
    return handBack(withParams(ticket.redirectUri, {
      error: "access_denied",
      error_description: "The user declined",
      state: ticket.state,
      iss: OAUTH_ISSUER,
    }));
  }

  const client = await getClient(ticket.clientId);
  if (!client || !client.redirectUris.includes(ticket.redirectUri)) {
    return errorPage("Unknown app", "This app is no longer registered. Connect again from the app.");
  }
  if (!(await liveApiKeyFor(owner.owner))) {
    return errorPage("No active API key", "This Q402 account has no active live API key.");
  }

  // The grant is created when the code is exchanged (token endpoint), so an
  // approved-but-never-redeemed code leaves nothing behind.
  const code = await createCode({
    clientId: client.clientId,
    redirectUri: ticket.redirectUri,
    codeChallenge: ticket.codeChallenge,
    owner: owner.owner,
    scope: ticket.scope,
    resource: ticket.resource,
  });
  return handBack(withParams(ticket.redirectUri, { code, state: ticket.state, iss: OAUTH_ISSUER }));
}
