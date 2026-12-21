import { NextRequest, NextResponse } from "next/server";
import { MCP_RESOURCE, OAUTH_ISSUER, OAUTH_SCOPE, RETURN_COOKIE, RETURN_COOKIE_TTL_SEC } from "./config";
import { escapeHtml, randomToken } from "./util";
import { safeOAuthReturnPath } from "./validate";

/**
 * CORS for the machine endpoints (metadata, register, token, revoke).
 * No credentials are ever accepted cross-origin: these endpoints don't read
 * cookies, so a wildcard origin can't be used to ride a user's session.
 */
export const CORS_HEADERS: Record<string, string> = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, Authorization, MCP-Protocol-Version",
  "Access-Control-Max-Age": "600",
};

export const NO_STORE: Record<string, string> = {
  "Cache-Control": "no-store",
  Pragma: "no-cache",
};

export function preflight(): NextResponse {
  return new NextResponse(null, { status: 204, headers: CORS_HEADERS });
}

export function oauthJson(body: unknown, status = 200): NextResponse {
  return NextResponse.json(body, { status, headers: { ...CORS_HEADERS, ...NO_STORE } });
}

export function oauthError(error: string, description: string, status = 400): NextResponse {
  return oauthJson({ error, error_description: description }, status);
}

export function rateLimited(): NextResponse {
  const r = oauthError("invalid_request", "Too many requests, try again in a minute", 429);
  r.headers.set("Retry-After", "60");
  return r;
}

export function authorizationServerMetadata() {
  return {
    issuer: OAUTH_ISSUER,
    authorization_endpoint: `${OAUTH_ISSUER}/oauth/authorize`,
    token_endpoint: `${OAUTH_ISSUER}/oauth/token`,
    registration_endpoint: `${OAUTH_ISSUER}/oauth/register`,
    revocation_endpoint: `${OAUTH_ISSUER}/oauth/revoke`,
    response_types_supported: ["code"],
    grant_types_supported: ["authorization_code", "refresh_token"],
    code_challenge_methods_supported: ["S256"],
    token_endpoint_auth_methods_supported: ["none"],
    revocation_endpoint_auth_methods_supported: ["none"],
    scopes_supported: [OAUTH_SCOPE],
    authorization_response_iss_parameter_supported: true,
    service_documentation: `${OAUTH_ISSUER}/docs`,
  };
}

export function protectedResourceMetadata() {
  return {
    resource: MCP_RESOURCE,
    authorization_servers: [OAUTH_ISSUER],
    scopes_supported: [OAUTH_SCOPE],
    bearer_methods_supported: ["header"],
    resource_name: "Q402",
    resource_documentation: `${OAUTH_ISSUER}/docs`,
  };
}

/**
 * POSTs from our own HTML pages only: Origin must be this site and, when the
 * browser sends it, Sec-Fetch-Site must be same-origin (audit 2, H4).
 */
export function sameOriginPostError(req: NextRequest): string | null {
  const origin = req.headers.get("origin");
  const self = new URL(req.url).origin;
  if (!origin || origin !== self) return "cross-site request";
  const site = req.headers.get("sec-fetch-site");
  if (site !== null && site !== "same-origin") return "cross-site request";
  return null;
}

/**
 * Plain HTML page for the browser leg (consent, errors, hand-back). Each page
 * gets its own CSP: only its own nonce'd script may run, nothing may frame it.
 */
