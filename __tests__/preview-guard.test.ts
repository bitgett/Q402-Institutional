/**
 * Unit tests for app/lib/preview-guard.ts
 *
 * AC-3: VERCEL_ENV=production → guard returns "disabled" regardless of secret.
 *       Source of guard: app/lib/preview-guard.ts → previewGuard().
 *       Source of test:  __tests__/preview-guard.test.ts → "AC-3" test.
 *
 * AC-4: Covers all four VERCEL_ENV cases: unset / "production" / "preview" / "development".
 */
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import {
  previewGuard,
  isSyntheticEmail,
  SYNTHETIC_EMAIL,
  SYNTHETIC_MARKER_WALLET,
  SYNTHETIC_SANDBOX_KEY,
} from "@/app/lib/preview-guard";

// Save and restore env vars around each test so tests are independent.
// Use a Record cast to avoid TS readonly complaints on process.env.NODE_ENV.
const ENV_KEYS = ["VERCEL_ENV", "E2E_TEST_SESSION_SECRET", "NODE_ENV"] as const;
type EnvKey = (typeof ENV_KEYS)[number];
type EnvSnapshot = Partial<Record<EnvKey, string>>;
const penv = process.env as Record<string, string | undefined>;

function snapshotEnv(): EnvSnapshot {
  return Object.fromEntries(
    ENV_KEYS.map((k) => [k, penv[k]]),
  ) as EnvSnapshot;
}

function restoreEnv(snap: EnvSnapshot) {
  for (const k of ENV_KEYS) {
    if (snap[k] === undefined) {
      delete penv[k];
    } else {
      penv[k] = snap[k];
    }
  }
}

describe("previewGuard", () => {
  let snap: EnvSnapshot;

  beforeEach(() => {
    snap = snapshotEnv();
  });

  afterEach(() => {
    restoreEnv(snap);
  });

  // ── AC-3: HARD production guard ─────────────────────────────────────────
  it("AC-3: returns 'disabled' for VERCEL_ENV=production even when secret is set", () => {
    process.env.VERCEL_ENV = "production";
    process.env.E2E_TEST_SESSION_SECRET = "any-secret";
    expect(previewGuard()).toBe("disabled");
  });

  it("AC-3: returns 'disabled' for VERCEL_ENV=production when secret is absent", () => {
    process.env.VERCEL_ENV = "production";
    delete process.env.E2E_TEST_SESSION_SECRET;
    expect(previewGuard()).toBe("disabled");
  });

  // ── AC-4: four VERCEL_ENV cases ─────────────────────────────────────────

  // "unset" case — no NODE_ENV=development signal → disabled
  it("AC-4: returns 'disabled' when VERCEL_ENV is unset (no local-dev signal)", () => {
    delete penv.VERCEL_ENV;
    // In test environment NODE_ENV is "test", not "development"
    penv.NODE_ENV = "test";
    penv.E2E_TEST_SESSION_SECRET = "any-secret";
    expect(previewGuard()).toBe("disabled");
  });

  it("AC-4: returns 'disabled' for VERCEL_ENV=production (production case)", () => {
    process.env.VERCEL_ENV = "production";
    process.env.E2E_TEST_SESSION_SECRET = "any-secret";
    expect(previewGuard()).toBe("disabled");
  });

  it("AC-4: returns 'enabled' for VERCEL_ENV=preview with secret set (preview case)", () => {
    process.env.VERCEL_ENV = "preview";
    process.env.E2E_TEST_SESSION_SECRET = "any-secret";
    expect(previewGuard()).toBe("enabled");
  });

  it("AC-4: returns 'enabled' for VERCEL_ENV=development with secret set (development case)", () => {
    process.env.VERCEL_ENV = "development";
    process.env.E2E_TEST_SESSION_SECRET = "any-secret";
    expect(previewGuard()).toBe("enabled");
  });

  // ── Local dev (VERCEL_ENV unset + NODE_ENV=development) ─────────────────
  it("returns 'enabled' for local dev server (VERCEL_ENV unset, NODE_ENV=development)", () => {
    delete penv.VERCEL_ENV;
    penv.NODE_ENV = "development";
    penv.E2E_TEST_SESSION_SECRET = "any-secret";
    expect(previewGuard()).toBe("enabled");
  });

  // ── Secret gate ──────────────────────────────────────────────────────────
  it("returns 'disabled' when E2E_TEST_SESSION_SECRET is unset, even with valid VERCEL_ENV", () => {
    process.env.VERCEL_ENV = "preview";
    delete process.env.E2E_TEST_SESSION_SECRET;
    expect(previewGuard()).toBe("disabled");
  });

  it("returns 'disabled' when E2E_TEST_SESSION_SECRET is empty string", () => {
    process.env.VERCEL_ENV = "preview";
    process.env.E2E_TEST_SESSION_SECRET = "";
    expect(previewGuard()).toBe("disabled");
  });

  // ── Unknown VERCEL_ENV values ─────────────────────────────────────────────
  it("returns 'disabled' for an unknown VERCEL_ENV value", () => {
    process.env.VERCEL_ENV = "staging";
    process.env.E2E_TEST_SESSION_SECRET = "any-secret";
    expect(previewGuard()).toBe("disabled");
  });
});

// ── isSyntheticEmail ─────────────────────────────────────────────────────────

describe("isSyntheticEmail", () => {
  it("returns true for the exact synthetic email", () => {
    expect(isSyntheticEmail(SYNTHETIC_EMAIL)).toBe(true);
  });

  it("is case-insensitive", () => {
    expect(isSyntheticEmail("E2E-TEST@Q402.INTERNAL")).toBe(true);
    expect(isSyntheticEmail("e2e-test@Q402.internal")).toBe(true);
  });

  it("returns false for any real email", () => {
    expect(isSyntheticEmail("user@example.com")).toBe(false);
    expect(isSyntheticEmail("test@q402.internal")).toBe(false);
    expect(isSyntheticEmail("")).toBe(false);
  });
});

// ── Synthetic constants ───────────────────────────────────────────────────────

describe("SYNTHETIC_MARKER_WALLET", () => {
  it("is a 42-char EIP-55 checksummed Ethereum address", () => {
    expect(SYNTHETIC_MARKER_WALLET).toHaveLength(42);
    expect(SYNTHETIC_MARKER_WALLET).toMatch(/^0x[0-9a-fA-F]{40}$/);
  });

  it("contains mixed-case checksum characters (not all lowercase)", () => {
    // EIP-55 checksummed addresses contain uppercase characters for some nibbles.
    const hex = SYNTHETIC_MARKER_WALLET.slice(2);
    expect(hex).not.toBe(hex.toLowerCase());
  });

  it("is not the zero address", () => {
    expect(SYNTHETIC_MARKER_WALLET).not.toBe("0x0000000000000000000000000000000000000000");
  });
});

describe("SYNTHETIC_SANDBOX_KEY", () => {
  it("matches the q402_test_ + 48-hex-char format used by generateSandboxKey", () => {
    expect(SYNTHETIC_SANDBOX_KEY).toMatch(/^q402_test_[0-9a-f]{48}$/);
  });
});
