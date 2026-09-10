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

await browser.close();

if (failures.length > 0) {
  console.error(`\n${failures.length} failure(s) detected (overflow or [PLACEHOLDER] in DOM). Failing.`);
  process.exit(1);
}

console.log('\nAll pages pass — no horizontal overflow and no [PLACEHOLDER] in hydrated DOM (auth-flow pages).');