export function htmlPage(
  status: number,
  title: string,
  bodyHtml: string,
  opts: { extraHead?: string; script?: string } = {},
): NextResponse {
  const nonce = randomToken(16);
  const script = opts.script ? `<script nonce="${nonce}">${opts.script}</script>` : "";
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="referrer" content="same-origin">${opts.extraHead ?? ""}
<title>${escapeHtml(title)}</title>
<style>
:root{color-scheme:dark}
body{margin:0;min-height:100vh;display:grid;place-items:center;background:#0b0d12;color:#eef0f4;font:16px/1.5 system-ui,-apple-system,Segoe UI,Roboto,sans-serif}
main{width:min(480px,92vw);padding:32px;border:1px solid #232733;border-radius:16px;background:#12151c}
h1{font-size:20px;margin:0 0 16px;text-wrap:balance}
p,li{color:#b9bfcc}
ul{padding-left:20px}
.who{padding:12px 14px;border-radius:10px;background:#0b0d12;border:1px solid #232733;margin:16px 0;overflow-wrap:anywhere;font-variant-numeric:tabular-nums}
.warn{padding:12px 14px;border-radius:10px;border:1px solid #5a4a12;background:#1d190b;color:#f3e3a3}
.row{display:flex;gap:12px;margin-top:24px}
button,a.btn{flex:1;font:600 15px system-ui,sans-serif;padding:12px 16px;border-radius:10px;border:1px solid #2c3140;background:#1a1e28;color:#eef0f4;cursor:pointer;text-align:center;text-decoration:none}
button.primary{background:#ffd21f;color:#111;border-color:#ffd21f}
button[disabled]{opacity:.45;cursor:not-allowed}
button:focus-visible,a.btn:focus-visible{outline:2px solid #ffd21f;outline-offset:2px}
small{color:#8a91a1}
table{width:100%;border-collapse:collapse}td{padding:8px 0;border-top:1px solid #232733;vertical-align:middle}
</style></head><body><main>${bodyHtml}</main>${script}</body></html>`;
  return new NextResponse(html, {
    status,
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      ...NO_STORE,
      // same-origin, not no-referrer: with no-referrer browsers send
      // "Origin: null" on form POSTs and sameOriginPostError blocks every
      // Allow / Approve / Reject (found by browser QA 12-21). Nothing is
      // sent to other sites either way.
      "Referrer-Policy": "same-origin",
      "X-Frame-Options": "DENY",
      "Content-Security-Policy":
        `default-src 'none'; script-src 'nonce-${nonce}'; style-src 'unsafe-inline'; ` +
        "form-action 'self'; frame-ancestors 'none'; base-uri 'none'",
    },
  });
}

/** Append params to a registered redirect URI without re-encoding its own query. */
export function withParams(redirectUri: string, params: Record<string, string | null | undefined>): string {
  const enc = Object.entries(params)
    .filter(([, v]) => v !== null && v !== undefined)
    .map(([key, v]) => `${encodeURIComponent(key)}=${encodeURIComponent(v as string)}`)
    .join("&");
  if (!enc) return redirectUri;
  const sep = !redirectUri.includes("?") ? "?" : /[?&]$/.test(redirectUri) ? "" : "&";
  return redirectUri + sep + enc;
}

/**
 * Hand the browser back to the client. The site CSP has form-action 'self',
 * and Chrome applies form-action to redirects after a form POST, so a 302 to
 * the client would be blocked. A 200 page that navigates with meta refresh is
 * not subject to form-action and needs no script.
 */
export function handBack(url: string): NextResponse {
  const safe = escapeHtml(url);
  return htmlPage(
    200,
    "Returning to your app",
    `<h1>Returning to your app…</h1><p>If nothing happens, <a href="${safe}">continue</a>.</p>`,
    { extraHead: `<meta http-equiv="refresh" content="0;url=${safe}">` },
  );
}

/**
 * Arms Allow only after a trusted pointer/keyboard event on a visible,
 * focused page, then a short delay. Any focus or visibility change disarms
 * it again, so a click aimed at another window can't land on Allow.
 */
/** Remember where to come back to after sign-in (same-site /oauth paths only). */
export function setReturnCookie(resp: NextResponse, path: string | null): void {
  const safe = safeOAuthReturnPath(path);
  if (!safe) return;
  resp.cookies.set(RETURN_COOKIE, safe, {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax",
    path: "/",
    maxAge: RETURN_COOKIE_TTL_SEC,
  });
}

/**
 * Payment approval page: Approve turns on after a short delay, with no
 * input or focus needed, so an AI the user lets drive their browser (Claude
 * in Chrome, computer use) can press it too, even from a background tab.
 * The page is only reachable by the signed-in owner with an unguessable
 * link, and frame-ancestors 'none' still blocks framing.
 */
export const APPROVE_ARM_SCRIPT = `(function(){
var b=document.getElementById('allow');if(!b)return;
setTimeout(function(){b.disabled=false;},700);
})();`;

export const ARM_SCRIPT = `(function(){
var b=document.getElementById('allow');if(!b)return;
var t0=0,moved=false;
function disarm(){b.disabled=true;moved=false;t0=Date.now();}
function live(){return document.visibilityState==='visible'&&document.hasFocus();}
['pointermove','keydown','touchstart'].forEach(function(n){window.addEventListener(n,function(e){if(e.isTrusted&&live()&&!moved){moved=true;t0=Date.now();}},{passive:true});});
window.addEventListener('blur',disarm);window.addEventListener('focus',disarm);document.addEventListener('visibilitychange',disarm);
(function loop(){b.disabled=!(live()&&moved&&Date.now()-t0>=900);requestAnimationFrame(loop);})();
})();`;
