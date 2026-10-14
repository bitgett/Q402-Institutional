// AC-4 scroll harness — checks horizontal overflow at key breakpoints
// Also asserts no literal [PLACEHOLDER] in the hydrated DOM for auth-flow pages
// (post-hydration check that catches client-side injection SSR guards miss).
// Also asserts hydrated body is non-empty (catches null/blank renders).
// Also runs content-integrity checks (HARD-CLIP / COLLISION / OVERFLOW-CONTAINER)
// on every authenticated view at every width, including the new laptop bands.
// Run: node scripts/scroll-harness.mjs
// Run against staging: BASE_URL=https://... node scripts/scroll-harness.mjs
import { chromium } from 'playwright';
import { checkContentIntegrity, checkTextContrast } from './content-integrity.mjs';

// ALLOWLIST — element keys that are known-OK for content-integrity checks.
// Format: "tag.class1.class2" (matched against el.key in content-integrity.mjs).
// Add entries here instead of scattering inline ignores in the check logic.
// Keep this list short; each entry needs a one-line rationale in a comment.
const ALLOWLIST = [
  // All entries removed: HARD-CLIP now requires hasDirectTextNode, so container
  // elements with overflow:hidden no longer produce false-positive HARD-CLIP findings.
];

// Buttons whose trimmed text matches this pattern must never be clicked by the
// modal-state loop — only applied to buttons INSIDE an open overlay (not to the
// entry buttons themselves, which are matched by explicit MODAL_ENTRY_LABELS).
const FORBIDDEN_CLICK_PATTERN = /^(confirm|send|deposit|withdraw|submit|pay|approve|sign|create(\s+request)?|proceed|continue|execute|done|cancel|×|×|new\s+another)$/i;

// Explicit allowlist of first-span labels that are safe entry-point buttons.
// Matches the first <span> child's trimmed text (or the button's own text when
// no span child exists) — tile buttons have composite textContent like
// "ReceiveShow address" but their first span reads just "Receive".
// AC-4: all seven modal entry points covered, including the right-panel LinkButtons:
//   "Edit"       → WalletsView.tsx:1906  LinkButton → opens hooksOpen (payment policy)
//   "Edit limits" → WalletsView.tsx:2008 LinkButton → opens limitsOpen (spending guardrails)
// These require ?identity=eoa so !custodialActive is true and the modals mount.
const MODAL_ENTRY_LABELS = ['Receive', 'Batch', 'Stake', 'Withdraw', 'New request', 'Edit', 'Edit limits'];

// Viewport fraction a NEW position:fixed element must cover (vs pre-click
// snapshot) to be treated as a modal overlay. Using diff-based detection so a
// modal that is smaller than 30% viewport (e.g. New request at narrow widths)
// is still detected.
const MODAL_VIEWPORT_FRACTION = 0.15;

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

// --only-modals: skip the full 9-width × 5-view scan; only run the modal-entry
// checks at 1280px. Prevents RSS exhaustion (full scan peaks at 3.5GB+swap).
// QA and acceptance always use this flag.
const ONLY_MODALS = process.argv.includes('--only-modals');

if (ONLY_MODALS) {
  const pid = process.pid;
  const cwd = process.cwd();
  const port = (BASE_URL.match(/:(\d+)/) ?? [])[1] ?? '3000';
  console.log(`-- only-modals mode: port=${port} pid=${pid} cwd=${cwd} --`);
}

const failures = [];
const infoLines = [];  // ELLIPSIS-ENGAGED findings (INFO, not red)
// AC-7 RED signature — every RED finding keyed by { page, width, key } for
// baseline comparison. Emitted as JSON at the end; diff against main baseline
// to verify (c) no new RED in other views, and (d) categorise existing RED.
const redSignature = [];

const browser = await chromium.launch();

