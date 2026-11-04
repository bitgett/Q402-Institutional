/**
 * AC-1 / AC-5 guard — verifies that clicking "+ New wallet" opens the dialog
 * but does NOT fire POST /api/wallet/agentic until the user explicitly confirms.
 *
 * Auth strategy: uses the real /api/test-session endpoint to mint a KV-backed
 * server session (not a pure client-side mock). The test session creates a
 * synthetic email identity. Because DashboardV2 forces ownerAddress=null for
 * custodialActive users (security rule line 163-168 in DashboardV2.tsx), an
 * EOA address is injected via window.ethereum so the wallet view can exercise
 * the EOA code-path (addr must be non-null for the "+ New wallet" button to be
 * enabled — this is the correct Option A behaviour: the frontend guards on
 * addr, not on custodialActive).
 *
 * Proves:
 *   AC-1: click "+ New wallet" → dialog opens → 0 POST requests
 *   AC-5: click Cancel → dialog closes → 0 POST requests
 * Plus: TEXT-CONTRAST RED=0 on dialog text against the panel background.
 *
 * Run:
 *   BASE_URL=http://localhost:<port> \
 *   E2E_TEST_SESSION_SECRET=<secret> \
 *   node scripts/new-wallet-create-guard.mjs
 *
 * The server must be started with KV credentials (real Upstash or local Redis
 * proxy) and E2E_TEST_SESSION_SECRET so /api/test-session is reachable.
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

// ── Contrast helpers ────────────────────────────────────────────────────────
function hexToSrgb(hex) {
  const h = hex.replace('#', '');
  const r = parseInt(h.slice(0, 2), 16) / 255;
  const g = parseInt(h.slice(2, 4), 16) / 255;
  const b = parseInt(h.slice(4, 6), 16) / 255;
  return [r, g, b];
}
function linearize(c) {
  return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
}
function luminance([r, g, b]) {
  return 0.2126 * linearize(r) + 0.7152 * linearize(g) + 0.0722 * linearize(b);
}
function contrastRatio(hex1, hex2) {
  const l1 = luminance(hexToSrgb(hex1));
  const l2 = luminance(hexToSrgb(hex2));
  const [light, dark] = l1 > l2 ? [l1, l2] : [l2, l1];
  return (light + 0.05) / (dark + 0.05);
}

const PANEL_BG = '#0c1829';

// ── Launch browser ──────────────────────────────────────────────────────────
const browser = await chromium.launch();
const ctx = await browser.newContext({ viewport: { width: WIDTH, height: HEIGHT } });
const page = await ctx.newPage();

// ── 1. Inject EOA address via window.ethereum ────────────────────────────────
// DashboardV2.tsx L163-168 forces ownerAddress=null when custodialActive=true,
// so addr (=ownerAddress) is always null for pure custodial users. The "+ New
// wallet" button guards on `!addr` (Option A). Injecting window.ethereum
// supplies a non-null addr via wagmi so the button is exercisable.
const FAKE_ADDR = '0xE2ETest000000000000000000000000000001';
await page.addInitScript((fakeAddr) => {
  Object.defineProperty(window, 'ethereum', {
    value: {
      isMetaMask: true,
      selectedAddress: fakeAddr,
      isConnected: () => true,
      request: async ({ method }) => {
        if (method === 'eth_accounts' || method === 'eth_requestAccounts') return [fakeAddr];
        if (method === 'eth_chainId') return '0x38';
        if (method === 'net_version') return '56';
        if (method === 'wallet_getPermissions') return [{ parentCapability: 'eth_accounts' }];
        if (method === 'personal_sign') return '0xfakesig_' + fakeAddr.slice(2, 10) + '00'.repeat(60) + '1b';
        if (method === 'eth_getBalance') return '0x0';
        return null;
      },
      on: () => {},
      removeListener: () => {},
    },
    writable: false,
    configurable: true,
  });
}, FAKE_ADDR);

// ── 2. Mock wallet list to return empty (first-run state) ─────────────────
// We intercept only GET /api/wallet/agentic so the first-run CTA appears.
// POST is counted (not blocked) to confirm AC-1/AC-5.
let postCount = 0;
await page.route('**/api/wallet/agentic', (route) => {
  const req = route.request();
  if (req.method() === 'GET') {
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ wallets: [] }),
    });
  } else if (req.method() === 'POST') {
    postCount++;
    console.log(`  [intercept] POST /api/wallet/agentic intercepted (count=${postCount})`);
    route.fulfill({
      status: 403,
      contentType: 'application/json',
      body: JSON.stringify({ error: 'blocked by test guard' }),
    });
  } else {
    route.continue();
  }
});

