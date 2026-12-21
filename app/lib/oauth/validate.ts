/**
 * Input validation for the OAuth endpoints. Everything a client sends is
 * untrusted; reject early with a specific error instead of normalising.
 */

const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);

/**
 * https redirect hosts we accept. Only Anthropic's Claude callbacks for now:
 * an attacker can't register a look-alike app that sends codes to their own
 * site, and /oauth/authorize can't be turned into an open redirect (audit 2:
 * H2, M3). Native/CLI clients use loopback, which only reaches the user's
 * own machine.
 */
export const TRUSTED_HTTPS_HOSTS: ReadonlySet<string> = new Set(["claude.ai", "claude.com"]);

/**
 * The exact path on those hosts. Claude's docs: hosted Claude (web, Desktop,
 * mobile, Cowork) registers exactly https://claude.ai/api/mcp/auth_callback.
 * Any other page on the host could leak the code (audit round 3, M4).
 */
export const CLAUDE_CALLBACK_PATH = "/api/mcp/auth_callback";

export function isLoopbackRedirect(u: URL): boolean {
  return u.protocol === "http:" && LOOPBACK_HOSTS.has(u.hostname);
}

/**
 * Allowed redirect URIs: https on a trusted host, or http on loopback (any
 * port, RFC 8252 §7.3). No fragments, no credentials, no custom schemes.
 * Returned error string = reason; null = OK.
 */
export function redirectUriError(raw: unknown): string | null {
  if (typeof raw !== "string" || raw.length === 0) return "redirect_uri must be a non-empty string";
  if (raw.length > 512) return "redirect_uri is too long";
  if (/\s/.test(raw)) return "redirect_uri must not contain whitespace";
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    return "redirect_uri is not a valid URL";
  }
  if (u.hash || raw.includes("#")) return "redirect_uri must not contain a fragment";
  if (u.username || u.password) return "redirect_uri must not contain credentials";
  if (u.protocol === "https:") {
    if (!TRUSTED_HTTPS_HOSTS.has(u.hostname) || !(u.port === "" || u.port === "443")) {
      return "redirect_uri host is not allowed (supported: Claude, or http://localhost for apps on your computer)";
    }
    if (u.pathname !== CLAUDE_CALLBACK_PATH || u.search || raw.includes("?")) {
      return `redirect_uri on ${u.hostname} must be exactly https://${u.hostname}${CLAUDE_CALLBACK_PATH}`;
    }
    return null;
  }
  if (isLoopbackRedirect(u)) return null;
  return "redirect_uri must use https on a supported host, or http on localhost";
}

/**
 * Does the redirect_uri in a request match one the client registered?
 * Exact string match, except loopback where the port may differ (RFC 8252).
 */
export function redirectMatches(registered: readonly string[], requested: string | null): boolean {
  if (!requested) return false;
  if (registered.includes(requested)) return true;
  let r: URL;
  try {
    r = new URL(requested);
  } catch {
    return false;
  }
  if (!isLoopbackRedirect(r)) return false;
  return registered.some(reg => {
    try {
      const g = new URL(reg);
      return isLoopbackRedirect(g) && g.hostname === r.hostname && g.pathname === r.pathname && g.search === r.search;
    } catch {
      return false;
    }
  });
}

/** What the consent screen calls this app: decided by WHERE codes go, not by what it calls itself. */
export function clientDisplay(redirectUri: string, claimedName: string): { title: string; detail: string } {
  const u = new URL(redirectUri);
  if (u.protocol === "https:" && TRUSTED_HTTPS_HOSTS.has(u.hostname)) {
    return { title: "Claude", detail: `Returns to ${u.hostname}` };
  }
  return { title: "An app on this computer", detail: `Returns to ${u.host}. It calls itself: ${claimedName}` };
}

export interface ClientMetadataInput {
  redirectUris: string[];
  clientName: string;
}

/** RFC 7591 registration body → validated metadata, or an error string. */
export function parseClientMetadata(body: unknown): ClientMetadataInput | string {
  if (!body || typeof body !== "object" || Array.isArray(body)) return "body must be a JSON object";
  const b = body as Record<string, unknown>;

  const uris = b.redirect_uris;
  if (!Array.isArray(uris) || uris.length === 0) return "redirect_uris is required";
  if (uris.length > 3) return "at most 3 redirect_uris";
  for (const u of uris) {
    const err = redirectUriError(u);
    if (err) return err;
  }

  // RFC 7591 §3.2.1: the server may replace unsupported values. We only issue
  // public clients (PKCE), so any requested auth method becomes "none".
  const grants = b.grant_types;
  if (grants !== undefined && !Array.isArray(grants)) return "grant_types must be an array";
  const responses = b.response_types;
  if (responses !== undefined && !Array.isArray(responses)) return "response_types must be an array";

  let name = typeof b.client_name === "string" ? b.client_name : "MCP client";
  // Display-only, but keep it short and free of control / bidi characters.
  name = name.replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2066-\u2069]/g, "");
  // No quotes: the name sits inside a sentence on the consent screen.
  name = name.replace(/["'`\u2018-\u201f\u00ab\u00bb]/g, "").trim();
  if (!name) name = "MCP client";
  if (name.length > 60) name = name.slice(0, 60);

  return { redirectUris: (uris as string[]).slice(), clientName: name };
}

/** S256 challenge = base64url(sha256) = exactly 43 chars. */
export function isValidS256Challenge(c: unknown): c is string {
  return typeof c === "string" && /^[A-Za-z0-9_-]{43}$/.test(c);
}

/** RFC 7636 code_verifier: 43–128 unreserved characters. */
export function isValidCodeVerifier(v: unknown): v is string {
  return typeof v === "string" && /^[A-Za-z0-9\-._~]{43,128}$/.test(v);
}

/**
 * Path we may send the browser back to after sign-in. Same-origin consent
 * URL only, so the return cookie can never become an open redirect.
 */
export function safeOAuthReturnPath(raw: unknown): string | null {
  if (typeof raw !== "string" || raw.length === 0 || raw.length > 2048) return null;
  if (raw.includes("\\") || raw.startsWith("//")) return null;
  if (raw === "/oauth/connections" || /^\/oauth\/approve\/ap_[A-Za-z0-9_-]{22}$/.test(raw)) return raw;
  if (!raw.startsWith("/oauth/authorize?")) return null;
  try {
    const base = "https://return.invalid";
    const u = new URL(raw, base);
    if (u.origin !== base || u.pathname !== "/oauth/authorize") return null;
    return u.pathname + u.search;
  } catch {
    return null;
  }
}

/** Rate-limit identity for an IP: IPv6 grouped by /64 so one host can't rotate addresses. */
export function ipBucket(ip: string): string {
  if (!ip.includes(":")) return ip;
  const parts = ip.split(":");
  return parts.slice(0, 4).join(":") + "::/64";
}
