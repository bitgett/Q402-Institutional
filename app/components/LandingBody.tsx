'use client';
/* eslint-disable @next/next/no-img-element */

import { useEffect, useRef, useState, type ReactNode } from 'react';
import { MCP_CLIENTS as AI_CLIENTS } from '@/app/lib/mcp-clients';
import { TRIAL_CREDITS } from '@/app/lib/feature-flags';

const STARTER_TX_QUOTA = 500;

/* ============================================================================
   Q402 by Quack AI — LandingBody: Direction A "Ledger" white-base design.

   White (#FFFFFF) and surface-alt (#F5F6F8) alternating section backgrounds.
   Navy ink (--q-ink / #0F1D35). Zero cyan, zero dark gradients, zero old yellow.
   Yellow (--q-yellow / #FFDA00) is confined to Hero.tsx (q-swipe); none here.
   All scoped under .lb- prefix to avoid global collisions.
   ========================================================================== */

// built-in DeFi integrations the agent can route to
const INTEGRATIONS = [
  { name: 'Aave V3',        src: '/aave.svg' },
  { name: 'Lista',          src: '/lista.svg' },
  { name: 'Morpho',         src: '/logos/morpho.png' },
  { name: 'Chainlink CCIP', src: '/link.jpg' },
];

const CHAINS = [
  { name: 'BNB Chain',       src: '/marks/bnb.navy.png' },
  { name: 'Ethereum',        src: '/marks/eth.navy.png' },
  { name: 'Mantle',          src: '/marks/mantle.navy.png' },
  { name: 'Avalanche',       src: '/marks/avax.navy.png' },
  { name: 'Injective',       src: '/marks/injective.navy.png' },
  { name: 'X Layer',         src: '/marks/xlayer.navy.png' },
  { name: 'Stable',          src: '/marks/stable.navy.png' },
  { name: 'Monad',           src: '/marks/monad.navy.png' },
  { name: 'Scroll',          src: '/marks/scroll.navy.png' },
  { name: 'Arbitrum',        src: '/marks/arbitrum.navy.png' },
  { name: 'Base',            src: '/marks/base.navy.png' },
  { name: 'Robinhood Chain', src: '/marks/robinhood.navy.png' },
];

// Navy Band — 6×2 grid, design order; white marks on dark bg
const BAND_CHAINS = [
  { name: 'BNB Chain',       src: '/marks/bnb.white.png',       robinhood: false },
  { name: 'Base',            src: '/marks/base.white.png',      robinhood: false },
  { name: 'Ethereum',        src: '/marks/eth.white.png',       robinhood: false },
  { name: 'Arbitrum',        src: '/marks/arbitrum.white.png',  robinhood: false },
  { name: 'Avalanche',       src: '/marks/avax.white.png',      robinhood: false },
  { name: 'Mantle',          src: '/marks/mantle.white.png',    robinhood: false },
  { name: 'Scroll',          src: '/marks/scroll.white.png',    robinhood: false },
  { name: 'Monad',           src: '/marks/monad.white.png',     robinhood: false },
  { name: 'Injective',       src: '/marks/injective.white.png', robinhood: false },
  { name: 'X Layer',         src: '/marks/xlayer.white.png',    robinhood: false },
  { name: 'Stable',          src: '/marks/stable.white.png',    robinhood: false },
  // Robinhood white mark is already white; apply invert filter for identical treatment
  { name: 'Robinhood',       src: '/marks/robinhood.navy.png',  robinhood: true  },
];

const BAND_TOKENS = [
  { name: 'USDC',  src: '/marks/usdc.white.png' },
  { name: 'USDT',  src: '/marks/usdt.white.png' },
  { name: 'RLUSD', src: '/marks/rlusd.white.png' },
];

// §05 comparison table rows
const VERSUS = [
  { d: 'Off-chain mempool', a: 'Bundler required',     b: 'None' },
  { d: 'Account type',      a: 'Smart account',        b: 'Vanilla EOA' },
  { d: 'Gas sponsorship',   a: 'Per-chain paymaster',  b: 'One Gas Tank, 12 chains' },
  { d: 'Install',           a: 'Account migration',    b: 'EIP-7702, per transaction' },
  { d: 'Moving parts',      a: '7',                    b: '2' },
];

const USE_CASES = [
  {
    key: 'ai', label: 'AI Agents', tag: 'NEW',
    hook: 'Tell your agent. It pays.',
    body: `Let Claude, Codex, Cursor, Cline, or your own agent call Q402 through MCP. Start with ${TRIAL_CREDITS.toLocaleString()} sponsored BNB transactions on a free Trial key, then upgrade to a Multichain Gas Tank when you outgrow it. Tools include q402_doctor for one-prompt setup, q402_agentic_info for Agent-Wallet introspection, treasury Memory for spend intelligence, recurring schedule with per-rule fire history, RedStone NAV/price triggers, stablecoin yield, Q staking, CCIP bridge, payment requests, and gasless escrow — with signed Trust Receipts on every settlement, sandbox-safe defaults.`,
    chips: ['MCP tools', 'Batch × 20', 'Trust Receipts'],
    chat: [
      { who: 'you', t: 'Send 5 USDC to 0xd8dA…6045 on BNB.' },
      { who: 'Claude', t: 'q402_pay({ chain:"bnb", token:"USDC", to:"0xd8dA…6045", amount:"5" })', meta: '✓ sent · 412ms · gas $0 · rct_8f2a…' },
      { who: 'you', t: 'Now pay 0.50 USDT to each of these 3 contractors.' },
      { who: 'Codex', t: 'q402_batch_pay({ recipients:[3 rows], token:"USDT" })', meta: '✓ 3/3 sent · 1.1s · gas $0 · rct_3c1d…' },
    ],
  },
];

const SECURITY = [
  {
    n: '01', t: 'Non-custodial payments',
    body: 'On payments, the user signs with their own key and it never leaves their wallet. Q402 only relays and sponsors gas.',
  },
  {
    n: '02', t: 'EIP-7702 owner-binding',
    body: "A delegated authorization can only move the signer's own balance, bound to the owner's address.",
  },
  {
    n: '03', t: 'Sandbox by default',
    body: 'q402_test_ keys fabricate settlements safely. No real funds, no real webhooks.',
  },
  {
    n: '04', t: 'Fully on-chain verifiable',
    body: 'One transaction, end to end. Confirm any settlement on BscScan, Etherscan, or Snowtrace.',
  },
];

// Asymmetric bento (areas map to .lb-bento grid-template-areas)
const CAPABILITIES = [
  { t: 'Multichain Gas Tank', s: 'One pre-funded tank sponsors gas on all 12 chains. Top up once, your agents spend anywhere.', tag: 'Live', area: 'tank', icon: 'tank', feature: true },
  { t: 'Stablecoin yield routing', s: 'Park idle USDC / USDT into curated Aave, Lista, and Morpho vaults from an agent prompt.', tag: 'Live', logo: '/aave.svg', area: 'aave', icon: 'aave' },
  { t: 'CCIP cross-chain bridge', s: 'Move value across ETH / AVAX / ARB via Chainlink CCIP.', tag: 'Live', logo: '/link.jpg', area: 'ccip', icon: 'ccip' },
  { t: 'Agentic Wallets', s: 'Multi-wallet pipelines with per-wallet daily-spend caps.', tag: 'Live', area: 'wallet', icon: 'wallet' },
  { t: 'Recurring payments', s: 'Scheduled fires with a cancel window before each run.', tag: 'Live', area: 'recur', icon: 'recur' },
  { t: 'Batch payouts ≤ 20', s: 'Up to 20 recipients in one signed call.', tag: 'Live', area: 'batch', icon: 'batch' },
  { t: 'Morpho yield on Base', s: 'Earn yield on idle USDC in a curated Morpho vault on Base.', tag: 'Live', logo: '/logos/morpho.png', area: 'morpho', icon: 'morpho' },
];

const PRICING = [
  {
    name: 'Free Trial', price: '$0', period: 'per 30 days · no card',
    desc: 'Start in one signature. Email or wallet, no payment up-front.',
    feats: [`${TRIAL_CREDITS.toLocaleString()} sponsored transactions`, 'BNB Chain · USDC + USDT', 'Base · USDC + USDT', 'Live + sandbox API keys', 'Q402 covers the gas'],
    cta: 'Start free trial', href: '/event', accent: true,
  },
  {
    name: 'Starter', price: '$29', period: 'per 30-day access',
    desc: 'For indie developers and early-stage projects.',
    feats: [`${STARTER_TX_QUOTA} sponsored transactions`, 'All 12 EVM chains', 'Full API access', 'Community support'],
    cta: 'Get started', href: '/payment',
  },
  {
    name: 'Pro', price: '$149', period: 'per 30-day access',
    desc: 'For growing products with real users.',
    feats: ['10,000 sponsored transactions', 'All 12 EVM chains', 'Full API access', 'Email support'],
    cta: 'Get started', href: '/payment', popular: true,
  },
  {
    name: 'Scale', price: '$449', period: 'per 30-day access',
    desc: 'For high-throughput DeFi applications.',
    feats: ['50,000 sponsored transactions', 'All 12 EVM chains', 'API access + webhooks', 'Priority support'],
    cta: 'Get started', href: '/payment',
  },
  {
    name: 'Enterprise', price: '$1,999', period: 'per 30-day access',
    desc: 'For mission-critical apps at any scale.',
    feats: ['500,000 sponsored transactions', 'All 12 EVM chains', 'Enterprise SLA', 'Dedicated account manager'],
    cta: 'Get started', href: '/payment',
  },
];

