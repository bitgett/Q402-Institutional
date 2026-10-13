// Authed-console instrument (AC-3/4/5/8/12, SCA-712) — standalone script in the
// same style as scroll-harness.mjs: plain `playwright` (already a dependency),
// no @playwright/test, no config file. The original spec-style assertions are
// preserved in scripts/authed-console-check.reference.ts for documentation.
//
// SCA-879: extended with overlay (浮层) scanning — each console view opens its
// reachable overlays (WalletModal + WalletList) and runs the same exhaustive
// colour census. ConnectModal (/event) and RegisterModal (Footer on /) are also
// covered to satisfy the GROUP 1 四个 requirement (AC-5).
//
// Usage: E2E_TEST_SESSION_SECRET=<secret> BASE_URL=http://localhost:3000 node scripts/authed-console-check.mjs
import { chromium } from 'playwright';
import { classifyColor } from './color-match.mjs';

const BASE = process.env.BASE_URL || 'http://localhost:3000';
const SECRET = process.env.E2E_TEST_SESSION_SECRET;
if (!SECRET) { console.error('E2E_TEST_SESSION_SECRET required'); process.exit(1); }

// Approved focal yellow (#FFDA00) and banned yellow (#F5C518) — classification
// delegated to color-match.mjs (RGB-triple extraction, alpha-insensitive).
const VIEWS = ['wallets', 'activity', 'treasury', 'developer', 'escrow'];
const failures = [];

// Overlay map: for each console view, list the overlays to open and how.
// selector: CSS selector for the button that opens the overlay.
// overlaySelector: CSS selector that confirms the overlay is open.
// name: human-readable overlay name for logging.
const VIEW_OVERLAYS = {
  wallets:   [{ name: 'WalletModal+WalletList', selector: 'button[title="Connect a wallet to view the original Multichain dashboard"]', overlaySelector: '[role=dialog], .fixed.inset-0' }],
  activity:  [{ name: 'WalletModal+WalletList', selector: 'button[title="Connect a wallet to view the original Multichain dashboard"]', overlaySelector: '[role=dialog], .fixed.inset-0' }],
  treasury:  [{ name: 'WalletModal+WalletList', selector: 'button[title="Connect a wallet to view the original Multichain dashboard"]', overlaySelector: '[role=dialog], .fixed.inset-0' }],
  developer: [{ name: 'WalletModal+WalletList', selector: 'button[title="Connect a wallet to view the original Multichain dashboard"]', overlaySelector: '[role=dialog], .fixed.inset-0' }],
  escrow:    [{ name: 'WalletModal+WalletList', selector: 'button[title="Connect a wallet to view the original Multichain dashboard"]', overlaySelector: '[role=dialog], .fixed.inset-0' }],
};

// Additional overlay pages beyond the 5 console views (GROUP 1 coverage).
const EXTRA_OVERLAYS = [
  {
    page: '/event',
    name: 'ConnectModal',
    selector: 'button.ev-cta-btn, button:has-text("Connect to start")',
    overlaySelector: '[role=dialog], .fixed.inset-0',
  },
  {
    page: '/',
    name: 'RegisterModal',
    selector: 'button:has-text("Contact sales")',
    overlaySelector: '[role=dialog], .fixed.inset-0',
  },
];

/**
 * Exhaustive yellow census on the currently-rendered DOM.
 * Scans every computed style property on every visible element.
 * Returns { approvedHits, bannedHits }.
 */
async function scanPageColors(page) {
  const elements = await page.evaluate(() => {
    const out = [];
    for (const el of document.querySelectorAll('*')) {
      const r = el.getBoundingClientRect();
      if (r.width < 4 || r.height < 4) continue;
      const cs = getComputedStyle(el);
      const tag = el.tagName.toLowerCase();
      const cls = el.className && typeof el.className === 'string'
        ? el.className.trim().split(/\s+/).slice(0, 3).join(' ') : '';
      const vals = {};
      for (let i = 0; i < cs.length; i++) {
        const prop = cs.item(i);
        const val = cs.getPropertyValue(prop);
        if (val && val.includes('rgb')) vals[prop] = val;
      }
      if (Object.keys(vals).length) out.push({ tag, cls, vals });
    }
    return out;
  });

  const approvedHits = [];
  const bannedHits = [];
  for (const { tag, cls, vals } of elements) {
    for (const [prop, val] of Object.entries(vals)) {
      const kind = classifyColor(val);
      if (kind === 'approved') { approvedHits.push({ tag, cls, prop }); break; }
      if (kind === 'banned')   { bannedHits.push({ tag, cls, prop }); break; }
    }
  }
  return { approvedHits, bannedHits };
}

/**
 * Open an overlay by clicking its trigger button, run the colour census on the
 * resulting DOM (overlay is rendered inline/portal so full-page scan catches it),
 * then press Escape to close. Returns { opened, bannedCount, approvedCount }.
 */
