/**
 * Input validation for the OAuth endpoints. Everything a client sends is
 * untrusted; reject early with a specific error instead of normalising.
 */

const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);

/**
 * Allowed redirect URIs: https anywhere, or http on loopback (native and
 * CLI clients such as Claude Code). No fragments, no credentials, no custom
 * schemes. Returned error string = reason; null = OK.
 */
export function redirectUriError(raw: unknown): string | null {
  if (typeof raw !== "string" || raw.length === 0) return "redirect_uri must be a non-empty string";
  if (raw.length > 512) return "redirect_uri is too long";
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    return "redirect_uri is not a valid URL";
  }
  if (u.hash) return "redirect_uri must not contain a fragment";
  if (u.username || u.password) return "redirect_uri must not contain credentials";
  if (u.protocol === "https:") return u.hostname ? null : "redirect_uri has no host";
  if (u.protocol === "http:" && LOOPBACK_HOSTS.has(u.hostname)) return null;
  return "redirect_uri must use https (or http on localhost)";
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
  if (uris.length > 5) return "at most 5 redirect_uris";
  for (const u of uris) {
    const err = redirectUriError(u);
    if (err) return err;
  }

  const auth = b.token_endpoint_auth_method;
  if (auth !== undefined && auth !== "none") return "only public clients are supported (token_endpoint_auth_method=none)";

  const grants = b.grant_types;
  if (grants !== undefined) {
    if (!Array.isArray(grants)) return "grant_types must be an array";
    for (const g of grants) {
      if (g !== "authorization_code" && g !== "refresh_token") return `unsupported grant_type: ${String(g)}`;
    }
  }
  const responses = b.response_types;
  if (responses !== undefined) {
    if (!Array.isArray(responses)) return "response_types must be an array";
    for (const r of responses) if (r !== "code") return `unsupported response_type: ${String(r)}`;
  }

  let name = typeof b.client_name === "string" ? b.client_name : "MCP client";
  // Display-only, but keep it short and free of control characters.
  name = name.replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2066-\u2069]/g, "").trim();
  if (!name) name = "MCP client";
  if (name.length > 80) name = name.slice(0, 80);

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
  if (!raw.startsWith("/oauth/authorize?")) return null;
  if (raw.includes("\\") || raw.startsWith("//")) return null;
  try {
    const base = "https://return.invalid";
    const u = new URL(raw, base);
    if (u.origin !== base || u.pathname !== "/oauth/authorize") return null;
    return u.pathname + u.search;
  } catch {
    return null;
  }
}
