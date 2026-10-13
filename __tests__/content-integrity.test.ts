import { describe, it, expect } from "vitest";
import { checkContentIntegrity, checkTextContrast } from "../scripts/content-integrity.mjs";

interface Rect { top: number; right: number; bottom: number; left: number; width: number; height: number }
interface PaddingBox { top: number; right: number; bottom: number; left: number }
interface ElementDescriptor {
  id: number;
  key: string;
  rect: Rect;
  scrollWidth: number;
  clientWidth: number;
  styles: { whiteSpace: string; overflow: string; textOverflow: string; position: string; opacity: string; visibility: string };
  hasDirectTextNode: boolean;
  isTileLabel: boolean;
  hasPositionedAncestor: boolean;
  parentOverflow: string | null;
  parentPaddingBox: PaddingBox | null;
  nearestClipRect: Partial<Rect> | null;
  ancestorIds: number[];
}
interface Finding {
  type: "HARD-CLIP" | "ELLIPSIS-ENGAGED" | "COLLISION" | "OVERFLOW-CONTAINER";
  level: "RED" | "INFO";
  message: string;
  element?: ElementDescriptor;
  elementA?: ElementDescriptor;
  elementB?: ElementDescriptor;
}

// Helper to build an element descriptor with sensible defaults.
function el(overrides: Partial<ElementDescriptor> = {}): ElementDescriptor {
  return {
    id: Math.floor(Math.random() * 1_000_000),
    key: "span.test",
    rect: { top: 0, right: 100, bottom: 20, left: 0, width: 100, height: 20 },
    scrollWidth: 100,
    clientWidth: 100,
    styles: {
      whiteSpace: "normal",
      overflow: "visible",
      textOverflow: "clip",
      position: "static",
      opacity: "1",
      visibility: "visible",
    },
    hasDirectTextNode: false,
    isTileLabel: false,
    hasPositionedAncestor: false,
    parentOverflow: "visible",
    parentPaddingBox: { top: -10, right: 200, bottom: 30, left: -10 },
    nearestClipRect: null,
    ancestorIds: [],
    ...overrides,
  };
}

function run(elements: ElementDescriptor[], opts = {}): Finding[] {
  return checkContentIntegrity(elements, opts) as Finding[];
}

// ── HARD-CLIP ──────────────────────────────────────────────────────────────────

describe("HARD-CLIP detection", () => {
  it("flags RED when nowrap text overflows without ellipsis", () => {
    const elements = [
      el({
        key: "span.label",
        scrollWidth: 150,
        clientWidth: 100,
        hasDirectTextNode: true,
        styles: {
          whiteSpace: "nowrap",
          overflow: "hidden",
          textOverflow: "clip",
          position: "static",
          opacity: "1",
          visibility: "visible",
        },
      }),
    ];
    const findings = run(elements);
    const red = findings.filter((f) => f.type === "HARD-CLIP" && f.level === "RED");
    expect(red).toHaveLength(1);
    expect(red[0].message).toMatch(/span\.label/);
  });

  it("does NOT flag when scrollWidth === clientWidth (no overflow)", () => {
    const elements = [
      el({
        scrollWidth: 100,
        clientWidth: 100,
        styles: {
          whiteSpace: "nowrap",
          overflow: "hidden",
          textOverflow: "clip",
          position: "static",
          opacity: "1",
          visibility: "visible",
        },
      }),
    ];
    const findings = run(elements);
    const red = findings.filter((f) => f.level === "RED");
    expect(red).toHaveLength(0);
  });

  it("reports ELLIPSIS-ENGAGED as INFO (not RED) when ellipsis is active", () => {
    const elements = [
      el({
        key: "span.truncated",
        scrollWidth: 150,
        clientWidth: 100,
        hasDirectTextNode: true,
        styles: {
          whiteSpace: "nowrap",
          overflow: "hidden",
          textOverflow: "ellipsis",
          position: "static",
          opacity: "1",
          visibility: "visible",
        },
      }),
    ];
    const findings = run(elements);
    const redFindings = findings.filter((f) => f.level === "RED");
    const infoFindings = findings.filter((f) => f.type === "ELLIPSIS-ENGAGED" && f.level === "INFO");
    expect(redFindings).toHaveLength(0);
    expect(infoFindings).toHaveLength(1);
  });

  it("flags tile label that overflows at a tile-label width band", () => {
    const elements = [
      el({
        key: "span.tileLabel",
        isTileLabel: true,
        scrollWidth: 110,
        clientWidth: 100,
        styles: {
          whiteSpace: "nowrap",
          overflow: "hidden",
          textOverflow: "ellipsis",
          position: "static",
          opacity: "1",
          visibility: "visible",
        },
      }),
    ];
    // At a tile-label width (1280) the extra assertion fires even if ellipsis is engaged.
    const findings = run(elements, { widthBand: 1280 });
    const red = findings.filter((f) => f.type === "HARD-CLIP" && f.level === "RED" && f.message.includes("TILE-LABEL-OVERFLOW"));
    expect(red).toHaveLength(1);
  });
});

