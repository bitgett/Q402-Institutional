/**
 * signup-source.ts — channel source attribution (client + server)
 *
 * Pure, side-effect-free functions.  Browser globals (localStorage,
 * document.cookie) are injected by callers so the module is testable
 * in a Node environment without stubs.
 *
 * Normalization rules (AC-5):
 *   - lowercase
 *   - keep only [a-z0-9._-]
 *   - truncate to 64 characters
 *   - empty-after-normalization → "direct"
 *
 * First-touch priority (AC-2): captureSource is a no-op when the storage
 * key already holds a value.  No-param visit is also a no-op (AC-3).
 */

export const SIGNUP_SOURCE_STORAGE_KEY = "q402_src";
export const SIGNUP_SOURCE_COOKIE = "q402_src";
const MAX_SOURCE_LEN = 64;

export interface SourceStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

/** Normalise a raw source string per AC-5. */
export function normalizeSource(raw: string): string {
  const cleaned = raw.toLowerCase().replace(/[^a-z0-9._-]/g, "");
  return cleaned.slice(0, MAX_SOURCE_LEN) || "direct";
}

/**
 * Capture the channel source from URL params into storage.
 *
 * Priority (AC-4): `src` beats `utm_source`.
 * First-touch (AC-2): no-op when storage already has a value.
 * No-param (AC-3): no-op when neither param is present.
 */
export function captureSource(params: URLSearchParams, storage: SourceStorage): void {
  if (storage.getItem(SIGNUP_SOURCE_STORAGE_KEY) !== null) return;
  const raw = params.get("src") ?? params.get("utm_source");
  if (raw === null) return;
  storage.setItem(SIGNUP_SOURCE_STORAGE_KEY, normalizeSource(raw));
}

/**
 * Return the stored source, defaulting to "direct" when nothing was
 * captured yet (AC-6 — no param → registration record gets "direct").
 */
export function getStoredSource(storage: SourceStorage): string {
  return storage.getItem(SIGNUP_SOURCE_STORAGE_KEY) ?? "direct";
}
