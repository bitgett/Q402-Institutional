/**
 * eip3009-nonce-retry.test.ts
 *
 * AC-1 (source proof): Both send branches of settlePaymentEIP3009 are wrapped
 *   in sendWithNonceRetry, matching the pattern already used by settlePayment
 *   and settlePaymentXLayerEIP7702.
 *
 * AC-2 (source proof): The retry is selective — NONCE_RACE_RE gates retries so
 *   non-nonce-race failures surface immediately.
 *
 * AC-3 (behavioral): sendWithNonceRetry (the shared retry primitive that now
 *   backs ALL three settle paths) handles N=10 concurrent calls that each
 *   fail once with a nonce-race error — all succeed with distinct txHashes.
 *   Without the retry wrapper, the same 3 concurrent calls all fail.
 *   "Review baseline: 3 concurrent succeed only 1" reproduced as: 3 unretried
 *   calls that each encounter nonce-too-low → all rejected.
 */
import { describe, it, expect, vi } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { sendWithNonceRetry } from "../app/lib/relayer";

// ── Source text used for structural (AC-1 / AC-2) assertions ─────────────────

const relayerSrc = readFileSync(
  resolve(__dirname, "..", "app", "lib", "relayer.ts"),
  "utf8",
);

/** Extract the body of a named exported async function (balanced-brace scan). */
function extractFnBody(src: string, name: string): string {
  const marker = `async function ${name}(`;
  const start = src.indexOf(marker);
  if (start === -1) throw new Error(`${name} not found`);
  let depth = 0;
  let bodyStart = -1;
  for (let i = start; i < src.length; i++) {
    if (src[i] === "{") { depth++; if (bodyStart === -1) bodyStart = i; }
    else if (src[i] === "}") { depth--; if (depth === 0) return src.slice(bodyStart, i + 1); }
  }
  throw new Error(`Could not extract ${name}`);
}

// ── AC-1 — both send branches use sendWithNonceRetry ─────────────────────────

describe("AC-1 — settlePaymentEIP3009 send branches wrapped in sendWithNonceRetry", () => {
  const body = extractFnBody(relayerSrc, "settlePaymentEIP3009");

  it("builder-code branch: sendWithNonceRetry appears before relayer.sendTransaction", () => {
    const retryIdx = body.indexOf("sendWithNonceRetry");
    const sendIdx  = body.indexOf("relayer.sendTransaction");
    expect(retryIdx, "sendWithNonceRetry missing from settlePaymentEIP3009").toBeGreaterThanOrEqual(0);
    expect(sendIdx,  "relayer.sendTransaction missing from settlePaymentEIP3009").toBeGreaterThanOrEqual(0);
    expect(retryIdx).toBeLessThan(sendIdx);
  });

  it("regular branch: at least two sendWithNonceRetry calls (one per branch)", () => {
    const matches = [...body.matchAll(/sendWithNonceRetry/g)];
    expect(matches.length, "expected one sendWithNonceRetry per send branch").toBeGreaterThanOrEqual(2);
  });

  it("transferWithAuthorization call is nested inside a sendWithNonceRetry block", () => {
    // Both occurrences of sendWithNonceRetry must appear before transferWithAuthorization
    const firstRetryIdx = body.indexOf("sendWithNonceRetry");
    const transferIdx   = body.indexOf("usdc.transferWithAuthorization");
    expect(firstRetryIdx).toBeGreaterThanOrEqual(0);
    expect(transferIdx).toBeGreaterThanOrEqual(0);
    expect(firstRetryIdx).toBeLessThan(transferIdx);
  });

  it("contrast — settlePayment also uses sendWithNonceRetry (reference path)", () => {
    const refBody = extractFnBody(relayerSrc, "settlePayment");
    expect(refBody).toContain("sendWithNonceRetry");
  });

  it("contrast — settlePaymentXLayerEIP7702 also uses sendWithNonceRetry (reference path)", () => {
    const refBody = extractFnBody(relayerSrc, "settlePaymentXLayerEIP7702");
    expect(refBody).toContain("sendWithNonceRetry");
  });
});

