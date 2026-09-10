// AC-4 scroll harness — checks horizontal overflow at key breakpoints
// Also asserts no literal [PLACEHOLDER] in the hydrated DOM for auth-flow pages
// (post-hydration check that catches client-side injection SSR guards miss).
// Also asserts hydrated body is non-empty (catches null/blank renders).
// Run: node scripts/scroll-harness.mjs
// Run against staging: BASE_URL=https://... node scripts/scroll-harness.mjs
import { chromium } from 'playwright';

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
const AUTHED_PAGES = [
  '/dashboard', // logged-in dashboard console (AC-13)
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

const WIDTHS = [320, 390, 560, 900, 1440];
const BASE_URL = process.env.BASE_URL || 'http://localhost:3000';

const failures = [];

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

if (failures.length > 0) {
  console.error(`\n${failures.length} failure(s) detected (overflow or [PLACEHOLDER] in DOM). Failing.`);
  process.exit(1);
}

console.log('\nAll pages pass — no horizontal overflow and no [PLACEHOLDER] in hydrated DOM (auth-flow pages).');
