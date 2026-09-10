/**
 * connect-button-computed-style.test.ts
 *
 * Guards the bug class discovered in SCA-568 / SCA-684: Tailwind utility
 * classes referencing color keys (yellow, navy, card) that no longer exist
 * in tailwind.config.ts emit ZERO CSS — so bg-yellow/text-navy on the Connect
 * button rendered a transparent/invisible button despite the source passing
 * a grep for those strings. The computed style showed background: transparent.
 *
 * WHY THIS TEST PROVES NON-TRANSPARENT BACKGROUND
 * ─────────────────────────────────────────────────
 * The test runs in a Node environment (no jsdom), so getComputedStyle can't
 * resolve CSS-file utilities at test time. Instead we assert the SOURCE PATH
 * that produces the fill:
 *
 *   1. The Connect button must carry `var(--q-yellow)` in an inline `style`
 *      attribute, NOT as a Tailwind class. Inline styles are parsed by the
 *      browser at render time independent of Tailwind's compiled output; the
 *      token var(--q-yellow) is defined in globals.css as `#FFDA00`, so the
 *      computed background is always #FFDA00 (non-transparent).
 *
 *   2. We assert that the dead-class pattern (bg-yellow text-navy
 *      hover:bg-yellow-hover as className) does NOT appear on the Connect
 *      button, closing the source-grep false-positive that previously masked
 *      the bug.
 *
 *   3. We assert that globals.css DEFINES the live CSS classes for the
 *      broader dead-class family so that every other component whose yellow/
 *      navy classes weren't individually hand-migrated is also covered.
 *
 * A separate visual QA step (Vercel preview) is still needed to confirm the
 * rendered pixel color; this guard prevents the invisible-button regression
 * from being re-introduced silently.
 */

import { describe, it, expect } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import { resolve, join } from "node:path";

const ROOT = resolve(__dirname, "..");

const walletButtonSrc = readFileSync(
  resolve(ROOT, "app", "components", "WalletButton.tsx"),
  "utf8",
);

const globalsCss = readFileSync(
  resolve(ROOT, "app", "globals.css"),
  "utf8",
);

// ── 1. Connect button uses inline-style token path, not dead Tailwind class ──

