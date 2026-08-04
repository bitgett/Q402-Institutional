/**
 * signup-source.test.ts
 *
 * Unit tests for the channel source attribution utility.
 * AC numbers refer to SCA-302 acceptance criteria.
 */
import { describe, it, expect, beforeEach } from "vitest";
import {
  normalizeSource,
  captureSource,
  getStoredSource,
  SIGNUP_SOURCE_STORAGE_KEY,
} from "@/app/lib/signup-source";

// ── In-memory Storage mock ────────────────────────────────────────────────────
function makeStorage(): { getItem(k: string): string | null; setItem(k: string, v: string): void; _store: Map<string, string> } {
  const _store = new Map<string, string>();
  return {
    _store,
    getItem: (k: string) => _store.get(k) ?? null,
    setItem: (k: string, v: string) => { _store.set(k, v); },
  };
}

function makeParams(obj: Record<string, string> = {}): URLSearchParams {
  return new URLSearchParams(obj);
}

// ── AC-5: normalizeSource ─────────────────────────────────────────────────────
describe("AC-5: normalizeSource", () => {
  it("converts to lowercase", () => {
    expect(normalizeSource("Alpha")).toBe("alpha");
  });

  it("removes characters outside [a-z0-9._-]", () => {
    const result = normalizeSource("Foo Bar!!<script>");
    expect(result).not.toContain(" ");
    expect(result).not.toContain("!");
    expect(result).not.toContain("<");
    expect(result).not.toContain(">");
    expect(result).toBe("foobarscript");
  });

  it("preserves allowed characters: letters, digits, dot, underscore, hyphen", () => {
    expect(normalizeSource("foo-bar_baz.123")).toBe("foo-bar_baz.123");
  });

  it("truncates at 64 characters", () => {
    const long = "a".repeat(80);
    const result = normalizeSource(long);
    expect(result.length).toBeLessThanOrEqual(64);
    expect(result).toBe("a".repeat(64));
  });

  it("returns 'direct' for pure-symbol input (normalises to empty)", () => {
    expect(normalizeSource("@@@")).toBe("direct");
  });

  it("returns 'direct' for empty string", () => {
    expect(normalizeSource("")).toBe("direct");
  });

  it("keeps digits", () => {
    expect(normalizeSource("campaign123")).toBe("campaign123");
  });
});

// ── AC-1: first capture persists ──────────────────────────────────────────────
describe("AC-1: first source is persisted", () => {
  let storage: ReturnType<typeof makeStorage>;
  beforeEach(() => { storage = makeStorage(); });

  it("stores normalized source value on first visit with ?src=", () => {
    captureSource(makeParams({ src: "alpha" }), storage);
    expect(storage.getItem(SIGNUP_SOURCE_STORAGE_KEY)).toBe("alpha");
  });
});

// ── AC-2: first-touch, not overwritten ────────────────────────────────────────
describe("AC-2: first-touch — subsequent visits do not overwrite", () => {
  let storage: ReturnType<typeof makeStorage>;
  beforeEach(() => { storage = makeStorage(); });

  it("retains 'alpha' when a subsequent visit has ?src=beta", () => {
    captureSource(makeParams({ src: "alpha" }), storage);
    captureSource(makeParams({ src: "beta" }), storage);
    expect(storage.getItem(SIGNUP_SOURCE_STORAGE_KEY)).toBe("alpha");
  });
});

// ── AC-3: no-param visit is a no-op ──────────────────────────────────────────
describe("AC-3: no-param visit neither writes nor clears", () => {
  let storage: ReturnType<typeof makeStorage>;
  beforeEach(() => { storage = makeStorage(); });

  it("retains 'alpha' when a subsequent visit has no source param", () => {
    captureSource(makeParams({ src: "alpha" }), storage);
    captureSource(makeParams(), storage); // no src / utm_source
    expect(storage.getItem(SIGNUP_SOURCE_STORAGE_KEY)).toBe("alpha");
  });

  it("does not write anything when no param and storage is empty", () => {
    captureSource(makeParams(), storage);
    expect(storage.getItem(SIGNUP_SOURCE_STORAGE_KEY)).toBeNull();
  });
});

// ── AC-4: utm_source compatibility ───────────────────────────────────────────
describe("AC-4: utm_source compatibility", () => {
  let storage: ReturnType<typeof makeStorage>;
  beforeEach(() => { storage = makeStorage(); });

  it("captures ?src= value", () => {
    captureSource(makeParams({ src: "campaign" }), storage);
    expect(storage.getItem(SIGNUP_SOURCE_STORAGE_KEY)).toBe("campaign");
  });

  it("captures ?utm_source= value when ?src= is absent", () => {
    captureSource(makeParams({ utm_source: "xyz" }), storage);
    expect(storage.getItem(SIGNUP_SOURCE_STORAGE_KEY)).toBe("xyz");
  });

  it("prefers ?src= over ?utm_source= when both present", () => {
    captureSource(makeParams({ src: "alpha", utm_source: "beta" }), storage);
    expect(storage.getItem(SIGNUP_SOURCE_STORAGE_KEY)).toBe("alpha");
  });
});

// ── AC-6: getStoredSource defaults to "direct" ───────────────────────────────
describe("AC-6: getStoredSource defaults to 'direct'", () => {
  let storage: ReturnType<typeof makeStorage>;
  beforeEach(() => { storage = makeStorage(); });

  it("returns 'direct' when no source was captured", () => {
    expect(getStoredSource(storage)).toBe("direct");
  });

  it("returns stored value after capture", () => {
    captureSource(makeParams({ src: "alpha" }), storage);
    expect(getStoredSource(storage)).toBe("alpha");
  });
});

// ── AC-5 (edge): normalization applied at capture time ───────────────────────
describe("AC-5 edge: normalization is applied during captureSource", () => {
  let storage: ReturnType<typeof makeStorage>;
  beforeEach(() => { storage = makeStorage(); });

  it("stores the normalised value (uppercase stripped)", () => {
    captureSource(makeParams({ src: "MySource" }), storage);
    expect(storage.getItem(SIGNUP_SOURCE_STORAGE_KEY)).toBe("mysource");
  });

  it("stores 'direct' when src normalises to empty", () => {
    captureSource(makeParams({ src: "@@@" }), storage);
    expect(storage.getItem(SIGNUP_SOURCE_STORAGE_KEY)).toBe("direct");
  });
});
