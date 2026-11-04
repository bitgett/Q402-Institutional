/**
 * gas-balance-drift-alert.test.ts
 *
 * `getGasBalance` clamps negative balances to 0 for the user UI (a user
 * can't have a negative claim on their own funds), but a pre-clamp
 * negative value is a real ledger divergence — settlement debited gas
 * against a deposit we never recorded in KV. Silently swallowing the
 * negative loses ops's only signal that the deposit ledger and the
 * usage ledger have drifted apart.
 *
 * Source-grep that:
 *   - The clamp still happens (user UI invariant)
 *   - But the pre-clamp value is captured and an ops alert fires
 *   - The alert is deduped per (address, chains-set) so a read-storm
 *     doesn't page on every dashboard poll
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

// CRLF→LF so source-grep regexes work in Windows fresh-clones.
const dbSrc = readFileSync(
  resolve(__dirname, "..", "app", "lib", "db.ts"),
  "utf8",
).replace(/\r\n/g, "\n");

describe("getGasBalance — negative drift alert", () => {
  it("still clamps negative balances to 0 for the user UI", () => {
    expect(dbSrc).toMatch(/totals\[chain\]\s*=\s*0;/);
  });

  it("captures the pre-clamp negative value before clamping", () => {
    // The drifting[] array must accumulate the negative value BEFORE
    // totals[chain] is set to 0.
    const fn = dbSrc.match(/export async function getGasBalance[\s\S]+?\n\}/);
    expect(fn).toBeTruthy();
    const body = fn![0];
    // The push of {balance: totals[chain]} happens inside the same `if`
    // that detects negative — i.e. before the clamp.
    expect(body).toMatch(/drifting\.push\([\s\S]*?balance:\s*totals\[chain\]/);
    // The push appears BEFORE the clamp assignment.
    const pushIdx  = body.indexOf("drifting.push");
    const clampIdx = body.indexOf("totals[chain] = 0;");
    expect(pushIdx).toBeGreaterThan(0);
    expect(clampIdx).toBeGreaterThan(0);
    expect(pushIdx).toBeLessThan(clampIdx);
  });

  it("fires an ops alert with the per-chain breakdown when drift is detected", () => {
    expect(dbSrc).toMatch(/emitGasDriftAlert/);
    expect(dbSrc).toMatch(/sendOpsAlert/);
  });

  it("drift alert's `used` aggregates relay-gas + native-bridge usage (FIX 41 undercount fix)", () => {
    // Without this, the alert payload understates the actual on-chain
    // spend on CCIP chains because the bridge counter is silently
    // dropped from the breakdown.
    const fn = dbSrc.match(/export async function getGasBalance[\s\S]+?\n\}/);
    expect(fn).toBeTruthy();
    const body = fn![0];
    expect(body).toMatch(/usedOnChain[\s\S]*?usedTotals\[chain\][\s\S]*?nativeBridgeUsedTotals\[chain\]/);
  });

  it("subtracts CCIP native-fee bridge usage from the balance (FIX 32 regression guard)", () => {
    // Previously the route at /api/ccip/send wrote
    // recordNativeBridgeUsage on a native-fee bridge, but the read
    // side never subtracted it — bridges landed on-chain without ever
    // debiting the user's Gas Tank. Both sides must stay wired.
    const fn = dbSrc.match(/export async function getGasBalance[\s\S]+?\n\}/);
    expect(fn).toBeTruthy();
    const body = fn![0];
    expect(body).toMatch(/getNativeBridgeUsedTotals/);
    // The subtraction must apply against totals[chain] (same shape
    // as the relay-gas subtraction above it).
    expect(body).toMatch(/nativeBridgeUsedTotals[\s\S]*?totals\[chain\]\s*=\s*\(totals\[chain\]\s*\?\?\s*0\)\s*-\s*nativeBridgeUsedTotals\[chain\]/);
  });

  it("dedups alerts per (address, chains-set) with 1h TTL", () => {
    expect(dbSrc).toMatch(/gas_drift_alert:\$\{address\}:\$\{drifting\.map/);
    expect(dbSrc).toMatch(/ex:\s*3600/);
    expect(dbSrc).toMatch(/nx:\s*true/);
  });

  it("does not re-alert an unchanged deficit (keyed on the per-chain balance, 30d TTL)", () => {
    const helperFn = dbSrc.match(/async function emitGasDriftAlert[\s\S]+?^\}/m);
    expect(helperFn).toBeTruthy();
    const body = helperFn![0];
    expect(body).toMatch(/deficitKey\s*=\s*`\$\{dedupKey\}:\$\{drifting\.map\([\s\S]*?d\.balance\.toFixed\(8\)/);
    expect(body).toMatch(/ex:\s*30\s*\*\s*24\s*\*\s*3600/);
    // The hourly throttle is checked first, so a new deficit held back by
    // it is not marked as seen and still alerts once the hour is up.
    const throttleIdx = body.indexOf("ex: 3600");
    const deficitIdx  = body.indexOf("const newDeficit");
    const sendIdx     = body.indexOf("sendOpsAlert(");
    expect(throttleIdx).toBeGreaterThan(0);
    expect(throttleIdx).toBeLessThan(deficitIdx);
    expect(deficitIdx).toBeLessThan(sendIdx);
  });

  it("alert path never throws out of getGasBalance (the read must not fail)", () => {
    // emitGasDriftAlert wraps everything in try/catch. getGasBalance only
    // void-fires it.
    expect(dbSrc).toMatch(/void\s+emitGasDriftAlert/);
    const helperFn = dbSrc.match(/async function emitGasDriftAlert[\s\S]+?^\}/m);
    expect(helperFn).toBeTruthy();
    expect(helperFn![0]).toMatch(/try\s*\{[\s\S]+?\}\s*catch/);
  });
});
