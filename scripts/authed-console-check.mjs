// Authed-console instrument (AC-3/4/5/8/12, SCA-712) — standalone script in the
// same style as scroll-harness.mjs: plain `playwright` (already a dependency),
// no @playwright/test, no config file. The original spec-style assertions are
// preserved in scripts/authed-console-check.reference.ts for documentation.
//
// Usage: E2E_TEST_SESSION_SECRET=<secret> BASE_URL=http://localhost:3000 node scripts/authed-console-check.mjs
import { chromium } from 'playwright';

const BASE = process.env.BASE_URL || 'http://localhost:3000';
const SECRET = process.env.E2E_TEST_SESSION_SECRET;
if (!SECRET) { console.error('E2E_TEST_SESSION_SECRET required'); process.exit(1); }

const YELLOW = 'rgb(255, 218, 0)';
const VIEWS = ['wallets', 'activity', 'treasury', 'developer', 'escrow'];
const failures = [];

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

  // AC-3/AC-5: yellow census across interactive elements
  const yellowCount = await page.evaluate((Y) => {
    let n = 0;
    for (const el of document.querySelectorAll('a,button')) {
      const r = el.getBoundingClientRect();
      if (r.width < 8 || r.height < 8) continue;
      if (getComputedStyle(el).backgroundColor === Y) n++;
    }
    return n;
  }, YELLOW);
  const expected = view === 'wallets' ? 1 : 0;
  if (yellowCount !== expected)
    failures.push({ view, error: `yellow interactive count=${yellowCount}, expected ${expected}` });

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
  console.log(`checked ${view}: yellow=${yellowCount} bg=${bg} body=${bodyLen}ch`);
}

await browser.close();
if (failures.length) { console.error('FAILURES:', JSON.stringify(failures, null, 1)); process.exit(1); }
console.log('authed-console instrument: ALL PASS');
