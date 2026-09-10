/**
 * ssr-tool-count-guard.test.ts
 *
 * Companion to mcp-tool-count-copy.test.ts. That test greps SOURCE files for
 * literal "N tools" — it catches `"46 tools"` but silently skips template
 * expressions like `{TOOL_COUNT} tools` because no digit appears in source.
 *
 * In rendered SSR, `{TOOL_COUNT} tools` evaluates to a frozen local constant
 * and produces e.g. "43 tools" in the HTML — a stale count invisible to
 * source-pattern tests. This guard closes that gap by flagging BOTH:
 *
 *   1. Template expressions (`{VAR} tools`) in JSX — forbidden because they
 *      produce a frozen count in SSR HTML derived from a local array that is
 *      not tied to the canonical discovery route.
 *   2. Literal digit counts (`\b43 tools\b`) in source — stale if !== CANONICAL.
 *
 * AC-8 rule: the tool count in rendered copy must equal CANONICAL or be absent.
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const ROOT = resolve(__dirname, "..");
const read = (p: string) => readFileSync(resolve(ROOT, p), "utf8");

// Canonical count = number of tools in the public discovery route.
const infoSrc = read("app/api/mcp/info/route.ts");
const CANONICAL = [...infoSrc.matchAll(/name:\s*"(q402_[a-z_]+)"/g)].length;

const MARKETING_PAGES = [
  { path: "app/page.tsx",        label: "/" },
  { path: "app/agents/page.tsx", label: "/agents" },
  { path: "app/docs/page.tsx",   label: "/docs" },
  { path: "app/event/page.tsx",  label: "/event" },
  { path: "app/claude/page.tsx", label: "/claude" },
  { path: "app/grant/page.tsx",  label: "/grant" },
];

// Matches `{VARIABLE} tools` — a JSX template expression that renders as a
// frozen number in SSR HTML without being caught by literal-digit source greps.
const TEMPLATE_TOOL_COUNT_RE = /\{[A-Z][A-Z0-9_]*\}[ -]tools?\b/g;

// Matches literal "N tools" — stale if !== CANONICAL.
// `[1-9]\d*` prevents false positives on section indices like "04 Tools".
const LITERAL_TOOL_COUNT_RE = /\b([1-9]\d*)[ -](?:MCP )?tools?\b/gi;

describe("SSR tool-count guard — no frozen count in rendered marketing pages", () => {
  it("CANONICAL count resolves to a real tool list", () => {
    expect(CANONICAL).toBeGreaterThanOrEqual(30);
  });

  for (const { path, label } of MARKETING_PAGES) {
    it(`${label}: no JSX template expression that renders as a frozen tool count in SSR`, () => {
      const src = read(path);
      const hits = [...src.matchAll(TEMPLATE_TOOL_COUNT_RE)].map((m) => m[0]);
      expect(
        hits,
        `${label} (${path}) contains a JSX template expression that renders as "N tools" in SSR HTML ` +
          `but is invisible to literal-digit source greps.\n` +
          `Either drop the count from copy or bind it directly to the canonical discovery route ` +
          `(app/api/mcp/info/route.ts tools[]).\n` +
          `Offending expressions: ${hits.join(", ")}`,
      ).toHaveLength(0);
    });

    it(`${label}: every literal tool count in source equals canonical (${CANONICAL})`, () => {
      const src = read(path);
      const found: number[] = [];
      for (const m of src.matchAll(LITERAL_TOOL_COUNT_RE)) {
        found.push(Number(m[1]));
      }
      for (const n of found) {
        expect(
          n,
          `${label} (${path}) has literal "${n} tools" in source — must equal CANONICAL (${CANONICAL}) or be omitted`,
        ).toBe(CANONICAL);
      }
    });
  }
});
