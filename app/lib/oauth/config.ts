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

/**
 * KV namespace. Only a Vercel production deployment uses "oauth"; previews
 * and local dev (which may share the production KV) get their own, so a token
 * minted there never works on production (audit round 3).
 */
const VERCEL_ENV = process.env.VERCEL_ENV;
export const KV_NS = VERCEL_ENV === "production" ? "oauth" : `oauth-${VERCEL_ENV || "local"}`;

/** Rate-limit bucket name, namespaced like every other OAuth key. */
export const rl = (name: string) => `${KV_NS}-${name}`;

/** One-time authorization code lifetime. */
export const CODE_TTL_SEC = 60;
/** Access token lifetime. */
export const ACCESS_TTL_SEC = 60 * 60;
/** Refresh token lifetime (rotated on every use, never past the grant's end). */
export const REFRESH_TTL_SEC = 30 * 24 * 60 * 60;
/** Absolute lifetime of a connection; the user reconnects after this. */
export const GRANT_MAX_AGE_SEC = 90 * 24 * 60 * 60;
/** How long a rendered consent screen stays valid. */
export const CONSENT_TICKET_TTL_SEC = 10 * 60;
/** Cookie that carries the consent URL across the sign-in round trip. */
export const RETURN_COOKIE = "q402_oauth_return";
export const RETURN_COOKIE_TTL_SEC = 15 * 60;
/** Opens the Google / email sign-in dialog. /dashboard would bounce signed-out visitors home. */
export const SIGNIN_PATH = "/?signin=app";
/** Link for "Sign in" / "Use another account": remembers the page on click, not on view. */
export const signinLink = (returnPath: string | null) =>
  returnPath ? `/oauth/signin?return=${encodeURIComponent(returnPath)}` : SIGNIN_PATH;
/**
 * Wallet sign-in for the /oauth pages only (see wallet-session.ts). __Host-
 * stops another quackai.ai subdomain from planting its own session here.
 */
export const WALLET_COOKIE = process.env.NODE_ENV === "production" ? "__Host-q402_oauth_wallet" : "q402_oauth_wallet";
/** Carries a wallet this browser had already proven across "sign in again". */
export const REBIND_COOKIE = "q402_oauth_rebind";
/** Connecting an app or approving a payment needs a sign-in at most this old. */
export const FRESH_LOGIN_SEC = 60 * 60;
/** Max live connections per account; the oldest is replaced beyond this. */
export const MAX_GRANTS_PER_OWNER = 20;
/** A rotated refresh token presented again within this window is treated as a retry, not theft. */
export const REFRESH_REUSE_GRACE_SEC = 30;
/** How long an approval link works; matches the library's approval window. */
export const APPROVAL_WINDOW_SEC = 10 * 60;