// ── COLLISION ──────────────────────────────────────────────────────────────────

describe("COLLISION detection", () => {
  it("flags RED when two sibling text elements' rects intersect", () => {
    const a = el({
      id: 1,
      key: "span.labelA",
      rect: { top: 0, right: 80, bottom: 20, left: 0, width: 80, height: 20 },
      hasDirectTextNode: true,
      ancestorIds: [],
    });
    const b = el({
      id: 2,
      key: "span.labelB",
      // overlaps a: starts at x=60, which is < a.right=80
      rect: { top: 0, right: 140, bottom: 20, left: 60, width: 80, height: 20 },
      hasDirectTextNode: true,
      ancestorIds: [],
    });
    const findings = run([a, b]);
    const red = findings.filter((f) => f.type === "COLLISION" && f.level === "RED");
    expect(red).toHaveLength(1);
    expect(red[0].elementA?.key).toBe("span.labelA");
    expect(red[0].elementB?.key).toBe("span.labelB");
  });

  it("does NOT flag when rects are adjacent but not overlapping", () => {
    const a = el({
      id: 10,
      key: "span.a",
      rect: { top: 0, right: 80, bottom: 20, left: 0, width: 80, height: 20 },
      hasDirectTextNode: true,
      ancestorIds: [],
    });
    const b = el({
      id: 11,
      key: "span.b",
      rect: { top: 0, right: 160, bottom: 20, left: 80, width: 80, height: 20 },
      hasDirectTextNode: true,
      ancestorIds: [],
    });
    const findings = run([a, b]);
    const red = findings.filter((f) => f.type === "COLLISION");
    expect(red).toHaveLength(0);
  });

  it("does NOT flag ancestor/descendant pairs", () => {
    const parent = el({
      id: 20,
      key: "div.parent",
      rect: { top: 0, right: 100, bottom: 40, left: 0, width: 100, height: 40 },
      hasDirectTextNode: true,
      ancestorIds: [],
    });
    const child = el({
      id: 21,
      key: "span.child",
      rect: { top: 5, right: 80, bottom: 20, left: 5, width: 75, height: 15 },
      hasDirectTextNode: true,
      ancestorIds: [20],
    });
    const findings = run([parent, child]);
    const collisions = findings.filter((f) => f.type === "COLLISION");
    expect(collisions).toHaveLength(0);
  });

  it("skips elements with a positioned ancestor (dropdown/toast/modal text)", () => {
    // Normal flow element and an element inside an absolute-positioned ancestor
    // (e.g. dropdown label). Their rects overlap — but the dropdown text must
    // not trigger COLLISION because it lives in a float layer.
    const normal = el({
      id: 40,
      key: "span.normal",
      rect: { top: 0, right: 100, bottom: 20, left: 0, width: 100, height: 20 },
      hasDirectTextNode: true,
      hasPositionedAncestor: false,
      ancestorIds: [],
    });
    const dropdownText = el({
      id: 41,
      key: "span.dropdown-item",
      rect: { top: 0, right: 80, bottom: 20, left: 20, width: 60, height: 20 },
      hasDirectTextNode: true,
      hasPositionedAncestor: true,  // inside an absolute-positioned dropdown
      ancestorIds: [],
    });
    const findings = run([normal, dropdownText]);
    const collisions = findings.filter((f) => f.type === "COLLISION");
    expect(collisions).toHaveLength(0);
  });

  it("skips elements with position absolute", () => {
    const a = el({
      id: 30,
      key: "span.normal",
      rect: { top: 0, right: 100, bottom: 20, left: 0, width: 100, height: 20 },
      hasDirectTextNode: true,
      ancestorIds: [],
    });
    const b = el({
      id: 31,
      key: "span.tooltip",
      rect: { top: 0, right: 80, bottom: 20, left: 20, width: 60, height: 20 },
      hasDirectTextNode: true,
      styles: {
        whiteSpace: "normal",
        overflow: "visible",
        textOverflow: "clip",
        position: "absolute",
        opacity: "1",
        visibility: "visible",
      },
      ancestorIds: [],
    });
    const findings = run([a, b]);
    const collisions = findings.filter((f) => f.type === "COLLISION");
    expect(collisions).toHaveLength(0);
  });
});