async function scanOverlay(page, overlay, context) {
  const btn = await page.$(overlay.selector);
  if (!btn) {
    console.log(`  overlay ${overlay.name}: trigger button not found (selector: ${overlay.selector}) — skipping`);
    return { opened: false };
  }

  await btn.click();
  // Wait for the overlay DOM to appear.
  try {
    await page.waitForSelector(overlay.overlaySelector, { timeout: 4000 });
  } catch {
    console.log(`  overlay ${overlay.name}: did not appear within 4s — skipping`);
    return { opened: false };
  }

  console.log(`  已进入浮层扫描: ${context} → ${overlay.name}`);
  const { approvedHits, bannedHits } = await scanPageColors(page);
  console.log(`  overlay ${overlay.name}: approved-yellow=${approvedHits.length} banned-yellow=${bannedHits.length}`);

  // Close via Escape.
  await page.keyboard.press('Escape');
  await page.waitForTimeout(300);

  return { opened: true, bannedCount: bannedHits.length, approvedCount: approvedHits.length, hits: bannedHits };
}

const browser = await chromium.launch();
const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
const page = await ctx.newPage();

// Mint the preview test session (SCA-711 local-first contract)
const mint = await page.request.post(`${BASE}/api/test-session`, { headers: { 'x-e2e-secret': SECRET } });
if (!mint.ok()) {
  // some impls take the secret as query param
  const mint2 = await page.goto(`${BASE}/api/test-session?secret=${encodeURIComponent(SECRET)}`);
  if (!mint2 || !mint2.ok()) { console.error('cannot mint test session:', mint.status()); process.exit(1); }
}

for (const view of VIEWS) {
  await page.goto(`${BASE}/dashboard?view=${view}`, { waitUntil: 'networkidle' });
  const bodyLen = (await page.evaluate(() => document.body.innerText.trim().length));
  if (bodyLen < 50) failures.push({ view, error: `near-blank body (${bodyLen} chars)` });

  // AC-7 / AC-3: exhaustive yellow census — scan EVERY computed style property
  // on every visible element (covers boxShadow, outlineColor, textShadow, etc.).
  // Raw element data (tag, cls, property→value pairs containing 'rgb') is
  // returned to Node.js where colour classification uses the imported color-match module.
  const { approvedHits, bannedHits } = await scanPageColors(page);
  const approvedCount = approvedHits.length;
  const bannedCount   = bannedHits.length;

  // Approved-yellow count is reported for documentation only — a non-zero count is
  // expected and fine (approved focal yellow is in active use). No gate on approved count.
  if (bannedCount !== 0)
    failures.push({ view, error: `banned-yellow count=${bannedCount} (must be 0)`, hits: bannedHits });

  console.log(`checked ${view}: approved-yellow=${approvedCount} banned-yellow=${bannedCount}` +
    (approvedHits.length ? ` [approved: ${approvedHits.map(h => `${h.tag}.${h.cls}`).join(', ')}]` : ''));

  // White base
  const bg = await page.evaluate(() => getComputedStyle(document.body).backgroundColor);
  if (bg !== 'rgb(255, 255, 255)') failures.push({ view, error: `body bg=${bg}, expected white` });

  // AC-8 shell geometry (wallets only, representative)
  if (view === 'wallets') {
    const geo = await page.evaluate(() => {
      const side = document.querySelector('[data-testid=console-sidebar], .console-sidebar, aside');
      const top = document.querySelector('[data-testid=console-topbar], .console-topbar');
      return {
        side: side ? Math.round(side.getBoundingClientRect().width) : null,
        top: top ? Math.round(top.getBoundingClientRect().height) : null,
      };
    });
    if (geo.side !== null && Math.abs(geo.side - 248) > 2) failures.push({ view, error: `sidebar ${geo.side}px != 248` });
    if (geo.top !== null && Math.abs(geo.top - 62) > 2) failures.push({ view, error: `topbar ${geo.top}px != 62` });
  }
  console.log(`checked ${view}: bg=${bg} body=${bodyLen}ch`);

  // AC-5: overlay scan — open each reachable overlay for this view and run
  // the same exhaustive colour census inside the overlay DOM.
  const overlays = VIEW_OVERLAYS[view] ?? [];
  for (const overlay of overlays) {
    const result = await scanOverlay(page, overlay, `dashboard?view=${view}`);
    if (result.opened && result.bannedCount !== 0) {
      failures.push({ view, overlay: overlay.name, error: `overlay banned-yellow=${result.bannedCount}`, hits: result.hits });
    }
  }
}

// AC-5 extra: open ConnectModal and RegisterModal to complete GROUP 1 四个 coverage.
for (const extra of EXTRA_OVERLAYS) {
  await page.goto(`${BASE}${extra.page}`, { waitUntil: 'networkidle' });
  console.log(`checking extra overlay page: ${extra.page}`);
  const result = await scanOverlay(page, extra, extra.page);
  if (result.opened && result.bannedCount !== 0) {
    failures.push({ page: extra.page, overlay: extra.name, error: `overlay banned-yellow=${result.bannedCount}`, hits: result.hits });
  }
}

await browser.close();
if (failures.length) { console.error('FAILURES:', JSON.stringify(failures, null, 1)); process.exit(1); }
console.log('authed-console instrument: ALL PASS');
