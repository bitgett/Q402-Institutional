/**
 * Regression probe for SCA-918 / SCA-920:
 * "Right aside intercepts pointer events at 1280–1440px"
 *
 * Verifies the fix: .v2-right is NOT a grid (no ghost empty columns); the
 * multi-column layout is on .v2-right > div instead. Pointer events anywhere
 * inside the aside's bounding box now land on card elements, not the aside.
 *
 * Defaults to the EOA synthetic identity (?identity=eoa) so custodialActive=false
 * — .v2-right's direct child no longer renders with opacity:0.5;pointer-events:none,
 * and ghost-probe clicks land on card elements rather than the aside (SCA-921).
 * Pass IDENTITY=custodial to use the legacy custodial session for comparison.
 *
 * Usage:
 *   BASE_URL=http://localhost:3000 \
 *   E2E_TEST_SESSION_SECRET=<secret> \
 *   node scripts/repro-918-pointer.mjs
 *
 *   BASE_URL=http://localhost:3000 \
 *   E2E_TEST_SESSION_SECRET=<secret> \
 *   IDENTITY=custodial \
 *   node scripts/repro-918-pointer.mjs
 *
 * BASE_URL is required and has no default — exit(1) if missing.
 * E2E_TEST_SESSION_SECRET must be set; the script mints a synthetic session
 * via /api/test-session so the wallets view renders fully.
 */

import { chromium } from 'playwright';

const BASE_URL = process.env.BASE_URL;
if (!BASE_URL) {
  console.error('ERROR: BASE_URL env var is required (e.g. BASE_URL=http://localhost:3000)');
  process.exit(1);
}
const SECRET = process.env.E2E_TEST_SESSION_SECRET;
if (!SECRET) {
  console.error('ERROR: E2E_TEST_SESSION_SECRET env var is required to mint a test session');
  process.exit(1);
}

const WIDTHS = [1280, 1366, 1440, 1920];
// Default to EOA identity so custodialActive=false and pointer-events are live.
const IDENTITY = process.env.IDENTITY ?? 'eoa';

function pass(msg) { console.log(`  PASS  ${msg}`); }
function fail(msg) { console.error(`  FAIL  ${msg}`); }
function info(msg) { console.log(`  INFO  ${msg}`); }

let failures = 0;

const browser = await chromium.launch();

// ── 1. Mint synthetic session ────────────────────────────────────────────────
// Use ?identity=eoa by default so .v2-right's child does NOT have
// opacity:0.5;pointer-events:none (custodialActive=false in EOA mode).
const setupCtx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
const setupPage = await setupCtx.newPage();
const sessionResp = await setupPage.goto(
  `${BASE_URL}/api/test-session?secret=${encodeURIComponent(SECRET)}&identity=${IDENTITY}`,
  { waitUntil: 'load' }
);
if (!sessionResp.ok()) {
  console.error(`ERROR: /api/test-session returned ${sessionResp.status()} — check E2E_TEST_SESSION_SECRET and that BASE_URL is a local/preview server`);
  await browser.close();
  process.exit(1);
}
const cookies = await setupCtx.cookies();
info(`session minted, cookies: ${cookies.map(c => c.name).join(', ')}`);
await setupCtx.close();

