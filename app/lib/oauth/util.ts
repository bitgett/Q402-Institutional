import { createHash, randomBytes, timingSafeEqual } from "node:crypto";

/** 256-bit random, URL-safe. Used for codes, tokens, tickets, grant ids. */
export function randomToken(bytes = 32): string {
  return randomBytes(bytes).toString("base64url");
}

/** Storage key for a secret: tokens are stored only as their SHA-256. */
export function sha256Hex(s: string): string {
  return createHash("sha256").update(s, "utf8").digest("hex");
}

/** PKCE S256: BASE64URL(SHA256(code_verifier)). */
export function pkceS256(verifier: string): string {
  return createHash("sha256").update(verifier, "ascii").digest("base64url");
}

export function safeEqual(a: string, b: string): boolean {
  const A = Buffer.from(a, "utf8");
  const B = Buffer.from(b, "utf8");
  return A.length === B.length && timingSafeEqual(A, B);
}

export function escapeHtml(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/** Short display form: 0x1234…abcd, or the email for email accounts. */
export function maskOwner(owner: string): string {
  if (/^0x[0-9a-f]{40}$/i.test(owner)) return `${owner.slice(0, 6)}…${owner.slice(-4)}`;
  return owner;
}
