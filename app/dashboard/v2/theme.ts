/**
 * Q402 Dashboard V2 — design tokens.
 *
 * White-console restyle: tokens mapped to the Direction-A "Ledger" palette
 * (globals.css section 12) so all views that reference v2.* pick up
 * white-base, navy ink values automatically.
 *
 * IMPORTANT — accent re-skin contract:
 *   The reused agentic-wallet modals (app/dashboard/components/Agentic*.tsx)
 *   hard-code an EMERALD accent (rgba(74,222,128,…) / #86efac / #4ade80).
 *   v2 is YELLOW-branded. Rather than rewrite 12 modals in this foundation
 *   pass, we expose `V2_ACCENT` (+ the rgba/soft variants) here and a
 *   <V2AccentScope> CSS-variable wrapper in primitives.tsx. The next phase
 *   either (a) wraps each modal mount in <V2AccentScope> and swaps the
 *   modal's literals to `var(--v2-accent*)`, or (b) passes an `accent`
 *   prop through. Either way the EMERALD literals stay the default when a
 *   modal renders OUTSIDE a v2 scope, so the existing /dashboard is
 *   untouched. Do NOT edit the shared modals' emerald defaults globally.
 */

export const v2 = {
  // Core surfaces / text — white console palette (Direction A).
  bg: "#F5F6F8",          // surface-alt (page background)
  panel: "#FFFFFF",       // surface (card background)
  panel2: "#F5F6F8",      // surface-alt (inner sub-cards)
  line: "rgba(15,29,53,.12)",  // --line (navy at 12% alpha)
  text: "#0F1D35",        // --ink (navy, full opacity)
  muted: "rgba(15,29,53,.62)", // --ink-62
  muted2: "rgba(15,29,53,.55)", // --ink-55
  yellow: "#FFDA00",      // --yellow (Direction A brand gold, single focal)
  mint: "#1C7C54",        // --ok (green for ok/positive state)
  cyan: "#2563EB",        // blue accent (links, info)
  red: "#B42318",         // --err

  // One-off literals the views use inline.
  surfaceFill: "#FFFFFF",       // white card background
  topbarFill: "rgba(255,255,255,0.86)", // topbar (glazed white)
  modalFill: "#FFFFFF",         // modal background
  inputFill: "#F5F6F8",         // input / code background (surface-alt)
  ringTrack: "rgba(15,29,53,.10)",
  ringInner: "#FFFFFF",
  coinUsdt: "#F5F6F8",          // stablecoin coin chip background
  chartViolet: "#6366f1",       // chart 3rd segment
  toggleOff: "rgba(15,29,53,.12)", // toggle off track
  toggleKnob: "rgba(15,29,53,.40)", // toggle knob when off
  toastBg: "#0F1D35",           // navy toast background
  toastText: "#FFFFFF",
  markInner: "#0F1D35",         // logo inner square
  actionText: "#0F1D35",        // primary action text on yellow bg
  yieldBtnText: "#0F1D35",
} as const;

/**
 * Readable type scale. The reference prototype set everything at 8–11px,
 * which is unreadable in a real product. These are the FLOORS the v2 surface
 * uses — nothing meaningful should render below `fs.micro`.
 */
export const fs = {
  micro: 11, // badges / fine print (prototype 8–9)
  label: 12, // eyebrows, field labels, meta (prototype 9–10)
  body: 13, // secondary body text (prototype 10–11)
  base: 14, // primary body, row/table text (prototype 11–12)
  cardTitle: 15, // card / row titles (prototype 12–13)
  title: 17, // section titles (prototype 13–14)
  h2: 22, // view titles (prototype 21)
  hero: 34, // hero balance / big numbers
} as const;

/**
 * V2 brand accent — yellow (single focal; Send only gets yellow bg).
 * `soft` / `line` / `fill` mirror the alpha tiers the modals reach for.
 */
