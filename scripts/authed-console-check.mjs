// Authed-console instrument (AC-3/4/5/8/12, SCA-712) — standalone script in the
// same style as scroll-harness.mjs: plain `playwright` (already a dependency),
// no @playwright/test, no config file. The original spec-style assertions are
// preserved in scripts/authed-console-check.reference.ts for documentation.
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
  const elements = await page.evaluate(() => {
    const out = [];
    for (const el of document.querySelectorAll('*')) {
      const r = el.getBoundingClientRect();
      if (r.width < 4 || r.height < 4) continue;
      const cs = getComputedStyle(el);
      const tag = el.tagName.toLowerCase();
      const cls = el.className && typeof el.className === 'string'
        ? el.className.trim().split(/\s+/).slice(0, 3).join(' ') : '';
      // Collect every computed property that could carry an RGB value.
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

  // Classify in Node.js using the imported color-match module (alpha-insensitive RGB triple match).
  const approvedHits = [];
  const bannedHits = [];
  for (const { tag, cls, vals } of elements) {
    for (const [prop, val] of Object.entries(vals)) {
      const kind = classifyColor(val);
      if (kind === 'approved') { approvedHits.push({ tag, cls, prop }); break; }
      if (kind === 'banned')   { bannedHits.push({ tag, cls, prop }); break; }
    }
  }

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
}

await browser.close();
if (failures.length) { console.error('FAILURES:', JSON.stringify(failures, null, 1)); process.exit(1); }
console.log('authed-console instrument: ALL PASS');
