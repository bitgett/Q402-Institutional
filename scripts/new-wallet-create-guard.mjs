/**
 * AC-1 / AC-5 guard — verifies that clicking "+ New wallet" never fires
 * POST /api/wallet/agentic before the user explicitly confirms in the dialog.
 *
 * Proves:
 *   AC-1: click "+ New wallet" → 0 POST requests
 *   AC-5: click Cancel in dialog → 0 POST requests
 *
 * Run against Vercel Preview:
 *   BASE_URL=https://<preview>.vercel.app \
 *   E2E_TEST_SESSION_SECRET=<secret> \
 *   node scripts/new-wallet-create-guard.mjs
 *
 * Run against local dev server:
 *   BASE_URL=http://localhost:3000 \
 *   E2E_TEST_SESSION_SECRET=<secret> \
 *   node scripts/new-wallet-create-guard.mjs
 */
import { chromium } from 'playwright';

const BASE_URL = process.env.BASE_URL || 'http://localhost:3000';
const SECRET   = process.env.E2E_TEST_SESSION_SECRET;
if (!SECRET) {
  console.error('E2E_TEST_SESSION_SECRET is required');
  process.exit(1);
}

const WIDTH    = 1440;
const HEIGHT   = 900;
const FAILURES = [];
let   TOTAL    = 0;

function pass(label) {
  TOTAL++;
  console.log(`  PASS  ${label}`);
}
function fail(label, detail = '') {
  TOTAL++;
  FAILURES.push({ label, detail });
  console.error(`  FAIL  ${label}${detail ? ` — ${detail}` : ''}`);
}

const browser = await chromium.launch();
const ctx = await browser.newContext({ viewport: { width: WIDTH, height: HEIGHT } });
const page = await ctx.newPage();

// ── 1. Mint test session ────────────────────────────────────────────────────
console.log(`\n[setup] minting test session at ${BASE_URL}`);
const encodedSecret = encodeURIComponent(SECRET);
await page.goto(`${BASE_URL}/api/test-session?secret=${encodedSecret}`, {
  waitUntil: 'load',
  timeout: 10_000,
});
console.log('[setup] session minted');

// ── 2. Set up request counter for POST /api/wallet/agentic ─────────────────
let postCount = 0;
await page.route('**/api/wallet/agentic', (route) => {
  const req = route.request();
  if (req.method() === 'POST') {
    postCount++;
    console.log(`  [intercept] POST /api/wallet/agentic intercepted (count=${postCount})`);
  }
  // Continue the request normally so success path can also be tested.
  route.continue();
});

// ── 3. Navigate to Wallets view ─────────────────────────────────────────────
console.log('\n[nav] /dashboard?view=wallets');
await page.goto(`${BASE_URL}/dashboard?view=wallets`, {
  waitUntil: 'networkidle',
  timeout: 20_000,
});

// Wait for the wallet rail to settle (auth chain can run after networkidle).
try {
  await page.waitForSelector('.v2-workspace, .v2-view-enter, [title="Create a new Agent Wallet"]', {
    timeout: 20_000,
  });
} catch {
  console.warn('[nav] selector not found within 20s — continuing anyway');
}

// ── AC-1: click "+ New wallet", expect 0 POST requests ────────────────────
console.log('\n[AC-1] clicking "+ New wallet" button');
const newWalletBtn = page.getByTitle('Create a new Agent Wallet');

// Check button is present and enabled
const btnCount = await newWalletBtn.count();
if (btnCount === 0) {
  fail('AC-1 button present', 'button with title "Create a new Agent Wallet" not found — may be disabled or hidden');
} else {
  // Click the button
  const before = postCount;
  await newWalletBtn.click({ timeout: 5_000 }).catch((e) => {
    fail('AC-1 button clickable', e.message);
  });

  // Give any in-flight request 500ms to register
  await page.waitForTimeout(500);
  const after = postCount;

  if (after === before) {
    pass(`AC-1 click "+ New wallet" fired 0 POST /api/wallet/agentic (count=${after})`);
  } else {
    fail(`AC-1 click "+ New wallet" fired POST immediately`, `expected 0, got ${after - before}`);
  }

  // ── Verify dialog appeared via Cancel button ─────────────────────────────
  const cancelBtn = page.getByRole('button', { name: /cancel/i });
  const cancelVisible = await cancelBtn.count() > 0;
  if (cancelVisible) {
    pass('AC-1 dialog opened (Cancel button visible)');
  } else {
    fail('AC-1 dialog opened', 'Cancel button not found after clicking "+ New wallet"');
  }

  // ── AC-5: click Cancel, expect still 0 new POST requests ─────────────────
  console.log('\n[AC-5] clicking Cancel');
  const beforeCancel = postCount;
  if (cancelVisible) {
    await cancelBtn.click({ timeout: 3_000 });
    await page.waitForTimeout(300);
    const afterCancel = postCount;
    if (afterCancel === beforeCancel) {
      pass(`AC-5 Cancel fired 0 POST /api/wallet/agentic (total count=${afterCancel})`);
    } else {
      fail('AC-5 Cancel fired unexpected POST', `expected 0 new, got ${afterCancel - beforeCancel}`);
    }

    // Verify dialog is gone
    const cancelGone = await cancelBtn.count() === 0;
    if (cancelGone) {
      pass('AC-5 dialog closed after Cancel');
    } else {
      fail('AC-5 dialog still visible after Cancel');
    }
  } else {
    fail('AC-5 skipped — Cancel button was not visible');
  }
}

await ctx.close();
await browser.close();

// ── Summary ────────────────────────────────────────────────────────────────
console.log(`\n── Summary ──────────────────────────────────────────────────`);
console.log(`Total POST /api/wallet/agentic requests during AC-1/AC-5: ${postCount}`);
console.log(`Tests: ${TOTAL - FAILURES.length}/${TOTAL} passed`);
if (FAILURES.length > 0) {
  console.error('\nFailed:');
  for (const f of FAILURES) {
    console.error(`  ✗ ${f.label}${f.detail ? ': ' + f.detail : ''}`);
  }
  process.exit(1);
} else {
  console.log('\n✓ All AC-1/AC-5 assertions passed — POST guard confirmed.');
  process.exit(0);
}
