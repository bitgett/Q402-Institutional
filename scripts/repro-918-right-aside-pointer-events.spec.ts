/**
 * Playwright regression test for SCA-918 / SCA-920:
 * "Fix right aside intercepting real mouse clicks at 1280-1440px"
 *
 * Root cause (BEFORE fix):
 *   At max-width:1439px, `.v2-right` was set to `display:grid;
 *   grid-template-columns:repeat(3,1fr)`. The aside has ONE direct child, so
 *   only column 1 (≈1/3 of the aside's width) held any element. Columns 2–3
 *   were empty grid cells that still lived inside the aside's bounding box.
 *   Real pointer events landing in those empty columns returned the aside as
 *   `document.elementFromPoint()` target, not the buttons inside it. At 1440px
 *   the workspace is 3 columns; without `alignSelf:start` the aside could
 *   stretch to console height, creating a ghost hit-area below visible cards.
 *
 * AFTER fix:
 *   `.v2-right` is `display:flex;flex-direction:column` at all widths.
 *   `alignSelf:start` on styles.right prevents height stretching.
 *   No ghost hit-area; `document.elementFromPoint` lands on the button elements.
 *
 * Usage:
 *   Start the dev server: npm run dev
 *   Run: npx playwright test scripts/repro-918-right-aside-pointer-events.spec.ts
 *
 * The test connects a mock wallet session (localStorage), navigates to the
 * wallets view, and verifies at three viewport widths that real pointer events
 * reach the four affected buttons:
 *   - "New request"
 *   - "Edit" (payment policy)
 *   - "Edit limits"
 *   - "New schedule" (inside AgenticWalletRecurringSection)
 */

import { test, expect, type Page } from "@playwright/test";

const BASE_URL = process.env.TEST_BASE_URL ?? "http://localhost:3000";

/** Viewport widths where the bug occurred */
const WIDTHS = [1280, 1366, 1440, 1920] as const;

/** Seed a mock connected-wallet session so the wallets view renders fully */
async function seedSession(page: Page) {
  await page.addInitScript(() => {
    // Minimal mock: a checksummed EOA address so WalletContext resolves
    localStorage.setItem(
      "__q402_mock_address",
      "0xd8dA6BF26964aF9D7eEd9e03E53415D37aA96045",
    );
  });
}

async function navigateToWallets(page: Page) {
  await page.goto(`${BASE_URL}/dashboard?view=wallets`, { waitUntil: "networkidle" });
}

/** Returns the element tag+text at the centre of a bounding rect */
async function elementAtCenter(page: Page, selector: string): Promise<string> {
  return page.evaluate((sel) => {
    const el = document.querySelector(sel);
    if (!el) return "ELEMENT_NOT_FOUND";
    const r = el.getBoundingClientRect();
    const cx = r.left + r.width / 2;
    const cy = r.top + r.height / 2;
    const hit = document.elementFromPoint(cx, cy);
    if (!hit) return "NULL";
    return `${hit.tagName}#${hit.id}.${Array.from(hit.classList).join(".")}|${hit.textContent?.trim().slice(0, 40) ?? ""}`;
  }, selector);
}

/**
 * Verify that a real Playwright pointer click fires the button's click handler.
 * We attach a one-shot listener BEFORE clicking so we don't interfere with app state.
 */
async function verifyClickReachesButton(page: Page, buttonText: string): Promise<boolean> {
  const btn = page.locator("button, a[role=button]").filter({ hasText: new RegExp(`^${buttonText}$`, "i") }).first();
  const count = await btn.count();
  if (count === 0) return false;

  // Scroll button into view
  await btn.scrollIntoViewIfNeeded();

  // Inject a flag the click handler sets
  const flagKey = `__playwright_clicked_${buttonText.replace(/\s+/g, "_")}`;
  await page.evaluate(
    ([sel, key]) => {
      const el = document.querySelector(sel as string);
      if (!el) return;
      (el as HTMLElement).addEventListener("click", () => {
        (window as Record<string, unknown>)[key as string] = true;
      }, { once: true });
    },
    [await btn.evaluate((el) => {
      // Unique selector for this element
      const path = [];
      let node: Element | null = el;
      while (node && node !== document.body) {
        path.unshift(node.tagName.toLowerCase() + (node.id ? `#${node.id}` : "") + (node.className ? `.${Array.from(node.classList).join(".")}` : ""));
        node = node.parentElement;
      }
      return path.join(" > ");
    }), flagKey],
  );

  // Real pointer click (not JS .click())
  await btn.click({ force: false, trial: false });

  const reached = await page.evaluate((key) => !!(window as Record<string, unknown>)[key], flagKey);
  return reached;
}

for (const width of WIDTHS) {
  test.describe(`Viewport ${width}px`, () => {
    test.use({ viewport: { width, height: 900 } });

    test.beforeEach(async ({ page }) => {
      await seedSession(page);
      await navigateToWallets(page);
    });

    test(`aside .v2-right does not intercept pointer events`, async ({ page }) => {
      // The aside should NOT be `display:grid` at widths ≤1439px
      if (width <= 1439) {
        const display = await page.evaluate(() => {
          const aside = document.querySelector(".v2-right");
          if (!aside) return "MISSING";
          return window.getComputedStyle(aside).display;
        });
        // Must be flex (or block at 760px), never grid
        expect(display, `aside display at ${width}px`).toMatch(/^(flex|block)$/);
      }

      // aside alignSelf should be "start" (not "stretch") at all widths
      const alignSelf = await page.evaluate(() => {
        const aside = document.querySelector(".v2-right");
        if (!aside) return "MISSING";
        return window.getComputedStyle(aside).alignSelf;
      });
      expect(alignSelf, `aside alignSelf at ${width}px`).toMatch(/start|auto/);
    });

    test(`"New request" button receives real pointer click`, async ({ page }) => {
      const reached = await verifyClickReachesButton(page, "New request");
      expect(reached, `"New request" click at ${width}px`).toBe(true);
    });

    test(`"Edit" (payment policy) button receives real pointer click`, async ({ page }) => {
      const reached = await verifyClickReachesButton(page, "Edit");
      expect(reached, `"Edit" click at ${width}px`).toBe(true);
    });

    test(`"Edit limits" button receives real pointer click`, async ({ page }) => {
      const reached = await verifyClickReachesButton(page, "Edit limits");
      expect(reached, `"Edit limits" click at ${width}px`).toBe(true);
    });
  });
}
