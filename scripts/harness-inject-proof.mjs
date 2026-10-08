/**
 * harness-inject-proof.mjs — inject→red→green proof for HARD-CLIP, COLLISION, OVERFLOW-CONTAINER.
 *
 * Each shape is demonstrated by:
 *   1. Loading the live wallets view
 *   2. Injecting the fault via page.evaluate() (no recompile needed)
 *   3. Running the content-integrity check → shows RED
 *   4. Reloading the page (clean state) → shows GREEN
 *
 * Run: E2E_TEST_SESSION_SECRET=<secret> node scripts/harness-inject-proof.mjs
 */
import { chromium } from 'playwright';
import { checkContentIntegrity } from './content-integrity.mjs';

const BASE_URL = 'http://localhost:3000';
const SECRET = process.env.E2E_TEST_SESSION_SECRET;
const WIDTH = 1280;

const browser = await chromium.launch();
let allPassed = true;

async function getElements(tab) {
  return tab.evaluate(() => {
    const out = [];
    const allEls = Array.from(document.querySelectorAll('*'));
    const elToId = new Map(allEls.map((el, i) => [el, i]));
    function hasDirectTextNode(el) {
      for (const c of el.childNodes) {
        if (c.nodeType === 3 && c.textContent.trim()) return true;
      }
      return false;
    }
    function findNearestClipRect(el) {
      let p = el.parentElement;
      while (p && p !== document.documentElement) {
        if (window.getComputedStyle(p).overflow !== 'visible') {
          const r = p.getBoundingClientRect();
          return { top: r.top, right: r.right, bottom: r.bottom, left: r.left, width: r.width, height: r.height };
        }
        p = p.parentElement;
      }
      return null;
    }
    function getAncestorIds(el) {
      const ids = [];
      let p = el.parentElement;
      while (p) { const id = elToId.get(p); if (id !== undefined) ids.push(id); p = p.parentElement; }
      return ids;
    }
    function hasPositionedAncestorFn(el) {
      let p = el.parentElement;
      while (p && p !== document.documentElement) {
        const pos = window.getComputedStyle(p).position;
        if (pos === 'absolute' || pos === 'fixed') return true;
        p = p.parentElement;
      }
      return false;
    }
    function isTileLabelEl(el) {
      if (el.tagName !== 'SPAN') return false;
      const pe = el.parentElement;
      if (!pe) return false;
      const cls = pe.className;
      return typeof cls === 'string' && (cls.includes('v2-tile') || cls.includes('actionTile'));
    }
    for (const el of allEls) {
      const r = el.getBoundingClientRect();
      if (r.width < 1 || r.height < 1) continue;
      const cs = window.getComputedStyle(el);
      const id = elToId.get(el) ?? -1;
      let parentOverflow = null, parentPaddingBox = null;
      if (el.parentElement && el.parentElement !== document.documentElement) {
        const pe = el.parentElement;
        const pr = pe.getBoundingClientRect();
        const pcs = window.getComputedStyle(pe);
        parentOverflow = pcs.overflow;
        parentPaddingBox = {
          top:    pr.top    + (parseFloat(pcs.paddingTop)    || 0),
          right:  pr.right  - (parseFloat(pcs.paddingRight)  || 0),
          bottom: pr.bottom - (parseFloat(pcs.paddingBottom) || 0),
          left:   pr.left   + (parseFloat(pcs.paddingLeft)   || 0),
        };
      }
      const tag = el.tagName.toLowerCase();
      const rawCls = el.className && typeof el.className === 'string' ? el.className.trim() : '';
      const shortCls = rawCls.split(/\s+/).slice(0, 2).join('.');
      const key = shortCls ? `${tag}.${shortCls}` : tag;
      out.push({
        id, key,
        rect: { top: r.top, right: r.right, bottom: r.bottom, left: r.left, width: r.width, height: r.height },
        scrollWidth: el.scrollWidth, clientWidth: el.clientWidth,
        styles: { whiteSpace: cs.whiteSpace, overflow: cs.overflow, textOverflow: cs.textOverflow, position: cs.position, opacity: cs.opacity, visibility: cs.visibility },
        hasDirectTextNode: hasDirectTextNode(el),
        isTileLabel: isTileLabelEl(el),
        hasPositionedAncestor: hasPositionedAncestorFn(el),
        parentOverflow, parentPaddingBox,
        nearestClipRect: findNearestClipRect(el),
        ancestorIds: getAncestorIds(el),
      });
    }
    return out;
  });
}

