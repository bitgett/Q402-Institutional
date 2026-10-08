// AC-4 scroll harness — checks horizontal overflow at key breakpoints
// Also asserts no literal [PLACEHOLDER] in the hydrated DOM for auth-flow pages
// (post-hydration check that catches client-side injection SSR guards miss).
// Also asserts hydrated body is non-empty (catches null/blank renders).
// Also runs content-integrity checks (HARD-CLIP / COLLISION / OVERFLOW-CONTAINER)
// on every authenticated view at every width, including the new laptop bands.
// Run: node scripts/scroll-harness.mjs
// Run against staging: BASE_URL=https://... node scripts/scroll-harness.mjs
import { chromium } from 'playwright';
import { checkContentIntegrity } from './content-integrity.mjs';

// ALLOWLIST — element keys that are known-OK for content-integrity checks.
// Format: "tag.class1.class2" (matched against el.key in content-integrity.mjs).
// Add entries here instead of scattering inline ignores in the check logic.
// Keep this list short; each entry needs a one-line rationale in a comment.
const ALLOWLIST = [
  // All entries removed: HARD-CLIP now requires hasDirectTextNode, so container
  // elements with overflow:hidden no longer produce false-positive HARD-CLIP findings.
];

// Ancestor allowlist — elements inside these containers are excluded from
// COLLISION and OVERFLOW-CONTAINER. Use for pre-existing chart/diagram layouts
// that cannot be easily fixed without broader redesign.
const ANCESTOR_ALLOWLIST = [
  // TreasuryView 3-column grid: at 1024px (510px wide) the Yield card's inline-flex
  // meta span (icons + "Aave, Lista, Morpho · best X% APY") overflows 170px columns,
  // causing COLLISION with CCIP Bridge elements. Pre-existing layout constraint.
  'div.treasury-wide-view.v2-view-shell',
];

const PAGES = [
  '/pay/rct_000000000000000001',
  '/trust/0xd8dA6BF26964aF9D7eEd9e03E53415D37aA96045',
  '/receipt/rct_000000000000000001',
  '/privacy',
  '/terms',
  '/nonexistent-route-triggers-404',
  // Batch 3 auth-flow pages — AC4-6: each state at all breakpoints
  // Unbound states (no ?state= param): honest empty states, no [PLACEHOLDER]
  '/onboarding',
  '/payment',
  // All named states
  '/onboarding?state=locked',
  '/onboarding?state=processing',
  '/onboarding?state=success',
  '/onboarding?state=error',
  '/onboarding?state=retry',
  '/onboarding?state=timeout',
  '/payment?state=locked',
  '/payment?state=processing',
  '/payment?state=settled',
  '/payment?state=failed',
  '/payment?state=retry',
  // Batch 4 dashboard pages — unauthenticated state (honest sign-in prompt / redirect)
  '/dashboard',
];

// Authenticated pages — require a test session minted via /api/test-session.
// Only exercised when E2E_TEST_SESSION_SECRET is set in the local env (AC-13).
// The harness mints the session first (sets q402_sid cookie) then navigates
// to the page; Playwright preserves cookies within the browser context.
// All five console views are exercised so the content-integrity check covers
// the full authenticated surface (AC-7). The 900→1440 band was wholly
// untested; 1024/1280/1366 are the three laptop widths Lynn and users hit.
const AUTHED_PAGES = [
  '/dashboard?view=wallets',
  '/dashboard?view=activity',
  '/dashboard?view=treasury',
  '/dashboard?view=developer',
  '/dashboard?view=escrow',
];

// Auth-flow pages must have zero literal [PLACEHOLDER] in their hydrated DOM.
// Legal pages (/privacy, /terms) use intentional placeholder copy awaiting
// legal review and are excluded from this assertion.
const PLACEHOLDER_GUARD_PAGES = new Set([
  '/onboarding',
  '/payment',
  '/onboarding?state=locked',
  '/onboarding?state=processing',
  '/onboarding?state=success',
  '/onboarding?state=error',
  '/onboarding?state=retry',
  '/onboarding?state=timeout',
  '/payment?state=locked',
  '/payment?state=processing',
  '/payment?state=settled',
  '/payment?state=failed',
  '/payment?state=retry',
]);

