/**
 * Server-side reader for the wallet-auth proof (nonce + signature) on GET /
 * DELETE requests that cannot carry a JSON body.
 *
 * The signature is a 1-hour bearer credential, so the browser sends it in
 * request headers (`x-q402-nonce`, `x-q402-signature`) instead of the query
 * string — query strings land in Vercel request logs, proxies and browser
 * history. Headers win when present.
 *
 * The query-string fallback (`nonce`, plus `signature` or the shorter `sig`
 * used by several routes) stays so external callers we don't control keep
 * working. `address` is deliberately NOT read here: it is not secret and is
 * often also the data selector, so each route keeps reading it from the URL.
 */
import type { NextRequest } from "next/server";
import { AUTH_NONCE_HEADER, AUTH_SIGNATURE_HEADER } from "./auth-headers";

export { AUTH_NONCE_HEADER, AUTH_SIGNATURE_HEADER };

export interface AuthProof {
  nonce: string | null;
  signature: string | null;
}

function nonEmpty(v: string | null | undefined): string | null {
  return typeof v === "string" && v.length > 0 ? v : null;
}

function headerValue(req: NextRequest | Request, name: string): string | null {
  const headers = (req as { headers?: Headers | null }).headers;
  if (!headers || typeof headers.get !== "function") return null;
  return nonEmpty(headers.get(name));
}

function queryParams(req: NextRequest | Request): URLSearchParams | null {
  const nextUrl = (req as { nextUrl?: URL | null }).nextUrl;
  if (nextUrl?.searchParams) return nextUrl.searchParams;
  try {
    return new URL(req.url).searchParams;
  } catch {
    return null;
  }
}

export function readAuthProof(req: NextRequest | Request): AuthProof {
  const headerNonce = headerValue(req, AUTH_NONCE_HEADER);
  const headerSig = headerValue(req, AUTH_SIGNATURE_HEADER);

  let nonce = headerNonce;
  let signature = headerSig;
  if (nonce === null || signature === null) {
    const q = queryParams(req);
    if (q) {
      nonce ??= nonEmpty(q.get("nonce"));
      signature ??= nonEmpty(q.get("signature")) ?? nonEmpty(q.get("sig"));
    }
  }
  return { nonce, signature };
}