/* --- scroll reveal hook --------------------------------------------------- */
function useReveal() {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const root = ref.current;
    if (!root) return;
    const els = root.querySelectorAll('[data-reveal]');
    const io = new IntersectionObserver(
      (entries) => {
        entries.forEach((e) => {
          if (e.isIntersecting) {
            e.target.classList.add('lb-in');
            io.unobserve(e.target);
          }
        });
      },
      { threshold: 0.1, rootMargin: '0px 0px -8% 0px' }
    );
    els.forEach((el: Element) => io.observe(el));
    return () => io.disconnect();
  }, []);
  return ref;
}

/* --- section header (kicker + title) -------------------------------------- */
function Shead({ index, kicker, children, sub }: {
  index: string; kicker: string; children: ReactNode; sub?: ReactNode;
}) {
  return (
    <div className="lb-shead" data-reveal>
      <span className="lb-kick">
        <span className="lb-kick-n">{index}</span>
        {kicker}
      </span>
      <h2 className="lb-stitle">{children}</h2>
      {sub ? <p className="lb-sub">{sub}</p> : null}
    </div>
  );
}

/* --- Navy Band section (Direction B) — replaces old white ChainStrip ------- */
function NavyBandSection() {
  return (
    <section className="nb-section">
      <style>{`
.nb-section {
  position: relative;
  background: #0F1D35;
  padding: 72px 0;
  overflow: hidden;
}
.nb-section::before {
  content: "";
  position: absolute;
  inset: 0;
  background-image:
    linear-gradient(rgba(255,255,255,0.025) 1px, transparent 1px),
    linear-gradient(90deg, rgba(255,255,255,0.025) 1px, transparent 1px);
  background-size: 48px 48px;
  pointer-events: none;
}
.nb-wrap {
  max-width: 1200px;
  margin: 0 auto;
  padding: 0 24px;
  position: relative;
}
.nb-header {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  margin-bottom: 48px;
  gap: 32px;
}
.nb-eyebrow {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 10px;
  font-weight: 700;
  letter-spacing: 0.18em;
  text-transform: uppercase;
  color: rgba(255,255,255,0.50);
  margin-bottom: 16px;
  font-family: var(--q-font-sans);
}
.nb-live-dot {
  width: 5px;
  height: 5px;
  border-radius: 50%;
  background: rgba(34,197,94,0.6);
  flex-shrink: 0;
  display: inline-block;
}
.nb-h2 {
  font-size: 52px;
  font-weight: 800;
  line-height: 1.0;
  color: #fff;
  margin: 0 0 16px;
  letter-spacing: -0.034em;
  font-family: var(--q-font-sans);
}
.nb-body {
  font-size: 15px;
  color: rgba(255,255,255,0.55);
  max-width: 400px;
  line-height: 1.55;
  margin: 0;
  font-family: var(--q-font-sans);
}
.nb-stat {
  text-align: right;
  flex-shrink: 0;
}
.nb-stat-num {
  font-size: 80px;
  font-weight: 800;
  line-height: 1;
  color: #FFDA00;
  letter-spacing: -0.04em;
  font-family: var(--q-font-sans);
}
.nb-stat-label {
  font-size: 11px;
  font-weight: 700;
  letter-spacing: 0.14em;
  text-transform: uppercase;
  color: rgba(255,255,255,0.40);
  margin-top: 6px;
  font-family: var(--q-font-sans);
}
.nb-grid {
  display: grid;
  grid-template-columns: repeat(6, 1fr);
  gap: 8px;
  margin-bottom: 14px;
}
.nb-chip {
  display: flex;
  align-items: center;
  gap: 8px;
  border: 1px solid rgba(255,255,255,0.10);
  background: rgba(255,255,255,0.045);
  border-radius: 12px;
  padding: 10px 12px;
  font-size: 12px;
  font-weight: 600;
  color: rgba(255,255,255,0.75);
  font-family: var(--q-font-sans);
  min-width: 0;
}
.nb-chip-name {
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  flex: 1;
  min-width: 0;
}
.nb-chip-dot {
  width: 5px;
  height: 5px;
  border-radius: 50%;
  background: rgba(34,197,94,0.6);
  flex-shrink: 0;
  margin-left: auto;
}
.nb-chip img {
  width: 22px;
  height: 22px;
  border-radius: 50%;
  object-fit: contain;
  flex-shrink: 0;
  opacity: 0.75;
}
.nb-chip-normal img {
  filter: grayscale(1) brightness(2);
}
.nb-chip-robinhood img {
  filter: brightness(0) invert(1);
}
@media (prefers-reduced-motion: no-preference) {
  .nb-chip {
    transition: background 0.15s, border-color 0.15s;
  }
  .nb-chip:hover {
    background: rgba(255,255,255,0.07);
    border-color: rgba(255,255,255,0.18);
  }
}
.nb-divider {
  height: 1px;
  background: rgba(255,255,255,0.08);
  margin: 14px 0 18px;
}
.nb-token-row {
  display: flex;
  align-items: center;
  gap: 16px;
  flex-wrap: wrap;
}
.nb-token-label {
  font-size: 11px;
  font-weight: 700;
  letter-spacing: 0.12em;
  text-transform: uppercase;
  color: rgba(255,255,255,0.40);
  flex-shrink: 0;
  font-family: var(--q-font-sans);
}
.nb-token-chips {
  display: flex;
  gap: 8px;
  flex-wrap: wrap;
}
.nb-token-chip {
  display: flex;
  align-items: center;
  gap: 6px;
  border: 1px solid rgba(255,255,255,0.10);
  background: rgba(255,255,255,0.045);
  border-radius: 999px;
  padding: 5px 12px 5px 6px;
  font-size: 12px;
  font-weight: 600;
  color: rgba(255,255,255,0.65);
  font-family: var(--q-font-sans);
}
.nb-token-chip img {
  width: 18px;
  height: 18px;
  border-radius: 50%;
  object-fit: contain;
  filter: grayscale(0.2);
  flex-shrink: 0;
}
@media (max-width: 760px) {
  .nb-h2 { font-size: 36px; }
  .nb-grid { grid-template-columns: repeat(2, 1fr); }
  .nb-header { flex-direction: column; gap: 24px; }
  .nb-stat { text-align: left; }
  .nb-stat-num { font-size: 56px; }
  .nb-section { padding: 56px 0; }
}
@media (max-width: 520px) {
  .nb-wrap { padding: 0 18px; }
}
      `}</style>
      <div className="nb-wrap">
        <div className="nb-header">
          <div>
            <div className="nb-eyebrow">
              <span className="nb-live-dot" />
              MULTICHAIN INFRASTRUCTURE · MAINNET
            </div>
            <h2 className="nb-h2">One Gas Tank.<br />Every chain.</h2>
            <p className="nb-body">
              Gasless stablecoin settlements across all 12 EVM chains. One pre-funded tank. No per-chain gas setup.
            </p>
          </div>
          <div className="nb-stat">
            <div className="nb-stat-num">12</div>
            <div className="nb-stat-label">CHAINS LIVE</div>
          </div>
        </div>

        <div className="nb-grid">
          {BAND_CHAINS.map((ch) => (
            <div
              key={ch.name}
              className={`nb-chip ${ch.robinhood ? 'nb-chip-robinhood' : 'nb-chip-normal'}`}
            >
              <img src={ch.src} alt={ch.name} />
              <span className="nb-chip-name">{ch.name}</span>
              <span className="nb-chip-dot" />
            </div>
          ))}
        </div>

        <div className="nb-divider" />

        <div className="nb-token-row">
          <span className="nb-token-label">STABLECOINS</span>
          <div className="nb-token-chips">
            {BAND_TOKENS.map((tk) => (
              <div key={tk.name} className="nb-token-chip">
                <img src={tk.src} alt={tk.name} />
                {tk.name}
              </div>
            ))}
          </div>
        </div>
      </div>
    </section>
  );
}