// ── OVERFLOW-CONTAINER ─────────────────────────────────────────────────────────

describe("OVERFLOW-CONTAINER detection", () => {
  it("flags RED when element extends >1px outside parent padding box", () => {
    const elements = [
      el({
        key: "span.overflowing",
        rect: { top: 0, right: 115, bottom: 20, left: 0, width: 115, height: 20 },
        parentOverflow: "visible",
        parentPaddingBox: { top: 0, right: 100, bottom: 30, left: 0 },
      }),
    ];
    const findings = run(elements);
    const red = findings.filter((f) => f.type === "OVERFLOW-CONTAINER" && f.level === "RED");
    expect(red).toHaveLength(1);
    expect(red[0].message).toMatch(/15\.0px/);
  });

  it("does NOT flag when parent has overflow !== visible", () => {
    const elements = [
      el({
        key: "span.marquee-child",
        rect: { top: 0, right: 200, bottom: 20, left: 0, width: 200, height: 20 },
        parentOverflow: "hidden",
        parentPaddingBox: { top: 0, right: 100, bottom: 30, left: 0 },
      }),
    ];
    const findings = run(elements);
    const red = findings.filter((f) => f.type === "OVERFLOW-CONTAINER");
    expect(red).toHaveLength(0);
  });

  it("does NOT flag when overshoot is <=1px (threshold tolerance)", () => {
    const elements = [
      el({
        key: "span.just-inside",
        rect: { top: 0, right: 101, bottom: 20, left: 0, width: 101, height: 20 },
        parentOverflow: "visible",
        parentPaddingBox: { top: 0, right: 100, bottom: 30, left: 0 },
      }),
    ];
    const findings = run(elements);
    const red = findings.filter((f) => f.type === "OVERFLOW-CONTAINER");
    expect(red).toHaveLength(0);
  });
});

// ── CLEAN CASE ─────────────────────────────────────────────────────────────────

describe("clean case", () => {
  it("reports no RED findings when all elements are well-formed", () => {
    // Parent padding box must fully contain each child's rect for no overflow-container.
    const elements = [
      el({
        id: 100,
        key: "div.card",
        rect: { top: 0, right: 300, bottom: 100, left: 0, width: 300, height: 100 },
        hasDirectTextNode: false,
        parentPaddingBox: { top: -20, right: 400, bottom: 120, left: -20 },
      }),
      el({
        id: 101,
        key: "span.label-left",
        rect: { top: 10, right: 140, bottom: 30, left: 10, width: 130, height: 20 },
        hasDirectTextNode: true,
        ancestorIds: [100],
        parentPaddingBox: { top: 0, right: 300, bottom: 100, left: 0 },
      }),
      el({
        id: 102,
        key: "span.label-right",
        rect: { top: 10, right: 290, bottom: 30, left: 160, width: 130, height: 20 },
        hasDirectTextNode: true,
        ancestorIds: [100],
        parentPaddingBox: { top: 0, right: 300, bottom: 100, left: 0 },
      }),
    ];
    const findings = run(elements);
    const red = findings.filter((f) => f.level === "RED");
    expect(red).toHaveLength(0);
  });
});