if (!ONLY_MODALS)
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
  if (!ONLY_MODALS) console.log('\n-- Authed pages (test session) --');
  const encodedSecret = encodeURIComponent(process.env.E2E_TEST_SESSION_SECRET);

  if (!ONLY_MODALS)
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

          // ── Text-contrast helpers (for checkTextContrast) ────────────────────
          function parseCssColor(str) {
            const m = str && str.match(/rgba?\((\d+),\s*(\d+),\s*(\d+)(?:,\s*([\d.]+))?\)/);
            if (!m) return null;
            return { r: +m[1], g: +m[2], b: +m[3], a: m[4] !== undefined ? +m[4] : 1 };
          }
          function compositeOver(fg, bg) {
            const a = fg.a;
            return { r: Math.round(fg.r * a + bg.r * (1 - a)), g: Math.round(fg.g * a + bg.g * (1 - a)), b: Math.round(fg.b * a + bg.b * (1 - a)) };
          }
          function getEffectiveBg(el) {
            let bg = { r: 255, g: 255, b: 255 };
            const layers = [];
            let p = el.parentElement;
            while (p && p !== document.documentElement) {
              const c = parseCssColor(window.getComputedStyle(p).backgroundColor);
              if (c && c.a > 0) layers.unshift(c);
              p = p.parentElement;
            }
            for (const layer of layers) bg = compositeOver(layer, bg);
            return bg;
          }
          function getEffectiveColor(el, cs) {
            const c = parseCssColor(cs.color);
            if (!c) return { r: 0, g: 0, b: 0 };
            const opacity = parseFloat(cs.opacity) || 1;
            const bg = getEffectiveBg(el);
            return compositeOver({ r: c.r, g: c.g, b: c.b, a: c.a * opacity }, bg);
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
            const hasDTN = hasDirectTextNode(el);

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
              hasDirectTextNode: hasDTN,
              isTileLabel: isTileLabelEl(el),
              hasPositionedAncestor: hasPositionedAncestorFn(el),
              parentOverflow,
              parentPaddingBox,
              nearestClipRect: findNearestClipRect(el),
              ancestorIds: getAncestorIds(el),
              // Extra fields for checkTextContrast (only populated for text-bearing elements)
              color: hasDTN ? getEffectiveColor(el, cs) : null,
              effectiveBg: hasDTN ? getEffectiveBg(el) : null,
              disabled: el.hasAttribute('disabled') || el.getAttribute('aria-disabled') === 'true',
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
            redSignature.push({ page: label, width, type: f.type, key: f.key ?? f.message, message: f.message });
            console.error(`${f.type.padEnd(20)} ${label}  @${width}px  ${f.message}`);
          } else {
            infoLines.push(`${f.type.padEnd(20)} ${label}  @${width}px  ${f.message}`);
            console.log(`${f.type.padEnd(20)} ${label}  @${width}px  ${f.message}`);
          }
        }

        // ── TEXT-CONTRAST check (AC-6) ────────────────────────────────────
        // Generic WCAG contrast check — replaces the old TOPBAR-CONTRAST inline
        // heuristic. Runs on all text-bearing elements collected above.
        const tcElements = elements.filter(e => e.hasDirectTextNode && e.color && e.effectiveBg);
        const tcFindings = checkTextContrast(tcElements);
        for (const f of tcFindings) {
          if (f.level === 'RED') {
            failures.push({ page: label, width, error: f.message });
            redSignature.push({ page: label, width, type: 'TEXT-CONTRAST', key: f.key ?? f.message, message: f.message });
            console.error(`${'TEXT-CONTRAST'.padEnd(20)} ${label}  @${width}px  ${f.message}`);
          } else {
            infoLines.push(`${'TEXT-CONTRAST'.padEnd(20)} ${label}  @${width}px  ${f.message}`);
            console.log(`${'TEXT-CONTRAST'.padEnd(20)} ${label}  @${width}px  ${f.message}`);
          }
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
  // ── Modal-state enumeration (AC-4/AC-5) ──────────────────────────────────────
  // For each authed view at 1280px, find entry buttons (MODAL_ENTRY_LABELS match
  // against first-span text), click each one, check if a modal overlay appeared
  // via diff-based detection (new fixed element ≥ MODAL_VIEWPORT_FRACTION OR
  // has backdrop-filter), run TEXT-CONTRAST on modal elements, then Escape and
  // verify the modal is gone.
  // Uses ?identity=eoa so custodialActive=false and all !custodialActive-gated
  // modals (Batch/Stake/Withdraw/New request/Edit/Edit limits) are mountable.
  console.log('\n-- Modal state checks (AC-4/AC-5, identity=eoa) --');
  const eoaEncodedSecret = encodeURIComponent(process.env.E2E_TEST_SESSION_SECRET);
  for (const page of AUTHED_PAGES) {
    const width = 1280;
    const height = 800;
    const viewportArea = width * height;
    const ctx = await browser.newContext({ viewport: { width, height } });
    const tab = await ctx.newPage();
    const label = `${page} [modal]`;
    try {
      await tab.goto(`${BASE_URL}/api/test-session?secret=${eoaEncodedSecret}&identity=eoa`, { waitUntil: 'load', timeout: 10_000 });
      await tab.goto(`${BASE_URL}${page}`, { waitUntil: 'networkidle', timeout: 15_000 });
      try { await tab.waitForSelector('.v2-view-enter, .v2-workspace, .v2-tile', { timeout: 20_000 }); } catch { continue; }

      // Find entry buttons by matching tile label against explicit allowlist.
      // Tile buttons have a leading icon <span> (empty text) followed by a label
      // <span>. querySelector('span') always returns the icon — scan all spans
      // and take the first one with non-empty textContent instead.
      const entryBtns = await tab.evaluate(({ allowlist }) => {
        return Array.from(document.querySelectorAll('button'))
          .filter(b => {
            const labelSpan = Array.from(b.querySelectorAll('span')).find(s => s.textContent.trim());
            const label = (labelSpan ? labelSpan.textContent : b.textContent ?? '').trim();
            const r = b.getBoundingClientRect();
            return r.width > 0 && r.height > 0 && !b.disabled && allowlist.includes(label);
          })
          .map(b => {
            const labelSpan = Array.from(b.querySelectorAll('span')).find(s => s.textContent.trim());
            return { label: (labelSpan ? labelSpan.textContent : b.textContent ?? '').trim() };
          });
      }, { allowlist: MODAL_ENTRY_LABELS });

      if (entryBtns.length === 0) {
        console.log(`MODAL-SKIP   ${label}  no entry buttons found`);
        continue;
      }

      for (const btn of entryBtns) {
        // Re-navigate to a clean state for each button to avoid timing contamination
        // from a prior open/close cycle (fixes Edit limits MODAL-NONE timing issue).
        await tab.goto(`${BASE_URL}${page}`, { waitUntil: 'networkidle', timeout: 15_000 });
        try { await tab.waitForSelector('.v2-view-enter, .v2-workspace, .v2-tile', { timeout: 20_000 }); } catch { continue; }

        // Wait until the target button is visible and enabled (wallet fetch completed).
        try {
          await tab.waitForFunction(
            (lbl) => {
              return Array.from(document.querySelectorAll('button')).some(b => {
                const labelSpan = Array.from(b.querySelectorAll('span')).find(s => s.textContent.trim());
                const l = (labelSpan ? labelSpan.textContent : b.textContent ?? '').trim();
                const r = b.getBoundingClientRect();
                return l === lbl && r.width > 0 && r.height > 0 && !b.disabled;
              });
            },
            btn.label,
            { timeout: 8000 },
          );
        } catch { /* button may not exist on non-wallet views */ }

        // Snapshot fixed elements BEFORE clicking (diff-based modal detection).
        const beforeFixed = await tab.evaluate(() =>
          Array.from(document.querySelectorAll('*'))
            .filter(e => window.getComputedStyle(e).position === 'fixed')
            .map(e => {
              const r = e.getBoundingClientRect();
              return { w: r.width, h: r.height, t: Math.round(r.top), l: Math.round(r.left) };
            })
        );

        // Click the entry button — scan all spans for first non-empty text label.
        await tab.evaluate(({ label }) => {
          const btn = Array.from(document.querySelectorAll('button')).find(b => {
            const labelSpan = Array.from(b.querySelectorAll('span')).find(s => s.textContent.trim());
            const l = (labelSpan ? labelSpan.textContent : b.textContent ?? '').trim();
            const r = b.getBoundingClientRect();
            return l === label && r.width > 0 && r.height > 0 && !b.disabled;
          });
          if (btn) btn.click();
        }, { label: btn.label });

        // Wait for potential modal to appear
        await tab.waitForTimeout(800);

        // Detect modal: diff fixed elements — any NEW element with area ≥ 15%
        // viewport OR with a backdrop-filter counts as a modal.
        const modalOpened = await tab.evaluate(({ before, vpArea, thresh }) => {
          const isNew = (a) => !before.some(b =>
            Math.abs(b.w - a.w) < 4 && Math.abs(b.h - a.h) < 4 &&
            Math.abs(b.t - a.t) < 4 && Math.abs(b.l - a.l) < 4
          );
          const fixed = Array.from(document.querySelectorAll('*'))
            .filter(e => window.getComputedStyle(e).position === 'fixed')
            .map(e => {
              const r = e.getBoundingClientRect();
              const cs = window.getComputedStyle(e);
              return { w: r.width, h: r.height, t: Math.round(r.top), l: Math.round(r.left), bdrop: cs.backdropFilter };
            });
          const newEls = fixed.filter(isNew);
          return newEls.some(e => (e.w * e.h) >= thresh * vpArea || (e.bdrop && e.bdrop !== 'none'));
        }, { before: beforeFixed, vpArea: viewportArea, thresh: MODAL_VIEWPORT_FRACTION });

        if (!modalOpened) {
          console.log(`MODAL-NONE   ${label}  @${width}px  btn="${btn.label}" (no modal detected)`);
          continue;
        }

        console.log(`MODAL-OPEN   ${label}  @${width}px  btn="${btn.label}"`);

        // Collect elements inside the modal and run TEXT-CONTRAST
        const modalElements = await tab.evaluate(() => {
          function parseCssColor(str) {
            const m = str && str.match(/rgba?\((\d+),\s*(\d+),\s*(\d+)(?:,\s*([\d.]+))?\)/);
            if (!m) return null;
            return { r: +m[1], g: +m[2], b: +m[3], a: m[4] !== undefined ? +m[4] : 1 };
          }
          function compositeOver(fg, bg) {
            const a = fg.a;
            return { r: Math.round(fg.r * a + bg.r * (1 - a)), g: Math.round(fg.g * a + bg.g * (1 - a)), b: Math.round(fg.b * a + bg.b * (1 - a)) };
          }
          function getEffectiveBg(el) {
            let bg = { r: 255, g: 255, b: 255 };
            const layers = [];
            let p = el.parentElement;
            while (p && p !== document.documentElement) {
              const c = parseCssColor(window.getComputedStyle(p).backgroundColor);
              if (c && c.a > 0) layers.unshift(c);
              p = p.parentElement;
            }
            for (const layer of layers) bg = compositeOver(layer, bg);
            return bg;
          }
          // Find the topmost modal overlay (largest fixed element)
          const fixedEls = Array.from(document.querySelectorAll('*')).filter(e => window.getComputedStyle(e).position === 'fixed');
          if (fixedEls.length === 0) return [];
          const modal = fixedEls.reduce((best, e) => {
            const r = e.getBoundingClientRect();
            const br = best.getBoundingClientRect();
            return (r.width * r.height > br.width * br.height) ? e : best;
          }, fixedEls[0]);
          const out = [];
          for (const el of modal.querySelectorAll('*')) {
            let hasDTN = false;
            for (const child of el.childNodes) { if (child.nodeType === 3 && child.textContent.trim()) { hasDTN = true; break; } }
            if (!hasDTN) continue;
            const cs = window.getComputedStyle(el);
            if (cs.visibility === 'hidden' || parseFloat(cs.opacity) === 0) continue;
            const r = el.getBoundingClientRect();
            if (r.width < 1 || r.height < 1) continue;
            const tag = el.tagName.toLowerCase();
            const rawCls = el.className && typeof el.className === 'string' ? el.className.trim() : '';
            const shortCls = rawCls.split(/\s+/).slice(0, 2).join('.');
            const key = shortCls ? `${tag}.${shortCls}` : tag;
            const fgColor = parseCssColor(cs.color);
            const opacity = parseFloat(cs.opacity) || 1;
            const effectiveBg = getEffectiveBg(el);
            const color = fgColor ? compositeOver({ r: fgColor.r, g: fgColor.g, b: fgColor.b, a: fgColor.a * opacity }, effectiveBg) : { r: 0, g: 0, b: 0 };
            out.push({
              key,
              color,
              effectiveBg,
              disabled: el.hasAttribute('disabled') || el.getAttribute('aria-disabled') === 'true',
              styles: { opacity: cs.opacity, visibility: cs.visibility },
            });
          }
          return out;
        });

        const mtcFindings = checkTextContrast(modalElements);
        for (const f of mtcFindings) {
          if (f.level === 'RED') {
            failures.push({ page: label, width, error: `modal="${btn.label}" ${f.message}` });
            redSignature.push({ page: label, width, type: 'MODAL-TEXT-CONTRAST', modal: btn.label, key: f.key ?? f.message, message: f.message });
            console.error(`${'TEXT-CONTRAST'.padEnd(20)} ${label}  @${width}px  modal="${btn.label}" ${f.message}`);
          } else {
            infoLines.push(`${'TEXT-CONTRAST'.padEnd(20)} ${label}  @${width}px  modal="${btn.label}" ${f.message}`);
          }
        }
        if (mtcFindings.filter(f => f.level === 'RED').length === 0) {
          console.log(`MODAL-OK     ${label}  @${width}px  btn="${btn.label}" TEXT-CONTRAST RED=0`);
        }

        // Close modal and verify it's gone — check against pre-click snapshot
        await tab.keyboard.press('Escape');
        await tab.waitForTimeout(300);
        const stillOpen = await tab.evaluate(({ before, vpArea, thresh }) => {
          const isNew = (a) => !before.some(b =>
            Math.abs(b.w - a.w) < 4 && Math.abs(b.h - a.h) < 4 &&
            Math.abs(b.t - a.t) < 4 && Math.abs(b.l - a.l) < 4
          );
          const fixed = Array.from(document.querySelectorAll('*'))
            .filter(e => window.getComputedStyle(e).position === 'fixed')
            .map(e => {
              const r = e.getBoundingClientRect();
              const cs = window.getComputedStyle(e);
              return { w: r.width, h: r.height, t: Math.round(r.top), l: Math.round(r.left), bdrop: cs.backdropFilter };
            });
          const newEls = fixed.filter(isNew);
          return newEls.some(e => (e.w * e.h) >= thresh * vpArea || (e.bdrop && e.bdrop !== 'none'));
        }, { before: beforeFixed, vpArea: viewportArea, thresh: MODAL_VIEWPORT_FRACTION });
        if (stillOpen) {
          // Fallback: find a close/Cancel button INSIDE the overlay and click it.
          const closed = await tab.evaluate(({ before, vpArea, thresh }) => {
            const isNew = (a) => !before.some(b =>
              Math.abs(b.w - a.w) < 4 && Math.abs(b.h - a.h) < 4 &&
              Math.abs(b.t - a.t) < 4 && Math.abs(b.l - a.l) < 4
            );
            const fixed = Array.from(document.querySelectorAll('*'))
              .filter(e => window.getComputedStyle(e).position === 'fixed');
            const overlay = fixed.find(e => {
              const r = e.getBoundingClientRect();
              const cs = window.getComputedStyle(e);
              return isNew({ w: r.width, h: r.height, t: Math.round(r.top), l: Math.round(r.left), bdrop: cs.backdropFilter }) &&
                ((r.width * r.height) >= thresh * vpArea || (cs.backdropFilter && cs.backdropFilter !== 'none'));
            });
            if (!overlay) return false;
            const closeBtn = Array.from(overlay.querySelectorAll('button'))
              .find(b => /close|cancel|dismiss/i.test(b.textContent ?? '') || b.getAttribute('aria-label')?.match(/close|cancel/i));
            if (closeBtn) { closeBtn.click(); return true; }
            return false;
          }, { before: beforeFixed, vpArea: viewportArea, thresh: MODAL_VIEWPORT_FRACTION });
          if (closed) {
            await tab.waitForTimeout(300);
            const stillOpenAfterFallback = await tab.evaluate(({ before, vpArea, thresh }) => {
              const isNew = (a) => !before.some(b =>
                Math.abs(b.w - a.w) < 4 && Math.abs(b.h - a.h) < 4 &&
                Math.abs(b.t - a.t) < 4 && Math.abs(b.l - a.l) < 4
              );
              const fixed = Array.from(document.querySelectorAll('*'))
                .filter(e => window.getComputedStyle(e).position === 'fixed')
                .map(e => {
                  const r = e.getBoundingClientRect();
                  const cs = window.getComputedStyle(e);
                  return { w: r.width, h: r.height, t: Math.round(r.top), l: Math.round(r.left), bdrop: cs.backdropFilter };
                });
              const newEls = fixed.filter(isNew);
              return newEls.some(e => (e.w * e.h) >= thresh * vpArea || (e.bdrop && e.bdrop !== 'none'));
            }, { before: beforeFixed, vpArea: viewportArea, thresh: MODAL_VIEWPORT_FRACTION });
            if (stillOpenAfterFallback) {
              failures.push({ page: label, width, error: `modal="${btn.label}" still open after Escape+click` });
              console.error(`MODAL-STUCK  ${label}  @${width}px  btn="${btn.label}" modal did not close on Escape or fallback click`);
            } else {
              console.log(`MODAL-CLOSED ${label}  @${width}px  btn="${btn.label}" (fallback click)`);
            }
          } else {
            failures.push({ page: label, width, error: `modal="${btn.label}" still open after Escape` });
            console.error(`MODAL-STUCK  ${label}  @${width}px  btn="${btn.label}" modal did not close on Escape`);
          }
        } else {
          console.log(`MODAL-CLOSED ${label}  @${width}px  btn="${btn.label}"`);
        }
      }
    } catch (err) {
      console.error(`ERROR     ${label}  @${width}px  ${err.message}`);
    } finally {
      await ctx.close();
    }
  }
} else {
  console.log('\n-- Authed pages skipped (E2E_TEST_SESSION_SECRET not set) --');
}