describe("Connect button — chrome yellow inline style (desktop ≥861 px)", () => {
  it("sets background via var(--q-yellow) inline style", () => {
    // The button is in State 0 (no wallet, no email). It must use an inline
    // style attribute so the browser resolves the fill without relying on a
    // compiled Tailwind utility.
    expect(walletButtonSrc).toMatch(/style=\{\{[^}]*background:\s*["']var\(--q-yellow\)["']/);
  });

  it("sets text color via var(--q-navy) inline style", () => {
    expect(walletButtonSrc).toMatch(/style=\{\{[^}]*color:\s*["']var\(--q-navy\)["']/);
  });

  it("resolves hover via onMouseEnter (not dead hover:bg-yellow-hover class)", () => {
    // The hover must be wired to a real event handler, not the dead
    // Tailwind hover: prefix class.
    expect(walletButtonSrc).toMatch(/onMouseEnter.*rgba\(255,218,0/);
    expect(walletButtonSrc).toMatch(/onMouseLeave.*var\(--q-yellow\)/);
  });

  it("does NOT use the dead bg-yellow class on the Connect button", () => {
    // Extract the State 0 block between "State 0:" comment and the closing
    // "</>" of that early return.
    const state0Start = walletButtonSrc.indexOf("State 0: nothing connected");
    expect(state0Start).toBeGreaterThan(-1);
    // Capture just the Connect-button section (up to the first ConnectModal)
    const state0Block = walletButtonSrc.slice(
      state0Start,
      walletButtonSrc.indexOf("ConnectModal", state0Start) + 60,
    );
    // bg-yellow as a className must not appear here; only inline style is allowed
    expect(state0Block).not.toMatch(/className=[^>]*bg-yellow/);
  });
});

// ── 2. globals.css defines live CSS rules for the whole dead-class family ────

describe("globals.css — dead-class family recovered via live-token CSS", () => {
  it("defines .bg-yellow with var(--q-yellow)", () => {
    expect(globalsCss).toMatch(/\.bg-yellow\s*\{\s*background-color:\s*var\(--q-yellow\)/);
  });

  it("defines .text-yellow with var(--q-yellow)", () => {
    expect(globalsCss).toMatch(/\.text-yellow\s*\{\s*color:\s*var\(--q-yellow\)/);
  });

  it("defines .text-navy with var(--q-navy)", () => {
    expect(globalsCss).toMatch(/\.text-navy\s*\{\s*color:\s*var\(--q-navy\)/);
  });

  it("defines .bg-navy with var(--q-navy)", () => {
    expect(globalsCss).toMatch(/\.bg-navy\s*\{\s*background-color:\s*var\(--q-navy\)/);
  });

  it("defines .bg-card (card surface on navy backgrounds)", () => {
    expect(globalsCss).toMatch(/\.bg-card\s*\{/);
  });

  it("defines hover:bg-yellow-hover pseudo-class", () => {
    expect(globalsCss).toMatch(/\.hover\\:bg-yellow-hover:hover/);
  });

  it("defines opacity variants for bg-yellow (e.g. /10, /15)", () => {
    expect(globalsCss).toMatch(/\.bg-yellow\\\/10/);
    expect(globalsCss).toMatch(/\.bg-yellow\\\/15/);
  });

  it("defines opacity variants for text-yellow (e.g. /70, /80)", () => {
    expect(globalsCss).toMatch(/\.text-yellow\\\/70/);
    expect(globalsCss).toMatch(/\.text-yellow\\\/80/);
  });

  it("defines shadow-yellow color modifier classes", () => {
    expect(globalsCss).toMatch(/\.shadow-yellow\\\/20/);
    expect(globalsCss).toMatch(/--tw-shadow-color:/);
  });

  it("defines gradient stop classes for Pricing trial card", () => {
    expect(globalsCss).toMatch(/\.from-yellow\\\/10/);
    expect(globalsCss).toMatch(/\.via-yellow\\\/\\\[0\\\.04\\\]/);
  });
});

// ── 3. tailwind.config.ts confirms the color keys are absent (stays absent) ──


describe("tailwind.config.ts — yellow/navy/card keys confirmed absent", () => {
  const tailwindCfg = readFileSync(resolve(ROOT, "tailwind.config.ts"), "utf8");

  it("does not define a yellow color key (would shadow live CSS rules)", () => {
    // If a yellow key were re-added, Tailwind would regenerate the Tailwind
    // version of bg-yellow which may differ from globals.css; the globals.css
    // rule would then be overridden by specificity/cascade order and the token
    // system could diverge. Keep the key absent; use globals.css exclusively.
    expect(tailwindCfg).not.toMatch(/["']yellow["']\s*:/);
  });

  it("does not define a navy color key", () => {
    expect(tailwindCfg).not.toMatch(/["']navy["']\s*:/);
  });
});

// ── 4. Generalized dead-class sweep (SCA-686) ────────────────────────────────
// Scan every app/ TSX/TS/JSX/JS source file for class tokens in the dead-class
// family (yellow / navy / card) and assert globals.css has a backing CSS rule
// for every token found.
//
// This replaces the hand-enumerated whitelist approach: any future directional
// variant (border-r-yellow, border-b-yellow/40, etc.) or hover/opacity/shadow
// variant that appears in app/ source but lacks a globals.css rule will cause
// this suite to fail in CI — no more silent dead-class regressions.

describe("globals.css — generalized dead-class sweep (all used yellow/navy/card patterns)", () => {
  const appDir = resolve(ROOT, "app");

  function collectSrcFiles(dir: string): string[] {
    const entries = readdirSync(dir, { withFileTypes: true });
    return entries.flatMap((e) => {
      const full = join(dir, e.name);
      if (e.isDirectory()) return collectSrcFiles(full);
      if (/\.(tsx?|jsx?)$/.test(e.name)) return [full];
      return [];
    });
  }

  const appSource = collectSrcFiles(appDir)
    .map((f) => readFileSync(f, "utf8"))
    .join("\n");

  // Match any class token in the dead-class family:
  //   prefix:  optional hover:
  //   utility: bg | text | border | border-t/r/b/l | shadow | from | via
  //   color:   yellow | navy | card
  //   suffix:  optional shade (-400), opacity (/40 or /[0.04]), hover (-hover)
  const DEAD_CLASS_RE =
    /(?:hover:)?(?:bg|text|border(?:-[trbl])?|shadow|from|via)-(?:yellow|navy|card)(?:-\d+)?(?:\/[\d.[\]]+)?(?:-hover)?/g;

  const usedClasses = [...new Set(appSource.match(DEAD_CLASS_RE) ?? [])].sort();

  it("finds at least one dead-class-family token in app/ (self-check)", () => {
    expect(usedClasses.length).toBeGreaterThan(0);
  });

  // Convert a Tailwind class token to the literal CSS selector string written
  // in globals.css.  globals.css escapes /, :, [, ], . with a leading
  // backslash (following the CSS spec for identifier characters).
  function classSelector(cls: string): string {
    return (
      "." +
      cls
        .replace(/\//g, "\\/")
        .replace(/:/g, "\\:")
        .replace(/\[/g, "\\[")
        .replace(/\]/g, "\\]")
        .replace(/\./g, "\\.")
    );
  }

  for (const cls of usedClasses) {
    it(`globals.css has a backing rule for .${cls}`, () => {
      expect(globalsCss).toContain(classSelector(cls));
    });
  }
});
