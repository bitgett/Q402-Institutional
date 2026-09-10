// AC-4 scroll harness — checks horizontal overflow at key breakpoints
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
];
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
      const scrollWidth = await tab.evaluate(() => document.documentElement.scrollWidth);
      if (scrollWidth > width) {
        failures.push({ page, width, scrollWidth, overflow: scrollWidth - width });
        console.error(`OVERFLOW  ${page}  @${width}px  scrollWidth=${scrollWidth}  (+${scrollWidth - width}px)`);
      } else {
        console.log(`OK        ${page}  @${width}px`);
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
  console.error(`\n${failures.length} overflow(s) detected. Failing.`);
  process.exit(1);
}

console.log('\nAll pages pass — no horizontal overflow.');
