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

// Approved focal yellow (#FFDA00). Expected: 1 on Wallets (Send hero), 0 on all others.
// RGB triple [R,G,B] — alpha-agnostic matching catches rgba(...) tints/glows too.
const YELLOW_APPROVED = [255, 218, 0];
// Banned yellow (#F5C518). Must be 0 everywhere.
const YELLOW_BANNED = [245, 197, 24];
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

  // AC-7: extended yellow census — all elements (img, svg, containers, interactive).
  // Two separate counts: approved (#FFDA00) and banned (#F5C518), reported per element tag+class.
  // Alpha-agnostic: matches rgb(R,G,B) AND rgba(R,G,B,A) by RGB triple so translucent
  // tints/glows/borders are caught — fixes the third gap of the same family.
  const census = await page.evaluate(({ approved, banned }) => {
    // Extract [R,G,B] from any rgb(...) or rgba(...) string; returns null if not a color.
    function rgbTriple(str) {
      const m = str.match(/rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)/);
      return m ? [+m[1], +m[2], +m[3]] : null;
    }
    function tripleEq(t, ref) { return t !== null && t[0] === ref[0] && t[1] === ref[1] && t[2] === ref[2]; }
    const PROPS = ['backgroundColor', 'fill', 'borderColor', 'color'];
    const approvedHits = [];
    const bannedHits = [];
    for (const el of document.querySelectorAll('*')) {
      const r = el.getBoundingClientRect();
      if (r.width < 4 || r.height < 4) continue;
      const cs = getComputedStyle(el);
      const tag = el.tagName.toLowerCase();
      const cls = el.className && typeof el.className === 'string' ? el.className.trim().split(/\s+/).slice(0, 3).join(' ') : '';
      for (const prop of PROPS) {
        const triple = rgbTriple(cs[prop]);
        if (tripleEq(triple, approved)) { approvedHits.push({ tag, cls, prop }); break; }
        if (tripleEq(triple, banned))   { bannedHits.push({ tag, cls, prop }); break; }
      }
    }
    return { approvedHits, bannedHits };
  }, { approved: YELLOW_APPROVED, banned: YELLOW_BANNED });

  const approvedCount = census.approvedHits.length;
  const bannedCount   = census.bannedHits.length;

  const expected = view === 'wallets' ? 1 : 0;
  if (approvedCount !== expected)
    failures.push({ view, error: `approved-yellow count=${approvedCount}, expected ${expected}`, hits: census.approvedHits });
  if (bannedCount !== 0)
    failures.push({ view, error: `banned-yellow count=${bannedCount} (must be 0)`, hits: census.bannedHits });

  console.log(`checked ${view}: approved-yellow=${approvedCount} banned-yellow=${bannedCount}` +
    (census.approvedHits.length ? ` [approved: ${census.approvedHits.map(h => `${h.tag}.${h.cls}`).join(', ')}]` : ''));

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
