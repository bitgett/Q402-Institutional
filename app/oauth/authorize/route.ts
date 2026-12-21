/**
 * /oauth/authorize — the browser leg of the OAuth flow.
 *
 * GET  validates the request, makes sure the user signed in recently, and
 *      renders a consent screen bound to this browser session (one-time
 *      ticket). The Allow button only arms after real user activity on a
 *      focused, visible page (anti double-clickjacking).
 * POST receives the user's decision for that ticket (same-origin form only)
 *      and hands the browser back to the client with a one-time code.
 *
 * Unknown client or a redirect_uri the client didn't register = error page,
 * never a redirect. Registered redirect_uris are restricted to Claude's
 * callbacks or loopback (see validate.ts), so nothing here can send a
 * browser to an attacker's site.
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
  rl,
  SIGNIN_PATH,
} from "@/app/lib/oauth/config";
import { createCode, createTicket, getClient, takeTicket } from "@/app/lib/oauth/store";
import { isFreshLogin, isOwner, linkedWallet, liveKeysFor, resolveOwner, type OwnerResult } from "@/app/lib/oauth/account";
import { clientDisplay, ipBucket, isValidS256Challenge, redirectMatches, safeOAuthReturnPath } from "@/app/lib/oauth/validate";
import { escapeHtml, maskOwner, sha256Hex } from "@/app/lib/oauth/util";
import { ARM_SCRIPT, handBack, htmlPage, sameOriginPostError, withParams } from "@/app/lib/oauth/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function errorPage(title: string, message: string, status = 400): NextResponse {
  return htmlPage(status, title, `<h1>${escapeHtml(title)}</h1><p>${escapeHtml(message)}</p>`);
}

function sessionHash(req: NextRequest): string | null {
  const sid = req.cookies.get(SESSION_COOKIE)?.value;
  return sid && /^[0-9a-f]{64}$/.test(sid) ? sha256Hex(sid) : null;
}

function ownerErrorPage(r: OwnerResult): NextResponse {
  if ("error" in r && r.error === "wallet_not_verified") {
    return errorPage(
      "Wallet not verified",
      "The wallet on this session isn't verified for this email. Sign out, sign in again and bind your wallet from the dashboard, then reconnect.",
      403,
    );
  }
  return errorPage("Account not ready", "Finish setting up your Q402 account in the dashboard, then try again.");
}

function setReturnCookie(resp: NextResponse, path: string | null) {
  if (!path) return;
  resp.cookies.set(RETURN_COOKIE, path, {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax",
    path: "/",
    maxAge: RETURN_COOKIE_TTL_SEC,
  });
}



export async function GET(req: NextRequest) {
  if (!(await rateLimit(ipBucket(getClientIP(req)), rl("authorize"), 60, 600))) {
    return errorPage("Too many requests", "Please wait a minute and try again.", 429);
  }
  const p = req.nextUrl.searchParams;

  // 1) client + redirect_uri: never redirect when these are wrong.
  const client = await getClient(p.get("client_id"));
  if (!client) return errorPage("Unknown app", "This app is not registered with Q402. Try connecting again from the app.");
  const redirectUri = p.get("redirect_uri");
  if (!redirectUri || !redirectMatches(client.redirectUris, redirectUri)) {
    return errorPage("Invalid redirect", "The return address does not match what this app registered.");
  }

  const state = p.get("state");
  const back = (error: string, description: string) =>
    NextResponse.redirect(withParams(redirectUri, { error, error_description: description, state, iss: OAUTH_ISSUER }), 302);

  // 2) request shape → errors go back to the (trusted, registered) redirect_uri.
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

  const returnPath = safeOAuthReturnPath(req.nextUrl.pathname + req.nextUrl.search);
  const shown = clientDisplay(redirectUri, client.clientName);

  // 3) signed in? If not, remember this exact consent URL and go sign in.
  const session = await getSession(req);
  const sidHash = sessionHash(req);
  if (!session || !sidHash || session.synthetic === true) {
    const resp = htmlPage(
      200,
      "Sign in to Q402",
      `<h1>Sign in to Q402</h1>
<p>${escapeHtml(shown.title)} wants to connect to your Q402 account. Sign in with Google or email, and you'll come back here to decide.</p>
<div class="row"><a class="btn" href="${SIGNIN_PATH}">Sign in</a></div>`,
    );
    setReturnCookie(resp, returnPath);
    return resp;
  }

  // 4) which account? Wallet sessions must be backed by the verified bridge.
  const owner = await resolveOwner(session);
  if (!isOwner(owner)) return ownerErrorPage(owner);
  if (!(await liveKeysFor(owner.owner))) {
    return errorPage("No active API key", "This Q402 account has no active live API key. Open the dashboard to set one up, then try again.");
  }

  // 5) approving money access needs a recent sign-in, not a 30-day-old cookie.
  if (!isFreshLogin(session)) {
    return htmlPage(
      200,
      "Confirm it's you",
      `<h1>Confirm it's you</h1>
<p>To connect an app that can use your Agent Wallet, please sign in again first. You'll come straight back here.</p>
<div class="who">${escapeHtml(owner.label)}</div>
<form method="post" action="/oauth/reauth">
<input type="hidden" name="return" value="${escapeHtml(returnPath ?? "")}">
<div class="row"><button type="submit" class="primary">Sign in again</button></div>
</form>`,
    );
  }

  // Signed in by email only, but this email also has a wallet account: say
  // which one is being connected, and how to use the other.
  const other = session.address ? null : await linkedWallet(session.email);

  // 6) consent screen bound to this browser session.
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
  return htmlPage(
    200,
    "Connect to Q402",
    `<h1>Allow ${escapeHtml(shown.title)} to use your Q402 account?</h1>
<p><small>${escapeHtml(shown.detail)}</small></p>
<div class="who">${escapeHtml(owner.label)}</div>
${other ? `<p class="warn">This connects your email account. Your wallet account ${escapeHtml(maskOwner(other))} has its own plan and Agent Wallet. To use that one instead, <a href="/dashboard">connect that wallet in your dashboard</a>, then start again from the app.</p>` : ""}
<p>If you allow it, this app can:</p>
<ul>
<li>See your balances, payment history, receipts and Agent Wallet details</li>
<li>Send payments and run yield, staking and bridge actions from your Agent Wallet, up to the daily and per-payment limits set in your dashboard</li>
</ul>
<p class="warn">Only connect apps you trust. Claude shows you each payment to confirm, but a connected app can act within your limits.</p>
<p><small>Disconnect any time at <a href="/oauth/connections">Connected apps</a>. The connection ends by itself after 90 days.</small></p>
<form method="post" action="/oauth/authorize">
<input type="hidden" name="ticket" value="${escapeHtml(ticket)}">
<div class="row">
<button type="submit" name="decision" value="deny">Cancel</button>
<button type="submit" name="decision" value="approve" class="primary" id="allow" disabled>Allow</button>
</div>
<noscript><p><small>Turn on JavaScript to approve.</small></p></noscript>
</form>`,
    { script: ARM_SCRIPT },
  );
}

export async function POST(req: NextRequest) {
  if (!(await rateLimit(ipBucket(getClientIP(req)), rl("authorize-post"), 30, 600))) {
    return errorPage("Too many requests", "Please wait a minute and try again.", 429);
  }
  if (sameOriginPostError(req)) return errorPage("Blocked", "This request didn't come from the Q402 consent screen.", 403);
  const ctype = req.headers.get("content-type") ?? "";
  if (!ctype.startsWith("application/x-www-form-urlencoded")) {
    return errorPage("Bad request", "Unsupported form.");
  }
  const form = new URLSearchParams((await req.text()).slice(0, 4096));
  const decision = form.get("decision");

  // The ticket is single-use (GETDEL) whatever happens next.
  const ticket = await takeTicket(form.get("ticket"));
  if (!ticket) return errorPage("This screen has expired", "Go back to your app and connect again.");

  // Same browser session that saw the consent screen, same account, still fresh.
  const session: SessionRecord | null = await getSession(req);
  const sidHash = sessionHash(req);
  if (!session || !sidHash || sidHash !== ticket.sidHash) {
    return errorPage("Session changed", "Please sign in again and reconnect from your app.", 403);
  }
  const owner = await resolveOwner(session);
  if (!isOwner(owner) || owner.owner !== ticket.owner) {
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
  if (!isFreshLogin(session)) {
    return errorPage("Sign in again", "Your sign-in is too old to approve a new app. Reconnect from your app.", 403);
  }

  const client = await getClient(ticket.clientId);
  if (!client || !redirectMatches(client.redirectUris, ticket.redirectUri)) {
    return errorPage("Unknown app", "This app is no longer registered. Connect again from the app.");
  }
  if (!(await liveKeysFor(owner.owner))) {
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
