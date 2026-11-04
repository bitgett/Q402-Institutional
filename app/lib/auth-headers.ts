/**
 * Client-side companion to `app/lib/auth-proof.ts`.
 *
 * Wallet-auth signatures are 1-hour bearer credentials. On GET requests they
 * travel in these headers rather than the URL so they never end up in request
 * logs, proxies or browser history. Keep `address` (and any other non-secret
 * selector) in the URL as before.
 *
 *   fetch(`/api/transactions?address=${addr}`, { headers: authHeaders(creds) })
 */
export const AUTH_NONCE_HEADER = "x-q402-nonce";
export const AUTH_SIGNATURE_HEADER = "x-q402-signature";

export function authHeaders(creds: { nonce: string; signature: string }): Record<string, string> {
  return {
    [AUTH_NONCE_HEADER]: creds.nonce,
    [AUTH_SIGNATURE_HEADER]: creds.signature,
  };
}