async function loadAuthed(tab) {
  const enc = encodeURIComponent(SECRET);
  await tab.goto(`${BASE_URL}/api/test-session?secret=${enc}`, { waitUntil: 'load', timeout: 10_000 });
  await tab.goto(`${BASE_URL}/dashboard?view=wallets`, { waitUntil: 'networkidle', timeout: 15_000 });
}

function checkAndReport(label, elements, widthBand, expectRed) {
  const findings = checkContentIntegrity(elements, { widthBand });
  const red = findings.filter(f => f.level === 'RED');
  const info = findings.filter(f => f.level === 'INFO');
  if (red.length === 0 && info.length === 0) {
    console.log(`  ✓ no findings`);
  }
  for (const f of info) {
    console.log(`  INFO  ${f.type}: ${f.message}`);
  }
  for (const f of red) {
    console.error(`  RED   ${f.type}: ${f.message}`);
  }
  if (expectRed && red.length === 0) {
    console.error(`  PROBLEM: expected RED finding but got none`);
    return false;
  }
  if (!expectRed && red.length > 0) {
    console.error(`  PROBLEM: expected no RED but got ${red.length} RED findings`);
    return false;
  }
  return true;
}

// ── Shape 1: HARD-CLIP ──────────────────────────────────────────────────────────
console.log('\n══════════════════════════════════════════');
console.log(' Shape 1: HARD-CLIP inject → red → green');
console.log('══════════════════════════════════════════');

{
  const ctx = await browser.newContext({ viewport: { width: WIDTH, height: 800 } });
  const tab = await ctx.newPage();
  await loadAuthed(tab);

  // Inject: force a known text element to overflow without ellipsis
  // Find the hero balance text and make it nowrap+overflow-hidden+no-ellipsis
  // with artificially small width so scrollWidth > clientWidth
  await tab.evaluate(() => {
    // Pick first heading/title with text in the wallet section and force it to overflow
    const candidates = Array.from(document.querySelectorAll('span, div, p, h1, h2, h3'))
      .filter(el => {
        const cs = window.getComputedStyle(el);
        const r = el.getBoundingClientRect();
        return el.childNodes.length > 0 &&
          Array.from(el.childNodes).some(c => c.nodeType === 3 && c.textContent.trim().length > 5) &&
          cs.position !== 'absolute' && cs.position !== 'fixed' &&
          parseFloat(cs.opacity) !== 0 &&
          r.width > 10 && r.height > 5;
      });
    // Force the first candidate to be narrow with no ellipsis — guaranteed HARD-CLIP
    const target = candidates.find(el => el.getBoundingClientRect().width > 40);
    if (target) {
      target.setAttribute('data-inject-hardclip', '1');
      target.style.whiteSpace = 'nowrap';
      target.style.overflow = 'hidden';
      target.style.textOverflow = 'clip';
      target.style.maxWidth = '5px';  // force overflow: scrollWidth >> clientWidth
      target.style.display = 'block';
    }
  });
  console.log('\n[inject] forced textOverflow:clip + maxWidth:5px on first eligible text element');

  const elementsRed = await getElements(tab);
  console.log('[RED state]');
  const ok1 = checkAndReport('HARD-CLIP inject', elementsRed, WIDTH, true);
  if (!ok1) allPassed = false;

  // Restore: reload the page (clean state)
  await loadAuthed(tab);
  console.log('\n[restore] page reloaded to clean state');
  const elementsGreen = await getElements(tab);
  console.log('[GREEN state]');
  const ok2 = checkAndReport('HARD-CLIP restore', elementsGreen, WIDTH, false);
  if (!ok2) allPassed = false;

  await ctx.close();
}

// ── Shape 2: COLLISION ──────────────────────────────────────────────────────────
console.log('\n══════════════════════════════════════════');
console.log(' Shape 2: COLLISION inject → red → green');
console.log('══════════════════════════════════════════');

