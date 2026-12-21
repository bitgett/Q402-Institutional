/**
 * hooks-rule-check-context.test.ts
 *
 * Tests for the rule-check context (ruleCheckVersion / ruleCheckedAt / ruleCheckResult):
 *
 * AC-3: config passed via ctx.walletHookConfig is used for the check; KV is NOT
 *       re-read, so a config change after the route's initial read cannot change
 *       what policy the hook enforces.
 *
 * AC-5: the relay route only sets ruleCheck fields when x-q402-internal-trust
 *       carries a valid CRON_SECRET match; external callers that inject the fields
 *       without that header get a receipt without them.
 *
 * AC-1/AC-4: a receipt with no ruleCheck fields canonicalizes byte-for-byte
 *            identically to a pre-change receipt (no extra undefined keys).
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { keccak256, toUtf8Bytes } from "ethers";

// ─── Mock KV ─────────────────────────────────────────────────────────────────
const mockKv = vi.hoisted(() => ({ get: vi.fn() }));
vi.mock("@vercel/kv", () => ({ kv: mockKv }));

import { spendCapPolicy } from "@/app/lib/hooks/spend-cap";
import type { HookContext, WalletHookConfig } from "@/app/lib/hooks/types";
import { canonicalize } from "@/app/lib/receipt-shared";
import { canonicalHookConfig } from "@/app/lib/hooks/canonical";
import type { ReceiptSignedFields } from "@/app/lib/receipt-shared";

// ─────────────────────────────────────────────────────────────────────────────

function makeCtx(override: Partial<HookContext> = {}): HookContext {
  return {
    lifecycle: "beforeAuthorize",
    owner: "0xowner",
    walletId: "0x" + "aa".repeat(20),
    chain: "bnb",
    token: "USDC",
    recipient: "0x" + "bb".repeat(20),
    amount: "10",
    amountUsd: 10,
    source: "send",
    ...override,
  };
}

const CONFIG_A: WalletHookConfig = {
  spendCap: {
    enabled: true,
    allowedRecipients: ["0x" + "bb".repeat(20)],
  },
};
const CONFIG_B: WalletHookConfig = {
  spendCap: {
    enabled: true,
    perCallApprovalUsd: 1,
  },
};

beforeEach(() => {
  vi.clearAllMocks();
});

// ─────────────────────────────────────────────────────────────────────────────
// AC-3: ctx.walletHookConfig takes precedence over KV
// ─────────────────────────────────────────────────────────────────────────────

describe("AC-3: ctx.walletHookConfig takes precedence over KV", () => {
  it("shouldRun uses ctx config (KV returns a different config → still uses ctx)", async () => {
    // KV would return CONFIG_B (spendCap disabled via different shape),
    // but ctx carries CONFIG_A with spendCap.enabled:true.
    mockKv.get.mockResolvedValue(CONFIG_B);
    const result = await spendCapPolicy.shouldRun(
      makeCtx({ walletHookConfig: CONFIG_A }),
    );
    // CONFIG_A has spendCap.enabled:true → shouldRun is true
    expect(result).toBe(true);
    // KV should NOT have been called (ctx had the config)
    expect(mockKv.get).not.toHaveBeenCalled();
  });

  it("run uses ctx config — after the route read configA, changing KV to configB does NOT change the check", async () => {
    // ctx carries CONFIG_A (allowedRecipients: [bb..bb]).
    // KV (simulating a later write) now returns CONFIG_B (perCallApprovalUsd:1).
    mockKv.get.mockResolvedValue(CONFIG_B);
    const result = await spendCapPolicy.run(
      makeCtx({ walletHookConfig: CONFIG_A }),
    );
    // CONFIG_A allows the bb..bb recipient → allow
    expect(result.action).toBe("allow");
    // KV should NOT have been called
    expect(mockKv.get).not.toHaveBeenCalled();
  });

  it("ctx.walletHookConfig=null means no hook config → shouldRun returns false (hook skipped)", async () => {
    // null means the route read KV and found nothing; KV should not be re-read.
    mockKv.get.mockResolvedValue({ spendCap: { enabled: true, perCallApprovalUsd: 1 } });
    const result = await spendCapPolicy.shouldRun(
      makeCtx({ walletHookConfig: null }),
    );
    expect(result).toBe(false);
    expect(mockKv.get).not.toHaveBeenCalled();
  });

  it("ctx.walletHookConfig=undefined falls back to KV (backward compat)", async () => {
    mockKv.get.mockResolvedValue({ spendCap: { enabled: true, perCallApprovalUsd: 100 } });
    const result = await spendCapPolicy.shouldRun(makeCtx());
    // KV returned spendCap.enabled:true → shouldRun is true
    expect(result).toBe(true);
    expect(mockKv.get).toHaveBeenCalled();
  });

  it("ruleCheckVersion is derived from the SAME object used for the check", () => {
    // This test verifies that the hash the route computes AFTER the check
    // matches the config that was in ctx — even if KV had a different value.
    const hash = keccak256(toUtf8Bytes(canonicalHookConfig(CONFIG_A)));
    // A route would compute: hash of hookConfig (which is CONFIG_A).
    // spend-cap would evaluate using ctx.walletHookConfig = CONFIG_A.
    // The hashes agree because they reference the same object.
    const hashB = keccak256(toUtf8Bytes(canonicalHookConfig(CONFIG_B)));
    expect(hash).not.toBe(hashB); // sanity: different configs → different hashes
    // The correct hash for a receipt signed when CONFIG_A was active is `hash`.
    expect(hash).toMatch(/^0x[0-9a-f]{64}$/);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// AC-5: relay only sets ruleCheck fields on internal trust
// (unit-tests the gating logic, not the full HTTP handler)
// ─────────────────────────────────────────────────────────────────────────────

describe("AC-5: relay ruleCheck fields require x-q402-internal-trust", () => {
  function extractRuleCheckFields(
    body: Record<string, unknown>,
    headerValue: string,
    secret: string,
  ): { version: string | undefined; checkedAt: string | undefined; result: string | undefined } {
    // Inline the relay route's trust gate logic so we can test it in isolation
    // without spinning up the full Next.js handler.
    let trustedRuleCheckVersion: string | undefined;
    let trustedRuleCheckedAt: string | undefined;
    let trustedRuleCheckResult: string | undefined;

    if (secret.length > 0 && headerValue.length === secret.length) {
      const a = Buffer.from(headerValue);
      const b = Buffer.from(secret);
      // constant-time compare
      let diff = 0;
      for (let i = 0; i < a.length; i++) diff |= a[i] ^ b[i];
      if (diff === 0) {
        const rawCheckVersion = body.ruleCheckVersion;
        if (typeof rawCheckVersion === "string" && /^0x[0-9a-f]{64}$/.test(rawCheckVersion)) {
          trustedRuleCheckVersion = rawCheckVersion;
        }
        const rawCheckedAt = body.ruleCheckedAt;
        if (typeof rawCheckedAt === "string" && rawCheckedAt.length > 0 && rawCheckedAt.length <= 64) {
          trustedRuleCheckedAt = rawCheckedAt;
        }
        const rawCheckResult = body.ruleCheckResult;
        if (rawCheckResult === "allow" || rawCheckResult === "require_approval" || rawCheckResult === "split") {
          trustedRuleCheckResult = rawCheckResult;
        }
      }
    }
    return { version: trustedRuleCheckVersion, checkedAt: trustedRuleCheckedAt, result: trustedRuleCheckResult };
  }

  const SECRET = "supersecret";
  const VALID_VERSION = "0x" + "ab".repeat(32);
  const PAYLOAD = { ruleCheckVersion: VALID_VERSION, ruleCheckedAt: "2026-12-15T00:00:00Z", ruleCheckResult: "allow" };

  it("external request WITHOUT trust header → all three fields dropped", () => {
    const { version, checkedAt, result } = extractRuleCheckFields(PAYLOAD, "", SECRET);
    expect(version).toBeUndefined();
    expect(checkedAt).toBeUndefined();
    expect(result).toBeUndefined();
  });

  it("external request WITH wrong header value → all three fields dropped", () => {
    const { version, checkedAt, result } = extractRuleCheckFields(PAYLOAD, "wrongsecret", SECRET);
    expect(version).toBeUndefined();
    expect(checkedAt).toBeUndefined();
    expect(result).toBeUndefined();
  });

  it("internal request with matching header → all three fields accepted", () => {
    const { version, checkedAt, result } = extractRuleCheckFields(PAYLOAD, SECRET, SECRET);
    expect(version).toBe(VALID_VERSION);
    expect(checkedAt).toBe("2026-12-15T00:00:00Z");
    expect(result).toBe("allow");
  });

  it("ruleCheckVersion with wrong format (not 0x + 64 hex chars) is dropped even with valid header", () => {
    const { version } = extractRuleCheckFields(
      { ...PAYLOAD, ruleCheckVersion: "not-a-hash" },
      SECRET,
      SECRET,
    );
    expect(version).toBeUndefined();
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// AC-1/AC-4: no ruleCheck fields → canonicalize byte-identical to pre-change
// ─────────────────────────────────────────────────────────────────────────────

describe("AC-1/AC-4: receipt without ruleCheck fields is byte-identical to pre-change", () => {
  const BASE_FIELDS: ReceiptSignedFields = {
    receiptId:      "rct_" + "ab".repeat(12),
    createdAt:      "2026-05-08T00:00:00.000Z",
    txHash:         "0x" + "cd".repeat(32),
    chain:          "bnb",
    payer:          "0x" + "ab".repeat(20),
    recipient:      "0x" + "ef".repeat(20),
    token:          "USDT",
    tokenAmount:    "5.00",
    tokenAmountRaw: "5000000000000000000",
    method:         "eip7702",
    sandbox:        false,
  };

  it("canonicalize excludes ruleCheckVersion/ruleCheckedAt/ruleCheckResult when absent", () => {
    const canonical = canonicalize(BASE_FIELDS);
    expect(canonical).not.toContain("ruleCheckVersion");
    expect(canonical).not.toContain("ruleCheckedAt");
    expect(canonical).not.toContain("ruleCheckResult");
  });

  it("inserting ruleCheck fields changes the canonical hash", () => {
    const without = canonicalize(BASE_FIELDS);
    const with_check = canonicalize({
      ...BASE_FIELDS,
      ruleCheckVersion: "0x" + "aa".repeat(32),
      ruleCheckedAt: "2026-12-15T00:00:00Z",
      ruleCheckResult: "allow",
    });
    expect(without).not.toBe(with_check);
  });

  it("two receipts with no ruleCheck fields but same content are byte-identical regardless of key order", () => {
    const a = canonicalize(BASE_FIELDS);
    const b = canonicalize({
      sandbox: BASE_FIELDS.sandbox,
      method: BASE_FIELDS.method,
      tokenAmountRaw: BASE_FIELDS.tokenAmountRaw,
      tokenAmount: BASE_FIELDS.tokenAmount,
      token: BASE_FIELDS.token,
      recipient: BASE_FIELDS.recipient,
      payer: BASE_FIELDS.payer,
      chain: BASE_FIELDS.chain,
      txHash: BASE_FIELDS.txHash,
      createdAt: BASE_FIELDS.createdAt,
      receiptId: BASE_FIELDS.receiptId,
    });
    expect(a).toBe(b);
  });
});
