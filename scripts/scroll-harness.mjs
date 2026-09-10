/**
 * AC-7 scrollWidth harness — Q402 Institutional marketing surfaces.
 *
 * Measures horizontal overflow across 6 pages × 5 viewport widths (30 cells).
 * Run against a local dev or production-equivalent server on port 4001:
 *   node scripts/scroll-harness.mjs
 *
 * IMPORTANT: This script is intentionally NOT wired into npm test / CI because
 * it requires a live server and would make CI non-deterministic. Run it manually
 * before merging any PR that touches layout on the 6 marketing surfaces.
 *
 * AC-7 pass criterion: scrollWidth − innerWidth ≤ OVERFLOW_TOLERANCE_PX.
 * Sub-pixel DPR rounding and scrollbar-gutter noise can produce 1-3 px of
 * spurious overflow that varies by browser/OS/zoom level. Anything ≤ 4 px is
 * treated as PASS so that genuine layout bugs (which are 10-100× larger) are
 * not drowned in noise. Do not raise this constant without a confirmed root
 * cause; shrinking it back toward 0 after a fix is always encouraged.
 */

import { chromium } from 'playwright';

const BASE = 'http://localhost:4001';
const PAGES = ['/', '/agents', '/claude', '/docs', '/event', '/grant'];
const WIDTHS = [320, 390, 560, 900, 1440];

// AC-7 tolerance: ≤ 4 px counts as PASS. See file-level comment above.
const OVERFLOW_TOLERANCE_PX = 4;

async function measure(page, url, width) {
  await page.setViewportSize({ width, height: 800 });
  await page.goto(BASE + url, { waitUntil: 'load', timeout: 30000 });
  // wait for animations to settle
  await page.waitForTimeout(500);
  const scrollW = await page.evaluate(() => document.documentElement.scrollWidth);
  const viewW = await page.evaluate(() => window.innerWidth);
  const overflow = scrollW - viewW;

  // if overflow exceeds tolerance, find what's causing it
  let culprits = [];
  if (overflow > OVERFLOW_TOLERANCE_PX) {
    culprits = await page.evaluate((vw) => {
      const results = [];
      const all = document.querySelectorAll('*');
      for (const el of all) {
        const rect = el.getBoundingClientRect();
        if (rect.right > vw + 1 || rect.left < -1) {
          const style = window.getComputedStyle(el);
          if (style.display === 'none' || style.visibility === 'hidden') continue;
          results.push({
            tag: el.tagName,
            cls: el.className?.toString?.().slice(0, 60),
            right: Math.round(rect.right),
            left: Math.round(rect.left),
            width: Math.round(rect.width),
          });
          if (results.length >= 5) break;
        }
      }
      return results;
    }, viewW);
  }

  return { scrollW, viewW, overflow, culprits };
}

async function run() {
  const browser = await chromium.launch({ args: ['--no-sandbox'] });
  const context = await browser.newContext();
  const page = await context.newPage();

  console.log('\n📐 scrollWidth Harness — Q402 Institutional\n');
  console.log('Page         | W=320 | W=390 | W=560 | W=900 | W=1440');
  console.log('-------------|-------|-------|-------|-------|-------');

  const results = {};

  for (const path of PAGES) {
    const row = [];
    for (const width of WIDTHS) {
      const r = await measure(page, path, width);
      const ok = r.overflow <= OVERFLOW_TOLERANCE_PX;
      row.push({ ok, overflow: r.overflow, culprits: r.culprits });
    }
    results[path] = row;
    const cells = row.map(r => r.ok ? '  ✅  ' : `  ❌${r.overflow > 0 ? '+' + r.overflow : r.overflow} `);
    console.log(`${path.padEnd(12)} |${cells.join('|')}`);
  }

  console.log('\n--- FAIL details ---');
  for (const [path, row] of Object.entries(results)) {
    for (let i = 0; i < WIDTHS.length; i++) {
      const r = row[i];
      if (!r.ok) {
        console.log(`\n${path}@${WIDTHS[i]}: overflow +${r.overflow}px`);
        for (const c of r.culprits) {
          console.log(`  ${c.tag}.${c.cls} right=${c.right} left=${c.left} width=${c.width}`);
        }
      }
    }
  }

  await browser.close();
}

run().catch(e => { console.error(e); process.exit(1); });