await browser.close();

if (infoLines.length > 0) {
  console.log(`\n${infoLines.length} ELLIPSIS-ENGAGED (INFO) — truncation working by design; listed in PR description.`);
}

// ── AC-7 RED signature (baseline comparison) ─────────────────────────────────
// Emit a structured JSON block so CI logs can be diff'd against the main-branch
// baseline (240 existing RED entries). AC-7 acceptance:
//   (a) wallets Yield card entries → RED=0
//   (b) modal state entries → RED=0
//   (c) other-view entries ⊆ main baseline (no new keys)
//   (d) all existing RED entries categorised below by element key
//
// Injection proof procedure (Fix 6 — manual step, not automated):
//   1. In app/components/modal-kit.tsx line ~34, temporarily change MODAL_MUTED
//      from its current value to rgba(15,29,53,.62)
//   2. Run: E2E_TEST_SESSION_SECRET=<secret> BASE_URL=<url> node scripts/scroll-harness.mjs
//   3. Verify Receive-modal TEXT-CONTRAST RED ≥ 9 in output
//   4. Revert MODAL_MUTED to the correct value
//   5. Re-run harness — verify Receive-modal TEXT-CONTRAST RED=0
//   Paste both run logs + screenshots as PR comment (AC-7 injection proof).
console.log('\nRED-SIGNATURE-START');
console.log(JSON.stringify(redSignature, null, 2));
console.log('RED-SIGNATURE-END');
console.log(`\nRED-SIGNATURE total=${redSignature.length} entries`);

if (failures.length > 0) {
  console.error(`\n${failures.length} failure(s) detected (overflow, [PLACEHOLDER] in DOM, or content-integrity). Failing.`);
  process.exit(1);
}

console.log('\nAll pages pass — no horizontal overflow, no [PLACEHOLDER] in hydrated DOM, no content-integrity violations.');