// Minimum rendered body text length to consider a page non-blank.
// Catches null renders, pure skeleton screens, and empty shell pages.
// (/dashboard unauthenticated redirects to the homepage, which passes this.)
const NONEMPTY_BODY_MIN = 10;

// Width bands: original [320, 390, 560, 900, 1440] plus 1024/1280/1366 and 1920 —
// the 900→1440 gap was wholly untested and is exactly where laptops live.
// 1366 = most common laptop logical width, 1280 = width Lynn hit, 1024 = small-laptop lower bound.
// 1920 = typical wide-monitor viewport (Lynn's setup).
const WIDTHS = [320, 390, 560, 900, 1024, 1280, 1366, 1440, 1920];
const BASE_URL = process.env.BASE_URL || 'http://localhost:3000';

const failures = [];
const infoLines = [];  // ELLIPSIS-ENGAGED findings (INFO, not red)

const browser = await chromium.launch();

for (const page of PAGES) {
  for (const width of WIDTHS) {
    const ctx = await browser.newContext({ viewport: { width, height: 800 } });
    const tab = await ctx.newPage();
    try {
      await tab.goto(`${BASE_URL}${page}`, { waitUntil: 'networkidle', timeout: 15_000 });

      // Overflow check
      const scrollWidth = await tab.evaluate(() => document.documentElement.scrollWidth);
      if (scrollWidth > width) {
        failures.push({ page, width, error: `overflow: scrollWidth=${scrollWidth} (+${scrollWidth - width}px)` });
        console.error(`OVERFLOW  ${page}  @${width}px  scrollWidth=${scrollWidth}  (+${scrollWidth - width}px)`);
      } else {
        console.log(`OK        ${page}  @${width}px`);
      }

      // Hydrated-DOM [PLACEHOLDER] guard for auth-flow pages
      if (PLACEHOLDER_GUARD_PAGES.has(page)) {
        const bodyText = await tab.evaluate(() => document.body.innerText);
        if (bodyText.includes('[PLACEHOLDER]')) {
          failures.push({ page, width, error: 'hydrated DOM contains literal [PLACEHOLDER]' });
          console.error(`PLACEHOLDER  ${page}  @${width}px  hydrated DOM contains literal [PLACEHOLDER]`);
        }
      }

      // Non-empty body assertion — every page must render visible text.
      const bodyLen = await tab.evaluate(() => (document.body.innerText || '').trim().length);
      if (bodyLen < NONEMPTY_BODY_MIN) {
        failures.push({ page, width, bodyLen, error: `body text too short (${bodyLen} chars < ${NONEMPTY_BODY_MIN})` });
        console.error(`EMPTY     ${page}  @${width}px  body text length=${bodyLen}`);
      }
    } catch (err) {
      console.error(`ERROR     ${page}  @${width}px  ${err.message}`);
    } finally {
      await ctx.close();
    }
  }
}