// ── 2. Probe each viewport width ─────────────────────────────────────────────
for (const width of WIDTHS) {
  console.log(`\n── ${width}px ──────────────────────────────────────────────`);

  const ctx = await browser.newContext({
    viewport: { width, height: 900 },
    extraHTTPHeaders: {},
  });
  // Re-apply the session cookie we minted
  const cookieJar = await (async () => {
    const prev = await chromium.launch().then(async b => {
      const c = await b.newContext({ viewport: { width: 1440, height: 900 } });
      const p = await c.newPage();
      await p.goto(`${BASE_URL}/api/test-session?secret=${encodeURIComponent(SECRET)}&identity=${IDENTITY}`, { waitUntil: 'load' });
      const ck = await c.cookies();
      await b.close();
      return ck;
    });
    return prev;
  })();
  await ctx.addCookies(cookieJar.map(c => c.domain ? c : { ...c, url: BASE_URL }));

  const page = await ctx.newPage();
  await page.goto(`${BASE_URL}/dashboard?view=wallets`, {
    waitUntil: 'networkidle',
    timeout: 20_000,
  });
  await page.waitForSelector('.v2-right', { timeout: 20000 });
  await page.waitForTimeout(500);

  const probe = await page.evaluate((w) => {
    const aside = document.querySelector('.v2-right');
    if (!aside) return { error: '.v2-right not found' };
    const asideStyle = window.getComputedStyle(aside);
    const asideRect = aside.getBoundingClientRect();

    const child = aside.firstElementChild;
    const childStyle = child ? window.getComputedStyle(child) : null;

    // Gather all .card elements inside the aside
    const cards = Array.from(aside.querySelectorAll('.card'));
    const cardRects = cards.map(c => {
      const r = c.getBoundingClientRect();
      return { width: Math.round(r.width), height: Math.round(r.height), left: Math.round(r.left), top: Math.round(r.top) };
    });

    // Ghost-area probe: a point inside the aside's bounding box but in what WAS
    // the 2nd grid column (right 2/3) when the aside itself was a 3-col grid.
    // Use x = aside.left + aside.width * 0.50, y = aside.top + 40 (inside first row)
    const ghostX = asideRect.left + asideRect.width * 0.50;
    const ghostY = asideRect.top + 40;
    const hitEl = document.elementFromPoint(ghostX, ghostY);
    const hitInfo = hitEl ? `${hitEl.tagName}.${Array.from(hitEl.classList).join('.')}` : 'null';
    const hitIsAside = hitEl === aside;

    return {
      viewport: w,
      aside: {
        display: asideStyle.display,
        alignSelf: asideStyle.alignSelf,
        width: Math.round(asideRect.width),
        left: Math.round(asideRect.left),
      },
      child: child ? {
        display: childStyle.display,
        gridTemplateColumns: childStyle.gridTemplateColumns,
        pointerEvents: childStyle.pointerEvents,
        opacity: childStyle.opacity,
      } : null,
      cards: cardRects,
      ghostProbe: {
        x: Math.round(ghostX),
        y: Math.round(ghostY),
        hit: hitInfo,
        hitIsAside,
      },
    };
  }, width);

  if (probe.error) {
    fail(probe.error);
    failures++;
    await ctx.close();
    continue;
  }

  // ── aside display must be flex (or block), never grid ────────────────────
  if (width <= 1439) {
    if (probe.aside.display === 'grid') {
      fail(`aside is display:grid at ${width}px — ghost columns still present`);
      failures++;
    } else {
      pass(`aside display:${probe.aside.display} (not grid) at ${width}px`);
    }
  }

  // ── aside alignSelf must be start ─────────────────────────────────────────
  if (probe.aside.alignSelf !== 'start' && probe.aside.alignSelf !== 'flex-start') {
    fail(`aside alignSelf=${probe.aside.alignSelf} (want start) at ${width}px`);
    failures++;
  } else {
    pass(`aside alignSelf:${probe.aside.alignSelf} at ${width}px`);
  }

  // ── child div display (should be grid at 761-1439, block at ≤760) ─────────
  if (probe.child) {
    if (width > 760 && width <= 1439) {
      if (probe.child.display !== 'grid') {
        fail(`child div display:${probe.child.display} at ${width}px — want grid`);
        failures++;
      } else {
        pass(`child div display:grid, grid-template-columns: ${probe.child.gridTemplateColumns}`);
      }
    }
  }

  // ── card widths ───────────────────────────────────────────────────────────
  info(`aside width=${probe.aside.width}px, left=${probe.aside.left}px`);
  if (probe.cards.length > 0) {
    const widths = probe.cards.map(c => c.width);
    const avg = Math.round(widths.reduce((a, b) => a + b, 0) / widths.length);
    info(`${probe.cards.length} cards, widths: [${widths.join(', ')}], avg=${avg}px`);
    // At 761-1439px, each card should be roughly 1/3 or 1/2 of aside width, not full-width
    if (width > 760 && width <= 1439) {
      const maxAllowed = probe.aside.width * 0.75;
      const fullWidth = widths.filter(w2 => w2 > maxAllowed);
      if (fullWidth.length > 0) {
        fail(`${fullWidth.length} card(s) are full-width (>${Math.round(maxAllowed)}px) at ${width}px — multi-column layout not applied`);
        failures++;
      } else {
        pass(`cards are sub-full-width (${widths.join('/')}px) — multi-column layout active`);
      }
    }
  } else {
    info('no .card elements found (custodial session may have aside dimmed)');
  }

  // ── ghost-area probe ──────────────────────────────────────────────────────
  info(`ghost probe (${probe.ghostProbe.x},${probe.ghostProbe.y}): ${probe.ghostProbe.hit}`);
  if (probe.ghostProbe.hitIsAside) {
    fail(`elementFromPoint at ghost area returns aside.v2-right — ghost column still intercepts at ${width}px`);
    failures++;
  } else {
    pass(`elementFromPoint at ghost area returns ${probe.ghostProbe.hit} (not aside) — no ghost column`);
  }

  // ── custodial / EOA note ──────────────────────────────────────────────────
  if (probe.child && probe.child.pointerEvents === 'none') {
    if (IDENTITY === 'eoa') {
      fail(`child div has pointer-events:none with identity=eoa — custodialActive should be false`);
      failures++;
    } else {
      info('NOTE: child div has pointer-events:none (custodialActive=true for custodial session). Use identity=eoa (default) to test live click dispatch.');
    }
  } else if (probe.child) {
    pass(`child div pointer-events:${probe.child.pointerEvents} (not none) — clicks reach cards`);
  }

  await ctx.close();
}

await browser.close();

console.log(`\n${'─'.repeat(60)}`);
if (failures > 0) {
  console.error(`RESULT: ${failures} FAIL(s) — layout not fully fixed`);
  process.exit(1);
} else {
  console.log(`RESULT: all probes PASS`);
}