{
  const ctx = await browser.newContext({ viewport: { width: WIDTH, height: 800 } });
  const tab = await ctx.newPage();
  await loadAuthed(tab);

  // Inject: append a static (relative-position) text element at the viewport
  // center so its rect overlaps the existing DOM content at that y-coordinate.
  // Both the injected element and the overlapped element have hasDirectTextNode=true
  // and are not excluded → COLLISION fires.
  await tab.evaluate(() => {
    // Find an eligible static text element whose rect is visible
    const target = Array.from(document.querySelectorAll('span, p, div'))
      .find(el => {
        const cs = window.getComputedStyle(el);
        const r = el.getBoundingClientRect();
        if (r.top < 60 || r.top > 600 || r.width < 20 || r.height < 10) return false;
        if (cs.position === 'absolute' || cs.position === 'fixed') return false;
        if (parseFloat(cs.opacity) === 0 || cs.visibility === 'hidden') return false;
        if (cs.overflow === 'hidden') return false;  // rect would be clipped
        return Array.from(el.childNodes).some(c => c.nodeType === 3 && c.textContent.trim().length > 3);
      });
    if (!target) return;
    const r = target.getBoundingClientRect();
    // Inject a sibling div BEFORE target that has negative margin-bottom to
    // push it into the same vertical space as target
    const div = document.createElement('div');
    div.setAttribute('data-inject-collision', '1');
    div.textContent = 'INJECT COLLISION TEXT OVERLAP';
    div.style.whiteSpace = 'nowrap';
    div.style.overflow = 'visible';
    div.style.position = 'relative';
    div.style.height = `${r.height}px`;
    div.style.marginBottom = `-${r.height * 2}px`;  // overlap with target
    target.parentElement.insertBefore(div, target);
  });
  console.log('\n[inject] inserted overlapping static text element before a flow element');

  const elementsRed = await getElements(tab);
  console.log('[RED state]');
  const ok1 = checkAndReport('COLLISION inject', elementsRed, WIDTH, true);
  if (!ok1) allPassed = false;

  await loadAuthed(tab);
  console.log('\n[restore] page reloaded to clean state');
  const elementsGreen = await getElements(tab);
  console.log('[GREEN state]');
  const ok2 = checkAndReport('COLLISION restore', elementsGreen, WIDTH, false);
  if (!ok2) allPassed = false;

  await ctx.close();
}

// ── Shape 3: OVERFLOW-CONTAINER ────────────────────────────────────────────────
console.log('\n══════════════════════════════════════════');
console.log(' Shape 3: OVERFLOW-CONTAINER inject → red → green');
console.log('══════════════════════════════════════════');

{
  const ctx = await browser.newContext({ viewport: { width: WIDTH, height: 800 } });
  const tab = await ctx.newPage();
  await loadAuthed(tab);

  // Inject: find an element inside a visible-overflow parent and force it
  // to extend >1px past the parent's padding box
  await tab.evaluate(() => {
    const allEls = Array.from(document.querySelectorAll('*'));
    for (const el of allEls) {
      const cs = window.getComputedStyle(el);
      const r = el.getBoundingClientRect();
      if (r.width < 20 || r.height < 5) continue;
      if (cs.position === 'absolute' || cs.position === 'fixed') continue;
      if (parseFloat(cs.opacity) === 0 || cs.visibility === 'hidden') continue;
      const pe = el.parentElement;
      if (!pe || pe === document.documentElement) continue;
      const pcs = window.getComputedStyle(pe);
      if (pcs.overflow !== 'visible') continue;  // parent must allow overflow
      const pr = pe.getBoundingClientRect();
      if (pr.width < 30) continue;
      // Force this element to extend 20px past parent's right padding edge
      el.setAttribute('data-inject-overflow', '1');
      const parentRight = pr.right - (parseFloat(pcs.paddingRight) || 0);
      el.style.position = 'relative';
      el.style.left = `${parentRight - r.left + 10}px`;
      break;
    }
  });
  console.log('\n[inject] forced first eligible element to overflow its parent by ~10px');

  const elementsRed = await getElements(tab);
  console.log('[RED state]');
  const ok1 = checkAndReport('OVERFLOW-CONTAINER inject', elementsRed, WIDTH, true);
  if (!ok1) allPassed = false;

  await loadAuthed(tab);
  console.log('\n[restore] page reloaded to clean state');
  const elementsGreen = await getElements(tab);
  console.log('[GREEN state]');
  const ok2 = checkAndReport('OVERFLOW-CONTAINER restore', elementsGreen, WIDTH, false);
  if (!ok2) allPassed = false;

  await ctx.close();
}

await browser.close();
console.log('\n══════════════════════════════════════════');
if (allPassed) {
  console.log(' All inject→red→green proofs passed.');
} else {
  console.error(' One or more inject proofs failed — check output above.');
  process.exit(1);
}