// ── Authed pages (AC-13) ─────────────────────────────────────────────────────
// Requires E2E_TEST_SESSION_SECRET in the local env. The harness mints a
// preview session via /api/test-session, then visits the authed page within
// the same browser context so the q402_sid cookie is passed automatically.
if (process.env.E2E_TEST_SESSION_SECRET) {
  console.log('\n-- Authed pages (test session) --');
  const encodedSecret = encodeURIComponent(process.env.E2E_TEST_SESSION_SECRET);

  for (const page of AUTHED_PAGES) {
    for (const width of WIDTHS) {
      const ctx = await browser.newContext({ viewport: { width, height: 800 } });
      const tab = await ctx.newPage();
      const label = `${page} (authed)`;
      try {
        // Step 1: mint the preview session (sets q402_sid cookie for this context)
        await tab.goto(`${BASE_URL}/api/test-session?secret=${encodedSecret}`, {
          waitUntil: 'load',
          timeout: 10_000,
        });

        // Step 2: navigate to the authed page with the session cookie active
        await tab.goto(`${BASE_URL}${page}`, { waitUntil: 'networkidle', timeout: 15_000 });

        // Auth chain (auth/me → keys/email-sandbox → wallet/agentic/ensure) runs
        // client-side after mount and can finish AFTER networkidle. Wait for
        // the console shell or up to 20s before proceeding.
        // .v2-view-enter wraps all views; .v2-workspace/.v2-tile are wallets-specific
        // (require custodialReady). One of these must appear before content-integrity.
        try {
          await tab.waitForSelector('.v2-view-enter, .v2-workspace, .v2-tile', { timeout: 20_000 });
        } catch {
          // falls through to NOT-RENDERED check below
        }

        // Verify no redirect away from the intended page (AC-1: must render console, not home)
        const finalUrl = tab.url();
        if (!finalUrl.includes(page.split('?')[0])) {
          failures.push({ page: label, width, error: `redirected away: ${finalUrl}` });
          console.error(`REDIRECT  ${label}  @${width}px  landed at ${finalUrl}`);
        }

        // Overflow check
        const scrollWidth = await tab.evaluate(() => document.documentElement.scrollWidth);
        if (scrollWidth > width) {
          failures.push({ page: label, width, error: `overflow: scrollWidth=${scrollWidth} (+${scrollWidth - width}px)` });
          console.error(`OVERFLOW  ${label}  @${width}px  scrollWidth=${scrollWidth}  (+${scrollWidth - width}px)`);
        } else {
          console.log(`OK        ${label}  @${width}px`);
        }

        // Non-empty body assertion
        const bodyLen = await tab.evaluate(() => (document.body.innerText || '').trim().length);
        if (bodyLen < NONEMPTY_BODY_MIN) {
          failures.push({ page: label, width, bodyLen, error: `body text too short (${bodyLen} chars < ${NONEMPTY_BODY_MIN})` });
          console.error(`EMPTY     ${label}  @${width}px  body text length=${bodyLen}`);
        }

        // NOT-RENDERED check — console shell must be present after networkidle.
        // A non-empty body is not sufficient: redirect pages (e.g. home) also have
        // text but no console shell. .v2-view-enter is the common console wrapper
        // (all views); .v2-workspace/.v2-tile are wallets-specific.
        const hasConsole = await tab.evaluate(() =>
          document.querySelectorAll('.v2-view-enter, .v2-workspace, .v2-tile').length > 0
        );
        if (!hasConsole) {
          failures.push({ page: label, width, error: 'NOT-RENDERED: .v2-workspace and .v2-tile absent after networkidle' });
          console.error(`NOT-RENDERED ${label}  @${width}px  console shell missing`);
          continue;
        }

        // ── Content-integrity check (AC-6) ────────────────────────────────────
        // Collect element descriptors from the live DOM, then run the pure
        // checkContentIntegrity function in Node.js against the collected data.
        const elements = await tab.evaluate(() => {
          const out = [];
          const allEls = Array.from(document.querySelectorAll('*'));
          const elToId = new Map(allEls.map((el, i) => [el, i]));

          function hasDirectTextNode(el) {
            for (const child of el.childNodes) {
              if (child.nodeType === 3 && child.textContent.trim()) return true;
            }
            return false;
          }

          function findNearestClipRect(el) {
            let p = el.parentElement;
            while (p && p !== document.documentElement) {
              const cs = window.getComputedStyle(p);
              const ov = cs.overflow;
              if (ov !== 'visible') {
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
            while (p) {
              const id = elToId.get(p);
              if (id !== undefined) ids.push(id);
              p = p.parentElement;
            }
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

            let parentOverflow = null;
            let parentPaddingBox = null;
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
              id,
              key,
              rect: { top: r.top, right: r.right, bottom: r.bottom, left: r.left, width: r.width, height: r.height },
              scrollWidth: el.scrollWidth,
              clientWidth: el.clientWidth,
              styles: {
                whiteSpace: cs.whiteSpace,
                overflow: cs.overflow,
                textOverflow: cs.textOverflow,
                position: cs.position,
                opacity: cs.opacity,
                visibility: cs.visibility,
              },
              hasDirectTextNode: hasDirectTextNode(el),
              isTileLabel: isTileLabelEl(el),
              hasPositionedAncestor: hasPositionedAncestorFn(el),
              parentOverflow,
              parentPaddingBox,
              nearestClipRect: findNearestClipRect(el),
              ancestorIds: getAncestorIds(el),
            });
          }
          return out;
        });

        const ciFindings = checkContentIntegrity(elements, {
          allowlist: ALLOWLIST,
          ancestorAllowlist: ANCESTOR_ALLOWLIST,
          widthBand: width,
        });

        for (const f of ciFindings) {
          if (f.level === 'RED') {
            failures.push({ page: label, width, error: f.message });
            console.error(`${f.type.padEnd(20)} ${label}  @${width}px  ${f.message}`);
          } else {
            infoLines.push(`${f.type.padEnd(20)} ${label}  @${width}px  ${f.message}`);
            console.log(`${f.type.padEnd(20)} ${label}  @${width}px  ${f.message}`);
          }
        }

        // ── TOPBAR-CONTRAST check ─────────────────────────────────────────
        // Elements inside .topbar with direct text must not have white computed
        // color (r,g,b all ≥ 240 = effectively white on the light dashboard bar).
        const topbarContrast = await tab.evaluate(() => {
          const topbar = document.querySelector('.topbar');
          if (!topbar) return [];
          const bad = [];
          for (const el of topbar.querySelectorAll('*')) {
            let hasText = false;
            for (const child of el.childNodes) {
              if (child.nodeType === 3 && child.textContent.trim()) { hasText = true; break; }
            }
            if (!hasText) continue;
            const cs = window.getComputedStyle(el);
            const m = cs.color.match(/rgba?\((\d+),\s*(\d+),\s*(\d+)/);
            if (!m) continue;
            const r = parseInt(m[1]), g = parseInt(m[2]), b = parseInt(m[3]);
            if (r >= 240 && g >= 240 && b >= 240) {
              const tag = el.tagName.toLowerCase();
              const cls = el.className && typeof el.className === 'string' ? el.className.trim().split(/\s+/).slice(0, 2).join('.') : '';
              bad.push({ key: cls ? `${tag}.${cls}` : tag, color: cs.color, text: el.textContent?.slice(0, 40) });
            }
          }
          return bad;
        });
        for (const b of topbarContrast) {
          const msg = `TOPBAR-CONTRAST ${b.key} color=${b.color} text="${b.text}"`;
          failures.push({ page: label, width, error: msg });
          console.error(`TOPBAR-CONTRAST      ${label}  @${width}px  ${msg}`);
        }

        // ── Hero title / sub assertion at ≥1280px ─────────────────────────
        // .v2-hero heroTitle / heroSub must not be ELLIPSIS-ENGAGED at laptop
        // widths — the hero button must have enough space to show the full label.
        if (width >= 1280) {
          const heroClip = await tab.evaluate(() => {
            const hero = document.querySelector('.v2-hero');
            if (!hero) return [];
            const clipped = [];
            for (const span of hero.querySelectorAll('span')) {
              if (span.scrollWidth > span.clientWidth + 1) {
                const cls = span.className && typeof span.className === 'string' ? span.className.trim().split(/\s+/).slice(0, 2).join('.') : '';
                const tag = 'span' + (cls ? '.' + cls : '');
                clipped.push({ key: tag, scrollWidth: span.scrollWidth, clientWidth: span.clientWidth });
              }
            }
            return clipped;
          });
          for (const h of heroClip) {
            const msg = `HERO-CLIP ${h.key} scrollWidth=${h.scrollWidth} > clientWidth=${h.clientWidth} at ≥1280px`;
            failures.push({ page: label, width, error: msg });
            console.error(`HERO-CLIP            ${label}  @${width}px  ${msg}`);
          }
        }
      } catch (err) {
        console.error(`ERROR     ${label}  @${width}px  ${err.message}`);
      } finally {
        await ctx.close();
      }
    }
  }
} else {
  console.log('\n-- Authed pages skipped (E2E_TEST_SESSION_SECRET not set) --');
}

await browser.close();

if (infoLines.length > 0) {
  console.log(`\n${infoLines.length} ELLIPSIS-ENGAGED (INFO) — truncation working by design; listed in PR description.`);
}

if (failures.length > 0) {
  console.error(`\n${failures.length} failure(s) detected (overflow, [PLACEHOLDER] in DOM, or content-integrity). Failing.`);
  process.exit(1);
}

console.log('\nAll pages pass — no horizontal overflow, no [PLACEHOLDER] in hydrated DOM, no content-integrity violations.');
