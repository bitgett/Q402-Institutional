/**
 * content-integrity.mjs — pure content-integrity checker for the scroll harness.
 *
 * Accepts an array of ElementDescriptor objects (collected via Playwright or
 * constructed synthetically in unit tests) and returns an array of Finding objects.
 *
 * Three RED shapes + one INFO shape:
 *   HARD-CLIP        (RED)  — nowrap/overflow-hidden text clipped without ellipsis
 *   ELLIPSIS-ENGAGED (INFO) — ellipsis actively truncating (acceptable, listed in PR)
 *   COLLISION        (RED)  — two sibling text elements whose rects intersect
 *   OVERFLOW-CONTAINER (RED) — element extends >1px outside parent's padding box
 *
 * ElementDescriptor shape:
 * {
 *   id: number,
 *   key: string,          // human label, e.g. "span.tileLabel"
 *   rect: Rect,           // getBoundingClientRect()-like: { top, right, bottom, left, width, height }
 *   scrollWidth: number,
 *   clientWidth: number,
 *   styles: {
 *     whiteSpace: string,
 *     overflow: string,
 *     textOverflow: string,
 *     position: string,   // "static"|"relative"|"absolute"|"fixed"|"sticky"
 *     opacity: string,    // CSS computed, e.g. "1" or "0"
 *     visibility: string,
 *   },
 *   hasDirectTextNode: boolean,
 *   isTileLabel: boolean,  // span inside a v2-tile button (label or sub-label)
 *   hasPositionedAncestor: boolean,  // any ancestor has position absolute|fixed
 *   parentOverflow: string | null,
 *   parentPaddingBox: { top, right, bottom, left } | null,
 *   nearestClipRect: Rect | null,
 *   ancestorIds: number[],
 * }
 *
 * Finding shape:
 * {
 *   type: 'HARD-CLIP' | 'ELLIPSIS-ENGAGED' | 'COLLISION' | 'OVERFLOW-CONTAINER',
 *   level: 'RED' | 'INFO',
 *   message: string,
 *   element?: ElementDescriptor,   // for HARD-CLIP, ELLIPSIS-ENGAGED, OVERFLOW-CONTAINER
 *   elementA?: ElementDescriptor,  // for COLLISION
 *   elementB?: ElementDescriptor,  // for COLLISION
 * }
 */

/**
 * WCAG 2.1 relative luminance for a premultiplied RGB triple (0-255 each).
 * @param {{ r: number, g: number, b: number }} rgb
 * @returns {number}
 */
function relativeLuminance({ r, g, b }) {
  const lin = (v) => {
    const s = v / 255;
    return s <= 0.04045 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
  };
  return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
}

/**
 * WCAG 2.1 contrast ratio between two luminance values.
 * @param {number} l1
 * @param {number} l2
 * @returns {number}
 */
function contrastRatio(l1, l2) {
  const lighter = Math.max(l1, l2);
  const darker = Math.min(l1, l2);
  return (lighter + 0.05) / (darker + 0.05);
}

/**
 * Check text contrast for an array of text-bearing elements.
 *
 * Each element must have:
 *   color:      { r, g, b }   — effective foreground (alpha-composited)
 *   effectiveBg: { r, g, b }  — effective background (alpha-composited)
 *   disabled:   boolean
 *   key:        string        — human label
 *   styles?:    { opacity?: string, visibility?: string }
 *
 * Returns findings:
 *   type  TEXT-CONTRAST-RED  level RED   — ratio < 3.0
 *   type  TEXT-CONTRAST-INFO level INFO  — ratio 3.0–4.49 (below WCAG AA but not invisible)
 *
 * @param {object[]} elements
 * @returns {object[]}
 */
export function checkTextContrast(elements) {
  const findings = [];
  for (const el of elements) {
    if (el.disabled) continue;
    if (el.styles) {
      if (parseFloat(el.styles.opacity) === 0) continue;
      if (el.styles.visibility === 'hidden') continue;
    }
    const ratio = contrastRatio(relativeLuminance(el.color), relativeLuminance(el.effectiveBg));
    if (ratio < 3.0) {
      findings.push({
        type: 'TEXT-CONTRAST-RED',
        level: 'RED',
        element: el,
        ratio,
        message: `TEXT-CONTRAST-RED ${el.key} ratio=${ratio.toFixed(2)}:1 (< 3.0)`,
      });
    } else if (ratio < 4.5) {
      findings.push({
        type: 'TEXT-CONTRAST-INFO',
        level: 'INFO',
        element: el,
        ratio,
        message: `TEXT-CONTRAST-INFO ${el.key} ratio=${ratio.toFixed(2)}:1 (< WCAG AA 4.5)`,
      });
    }
  }
  return findings;
}

/**
 * @param {object[]} elements  Array of ElementDescriptor objects.
 * @param {{ allowlist?: string[], ancestorAllowlist?: string[], widthBand?: number, tileLabelWidths?: number[] }} [opts]
 * @returns {object[]} Array of Finding objects.
 */