// ── TEXT-CONTRAST ──────────────────────────────────────────────────────────────

interface ContrastElement {
  key: string;
  color: { r: number; g: number; b: number };
  effectiveBg: { r: number; g: number; b: number };
  disabled: boolean;
  styles?: { opacity?: string; visibility?: string };
}

describe("checkTextContrast", () => {
  it("flags RED when white text is rendered on a near-white background (ratio ~1.08)", () => {
    // v2 Yield card bug: text-white/90 on #F5F6F8 background = invisible
    const elements: ContrastElement[] = [{
      key: "span.yieldTitle",
      color: { r: 255, g: 255, b: 255 },      // white
      effectiveBg: { r: 245, g: 246, b: 248 }, // #F5F6F8 subCard
      disabled: false,
    }];
    const findings = checkTextContrast(elements) as Array<{ type: string; level: string; ratio: number }>;
    expect(findings).toHaveLength(1);
    expect(findings[0].level).toBe("RED");
    expect(findings[0].type).toBe("TEXT-CONTRAST-RED");
    expect(findings[0].ratio).toBeLessThan(3.0);
  });

  it("flags RED when dark ink is used on a dark modal panel (ratio ~1.01)", () => {
    // modal-kit bug: v2.text (#0F1D35) on PANEL (#0c1829) = invisible
    const elements: ContrastElement[] = [{
      key: "div.modalTitle",
      color: { r: 15, g: 29, b: 53 },   // #0F1D35 v2.text
      effectiveBg: { r: 12, g: 24, b: 41 }, // #0c1829 PANEL
      disabled: false,
    }];
    const findings = checkTextContrast(elements) as Array<{ type: string; level: string; ratio: number }>;
    expect(findings).toHaveLength(1);
    expect(findings[0].level).toBe("RED");
    expect(findings[0].ratio).toBeLessThan(3.0);
  });

  it("computes correct contrast ratio for alpha-composited colours", () => {
    // rgba(255,255,255,0.90) on #0c1829 — should produce ~14.6:1 (pass, no finding)
    // Composite: effectiveBg = #0c1829, color already composited = ~(242,242,242) approx
    // We supply already-composited values here (the harness does the compositing):
    const elements: ContrastElement[] = [{
      key: "span.fixedTitle",
      color: { r: 242, g: 242, b: 242 },      // ~rgba(255,255,255,0.90) on #0c1829
      effectiveBg: { r: 12, g: 24, b: 41 },
      disabled: false,
    }];
    const findings = checkTextContrast(elements) as Array<{ type: string; level: string; ratio: number }>;
    // ratio ≥ 4.5 → no finding at all
    expect(findings).toHaveLength(0);
  });

  it("skips disabled elements regardless of contrast", () => {
    const elements: ContrastElement[] = [{
      key: "button.disabled",
      color: { r: 200, g: 200, b: 200 },      // light gray
      effectiveBg: { r: 210, g: 210, b: 210 }, // nearly same — terrible contrast
      disabled: true,
    }];
    const findings = checkTextContrast(elements) as Array<unknown>;
    expect(findings).toHaveLength(0);
  });
});

describe("HARD-CLIP: hasDirectTextNode guard", () => {
  it("does not fire for a container with overflow:hidden but no direct text node", () => {
    const container = el({
      key: "div.card.v2-console",
      scrollWidth: 800,
      clientWidth: 512,
      styles: { whiteSpace: "normal", overflow: "hidden", textOverflow: "clip", position: "static", opacity: "1", visibility: "visible" },
      hasDirectTextNode: false,
    });
    const findings = run([container]);
    expect(findings.filter((f) => f.type === "HARD-CLIP")).toHaveLength(0);
  });

  it("fires for an element with overflow:hidden AND direct text that is clipped", () => {
    const textEl = el({
      key: "span.addr",
      scrollWidth: 300,
      clientWidth: 150,
      styles: { whiteSpace: "nowrap", overflow: "hidden", textOverflow: "clip", position: "static", opacity: "1", visibility: "visible" },
      hasDirectTextNode: true,
    });
    const findings = run([textEl]);
    expect(findings.filter((f) => f.type === "HARD-CLIP")).toHaveLength(1);
  });
});