export const V2_ACCENT = v2.yellow; // #FFDA00
export const V2_ACCENT_SOFT = "rgba(255,218,0,.10)"; // highlight / hover bg
export const V2_ACCENT_LINE = "rgba(255,218,0,.40)"; // active border
export const V2_ACCENT_FILL = "rgba(255,218,0,.07)"; // tinted surface fill
export const V2_ACCENT_TEXT = "#8A6200"; // selected-row text (dark amber on white)

/** Brand-yellow defaults the shared modals fall back to outside a v2 scope */
export const OFFBRANCH_ACCENT = "#FFDA00";
export const OFFBRANCH_ACCENT_TEXT = "#8A6200";

/**
 * Geometry tokens — corner radii, card insets (padding), and rail/column
 * widths the v2 surface reuses. Centralized so spacing stays consistent and a
 * future density change is a one-file edit. All values in px.
 */
export const v2Radius = {
  surface: 12, // outer card panels (was 19 for glass)
  card: 10,    // primary content cards
  subCard: 8,  // inner sub-cards
  tight: 7,    // compact cells / inline cards
  chip: 6,     // pills / chips / small badges
} as const;

export const v2Insets = {
  primaryCard: 16, // padding inside primary content cards
  assetCard: 14,   // padding inside asset / token rows
  miniCard: 12,    // padding inside compact mini-cards
  modal: 20,       // padding inside modal bodies
  heroV: 24,       // vertical padding of the hero balance block
  heroH: 25,       // horizontal padding of the hero balance block
} as const;

export const v2Columns = {
  railLeft: 230, // left nav rail width
  railRight: 300, // right context rail width
  consoleMin: 560, // min width of the center console column
  gridGap: 18, // gap between rail/console columns
} as const;

/**
 * Gas-tank coin chip gradient — light surface for the white console.
 */
export const gasTankCoinGradient = "linear-gradient(135deg,#E8EDF4,#D4DCE8)";

/**
 * glass(radius) — now renders as a white console card (not dark frosted glass).
 * Returns the same prop shape so all usage sites compile without change.
 */
export function glass(radius = 12): React.CSSProperties {
  return {
    border: "1px solid rgba(15,29,53,.12)",
    background: "#FFFFFF",
    borderRadius: radius,
    boxShadow: "0 1px 4px rgba(15,29,53,.08)",
  };
}

/** Lighter inner sub-card fill (asset/yield/commit/limit cards). */
export function subCard(radius = 8, _fillAlpha = 0.017): React.CSSProperties {
  return {
    border: "1px solid rgba(15,29,53,.08)",
    background: "#F5F6F8",
    borderRadius: radius,
  };
}

/**
 * CSS custom-property bag — spread onto a wrapper's `style` so descendant
 * elements (incl. the reused modals once migrated) can read tokens as
 * `var(--v2-yellow)` etc. The accent vars deliberately point at YELLOW so a
 * subtree wrapped in this scope re-skins the emerald literals.
 */
export const v2CssVars: React.CSSProperties = {
  ["--v2-bg" as string]: v2.bg,
  ["--v2-panel" as string]: v2.panel,
  ["--v2-line" as string]: v2.line,
  ["--v2-text" as string]: v2.text,
  ["--v2-muted" as string]: v2.muted,
  ["--v2-muted2" as string]: v2.muted2,
  ["--v2-yellow" as string]: v2.yellow,
  ["--v2-mint" as string]: v2.mint,
  ["--v2-cyan" as string]: v2.cyan,
  ["--v2-red" as string]: v2.red,
  // Accent aliases consumed by re-skinned modals:
  ["--v2-accent" as string]: V2_ACCENT,
  ["--v2-accent-soft" as string]: V2_ACCENT_SOFT,
  ["--v2-accent-line" as string]: V2_ACCENT_LINE,
  ["--v2-accent-fill" as string]: V2_ACCENT_FILL,
  ["--v2-accent-text" as string]: V2_ACCENT_TEXT,
};

/** Scope value threaded from the topbar ScopeChip through the views. */
export type Scope = "trial" | "multichain";

/** Task views in the v2 top nav. */
export type V2ViewId = "wallets" | "activity" | "treasury" | "developer" | "escrow";
