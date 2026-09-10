/**
 * ssr-opacity-guard.test.ts
 *
 * Ensures no marketing page ships `opacity:0` on always-rendered content
 * elements via framer-motion's `initial` prop. Without this guard, no-JS
 * users, crawlers, and slow-hydration paths see an invisible/blank page.
 *
 * Root cause: framer-motion serialises `initial={{ opacity: 0, y: X }}` as
 * `style="opacity: 0; transform: translateY(Xpx)"` in SSR HTML. Any motion
 * component with this pattern that is unconditionally rendered will be
 * invisible until client-side hydration runs.
 *
 * Safe exceptions — NOT flagged by this guard:
 *   - `initial={{ opacity: 0 }}` inside `<AnimatePresence>` blocks:
 *     framer-motion suppresses the initial state from SSR when AnimatePresence
 *     is present, and the exit/enter animations are client-only.
 *   - Conditional branches that are never rendered in SSR (e.g.
 *     `{status === "success" ? <motion.div initial=...>` where status defaults
 *     to "idle" on the server).
 *
 * Add new pages to MARKETING_PAGES when they start using entrance animations.
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const ROOT = resolve(__dirname, "..");

const MARKETING_PAGES = [
  { path: "app/page.tsx",            label: "/" },
  { path: "app/agents/page.tsx",     label: "/agents" },
  { path: "app/docs/page.tsx",       label: "/docs" },
  { path: "app/event/page.tsx",      label: "/event" },
  { path: "app/claude/page.tsx",     label: "/claude" },
  { path: "app/grant/page.tsx",      label: "/grant" },
  // Batch 3 auth-flow pages — AC4-7
  { path: "app/onboarding/page.tsx", label: "/onboarding" },
  { path: "app/payment/page.tsx",    label: "/payment" },
];

// Patterns that produce `opacity:0` in SSR HTML when present on an
// unconditionally-rendered motion component.
const BAD_PATTERNS = [
  /initial:\s*\{\s*opacity:\s*0/,       // module-level variant: initial: { opacity: 0, ... }
  /initial=\{\{\s*opacity:\s*0/,         // JSX prop:             initial={{ opacity: 0, ... }}
];

/**
 * Returns the lines (with numbers) where a bad pattern appears OUTSIDE any
 * <AnimatePresence> block. Lines inside AnimatePresence are safe — the
 * component suppresses SSR initial-state serialisation.
 */
function findUnsafeOpacityZero(source: string): string[] {
  const hits: string[] = [];
  const lines = source.split("\n");
  let animatePresenceDepth = 0;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];

    // Track nesting: opening tags increment, closing tags decrement.
    const opens = (line.match(/<AnimatePresence/g) ?? []).length;
    const closes = (line.match(/<\/AnimatePresence>/g) ?? []).length;
    animatePresenceDepth += opens - closes;

    if (animatePresenceDepth > 0) continue; // inside a safe block

    for (const pattern of BAD_PATTERNS) {
      if (pattern.test(line)) {
        hits.push(`  line ${i + 1}: ${line.trim()}`);
        break;
      }
    }
  }
  return hits;
}

const CONSOLE_PAGES = [
  { path: "app/dashboard/watchlist/page.tsx", label: "/dashboard/watchlist" },
  { path: "app/dashboard/results/page.tsx",   label: "/dashboard/results" },
  { path: "app/dashboard/usage/page.tsx",     label: "/dashboard/usage" },
  { path: "app/dashboard/address/[address]/page.tsx", label: "/dashboard/address/[address]" },
];

describe("SSR opacity:0 guard — console pages", () => {
  for (const { path, label } of CONSOLE_PAGES) {
    it(`${label} has no opacity:0 in animation initial props`, () => {
      const src = readFileSync(resolve(ROOT, path), "utf8");
      const hits = findUnsafeOpacityZero(src);
      expect(hits, `${label} contains framer-motion initial={{ opacity: 0 }}\n${hits.join("\n")}`).toHaveLength(0);
    });
  }
});

describe("SSR opacity:0 guard — marketing pages", () => {
  for (const { path, label } of MARKETING_PAGES) {
    it(`${label} has no opacity:0 in animation initial props (outside AnimatePresence)`, () => {
      const src = readFileSync(resolve(ROOT, path), "utf8");
      const hits = findUnsafeOpacityZero(src);
      expect(
        hits,
        `${label} (${path}) contains framer-motion initial={{ opacity: 0 }} on content ` +
          `that is rendered in SSR — this makes the page invisible before hydration.\n` +
          `Either remove the entrance animation, set initial opacity to 1, or wrap\n` +
          `inside <AnimatePresence initial={false}> to suppress SSR serialisation.\n` +
          `Offending lines:\n${hits.join("\n")}`,
      ).toHaveLength(0);
    });
  }
});