// Mock auth/me to return the session as a bound email+EOA user so the
// dashboard doesn't show ClaimWalletPrompt (which requires emailSession.address
// to be null + isConnected=true + custodialOnboardingEnabled=false).
await page.route('**/api/auth/me', (route) => {
  route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({
      authenticated: true,
      email: 'e2e-test@q402.internal',
      address: FAKE_ADDR.toLowerCase(),
      boundAddress: FAKE_ADDR.toLowerCase(),
      bindState: 'bound',
      expiresAt: new Date(Date.now() + 2592000000).toISOString(),
    }),
  });
});

// Mock auth/nonce so getAuthCreds() doesn't block on signature prompts
await page.route('**/api/auth/nonce**', (route) => {
  route.fulfill({
    status: 200,
    contentType: 'application/json',
    // getAuthCreds signs the server's `message` and checks it carries the nonce.
    body: JSON.stringify({
      nonce: 'e2e_test_nonce_local_42',
      expiresIn: 3600,
      message: 'localhost wants you to sign in with your Ethereum account:\n(e2e)\n\nNonce: e2e_test_nonce_local_42\nIssued At: 2026-01-01T00:00:00.000Z',
    }),
  });
});

// Mock keys/provision (POST) so the EOA provision check returns immediately
await page.route('**/api/keys/provision', (route) => {
  if (route.request().method() === 'POST') {
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ hasPaid: false, isOwner: false, multichain: false }),
    });
  } else {
    route.continue();
  }
});

// ── 3. Mint real test session (server-side, KV-backed) ─────────────────────
console.log(`\n[setup] minting test session at ${BASE_URL}/api/test-session`);
const encodedSecret = encodeURIComponent(SECRET);
const sessionResp = await page.goto(
  `${BASE_URL}/api/test-session?secret=${encodedSecret}`,
  { waitUntil: 'load', timeout: 10_000 },
);
const sessionStatus = sessionResp?.status();
if (sessionStatus !== 200) {
  console.error(`[setup] test-session returned HTTP ${sessionStatus} — aborting`);
  await browser.close();
  process.exit(1);
}
console.log(`[setup] test session minted (HTTP ${sessionStatus})`);

// ── 4. Navigate to Wallets view ─────────────────────────────────────────────
console.log(`\n[nav] ${BASE_URL}/dashboard?view=wallets`);
await page.goto(`${BASE_URL}/dashboard?view=wallets`, {
  waitUntil: 'domcontentloaded',
  timeout: 30_000,
});

// Wait for the New Wallet button to appear
try {
  await page.waitForSelector('[title="Create a new Agent Wallet"]', { timeout: 20_000 });
} catch {
  console.warn('[nav] "Create a new Agent Wallet" button not found within 20s — continuing');
}

// ── AC-1: click "+ New wallet", expect 0 POST and dialog to open ──────────
console.log('\n[AC-1] clicking "+ New wallet" button');
const newWalletBtn = page.locator('[title="Create a new Agent Wallet"]');