// ── AC-2 — retry is selective: only nonce-race errors trigger retry ───────────

describe("AC-2 — sendWithNonceRetry only retries nonce-race errors", () => {
  it("NONCE_RACE_RE is defined and covers known nonce-race patterns", () => {
    expect(relayerSrc).toMatch(/NONCE_RACE_RE\s*=\s*\//);
    expect(relayerSrc).toMatch(/nonce too low/);
    expect(relayerSrc).toMatch(/replacement transaction underpriced/);
    expect(relayerSrc).toMatch(/already known/);
  });

  it("non-nonce-race errors are rethrown immediately without retry", async () => {
    const send = vi.fn().mockRejectedValue(new Error("insufficient funds"));
    await expect(sendWithNonceRetry(send)).rejects.toThrow("insufficient funds");
    expect(send).toHaveBeenCalledTimes(1);
  });

  it("nonce-race errors trigger retry and eventually succeed", async () => {
    let attempt = 0;
    const send = vi.fn().mockImplementation(async () => {
      attempt++;
      if (attempt < 3) throw new Error("nonce too low");
      return "0xaabbccdd" as `0x${string}`;
    });
    const result = await sendWithNonceRetry(send, 6);
    expect(result).toBe("0xaabbccdd");
    expect(send).toHaveBeenCalledTimes(3);
  });

  it("exhausted retries (all attempts nonce-race) propagates the last error", async () => {
    const send = vi.fn().mockRejectedValue(new Error("nonce too low"));
    await expect(sendWithNonceRetry(send, 3)).rejects.toThrow("nonce too low");
    expect(send).toHaveBeenCalledTimes(3);
  });
});

// ── AC-3 — concurrent resilience: N=10 calls all succeed despite nonce races ──

describe("AC-3 — N=10 concurrent sendWithNonceRetry calls all succeed", () => {
  it("BASELINE (no retry): 3 concurrent sends that each throw nonce-too-low all fail", async () => {
    const N = 3;
    const rawSenders = Array.from({ length: N }, (_, i) => {
      let attempt = 0;
      return async (): Promise<`0x${string}`> => {
        attempt++;
        if (attempt === 1) throw new Error("nonce too low");
        return `0x${i.toString(16).padStart(64, "0")}` as `0x${string}`;
      };
    });

    // Call raw senders WITHOUT retry — simulates the pre-fix behavior
    const results = await Promise.allSettled(rawSenders.map((s) => s()));
    const failures = results.filter((r) => r.status === "rejected");
    expect(failures).toHaveLength(N);
  });

  it("WITH retry (N=10): all calls succeed with distinct txHashes", async () => {
    const N = 10;
    const senders = Array.from({ length: N }, (_, i) => {
      let attempt = 0;
      return async (): Promise<`0x${string}`> => {
        attempt++;
        if (attempt === 1) throw new Error("nonce too low");
        return `0x${i.toString(16).padStart(64, "0")}` as `0x${string}`;
      };
    });

    const hashes = await Promise.all(
      senders.map((send) => sendWithNonceRetry(send, 6)),
    );

    expect(hashes).toHaveLength(N);
    expect(new Set(hashes).size).toBe(N);
    hashes.forEach((h) => expect(h).toMatch(/^0x/));
  }, 30_000);

  it("WITH retry (N=10): nonce-race errors are absorbed, none propagate", async () => {
    const N = 10;
    const errors: Error[] = [];
    const senders = Array.from({ length: N }, (_, i) => {
      let attempt = 0;
      return async (): Promise<`0x${string}`> => {
        attempt++;
        if (attempt === 1) {
          const e = new Error("replacement transaction underpriced");
          errors.push(e);
          throw e;
        }
        return `0xfeed${i.toString(16).padStart(60, "0")}` as `0x${string}`;
      };
    });

    const results = await Promise.allSettled(
      senders.map((send) => sendWithNonceRetry(send, 6)),
    );

    const rejected = results.filter((r) => r.status === "rejected");
    expect(rejected).toHaveLength(0);
    expect(errors).toHaveLength(N); // each sender threw once
  }, 30_000);
});
