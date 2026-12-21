/**
 * OAuth 2.1 authorization server for the remote Q402 MCP endpoint.
 *
 * Claude (web / Cowork / Duet), Claude Code and other MCP clients add
 * https://q402.quackai.ai/api/mcp as a connector. The client discovers this
 * server through the MCP auth metadata, registers itself (RFC 7591), sends
 * the user here to sign in and approve, then exchanges a one-time code (PKCE
 * S256, mandatory) for an opaque access token.
 *
 * The user's Q402 API key NEVER leaves the server: tokens only point at a
 * grant, and each MCP request looks the account's current key up server-side.
 */

export const OAUTH_ISSUER = (process.env.OAUTH_ISSUER ?? "https://q402.quackai.ai").replace(/\/+$/, "");
/** The protected resource (RFC 8707 / RFC 9728). Tokens are bound to it. */
export const MCP_RESOURCE = `${OAUTH_ISSUER}/api/mcp`;
export const OAUTH_SCOPE = "q402";

/** One-time authorization code lifetime. */
export const CODE_TTL_SEC = 60;
/** Access token lifetime. */
export const ACCESS_TTL_SEC = 60 * 60;
/** Refresh token lifetime (rotated on every use). */
export const REFRESH_TTL_SEC = 30 * 24 * 60 * 60;
/** How long a rendered consent screen stays valid. */
export const CONSENT_TICKET_TTL_SEC = 10 * 60;
/** Registered client lifetime (re-registration is cheap for clients). */
export const CLIENT_TTL_SEC = 180 * 24 * 60 * 60;
/** Cookie that carries the consent URL across the sign-in round trip. */
export const RETURN_COOKIE = "q402_oauth_return";
export const RETURN_COOKIE_TTL_SEC = 15 * 60;
/** Max grants one account can hold (each connected client = one grant). */
export const MAX_GRANTS_PER_OWNER = 20;