/* --- line icons ----------------------------------------------------------- */
const IconWallet = () => (
  <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor"
    strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
    <rect x="2.5" y="5.5" width="19" height="14" rx="2.5" />
    <path d="M2.5 10h19" />
    <circle cx="17" cy="14.7" r="1.25" fill="currentColor" stroke="none" />
  </svg>
);
const IconRelay = () => (
  <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor"
    strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
    <circle cx="12" cy="12" r="2.6" />
    <path d="M12 4.4v3.2M12 16.4v3.2M4.4 12h3.2M16.4 12h3.2" />
    <path d="M6.8 6.8l2.2 2.2M17.2 6.8l-2.2 2.2M6.8 17.2l2.2-2.2M17.2 17.2l-2.2-2.2" opacity=".45" />
  </svg>
);
const IconReceive = () => (
  <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor"
    strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
    <circle cx="12" cy="8.5" r="4.3" />
    <path d="M12 6.6v3.8M10.4 8.9L12 10.5l1.6-1.6" />
    <path d="M4 16v2.5A1.5 1.5 0 0 0 5.5 20h13a1.5 1.5 0 0 0 1.5-1.5V16" />
  </svg>
);
const IconSeal = () => (
  <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor"
    strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
    <circle cx="12" cy="12" r="8" />
    <path d="M8.4 12.2l2.5 2.5 4.6-5.1" />
  </svg>
);
const IconTank = () => (
  <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor"
    strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
    <rect x="3" y="3.5" width="10" height="17" rx="2" />
    <path d="M3 8.5h10" />
    <path d="M13 7h3a1.8 1.8 0 0 1 1.8 1.8v8.4a1.6 1.6 0 0 0 3.2 0V10l-2.5-2.5" />
    <path d="M6.2 12.5h3.6" />
  </svg>
);
const IconWallets = () => (
  <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor"
    strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
    <path d="M6 4.5h11a2 2 0 0 1 2 2V14" opacity=".45" />
    <rect x="3" y="7.5" width="14" height="11" rx="2" />
    <circle cx="13.4" cy="13" r="1.2" fill="currentColor" stroke="none" />
  </svg>
);
const IconRecur = () => (
  <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor"
    strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
    <path d="M19.6 12a7.6 7.6 0 1 1-2.2-5.4" />
    <path d="M19.8 4.2v3.6h-3.6" />
    <path d="M12 8.4v4l2.4 1.5" opacity=".45" />
  </svg>
);
const IconBatch = () => (
  <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor"
    strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
    <circle cx="5" cy="12" r="2.3" />
    <circle cx="19" cy="6" r="1.7" />
    <circle cx="19" cy="12" r="1.7" />
    <circle cx="19" cy="18" r="1.7" />
    <path d="M7.1 11l9.9-4.3M7.3 12h10M7.1 13l9.9 4.3" opacity=".45" />
  </svg>
);
const IconVault = () => (
  <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor"
    strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
    <rect x="3.5" y="4" width="17" height="16" rx="2.5" />
    <circle cx="12" cy="12" r="3.8" />
    <path d="M12 5.6v2M12 16.4v2M5.6 12h2M16.4 12h2" opacity=".45" />
  </svg>
);

function CapIcon({ name }: { name: string }) {
  if (name === 'tank')   return <IconTank />;
  if (name === 'wallet') return <IconWallets />;
  if (name === 'recur')  return <IconRecur />;
  if (name === 'batch')  return <IconBatch />;
  if (name === 'morpho') return <IconVault />;
  return null;
}

/* --- MCP client logo chip ------------------------------------------------- */
function ClientLogo({ src, name, inv }: { src: string; name: string; inv?: boolean }) {
  const ref = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    const img = ref.current?.querySelector('img');
    if (img && img.complete && img.naturalWidth === 0 && ref.current) ref.current.style.display = 'none';
  }, []);
  return (
    <span ref={ref} className="lb-clogo" title={name}>
      <img
        src={src}
        alt={name}
        className={inv ? 'lb-inv' : undefined}
        onError={() => { if (ref.current) ref.current.style.display = 'none'; }}
      />
    </span>
  );
}

/* --- agent chat demo ------------------------------------------------------ */
type Turn = { who: string; t: string; meta?: string };
function ChatDemo({ turns }: { turns: Turn[] }) {
  const [n, setN] = useState(0);
  useEffect(() => {
    let i = 0;
    let to: ReturnType<typeof setTimeout>;
    const tick = () => {
      i += 1;
      if (i > turns.length) { to = setTimeout(() => { i = 0; setN(0); tick(); }, 3200); return; }
      setN(i);
      to = setTimeout(tick, i % 2 === 1 ? 700 : 950);
    };
    to = setTimeout(tick, 450);
    return () => clearTimeout(to);
  }, [turns.length]);
  return (
    <div className="lb-chat" data-reveal>
      <div className="lb-chat-bar">
        <span className="lb-chat-dots"><i /><i /><i /></span>
        <span className="lb-chat-name">agent · Q402 / MCP</span>
        <span className="lb-chat-run">
          <span className="lb-dot-live" />live
        </span>
      </div>
      <div className="lb-chat-body">
        {turns.map((l, idx) => (
          <div
            className={`lb-turn ${idx < n ? 'lb-turn-on' : ''} ${l.who !== 'you' ? 'lb-turn-agent' : ''}`}
            key={idx}
          >
            <div className="lb-turn-who">
              {l.who !== 'you' ? <span className="lb-dot-live" /> : null}
              {l.who === 'you' ? 'you' : `${l.who} · via Q402 / MCP`}
            </div>
            <div className="lb-turn-t">{l.who === 'you' ? '▸ ' : ''}{l.t}</div>
            {l.meta ? <div className="lb-turn-meta">{l.meta}</div> : null}
          </div>
        ))}
      </div>
    </div>
  );
}

/* --- gasless flow diagram (A → relayer → recipient) ----------------------- */
function FlowDiagram() {
  return (
    <>
      <div className="lb-flow" data-reveal>
        <div className="lb-fnode">
          <span className="lb-fnode-ico"><IconWallet /></span>
          <div>
            <div className="lb-fnode-tag">A · User</div>
            <div className="lb-fnode-t">Signs, off-chain</div>
            <div className="lb-fnode-s">One EIP-712 signature. No gas, no chain call, any EVM wallet.</div>
          </div>
          <div className="lb-fnode-addr">0x71C7…976F</div>
        </div>

        <div className="lb-flink lb-flink-1">
          <div className="lb-flink-top">signature</div>
          <div className="lb-flink-line"><span className="lb-flink-dot" /></div>
          <div className="lb-flink-bot"><span className="lb-flink-badge">$0 gas</span></div>
        </div>

        <div className="lb-fnode lb-fnode-mid">
          <span className="lb-fnode-ico"><IconRelay /></span>
          <div>
            <div className="lb-fnode-tag">B · Q402 relayer</div>
            <div className="lb-fnode-t">Relays it on-chain</div>
            <div className="lb-fnode-s">One transaction, gas sponsored. Moves the signer&apos;s balance, nothing else.</div>
          </div>
          <div className="lb-fnode-addr lb-addr-muted">pays the gas →</div>
        </div>

        <div className="lb-flink lb-flink-2">
          <div className="lb-flink-top">1 transaction</div>
          <div className="lb-flink-line"><span className="lb-flink-dot" /></div>
          <div className="lb-flink-bot"><span className="lb-flink-badge">on-chain</span></div>
        </div>

        <div className="lb-fnode">
          <span className="lb-fnode-ico"><IconReceive /></span>
          <div>
            <div className="lb-fnode-tag">C · Recipient</div>
            <div className="lb-fnode-t">Gets paid</div>
            <div className="lb-fnode-s">USDC lands in one block. Fully on-chain, anyone can verify.</div>
          </div>
          <div className="lb-fnode-addr">
            <img src="/marks/usdc.navy.png" alt="" className="lb-inline-coin" />+ 50.00 USDC
          </div>
        </div>
      </div>
      <p className="lb-flow-cap" data-reveal>
        <b>One signature in, one transaction out.</b> The user never touches gas.
      </p>
    </>
  );
}

/* --- gas tank feeding all 12 chains --------------------------------------- */
function GasFlow() {
  return (
    <div className="lb-gas">
      <div className="lb-gas-src">
        <span className="lb-gas-tankico"><IconTank /></span>
        <span className="lb-gas-srclabel">tank</span>
      </div>
      <div className="lb-gas-rail">
        <span className="lb-gas-dot" />
        <span className="lb-gas-dot lb-gas-dot2" />
      </div>
      <div className="lb-gas-grid">
        {CHAINS.map((ch, i) => (
          <span className="lb-gas-chain" key={ch.name} title={ch.name} style={{ animationDelay: `${i * 0.22}s` }}>
            <img src={ch.src} alt={ch.name} />
          </span>
        ))}
      </div>
    </div>
  );
}

/* --- small activity glyph for non-feature bento tiles -------------------- */
function CapMini() {
  return (
    <div className="lb-mini">
      {Array.from({ length: 4 }).map((_, i) => (
        <i key={i} className="lb-mini-d" style={{ animationDelay: `${i * 0.25}s` }} />
      ))}
    </div>
  );
}

