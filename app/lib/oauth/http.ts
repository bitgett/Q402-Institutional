import { NextResponse } from "next/server";
import { CODE_TTL_SEC, MCP_RESOURCE, OAUTH_ISSUER, OAUTH_SCOPE } from "./config";
import { escapeHtml } from "./util";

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

/** Plain HTML page for the browser leg (consent, errors, hand-back). */
export function htmlPage(status: number, title: string, bodyHtml: string, extraHead = ""): NextResponse {
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="referrer" content="no-referrer">${extraHead}
<title>${escapeHtml(title)}</title>
<style>
:root{color-scheme:dark}
body{margin:0;min-height:100vh;display:grid;place-items:center;background:#0b0d12;color:#eef0f4;font:16px/1.5 system-ui,-apple-system,Segoe UI,Roboto,sans-serif}
main{width:min(460px,92vw);padding:32px;border:1px solid #232733;border-radius:16px;background:#12151c}
h1{font-size:20px;margin:0 0 16px}
p,li{color:#b9bfcc}
ul{padding-left:20px}
.who{padding:12px 14px;border-radius:10px;background:#0b0d12;border:1px solid #232733;margin:16px 0;word-break:break-all}
.row{display:flex;gap:12px;margin-top:24px}
button,a.btn{flex:1;font:600 15px system-ui,sans-serif;padding:12px 16px;border-radius:10px;border:1px solid #2c3140;background:#1a1e28;color:#eef0f4;cursor:pointer;text-align:center;text-decoration:none}
button.primary{background:#ffd21f;color:#111;border-color:#ffd21f}
button:focus-visible,a.btn:focus-visible{outline:2px solid #ffd21f;outline-offset:2px}
small{color:#8a91a1}
</style></head><body><main>${bodyHtml}</main></body></html>`;
  return new NextResponse(html, {
    status,
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      ...NO_STORE,
      "Referrer-Policy": "no-referrer",
      "X-Frame-Options": "DENY",
    },
  });
}

/** Redirect target with params appended (keeps any existing query). */
export function withParams(redirectUri: string, params: Record<string, string | null | undefined>): string {
  const u = new URL(redirectUri);
  for (const [k, v] of Object.entries(params)) if (v !== null && v !== undefined) u.searchParams.set(k, v);
  return u.toString();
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
    `<meta http-equiv="refresh" content="0;url=${safe}">`,
  );
}

export { CODE_TTL_SEC };