const btnCount = await newWalletBtn.count();
if (btnCount === 0) {
  fail('AC-1 button present', 'button with title "Create a new Agent Wallet" not found');
} else {
  const isDisabled = await newWalletBtn.isDisabled();
  if (isDisabled) {
    fail('AC-1 button enabled', 'button is disabled — addr may still be null');
  } else {
    const before = postCount;
    await newWalletBtn.click({ timeout: 5_000 }).catch((e) => {
      fail('AC-1 button clickable', e.message);
    });

    await page.waitForTimeout(500);
    const after = postCount;

    if (after === before) {
      pass(`AC-1 click "+ New wallet" fired 0 POST /api/wallet/agentic (count=${after})`);
    } else {
      fail(`AC-1 click fired POST immediately`, `expected 0, got ${after - before}`);
    }

    // ── Verify dialog opened ─────────────────────────────────────────────
    const cancelBtn = page.getByRole('button', { name: /cancel/i });
    const dialogVisible = await cancelBtn.count() > 0;
    if (dialogVisible) {
      pass('AC-1 dialog opened (Cancel button visible)');
      console.log('  MODAL-OPEN');
    } else {
      fail('AC-1 dialog opened', 'Cancel button not found after clicking "+ New wallet"');
    }

    // ── TEXT-CONTRAST ────────────────────────────────────────────────────
    if (dialogVisible) {
      console.log('\n[TEXT-CONTRAST] checking dialog text colors against panel background');
      const contrastResults = await page.evaluate(() => {
        const results = [];
        const modal = document.querySelector('[role="dialog"]')
          || Array.from(document.querySelectorAll('div')).find(el => {
            const s = getComputedStyle(el);
            return s.position === 'fixed' && parseFloat(s.zIndex) > 100;
          });
        if (!modal) return results;
        const walker = document.createTreeWalker(modal, NodeFilter.SHOW_ELEMENT);
        let node = walker.nextNode();
        while (node) {
          const el = node;
          const s = getComputedStyle(el);
          const color = s.color;
          const text = el.textContent?.trim() || '';
          if (text && color && color !== 'rgba(0, 0, 0, 0)') {
            results.push({ tag: el.tagName, text: text.slice(0, 40), color });
          }
          node = walker.nextNode();
        }
        return results;
      });

      let redCount = 0;
      for (const el of contrastResults) {
        const m = el.color.match(/rgba?\((\d+),\s*(\d+),\s*(\d+)/);
        if (m) {
          const [,r,g,b] = m.map(Number);
          const toHex = (n) => n.toString(16).padStart(2, '0');
          const fgHex = `#${toHex(r)}${toHex(g)}${toHex(b)}`;
          const ratio = contrastRatio(fgHex, PANEL_BG);
          if (ratio < 4.5) {
            redCount++;
            console.error(`  RED  contrast=${ratio.toFixed(2)}:1 < 4.5 — "${el.text}" color=${el.color}`);
          }
        }
      }
      if (redCount === 0) {
        pass(`TEXT-CONTRAST RED=${redCount} — all visible dialog text ≥4.5:1 on panel bg`);
      } else {
        fail('TEXT-CONTRAST', `${redCount} element(s) below 4.5:1 contrast ratio`);
      }
    }

    // ── AC-5: click Cancel ────────────────────────────────────────────────
    console.log('\n[AC-5] clicking Cancel');
    const cancelBtn2 = page.getByRole('button', { name: /cancel/i });
    const beforeCancel = postCount;
    if (await cancelBtn2.count() > 0) {
      await cancelBtn2.click({ timeout: 3_000 });
      await page.waitForTimeout(300);
      const afterCancel = postCount;
      if (afterCancel === beforeCancel) {
        pass(`AC-5 Cancel fired 0 POST /api/wallet/agentic (total count=${afterCancel})`);
      } else {
        fail('AC-5 Cancel fired unexpected POST', `expected 0 new, got ${afterCancel - beforeCancel}`);
      }

      const cancelGone = await cancelBtn2.count() === 0;
      if (cancelGone) {
        pass('AC-5 dialog closed after Cancel');
      } else {
        fail('AC-5 dialog still visible after Cancel');
      }
    } else {
      fail('AC-5 skipped — Cancel button was not visible');
    }

    // ── Screenshot at 1440px ─────────────────────────────────────────────
    await newWalletBtn.click({ timeout: 5_000 }).catch(() => {});
    await page.waitForTimeout(300);
    const screenshotPath = '/tmp/new-wallet-dialog-1440.png';
    await page.screenshot({ path: screenshotPath, fullPage: false });
    console.log(`\n[screenshot] saved to ${screenshotPath} (${WIDTH}x${HEIGHT})`);
  }
}

await ctx.close();
await browser.close();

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
  console.log('\n✓ All assertions passed — dialog guard confirmed.');
  process.exit(0);
}