export function checkContentIntegrity(elements, opts = {}) {
  const {
    allowlist = [],
    ancestorAllowlist = [],
    widthBand = 0,
    tileLabelWidths = [1024, 1280, 1366],
  } = opts;

  const allowSet = new Set(allowlist);

  // Build set of element IDs whose key matches the ancestor allowlist.
  // Elements whose ancestorIds includes any of these IDs are excluded from
  // COLLISION and OVERFLOW-CONTAINER checks (same as isExcluded, not isAllowed).
  const ancestorAllowSet = new Set(ancestorAllowlist);
  const ancestorAllowIds = new Set();
  if (ancestorAllowSet.size > 0) {
    for (const el of elements) {
      if (ancestorAllowSet.has(el.key)) ancestorAllowIds.add(el.id);
    }
  }

  const findings = [];

  // ── Helpers ──────────────────────────────────────────────────────────────────

  function isAllowed(el) {
    return allowSet.has(el.key) || allowSet.has(String(el.id));
  }

  // Returns true if the element is entirely outside its nearest clipping ancestor.
  function isFullyClippedAway(el) {
    if (!el.nearestClipRect) return false;
    const c = el.nearestClipRect;
    const r = el.rect;
    return r.bottom <= c.top || r.top >= c.bottom || r.right <= c.left || r.left >= c.right;
  }

  // Shared exclusions for COLLISION and OVERFLOW-CONTAINER (per spec).
  function isExcluded(el) {
    if (isAllowed(el)) return true;
    // Ancestor allowlist: element is inside an allowlisted container.
    if (ancestorAllowIds.size > 0 && el.ancestorIds) {
      for (const aid of el.ancestorIds) {
        if (ancestorAllowIds.has(aid)) return true;
      }
    }
    const pos = el.styles.position;
    if (pos === 'absolute' || pos === 'fixed') return true;
    // Elements inside a positioned (absolute/fixed) ancestor are part of a
    // float layer (dropdown, tooltip, modal) and must not participate in
    // collision or overflow checks against the normal flow.
    if (el.hasPositionedAncestor === true) return true;
    if (parseFloat(el.styles.opacity) === 0) return true;
    if (el.styles.visibility === 'hidden') return true;
    if (el.rect.width <= 0 || el.rect.height <= 0) return true;
    if (isFullyClippedAway(el)) return true;
    return false;
  }

  function rectsIntersect(a, b) {
    return !(a.right <= b.left || a.left >= b.right || a.bottom <= b.top || a.top >= b.bottom);
  }

  // ── (a) HARD-CLIP + ELLIPSIS-ENGAGED ─────────────────────────────────────────

  for (const el of elements) {
    if (el.rect.width <= 0 || el.rect.height <= 0) continue;
    if (isAllowed(el)) continue;

    // HARD-CLIP (and ELLIPSIS-ENGAGED) only applies to elements with direct
    // text content. Containers that clip their children via overflow:hidden
    // are intentional layout choices — those are covered by OVERFLOW-CONTAINER.
    if (!el.hasDirectTextNode) continue;

    const hasNowrap = el.styles.whiteSpace === 'nowrap';
    const hasOverflowHidden = el.styles.overflow === 'hidden';
    if (!hasNowrap && !hasOverflowHidden) continue;

    const isClipped = el.scrollWidth > el.clientWidth + 1;
    if (!isClipped) continue;

    const hasEllipsis = el.styles.textOverflow === 'ellipsis';
    if (hasEllipsis) {
      findings.push({
        type: 'ELLIPSIS-ENGAGED',
        level: 'INFO',
        element: el,
        message: `ELLIPSIS-ENGAGED ${el.key} scrollWidth=${el.scrollWidth} > clientWidth=${el.clientWidth}`,
      });
    } else {
      findings.push({
        type: 'HARD-CLIP',
        level: 'RED',
        element: el,
        message: `HARD-CLIP ${el.key} scrollWidth=${el.scrollWidth} > clientWidth+1=${el.clientWidth + 1}, no ellipsis`,
      });
    }
  }

  // Tile-label extra hard assertion at specified width bands.
  if (tileLabelWidths.includes(Number(widthBand))) {
    for (const el of elements) {
      if (!el.isTileLabel) continue;
      if (isAllowed(el)) continue;
      if (el.scrollWidth > el.clientWidth) {
        findings.push({
          type: 'HARD-CLIP',
          level: 'RED',
          element: el,
          message: `TILE-LABEL-OVERFLOW ${el.key} at ${widthBand}px: scrollWidth=${el.scrollWidth} > clientWidth=${el.clientWidth} (must fit outright, not via ellipsis)`,
        });
      }
    }
  }

  // ── (b) COLLISION ─────────────────────────────────────────────────────────────

  const collisionCandidates = elements.filter(el => el.hasDirectTextNode && !isExcluded(el));

  for (let i = 0; i < collisionCandidates.length; i++) {
    for (let j = i + 1; j < collisionCandidates.length; j++) {
      const a = collisionCandidates[i];
      const b = collisionCandidates[j];

      // Exclude ancestor/descendant pairs.
      if (b.ancestorIds && b.ancestorIds.includes(a.id)) continue;
      if (a.ancestorIds && a.ancestorIds.includes(b.id)) continue;

      if (rectsIntersect(a.rect, b.rect)) {
        findings.push({
          type: 'COLLISION',
          level: 'RED',
          elementA: a,
          elementB: b,
          message: `COLLISION ${a.key} ∩ ${b.key}`,
        });
      }
    }
  }

  // ── (c) OVERFLOW-CONTAINER ────────────────────────────────────────────────────

  for (const el of elements) {
    if (isExcluded(el)) continue;
    if (!el.parentPaddingBox) continue;
    // Skip when parent has overflow !== visible (intentional overflow region).
    if (el.parentOverflow && el.parentOverflow !== 'visible') continue;

    const pb = el.parentPaddingBox;
    const r = el.rect;

    const overshoot = Math.max(
      pb.top - r.top,
      r.right - pb.right,
      r.bottom - pb.bottom,
      pb.left - r.left,
    );

    if (overshoot > 1) {
      findings.push({
        type: 'OVERFLOW-CONTAINER',
        level: 'RED',
        element: el,
        message: `OVERFLOW-CONTAINER ${el.key} extends ${overshoot.toFixed(1)}px outside parent padding box`,
      });
    }
  }

  return findings;
}