/* --- ERC-4337 vs Q402 comparison table ------------------------------------ */
function VersusTable() {
  return (
    <div className="lb-cmp" data-reveal>
      <div className="lb-cmp-row lb-cmp-head">
        <span className="lb-cmp-d" />
        <span className="lb-cmp-a">ERC-4337</span>
        <span className="lb-cmp-b">Q402</span>
      </div>
      {VERSUS.map((r) => (
        <div className="lb-cmp-row" key={r.d}>
          <span className="lb-cmp-d">{r.d}</span>
          <span className="lb-cmp-a">{r.a}</span>
          <span className="lb-cmp-b"><span className="lb-cmp-check">✓</span>{r.b}</span>
        </div>
      ))}
    </div>
  );
}

/* --- Trust Receipt card --------------------------------------------------- */
function ReceiptCard() {
  const rows: [string, string][] = [
    ['Amount', '50.00 USDC'],
    ['Chain', 'BNB Chain'],
    ['Payer gas', '$0.000000'],
    ['Settled', '412 ms'],
    ['Signer', 'relayer EOA 0xfc77…f466'],
  ];
  return (
    <div className="lb-rcpt" data-reveal>
      <div className="lb-rcpt-top">
        <span className="lb-rcpt-brand">
          <span className="lb-rcpt-logo">Q402</span>
          <span className="lb-rcpt-doc">Trust Receipt</span>
        </span>
        <span className="lb-rcpt-id">rct_8f2a…d91e</span>
      </div>
      <div className="lb-rcpt-rows">
        {rows.map(([k, v]) => (
          <div className="lb-rcpt-row" key={k}>
            <span>{k}</span>
            <span className="lb-rcpt-v">
              {k === 'Amount' ? <img src="/marks/usdc.navy.png" alt="" className="lb-inline-coin" /> : null}
              {v}
            </span>
          </div>
        ))}
      </div>
      <div className="lb-rcpt-perf" />
      <div className="lb-rcpt-sig">
        <span className="lb-rcpt-seal"><IconSeal /></span>
        <div>
          <div className="lb-rcpt-sigt">ECDSA signature verified</div>
          <div className="lb-rcpt-sigs">Recovered from on-chain state. No Q402 API call.</div>
        </div>
      </div>
    </div>
  );
}

