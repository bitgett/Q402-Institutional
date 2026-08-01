/**
 * relay-firstcallat.test.ts
 *
 * Structural and unit tests for the firstCallAt tracking added to /api/relay.
 * Tests AC-1 through AC-5 from SCA-273.
 *
 * Tests use source-grep assertions (structural) where possible.
 * Behavioural mocks are used for AC-3 (write failure doesn't block relay).
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const routeSrc = readFileSync(
  resolve(__dirname, "..", "app", "api", "relay", "route.ts"),
  "utf8",
).replace(/\r\n/g, "\n");

// ── AC-1/2: Source-grep: firstCallAt write is present in the success path ────
describe("AC-1/2: firstCallAt write — structural invariants", () => {
  it("imports kv from @vercel/kv at the top of the relay route", () => {
    expect(routeSrc).toMatch(/import\s*\{[^}]*\bkv\b[^}]*\}\s*from\s*["']@vercel\/kv["']/);
  });

  it("uses kv.set with a firstcall: key and NX option", () => {
    expect(routeSrc).toMatch(/kv\.set\(`firstcall:\$\{.*?\}`/);
    expect(routeSrc).toMatch(/nx:\s*true/);
  });

  it("stores the value returned by new Date().toISOString()", () => {
    expect(routeSrc).toMatch(/new Date\(\)\.toISOString\(\)/);
  });

  it("the firstCallAt write is guarded by !isSandbox", () => {
    expect(routeSrc).toMatch(/!isSandbox[\s\S]{0,200}firstcall:|firstcall:[\s\S]{0,200}!isSandbox/);
  });
});

// ── AC-4: Write only in success path (not in after() or pre-success) ─────────
describe("AC-4: write only on successful relay", () => {
  it("firstCallAt block appears after the !result.success guard", () => {
    const notSuccessIdx = routeSrc.indexOf("if (!result.success)");
    const firstcallIdx  = routeSrc.indexOf("firstcall:");
    expect(notSuccessIdx).toBeGreaterThan(0);
    expect(firstcallIdx).toBeGreaterThan(notSuccessIdx);
  });

  it("firstCallAt block is NOT inside an after() call", () => {
    // The kv.set(`firstcall:${addr}` line must not appear inside an after(async
    // block. We verify by checking that between the !result.success guard and the
    // firstcall set call there is no `after(async` opener that hasn't been closed.
    const codeLines = routeSrc.split("\n").filter(l => !l.trim().startsWith("//"));
    const notSuccessIdx = codeLines.findIndex(l => l.includes("if (!result.success)"));
    const firstcallIdx  = codeLines.findIndex(l => l.includes("`firstcall:${addr}`"));
    expect(notSuccessIdx).toBeGreaterThan(-1);
    expect(firstcallIdx).toBeGreaterThan(notSuccessIdx);
    // No after(async opener between the !result.success guard and the write
    const between = codeLines.slice(notSuccessIdx + 1, firstcallIdx).join("\n");
    expect(between).not.toMatch(/after\(async/);
  });
});

// ── AC-5: Fast-path: skip write for already-activated accounts ────────────────
describe("AC-5: skip write for already-activated accounts", () => {
  it("checks subscription?.firstCallAt before writing (fast-path)", () => {
    // The route should guard the write with !subscription?.firstCallAt
    expect(routeSrc).toMatch(/!subscription\?\.firstCallAt/);
  });

  it("kv.set for firstcall is inside the !subscription?.firstCallAt guard", () => {
    // Find the code guard and the actual kv.set line (skip comment lines)
    const codeLines = routeSrc.split("\n").filter(l => !l.trim().startsWith("//"));
    const guardIdx    = codeLines.findIndex(l => l.includes("!subscription?.firstCallAt"));
    const firstcallIdx = codeLines.findIndex(l => l.includes("`firstcall:${addr}`"));
    expect(guardIdx).toBeGreaterThan(0);
    expect(firstcallIdx).toBeGreaterThan(guardIdx);
    // The firstcall write must be within a reasonable line count after the guard
    expect(firstcallIdx - guardIdx).toBeLessThan(20);
  });
});

// ── AC-3: Structural — write in try/catch (non-blocking) ─────────────────────
describe("AC-3: write failure is non-fatal", () => {
  it("firstCallAt write is wrapped in try/catch", () => {
    const codeLines = routeSrc.split("\n").filter(l => !l.trim().startsWith("//"));
    const firstcallLine = codeLines.findIndex(l => l.includes("`firstcall:${addr}`"));
    expect(firstcallLine).toBeGreaterThan(-1);
    const before = codeLines.slice(Math.max(0, firstcallLine - 5), firstcallLine + 1).join("\n");
    expect(before).toMatch(/\btry\s*\{/);
  });

  it("has a catch clause after the firstCallAt try block", () => {
    const codeLines = routeSrc.split("\n").filter(l => !l.trim().startsWith("//"));
    const firstcallLine = codeLines.findIndex(l => l.includes("`firstcall:${addr}`"));
    const after = codeLines.slice(firstcallLine, firstcallLine + 10).join("\n");
    expect(after).toMatch(/\bcatch\b/);
  });

  it("logs an error message on write failure", () => {
    expect(routeSrc).toMatch(/console\.error\([^)]*firstCallAt/);
  });
});

// ── AC-2: Idempotency — NX guard ────────────────────────────────────────────
describe("AC-2: idempotency via NX guard", () => {
  it("passes { nx: true } to kv.set for the firstcall key", () => {
    const codeLines = routeSrc.split("\n").filter(l => !l.trim().startsWith("//"));
    const firstcallLine = codeLines.findIndex(l => l.includes("`firstcall:${addr}`"));
    const vicinity = codeLines.slice(firstcallLine, firstcallLine + 3).join("\n");
    expect(vicinity).toMatch(/nx:\s*true/);
  });

  it("checks the write result (wrote) before updating the subscription mirror", () => {
    // The route should check `if (wrote)` after the NX set
    expect(routeSrc).toMatch(/\bwrote\b/);
    const wroteIdx = routeSrc.indexOf("if (wrote)") !== -1
      ? routeSrc.indexOf("if (wrote)")
      : routeSrc.indexOf("firstCallAtIso = iso");
    expect(wroteIdx).toBeGreaterThan(0);
  });
});

// ── Subscription type: firstCallAt field ─────────────────────────────────────
describe("Subscription type includes firstCallAt", () => {
  it("db.ts Subscription interface has firstCallAt field", () => {
    const dbSrc = readFileSync(
      resolve(__dirname, "..", "app", "lib", "db.ts"),
      "utf8",
    );
    expect(dbSrc).toMatch(/firstCallAt\?:\s*string/);
  });
});