/* ========================================================================== */
export default function LandingBody() {
  const rootRef = useReveal();
  const ai = USE_CASES[0];

  return (
    <div ref={rootRef} className="lb-root">

      <style>{`
/* ============================================================
   LandingBody scoped styles — Direction A "Ledger" white-base
   Prefix: lb-
   ============================================================ */

.lb-root {
  --lb-ink:     var(--q-ink, #0F1D35);
  --lb-ink-80:  var(--q-ink-80, rgba(15,29,53,0.80));
  --lb-ink-62:  var(--q-ink-62, rgba(15,29,53,0.62));
  --lb-ink-40:  var(--q-ink-40, rgba(15,29,53,0.40));
  --lb-line:    var(--q-line, rgba(15,29,53,0.12));
  --lb-hair:    var(--q-line-soft, rgba(15,29,53,0.08));
  --lb-white:   var(--q-white, #FFFFFF);
  --lb-alt:     var(--q-surface-alt, #F5F6F8);
  --lb-ok:      var(--q-ok, #1C7C54);
  --lb-mono:    var(--q-font-mono, "DejaVu Sans Mono", ui-monospace, monospace);
  background: var(--lb-white);
  color: var(--lb-ink);
  font-family: var(--q-font-sans, system-ui, sans-serif);
  -webkit-font-smoothing: antialiased;
}
.lb-root * { box-sizing: border-box; }
.lb-root a { color: inherit; text-decoration: none; }

/* ---- section layout ---- */
.lb-section {
  padding: 88px 0;
}
.lb-section-alt {
  background: var(--lb-alt);
}
.lb-section-navy {
  background: var(--lb-ink);
  color: var(--q-white, #fff);
}
.lb-wrap {
  max-width: 1200px;
  margin: 0 auto;
  padding: 0 24px;
}
@media (max-width: 520px) {
  .lb-wrap { padding: 0 18px; }
  .lb-section { padding: 56px 0; }
}

/* ---- reveal ---- */
.lb-root [data-reveal] {
  opacity: 0;
  transform: translateY(18px);
  transition: opacity 0.65s cubic-bezier(0.16,1,0.3,1), transform 0.65s cubic-bezier(0.16,1,0.3,1);
}
.lb-root [data-reveal].lb-in { opacity: 1; transform: none; }
@media (prefers-reduced-motion: reduce) {
  .lb-root [data-reveal] { opacity: 1; transform: none; }
}

/* ---- section header ---- */
.lb-shead { margin-bottom: 40px; }
.lb-kick {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  font-size: 11px;
  font-weight: 700;
  letter-spacing: 0.18em;
  text-transform: uppercase;
  color: var(--lb-ink-62);
  margin-bottom: 16px;
}
.lb-kick-n {
  font-family: var(--lb-mono);
  font-weight: 700;
  font-size: 11px;
  color: var(--lb-ink-62);
}
.lb-stitle {
  font-size: clamp(26px, 3.4vw, 42px);
  font-weight: 800;
  letter-spacing: -0.034em;
  line-height: 1.05;
  color: var(--lb-ink);
  margin: 0 0 14px;
}
.lb-section-navy .lb-stitle { color: var(--q-white, #fff); }
.lb-sub {
  font-size: clamp(15px, 1.5vw, 16.5px);
  color: var(--lb-ink-62);
  line-height: 1.55;
  max-width: 60ch;
  margin: 0;
}
.lb-section-navy .lb-sub { color: rgba(255,255,255,0.70); }

/* ---- inline coin ---- */
.lb-inline-coin {
  width: 15px;
  height: 15px;
  border-radius: 50%;
  object-fit: cover;
  display: inline-block;
  vertical-align: -2px;
  margin-right: 5px;
}

/* ============================================================
   CHAIN STRIP
   ============================================================ */
.lb-strip-wrap {
  border-top: 1px solid var(--lb-line);
  border-bottom: 1px solid var(--lb-line);
  padding: 36px 24px;
  max-width: 1200px;
  margin: 0 auto;
}
.lb-strip-eyebrow {
  font-size: 11px;
  font-weight: 700;
  letter-spacing: 0.18em;
  text-transform: uppercase;
  color: var(--lb-ink-62);
  margin: 0 0 20px;
}
.lb-chain-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(160px, 1fr));
  gap: 10px;
}
@media (max-width: 390px) {
  .lb-chain-grid {
    grid-template-columns: repeat(2, 1fr);
  }
}
.lb-strip-hairline {
  height: 1px;
  background: var(--lb-line);
  margin: 22px 0;
}
.lb-token-row {
  display: flex;
  align-items: center;
  gap: 16px;
  flex-wrap: wrap;
}
.lb-token-label {
  font-size: 11px;
  font-weight: 700;
  letter-spacing: 0.12em;
  text-transform: uppercase;
  color: var(--lb-ink-62);
  flex-shrink: 0;
}
.lb-token-chips {
  display: flex;
  gap: 10px;
  flex-wrap: wrap;
}

/* ============================================================
   FLOW DIAGRAM (How it works)
   ============================================================ */
.lb-flow {
  margin-top: 36px;
  display: flex;
  align-items: stretch;
  gap: 0;
}
@media (max-width: 820px) {
  .lb-flow { flex-direction: column; }
}
.lb-fnode {
  flex: 0 0 220px;
  border: 1px solid var(--lb-line);
  border-radius: 16px;
  background: var(--lb-white);
  box-shadow: 0 1px 2px rgba(15,29,53,0.05), 0 6px 18px rgba(15,29,53,0.06);
  padding: 18px;
  display: flex;
  flex-direction: column;
  gap: 10px;
}
@media (max-width: 820px) { .lb-fnode { flex: 1 1 auto; } }
.lb-fnode-mid {
  border-color: rgba(15,29,53,0.25);
  box-shadow: 0 1px 2px rgba(15,29,53,0.05), 0 8px 24px rgba(15,29,53,0.10);
}
.lb-fnode-ico {
  width: 42px;
  height: 42px;
  border-radius: 10px;
  border: 1px solid var(--lb-line);
  display: flex;
  align-items: center;
  justify-content: center;
  color: var(--lb-ink);
  background: var(--lb-alt);
}
.lb-fnode-tag {
  font-size: 10px;
  font-weight: 700;
  letter-spacing: 0.14em;
  text-transform: uppercase;
  color: var(--lb-ink-62);
  margin-bottom: 6px;
}
.lb-fnode-t {
  font-size: 17px;
  font-weight: 700;
  letter-spacing: -0.02em;
  color: var(--lb-ink);
  margin-bottom: 6px;
}
.lb-fnode-s {
  font-size: 13px;
  color: var(--lb-ink-62);
  line-height: 1.5;
}
.lb-fnode-addr {
  font-family: var(--lb-mono);
  font-size: 11.5px;
  color: var(--lb-ink);
  margin-top: auto;
  padding-top: 12px;
  border-top: 1px solid var(--lb-hair);
  display: flex;
  align-items: center;
}
.lb-addr-muted { color: var(--lb-ink-62); }

.lb-flink {
  flex: 1 1 auto;
  min-width: 80px;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  padding: 0 8px;
}
@media (max-width: 820px) {
  .lb-flink { min-height: 88px; padding: 10px 0; }
}
.lb-flink-line {
  position: relative;
  width: 100%;
  height: 2px;
  border-radius: 2px;
  background: var(--lb-line);
}
@media (max-width: 820px) {
  .lb-flink-line {
    width: 2px;
    height: auto;
    align-self: center;
    min-height: 50px;
  }
}
.lb-flink-line::after {
  content: "";
  position: absolute;
  right: -1px;
  top: 50%;
  transform: translateY(-50%) rotate(45deg);
  width: 7px;
  height: 7px;
  border-top: 2px solid var(--lb-ink-62);
  border-right: 2px solid var(--lb-ink-62);
}
@media (max-width: 820px) {
  .lb-flink-line::after {
    right: auto;
    left: 50%;
    top: auto;
    bottom: -1px;
    transform: translateX(-50%) rotate(135deg);
  }
}
.lb-flink-dot {
  position: absolute;
  top: 50%;
  left: 0;
  width: 8px;
  height: 8px;
  border-radius: 50%;
  background: var(--lb-ink);
  transform: translate(-50%, -50%);
  animation: lbTravelH 2.6s cubic-bezier(0.6,0,0.4,1) infinite;
}
.lb-flink-2 .lb-flink-dot { animation-delay: 1.3s; }
@keyframes lbTravelH {
  0%   { left: 0; opacity: 0; }
  9%   { opacity: 1; }
  88%  { opacity: 1; }
  100% { left: 100%; opacity: 0; }
}
@media (max-width: 820px) {
  .lb-flink-dot { top: 0; left: 50%; animation-name: lbTravelV; }
  @keyframes lbTravelV {
    0%   { top: 0; opacity: 0; }
    9%   { opacity: 1; }
    88%  { opacity: 1; }
    100% { top: 100%; opacity: 0; }
  }
}
.lb-flink-top {
  font-size: 10.5px;
  font-weight: 500;
  letter-spacing: 0.04em;
  color: var(--lb-ink-62);
  margin-bottom: 12px;
  text-align: center;
  white-space: nowrap;
}
.lb-flink-bot { margin-top: 12px; }
.lb-flink-badge {
  font-size: 10px;
  font-weight: 700;
  letter-spacing: 0.1em;
  text-transform: uppercase;
  color: var(--lb-ink);
  border: 1px solid var(--lb-line);
  border-radius: 999px;
  padding: 4px 10px;
  background: var(--lb-alt);
  white-space: nowrap;
}
.lb-flow-cap {
  margin-top: 18px;
  color: var(--lb-ink-62);
  font-size: 13.5px;
  text-align: center;
}
.lb-flow-cap b { color: var(--lb-ink); font-weight: 600; }
@media (prefers-reduced-motion: reduce) {
  .lb-flink-dot { animation: none; left: 100%; opacity: 1; }
}

/* ============================================================
   AI AGENTS SECTION
   ============================================================ */
.lb-ai {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 44px;
  align-items: start;
}
@media (max-width: 860px) {
  .lb-ai { grid-template-columns: 1fr; gap: 28px; }
}
.lb-ai-left { display: flex; flex-direction: column; gap: 28px; }
.lb-ai-lead {
  font-size: clamp(17px, 1.7vw, 21px);
  font-weight: 500;
  line-height: 1.45;
  letter-spacing: -0.01em;
  color: var(--lb-ink-62);
  max-width: 36ch;
  margin: 16px 0 18px;
}
.lb-ai-lead b { color: var(--lb-ink); font-weight: 700; }
.lb-ai-groups { display: flex; flex-direction: column; gap: 20px; }
.lb-ai-glabel {
  display: block;
  font-size: 10px;
  font-weight: 700;
  letter-spacing: 0.18em;
  text-transform: uppercase;
  color: var(--lb-ink-40);
  margin-bottom: 10px;
}
.lb-integrations { display: flex; flex-wrap: wrap; gap: 8px; }
.lb-int {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  border: 1px solid var(--lb-line);
  border-radius: 999px;
  padding: 6px 14px 6px 6px;
  background: var(--lb-white);
  font-size: 12.5px;
  font-weight: 600;
  color: var(--lb-ink-80);
  transition: border-color 0.15s;
}
.lb-int:hover { border-color: rgba(15,29,53,0.28); }
.lb-int-logo {
  width: 22px;
  height: 22px;
  border-radius: 6px;
  object-fit: cover;
  flex-shrink: 0;
}
.lb-use-chips { display: flex; flex-wrap: wrap; gap: 7px; }
.lb-chip {
  font-size: 10.5px;
  font-weight: 600;
  letter-spacing: 0.08em;
  text-transform: uppercase;
  color: var(--lb-ink-62);
  border: 1px solid var(--lb-line);
  border-radius: 999px;
  padding: 5px 11px;
  background: var(--lb-alt);
}
.lb-use-clients { display: flex; gap: 9px; align-items: center; flex-wrap: wrap; }
.lb-clogo {
  width: 26px;
  height: 26px;
  flex-shrink: 0;
  border-radius: 7px;
  background: var(--lb-white);
  border: 1px solid var(--lb-line);
  overflow: hidden;
  display: inline-flex;
  align-items: center;
  justify-content: center;
}
.lb-clogo img { width: 100%; height: 100%; object-fit: contain; padding: 4px; }
.lb-clogo img.lb-inv { filter: invert(1); }

/* chat demo — dark terminal on light page */
.lb-chat {
  position: relative;
  display: flex;
  flex-direction: column;
  border-radius: 14px;
  overflow: hidden;
  background: #0B1322;
  border: 1px solid rgba(255,255,255,0.09);
  box-shadow: 0 2px 4px rgba(15,29,53,0.08), 0 24px 60px rgba(15,29,53,0.14);
  color: rgba(255,255,255,0.88);
}
.lb-chat-bar {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 12px 18px;
  border-bottom: 1px solid rgba(255,255,255,0.07);
  background: rgba(255,255,255,0.02);
}
.lb-chat-dots { display: flex; gap: 6px; }
.lb-chat-dots i { width: 10px; height: 10px; border-radius: 50%; }
.lb-chat-dots i:nth-child(1) { background: #FF5F57; }
.lb-chat-dots i:nth-child(2) { background: #FEBC2E; }
.lb-chat-dots i:nth-child(3) { background: #28C840; }
.lb-chat-name {
  font-size: 11px;
  font-weight: 600;
  color: rgba(255,255,255,0.38);
  letter-spacing: 0.03em;
  margin-left: 6px;
}
.lb-chat-run {
  margin-left: auto;
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: 10px;
  font-weight: 700;
  letter-spacing: 0.14em;
  text-transform: uppercase;
  color: rgba(255,255,255,0.38);
}
.lb-dot-live {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: #3ECF8E;
  display: inline-block;
  animation: lbPulseG 2.4s infinite;
}
@keyframes lbPulseG {
  0%   { box-shadow: 0 0 0 0 rgba(62,207,142,0.5); }
  70%  { box-shadow: 0 0 0 6px rgba(62,207,142,0); }
  100% { box-shadow: 0 0 0 0 rgba(62,207,142,0); }
}
.lb-chat-body {
  flex: 1;
  padding: 4px 20px;
  font-family: var(--lb-mono);
  font-size: 12.5px;
}
.lb-turn {
  padding: 14px 0;
  border-bottom: 1px solid rgba(255,255,255,0.06);
  opacity: 0;
  transform: translateY(5px);
  transition: opacity 0.4s cubic-bezier(0.16,1,0.3,1), transform 0.4s cubic-bezier(0.16,1,0.3,1);
}
.lb-turn:last-child { border-bottom: none; }
.lb-turn-on { opacity: 1; transform: none; }
.lb-turn-who {
  font-family: var(--q-font-sans, system-ui);
  font-size: 9px;
  font-weight: 700;
  letter-spacing: 0.16em;
  text-transform: uppercase;
  color: rgba(255,255,255,0.38);
  margin-bottom: 7px;
  display: flex;
  align-items: center;
  gap: 6px;
}
.lb-turn-agent .lb-turn-who { color: rgba(255,255,255,0.55); }
.lb-turn-t { color: rgba(255,255,255,0.88); line-height: 1.6; word-break: break-word; }
.lb-turn-agent .lb-turn-t {
  display: block;
  background: rgba(255,255,255,0.04);
  border: 1px solid rgba(255,255,255,0.09);
  border-left: 2px solid rgba(255,255,255,0.4);
  border-radius: 7px;
  padding: 8px 11px;
  color: rgba(255,255,255,0.82);
}
.lb-turn-meta { margin-top: 8px; color: #3ECF8E; font-size: 12px; font-weight: 600; }
@media (prefers-reduced-motion: reduce) {
  .lb-turn { opacity: 1; transform: none; }
}

/* ============================================================
   CAPABILITIES BENTO
   ============================================================ */
.lb-bento {
  display: grid;
  grid-template-columns: repeat(4, 1fr);
  gap: 14px;
  margin-top: 28px;
  grid-template-areas:
    "tank tank aave ccip"
    "tank tank morpho morpho"
    "batch batch wallet recur";
}
@media (max-width: 860px) {
  .lb-bento {
    grid-template-columns: repeat(2, 1fr);
    grid-template-areas:
      "tank tank"
      "aave ccip"
      "morpho morpho"
      "batch batch"
      "wallet recur";
  }
}
@media (max-width: 560px) {
  .lb-bento { grid-template-columns: 1fr; grid-template-areas: none; }
}
.lb-bento-tile {
  display: flex;
  flex-direction: column;
  justify-content: flex-start;
  gap: 12px;
  border: 1px solid var(--lb-line);
  border-radius: 16px;
  background: var(--lb-white);
  box-shadow: 0 1px 2px rgba(15,29,53,0.04), 0 4px 12px rgba(15,29,53,0.05);
  padding: 20px;
  min-height: 140px;
  min-width: 0;
  overflow: hidden;
  transition: transform 0.18s, border-color 0.2s, box-shadow 0.2s;
}
@media (max-width: 560px) {
  .lb-bento-tile { grid-area: auto !important; }
}
@media (max-width: 450px) {
  .lb-bento-feature .lb-gas { display: none; }
}
.lb-bento-tile:hover {
  transform: translateY(-2px);
  border-color: rgba(15,29,53,0.22);
  box-shadow: 0 2px 4px rgba(15,29,53,0.05), 0 10px 28px rgba(15,29,53,0.10);
}
.lb-bento-top { display: flex; align-items: center; gap: 10px; }
.lb-bento-top .lb-tag { margin-left: auto; }
.lb-bento-ico {
  width: 34px;
  height: 34px;
  border-radius: 10px;
  display: grid;
  place-items: center;
  flex-shrink: 0;
  color: var(--lb-ink);
  background: var(--lb-alt);
  border: 1px solid var(--lb-line);
}
.lb-bento-ico img { width: 22px; height: 22px; border-radius: 6px; object-fit: contain; }
.lb-bento-t {
  font-size: 15.5px;
  font-weight: 700;
  letter-spacing: -0.02em;
  color: var(--lb-ink);
  margin-bottom: 5px;
}
.lb-bento-s { color: var(--lb-ink-62); font-size: 13px; line-height: 1.5; }
.lb-bento-feature {
  padding: 28px;
  background: var(--lb-alt);
  border-color: rgba(15,29,53,0.16);
  box-shadow: 0 1px 2px rgba(15,29,53,0.04), 0 8px 24px rgba(15,29,53,0.08);
}
.lb-bento-feature .lb-bento-t {
  font-size: clamp(20px, 2.2vw, 27px);
  margin-bottom: 8px;
}
.lb-bento-feature .lb-bento-s {
  font-size: 14px;
  max-width: 36ch;
  color: var(--lb-ink-62);
}
.lb-bento-wide { min-height: 0; }
.lb-tag {
  font-size: 10px;
  font-weight: 700;
  letter-spacing: 0.14em;
  text-transform: uppercase;
  padding: 4px 9px;
  border-radius: 999px;
  border: 1px solid var(--lb-line);
  color: var(--lb-ink-62);
  background: var(--lb-alt);
}
.lb-tag-live {
  color: var(--lb-ok);
  border-color: rgba(28,124,84,0.3);
  background: rgba(28,124,84,0.07);
}

/* gas tank → 12 chains animation */
.lb-gas {
  margin-top: auto;
  display: flex;
  align-items: flex-start;
  gap: 12px;
  padding-top: 18px;
}
.lb-gas-src { display: flex; flex-direction: column; align-items: center; gap: 5px; flex-shrink: 0; }
.lb-gas-tankico {
  width: 44px;
  height: 44px;
  border-radius: 12px;
  display: grid;
  place-items: center;
  color: var(--lb-ink);
  background: var(--lb-white);
  border: 1px solid var(--lb-line);
  box-shadow: 0 1px 3px rgba(15,29,53,0.07);
  animation: lbGasPump 2.6s ease-in-out infinite;
}
@keyframes lbGasPump {
  0%, 100% { box-shadow: 0 1px 3px rgba(15,29,53,0.07); }
  50%       { box-shadow: 0 0 0 3px rgba(15,29,53,0.08); }
}
.lb-gas-srclabel {
  font-size: 9px;
  font-weight: 700;
  letter-spacing: 0.16em;
  text-transform: uppercase;
  color: var(--lb-ink-40);
}
.lb-gas-rail {
  position: relative;
  flex-shrink: 0;
  width: 38px;
  height: 2px;
  margin-top: 21px;
  background: linear-gradient(90deg, rgba(15,29,53,0.35), rgba(15,29,53,0.06));
}
.lb-gas-dot {
  position: absolute;
  top: 50%;
  left: 0;
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: var(--lb-ink);
  transform: translate(-50%, -50%);
  animation: lbGasTravel 2.4s linear infinite;
  opacity: 0.65;
}
.lb-gas-dot2 { animation-delay: 1.2s; }
@keyframes lbGasTravel {
  0%   { left: 0; opacity: 0; }
  12%  { opacity: 0.65; }
  85%  { opacity: 0.65; }
  100% { left: 100%; opacity: 0; }
}
.lb-gas-grid {
  flex: 1;
  display: grid;
  grid-template-columns: repeat(5, 1fr);
  gap: 8px;
}
.lb-gas-chain {
  position: relative;
  display: grid;
  place-items: center;
  width: 32px;
  height: 32px;
  border-radius: 50%;
  justify-self: center;
  background: var(--lb-white);
  border: 1px solid var(--lb-line);
  animation: lbGasGlow 2.4s ease-in-out infinite;
}
.lb-gas-chain img { width: 22px; height: 22px; border-radius: 50%; object-fit: cover; }
@keyframes lbGasGlow {
  0%, 70%, 100% { box-shadow: none; }
  16%           { box-shadow: 0 0 8px 2px rgba(15,29,53,0.14); border-color: rgba(15,29,53,0.3); }
}
.lb-mini {
  margin-top: auto;
  display: flex;
  align-items: center;
  gap: 6px;
  padding-top: 14px;
}
.lb-mini-d {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: var(--lb-line);
  animation: lbMiniSeq 1.9s ease-in-out infinite;
}
@keyframes lbMiniSeq {
  0%, 68%, 100% { opacity: 0.4; transform: scale(0.85); }
  18%           { opacity: 1; transform: scale(1.15); background: var(--lb-ink-62); }
}
@media (prefers-reduced-motion: reduce) {
  .lb-gas-tankico, .lb-gas-dot, .lb-gas-chain, .lb-mini-d { animation: none; }
}

/* ============================================================
   TRUST & SECURITY
   ============================================================ */
.lb-trust {
  display: grid;
  grid-template-columns: 1fr 1.05fr;
  gap: 44px;
  margin-top: 28px;
  align-items: start;
}
@media (max-width: 820px) {
  .lb-trust { grid-template-columns: 1fr; gap: 30px; }
}
.lb-trust-points { display: flex; flex-direction: column; }
.lb-trust-row {
  display: grid;
  grid-template-columns: auto 1fr;
  gap: 16px;
  padding: 16px 0;
  border-top: 1px solid var(--lb-hair);
}
.lb-trust-row:first-child { border-top: none; padding-top: 0; }
.lb-trust-n {
  font-family: var(--lb-mono);
  font-weight: 700;
  font-size: 12px;
  color: var(--lb-ink-62);
  padding-top: 3px;
}
.lb-trust-t {
  font-size: 15px;
  font-weight: 700;
  letter-spacing: -0.02em;
  color: var(--lb-ink);
  margin-bottom: 5px;
}
.lb-trust-b { color: var(--lb-ink-62); font-size: 13.5px; line-height: 1.55; max-width: 48ch; }

/* Trust receipt card */
.lb-rcpt {
  border: 1px solid var(--lb-line);
  border-radius: 16px;
  background: var(--lb-white);
  box-shadow: 0 1px 2px rgba(15,29,53,0.04), 0 6px 20px rgba(15,29,53,0.07);
  display: flex;
  flex-direction: column;
}
@media (min-width: 821px) {
  .lb-rcpt { align-self: stretch; }
}
.lb-rcpt-top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 18px 24px;
  border-bottom: 1px solid var(--lb-hair);
}
.lb-rcpt-brand { display: flex; align-items: center; gap: 10px; }
.lb-rcpt-logo {
  font-size: 17px;
  font-weight: 800;
  letter-spacing: -0.025em;
  color: var(--lb-ink);
}
.lb-rcpt-doc {
  font-size: 12.5px;
  font-weight: 600;
  color: var(--lb-ink-62);
  padding-left: 10px;
  border-left: 1px solid var(--lb-hair);
}
.lb-rcpt-id {
  font-family: var(--lb-mono);
  font-size: 12.5px;
  color: var(--lb-ink-62);
}
.lb-rcpt-rows {
  padding: 8px 24px;
  flex: 1;
  display: flex;
  flex-direction: column;
  justify-content: center;
}
.lb-rcpt-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 12px 0;
  border-bottom: 1px dashed var(--lb-hair);
  font-size: 14px;
  color: var(--lb-ink-62);
}
.lb-rcpt-row:last-child { border-bottom: none; }
.lb-rcpt-v {
  font-family: var(--lb-mono);
  font-size: 13.5px;
  color: var(--lb-ink);
  text-align: right;
  display: flex;
  align-items: center;
}
.lb-rcpt-perf {
  height: 0;
  border-top: 1px dashed var(--lb-line);
  position: relative;
}
.lb-rcpt-perf::before,
.lb-rcpt-perf::after {
  content: "";
  position: absolute;
  top: -8px;
  width: 16px;
  height: 16px;
  border-radius: 50%;
  background: var(--lb-alt);
  border: 1px solid var(--lb-line);
}
.lb-rcpt-perf::before { left: -9px; }
.lb-rcpt-perf::after  { right: -9px; }
.lb-rcpt-sig {
  display: flex;
  gap: 14px;
  align-items: center;
  padding: 20px 24px;
}
.lb-rcpt-seal {
  width: 48px;
  height: 48px;
  flex: 0 0 48px;
  border-radius: 50%;
  border: 1px solid var(--lb-line);
  display: flex;
  align-items: center;
  justify-content: center;
  color: var(--lb-ok);
  background: rgba(28,124,84,0.07);
}
.lb-rcpt-sigt {
  font-size: 14.5px;
  font-weight: 700;
  color: var(--lb-ink);
  margin-bottom: 4px;
}
.lb-rcpt-sigs { font-size: 12.5px; color: var(--lb-ink-62); line-height: 1.5; }

/* ============================================================
   COMPARISON TABLE
   ============================================================ */
.lb-cmp {
  margin-top: 32px;
  border: 1px solid var(--lb-line);
  border-radius: 14px;
  overflow: hidden;
  background: var(--lb-white);
  box-shadow: 0 1px 2px rgba(15,29,53,0.04), 0 4px 12px rgba(15,29,53,0.05);
}
.lb-cmp-row {
  display: grid;
  grid-template-columns: 1.1fr 1fr 1.25fr;
  align-items: stretch;
  border-top: 1px solid var(--lb-hair);
}
.lb-cmp-row:first-child { border-top: none; }
.lb-cmp-d {
  padding: 14px 20px;
  font-weight: 600;
  font-size: 14px;
  color: var(--lb-ink);
  display: flex;
  align-items: center;
}
.lb-cmp-a {
  padding: 14px 20px;
  color: var(--lb-ink-62);
  font-size: 14px;
  display: flex;
  align-items: center;
}
.lb-cmp-b {
  padding: 14px 20px;
  color: var(--lb-ink);
  font-size: 14px;
  font-weight: 500;
  display: flex;
  align-items: center;
  gap: 9px;
  background: var(--lb-alt);
  border-left: 1px solid var(--lb-line);
}
.lb-cmp-check {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 17px;
  height: 17px;
  border-radius: 50%;
  background: rgba(28,124,84,0.12);
  color: var(--lb-ok);
  font-size: 10px;
  font-weight: 700;
  flex-shrink: 0;
}
.lb-cmp-head {
  font-size: 11px;
  font-weight: 700;
  letter-spacing: 0.14em;
  text-transform: uppercase;
}
.lb-cmp-head .lb-cmp-a { color: var(--lb-ink-40); }
.lb-cmp-head .lb-cmp-b { color: var(--lb-ink); font-weight: 800; }
@media (max-width: 620px) {
  .lb-cmp-head { display: none; }
  .lb-cmp-row { grid-template-columns: 1fr 1fr; }
  .lb-cmp-d {
    grid-column: 1 / -1;
    padding: 12px 16px 2px;
    font-size: 10.5px;
    letter-spacing: 0.10em;
    text-transform: uppercase;
    color: var(--lb-ink-62);
  }
  .lb-cmp-a, .lb-cmp-b { padding: 8px 16px 14px; }
}

/* ============================================================
   PRICING
   ============================================================ */
.lb-price {
  display: grid;
  grid-template-columns: repeat(5, 1fr);
  gap: 12px;
  margin-top: 28px;
  align-items: stretch;
}
@media (max-width: 1024px) {
  .lb-price { grid-template-columns: repeat(2, 1fr); }
}
@media (max-width: 520px) {
  .lb-price { grid-template-columns: 1fr; }
}
.lb-tier {
  padding: 24px 20px;
  border-radius: 16px;
  border: 1px solid var(--lb-line);
  background: var(--lb-white);
  box-shadow: 0 1px 2px rgba(15,29,53,0.04), 0 4px 12px rgba(15,29,53,0.05);
  display: flex;
  flex-direction: column;
  min-height: 360px;
  position: relative;
  transition: transform 0.18s, border-color 0.2s, box-shadow 0.2s;
}
.lb-tier:hover {
  transform: translateY(-2px);
  border-color: rgba(15,29,53,0.22);
  box-shadow: 0 2px 4px rgba(15,29,53,0.05), 0 12px 32px rgba(15,29,53,0.10);
}
.lb-tier-pop {
  border-color: rgba(15,29,53,0.28);
  background: var(--lb-alt);
  box-shadow: 0 1px 2px rgba(15,29,53,0.06), 0 10px 30px rgba(15,29,53,0.12);
}
@media (min-width: 1025px) {
  .lb-tier-pop { transform: translateY(-8px); }
  .lb-tier-pop:hover { transform: translateY(-11px); }
}
.lb-tier-flag {
  position: absolute;
  top: -10px;
  left: 50%;
  transform: translateX(-50%);
  font-size: 9px;
  font-weight: 700;
  letter-spacing: 0.16em;
  text-transform: uppercase;
  color: var(--lb-white);
  background: var(--lb-ink);
  border-radius: 999px;
  padding: 4px 12px;
  white-space: nowrap;
}
.lb-tier-name {
  font-size: 11px;
  font-weight: 700;
  letter-spacing: 0.16em;
  text-transform: uppercase;
  color: var(--lb-ink-62);
  margin-bottom: 14px;
}
.lb-tier-name-accent { color: var(--lb-ink); }
.lb-tier-price {
  font-size: 38px;
  font-weight: 800;
  letter-spacing: -0.044em;
  line-height: 1;
  color: var(--lb-ink);
}
.lb-tier-per { font-size: 11.5px; color: var(--lb-ink-40); margin-top: 7px; }
.lb-tier-desc { font-size: 13px; color: var(--lb-ink-62); margin: 13px 0 15px; line-height: 1.5; min-height: 40px; }
.lb-tier-feats { list-style: none; padding: 0; margin: 0 0 16px; flex: 1; }
.lb-tier-feats li {
  display: grid;
  grid-template-columns: 16px 1fr;
  gap: 8px;
  padding: 7px 0;
  font-size: 13px;
  color: var(--lb-ink);
  border-top: 1px solid var(--lb-hair);
}
.lb-tier-feats li:first-child { border-top: none; }
.lb-fmk { color: var(--lb-ok); font-weight: 700; font-size: 12px; line-height: 1.5; }
.lb-tier-cta {
  display: block;
  text-align: center;
  padding: 12px;
  border-radius: 10px;
  font-size: 13px;
  font-weight: 700;
  letter-spacing: 0.01em;
  transition: transform 0.14s, box-shadow 0.18s, background 0.18s, border-color 0.18s, color 0.18s;
}
.lb-root .lb-tier-cta-pri {
  background: var(--lb-ink);
  color: var(--lb-white);
  box-shadow: 0 4px 14px rgba(15,29,53,0.22);
}
.lb-tier-cta-pri:hover {
  transform: translateY(-1px);
  box-shadow: 0 6px 20px rgba(15,29,53,0.30);
}
.lb-tier-cta-out {
  border: 1px solid var(--lb-line);
  color: var(--lb-ink);
  background: transparent;
}
.lb-tier-cta-out:hover {
  border-color: rgba(15,29,53,0.3);
  background: var(--lb-alt);
}
.lb-costline { margin-top: 22px; color: var(--lb-ink-40); font-size: 13px; }
.lb-costline a { color: var(--lb-ink-62); transition: color 0.15s; }
.lb-costline a:hover { color: var(--lb-ink); }

/* ============================================================
   CLOSING CTA (navy band)
   ============================================================ */
.lb-close-wrap {
  background: var(--lb-ink);
  color: var(--q-white, #fff);
  border-radius: 20px;
  padding: 40px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 24px;
  flex-wrap: wrap;
}
.lb-close-k {
  font-size: 11px;
  font-weight: 700;
  letter-spacing: 0.18em;
  text-transform: uppercase;
  color: rgba(255,255,255,0.55);
  margin-bottom: 8px;
}
.lb-close-h {
  font-size: clamp(22px, 2.8vw, 30px);
  font-weight: 800;
  letter-spacing: -0.03em;
  line-height: 1.08;
  color: var(--q-white, #fff);
  margin: 0;
}
.lb-close-cta {
  display: flex;
  flex-wrap: wrap;
  gap: 12px;
  align-items: center;
}
.lb-root .lb-btn-pri {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 12px 24px;
  border-radius: 999px;
  background: var(--q-white, #fff);
  color: var(--lb-ink);
  font-weight: 700;
  font-size: 14px;
  transition: opacity 0.15s;
}
.lb-btn-pri:hover { opacity: 0.88; }
.lb-btn-out-w {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 12px 24px;
  border-radius: 999px;
  border: 1.5px solid rgba(255,255,255,0.3);
  color: var(--q-white, #fff);
  font-weight: 600;
  font-size: 14px;
  transition: background 0.15s, border-color 0.15s;
}
.lb-btn-out-w:hover {
  background: rgba(255,255,255,0.07);
  border-color: rgba(255,255,255,0.5);
}
`}</style>

      {/* ========================= NAVY BAND (Direction B) ========================= */}
      <NavyBandSection />

      {/* ========================= HOW IT WORKS ========================= */}
      <section id="how-it-works" className="lb-section">
        <div className="lb-wrap">
          <Shead
            index="01" kicker="How it works"
            sub="The whole gasless flow, identical on every EVM chain we run."
          >
            Three addresses. One transaction.
          </Shead>

          <FlowDiagram />
        </div>
      </section>

      {/* ========================= USE CASES / AI AGENTS ========================= */}
      <section id="use-cases" className="lb-section lb-section-alt">
        <div className="lb-wrap">
          <div className="lb-ai" data-reveal>
            <div className="lb-ai-left">
              <div>
                <Shead
                  index="02" kicker="Agent infrastructure"
                  sub="Claude, Codex, Cursor, Cline, or your own agent, paying over MCP."
                >
                  Tell your agent. It pays.
                </Shead>
                <p className="lb-ai-lead">
                  One tool call <b>settles the payment, signs a Trust Receipt, and sponsors the gas.</b>
                </p>
                <div className="lb-use-chips">
                  {ai.chips.map((ch) => <span className="lb-chip" key={ch}>{ch}</span>)}
                </div>
              </div>
              <div className="lb-ai-groups">
                <div>
                  <span className="lb-ai-glabel">Runs in any MCP client</span>
                  <div className="lb-use-clients">
                    {AI_CLIENTS.map((cl) => (
                      <ClientLogo key={cl.name} src={cl.src} name={cl.name} inv={cl.invert} />
                    ))}
                  </div>
                </div>
                <div>
                  <span className="lb-ai-glabel">Plugs into</span>
                  <div className="lb-integrations">
                    {INTEGRATIONS.map((it) => (
                      <span className="lb-int" key={it.name}>
                        <img src={it.src} alt={it.name} className="lb-int-logo" />
                        {it.name}
                      </span>
                    ))}
                  </div>
                </div>
              </div>
            </div>

            <ChatDemo turns={ai.chat} />
          </div>
        </div>
      </section>

      {/* ========================= CAPABILITIES ========================= */}
      <section className="lb-section">
        <div className="lb-wrap">
          <Shead
            index="03" kicker="Capabilities"
            sub="The SDK and MCP server go well past one-shot payments."
          >
            Beyond a single transfer.
          </Shead>

          <div className="lb-bento" data-reveal>
            {CAPABILITIES.map((c) => (
              <div
                className={`lb-bento-tile ${'feature' in c && c.feature ? 'lb-bento-feature' : ''} ${c.area === 'batch' || c.area === 'morpho' ? 'lb-bento-wide' : ''}`}
                key={c.t}
                style={{ gridArea: c.area }}
              >
                <div className="lb-bento-top">
                  <span className="lb-bento-ico">
                    {'logo' in c && c.logo ? <img src={c.logo} alt="" /> : <CapIcon name={c.icon} />}
                  </span>
                  <span className={`lb-tag ${c.tag === 'Live' ? 'lb-tag-live' : ''}`}>{c.tag}</span>
                </div>
                <div>
                  <div className="lb-bento-t">{c.t}</div>
                  <div className="lb-bento-s">{c.s}</div>
                </div>
                {'feature' in c && c.feature
                  ? <GasFlow />
                  : c.area === 'batch' || c.area === 'morpho'
                    ? null
                    : <CapMini />}
              </div>
            ))}
          </div>
        </div>
      </section>

      {/* ========================= TRUST & SECURITY ========================= */}
      <section className="lb-section lb-section-alt">
        <div className="lb-wrap">
          <Shead
            index="04" kicker="Trust & security"
            sub="On payments the user signs; Agent Wallets use an encrypted managed key for autonomous agents."
          >
            Checked before every payment. Verifiable after.
          </Shead>

          <div className="lb-trust" data-reveal>
            <div className="lb-trust-points">
              {SECURITY.map((s) => (
                <div className="lb-trust-row" key={s.n}>
                  <span className="lb-trust-n">{s.n}</span>
                  <div>
                    <div className="lb-trust-t">{s.t}</div>
                    <p className="lb-trust-b">{s.body}</p>
                  </div>
                </div>
              ))}
            </div>
            <ReceiptCard />
          </div>
        </div>
      </section>

      {/* ========================= WHY Q402 / VS 4337 ========================= */}
      <section className="lb-section">
        <div className="lb-wrap">
          <Shead
            index="05" kicker="Why Q402"
            sub="Vanilla EOAs via EIP-7702. No account-abstraction tax."
          >
            No bundler. No paymaster.
          </Shead>

          <VersusTable />
        </div>
      </section>

      {/* ========================= PRICING ========================= */}
      <section id="pricing" className="lb-section lb-section-alt">
        <div className="lb-wrap">
          <Shead
            index="06" kicker="Pricing"
            sub="Credits plus 30-day access. Top up in-window to upgrade your tier."
          >
            Pick a plan. Ship today.
          </Shead>

          <div className="lb-price" data-reveal>
            {PRICING.map((t) => (
              <div className={`lb-tier ${t.popular ? 'lb-tier-pop' : ''}`} key={t.name}>
                {t.popular ? <span className="lb-tier-flag">Most popular</span> : null}
                <div className={`lb-tier-name ${t.accent ? 'lb-tier-name-accent' : ''}`}>{t.name}</div>
                <div className="lb-tier-price">{t.price}</div>
                <div className="lb-tier-per">{t.period}</div>
                <p className="lb-tier-desc">{t.desc}</p>
                <ul className="lb-tier-feats">
                  {t.feats.map((f) => (
                    <li key={f}><span className="lb-fmk">✓</span>{f}</li>
                  ))}
                </ul>
                <a
                  className={`lb-tier-cta ${t.accent || t.popular ? 'lb-tier-cta-pri' : 'lb-tier-cta-out'}`}
                  href={t.href}
                >
                  {t.cta}{t.accent ? ' →' : ''}
                </a>
              </div>
            ))}
          </div>

          <p className="lb-costline" data-reveal>
            Same tier prices on every supported chain. &nbsp;·&nbsp;
            <a href="/payment">Custom quote →</a> &nbsp;·&nbsp;
            <a href="/docs">Docs →</a>
          </p>
        </div>
      </section>

      {/* ========================= CLOSING CTA ========================= */}
      <section id="contact" className="lb-section">
        <div className="lb-wrap">
          <div className="lb-close-wrap" data-reveal>
            <div>
              <div className="lb-close-k">Get started</div>
              <h2 className="lb-close-h">Ship gasless payments today.</h2>
            </div>
            <div className="lb-close-cta">
              <a className="lb-btn-pri" href="/event">Start free trial →</a>
              <a className="lb-btn-out-w" href="/docs">Read the docs ↗</a>
            </div>
          </div>
        </div>
      </section>

    </div>
  );
}
