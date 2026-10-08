"use client";

/**
 * EscrowView - the Escrow top-nav view, as a management console.
 * Restyled to the white console design (console.css classes).
 * ZERO behavior/logic changes — only markup/style.
 */

import { useState, useRef } from "react";
import { V2AccentScope } from "../primitives";
import { useIsMobile } from "../../../lib/use-is-mobile";
import { EscrowList, type EscrowCounts } from "./EscrowList";
import { EscrowComposerModal } from "./EscrowComposerModal";
import type { Scope } from "../theme";

export interface EscrowViewProps {
  ownerAddress: string | null;
  signMessage: (message: string) => Promise<string | null>;
  scope: Scope;
}

type Section = "active" | "history" | "learn";

interface NavItem {
  id: Section;
  label: string;
  hint: string;
  Icon: (p: { size?: number; color?: string }) => React.ReactNode;
}

export function EscrowView({ ownerAddress, signMessage }: EscrowViewProps) {
  const [composerOpen, setComposerOpen] = useState(false);
  const [refreshKey, setRefreshKey] = useState(0);
  const [section, setSection] = useState<Section>("active");
  const [counts, setCounts] = useState<EscrowCounts>({ active: 0, history: 0, total: 0 });
  const isMobile = useIsMobile(860);

  const didAutoRoute = useRef(false);
  const userNav = useRef(false);

  // First-time users (no escrows yet) land on "How it works" so the guide comes
  // before an empty table. Fires once on first counts load; never overrides a
  // manual nav click.
  const handleCounts = (c: EscrowCounts) => {
    setCounts(c);
    if (!didAutoRoute.current) {
      didAutoRoute.current = true;
      if (c.total === 0 && !userNav.current) setSection("learn");
    }
  };
  const goSection = (id: Section) => { userNav.current = true; setSection(id); };
  const openComposer = () => setComposerOpen(true);

  const nav: NavItem[] = [
    { id: "active", label: "Active", hint: `${counts.active} open`, Icon: IconLock },
    { id: "history", label: "History", hint: `${counts.history} settled`, Icon: IconClock },
    { id: "learn", label: "How it works", hint: "The trust model", Icon: IconShield },
  ];

  // Section body, shared between desktop and mobile.
  const body = section === "learn" ? (
    <LearnPane isMobile={isMobile} />
  ) : (
    <div>
      <div style={{ marginBottom: 16 }}>
        <div style={{ fontSize: 18, fontWeight: 700, letterSpacing: "-0.02em", color: "var(--ink)" }}>
          {section === "active" ? "Active escrows" : "History"}
        </div>
        <div style={{ color: "var(--ink-62)", fontSize: 13, marginTop: 3 }}>
          {section === "active"
            ? "Pending, funded, and disputed escrows you can act on."
            : "Released, refunded, and closed escrows."}
        </div>
      </div>
      <EscrowList
        ownerAddress={ownerAddress}
        signMessage={signMessage}
        refreshKey={refreshKey}
        filter={section}
        onCounts={handleCounts}
        onCreate={openComposer}
      />
    </div>
  );

  const mainHeader = (
    <>
      <div className="page-head" style={{ marginBottom: 12 }}>
        <div>
          <h1 style={{ fontSize: 26, fontWeight: 800, letterSpacing: "-0.03em" }}>Escrow</h1>
          <div className="sub">
            Hold funds in a non-custodial vault until the work is done. Only your signature releases them; Q402 sponsors the gas and never holds your funds.
          </div>
        </div>
        <button
          type="button"
          onClick={openComposer}
          disabled={!ownerAddress}
          className="btn btn-primary btn-sm"
          style={{ opacity: !ownerAddress ? 0.55 : 1, flexShrink: 0 }}
        >
          + New escrow
        </button>
      </div>
      <div style={{ display: "flex", gap: 16, flexWrap: "wrap", marginBottom: 20, color: "var(--ink-62)", fontSize: 13 }}>
        <TrustLine label="Non-custodial" />
        <TrustLine label="Gasless (Q402 sponsors)" />
        <TrustLine label="BNB Chain · Base" />
      </div>
    </>
  );

  const modal = composerOpen && (
    <EscrowComposerModal
      ownerAddress={ownerAddress}
      signMessage={signMessage}
      onClose={() => setComposerOpen(false)}
      onCreated={() => {
        setRefreshKey((k) => k + 1);
        // B4: switch to the active list so the user sees their new escrow
        setSection("active");
        userNav.current = true;
      }}
    />
  );

  // ── Mobile: stacked ───────────────────────────────────────────────────────
  if (isMobile) {
    return (
      <V2AccentScope className="v2-view-enter" style={{ paddingTop: 16 }}>
        {mainHeader}
        <div className="card" style={{ marginBottom: 16 }}>
          <div className="card-pad">
            {/* Mobile pill nav */}
            <div style={{ display: "flex", gap: 7, flexWrap: "wrap", marginBottom: 18 }}>
              {nav.map((item) => (
                <MobilePill key={item.id} item={item} active={section === item.id} onClick={() => goSection(item.id)} />
              ))}
            </div>
            {body}
          </div>
        </div>
        {modal}
      </V2AccentScope>
    );
  }

  // ── Desktop: 248px rail + card main ──────────────────────────────────────
  return (
    <V2AccentScope className="v2-view-enter" style={{ paddingTop: 8 }}>
      {mainHeader}
      <div style={{ display: "grid", gridTemplateColumns: "230px minmax(0,1fr)", gap: 18, alignItems: "start" }}>
        <EscrowRail nav={nav} active={section} onSelect={goSection} />
        <div className="card">
          <div className="card-pad">
            {body}
          </div>
        </div>
      </div>
      {modal}
    </V2AccentScope>
  );
}

/* ── Left context rail ─────────────────────────────────────────────────────── */
function EscrowRail({
  nav, active, onSelect,
}: {
  nav: NavItem[];
  active: Section;
  onSelect: (id: Section) => void;
}) {
  return (
    <div className="card" style={{ padding: 12 }}>
      <div className="nlabel" style={{ padding: "4px 8px 10px", fontSize: 10.5, fontWeight: 700, letterSpacing: "0.14em", textTransform: "uppercase", color: "var(--ink-62)" }}>
        Escrow
      </div>
      {nav.map((item) => (
        <RailNavButton key={item.id} item={item} active={active === item.id} onClick={() => onSelect(item.id)} />
      ))}
      <div style={{ height: 1, background: "var(--line)", margin: "12px 4px" }} />
      <LifecycleStepper />
    </div>
  );
}

/* Rail nav button — white console style */
function RailNavButton({ item, active, onClick }: { item: NavItem; active: boolean; onClick: () => void }) {
  const { Icon } = item;
  return (
    <button
      type="button"
      onClick={onClick}
      style={{
        width: "100%",
        display: "flex",
        alignItems: "center",
        gap: 10,
        border: "none",
        background: active ? "rgba(15,29,53,0.05)" : "transparent",
        textAlign: "left",
        padding: "9px 11px",
        borderRadius: 8,
        cursor: "pointer",
        marginBottom: 2,
        color: active ? "var(--ink)" : "var(--ink-62)",
      }}
    >
      <Icon size={16} color={active ? "var(--ink)" : "var(--ink-55)"} />
      <span style={{ flex: 1, minWidth: 0 }}>
        <span style={{ display: "block", fontSize: 13.5, fontWeight: active ? 600 : 500 }}>{item.label}</span>
        <span style={{ display: "block", color: "var(--ink-40)", fontSize: 11.5, marginTop: 1 }}>{item.hint}</span>
      </span>
    </button>
  );
}

/* Vertical lifecycle stepper in the rail */
function LifecycleStepper() {
  const STEPS = [
    { n: "01", title: "Create", railSub: "Set terms, get an id", accent: "var(--ok)" },
    { n: "02", title: "Fund", railSub: "Agent Wallet locks it", accent: "var(--warn)" },
    { n: "03", title: "Settle", railSub: "Release or refund", accent: "var(--ok)" },
  ];
  return (
    <div style={{ padding: "0 4px" }}>
      <span style={{ fontSize: 10.5, letterSpacing: ".14em", textTransform: "uppercase", fontWeight: 700, color: "var(--ink-55)", display: "block", marginBottom: 12 }}>
        Lifecycle
      </span>
      <div style={{ display: "flex", flexDirection: "column" }}>
        {STEPS.map((s, i) => {
          const last = i === STEPS.length - 1;
          return (
            <div key={s.n} style={{ display: "flex", gap: 11 }}>
              <div style={{ display: "flex", flexDirection: "column", alignItems: "center", flexShrink: 0 }}>
                <span style={{ width: 10, height: 10, borderRadius: 999, background: s.accent, marginTop: 3 }} />
                {!last && <span style={{ width: 1.5, flex: 1, minHeight: 20, background: "var(--line)", margin: "3px 0" }} />}
              </div>
              <div style={{ paddingBottom: last ? 0 : 13 }}>
                <div style={{ color: "var(--ink)", fontSize: 13, fontWeight: 600 }}>{s.title}</div>
                <div style={{ color: "var(--ink-55)", fontSize: 11.5, lineHeight: 1.4, marginTop: 2 }}>{s.railSub}</div>
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}

/* Mobile pill nav */
function MobilePill({ item, active, onClick }: { item: NavItem; active: boolean; onClick: () => void }) {
  const { Icon } = item;
  return (
    <button
      onClick={onClick}
      style={{
        display: "inline-flex",
        alignItems: "center",
        gap: 7,
        padding: "8px 13px",
        borderRadius: 10,
        border: active ? "1.5px solid var(--navy)" : "1px solid var(--line)",
        background: active ? "rgba(15,29,53,0.06)" : "var(--surface)",
        color: active ? "var(--ink)" : "var(--ink-62)",
        fontSize: 13.5,
        fontWeight: 600,
        cursor: "pointer",
        whiteSpace: "nowrap",
      }}
    >
      <Icon size={16} color={active ? "var(--ink)" : "var(--ink-55)"} />
      {item.label}
    </button>
  );
}

/* "How it works" pane */
function LearnPane({ isMobile }: { isMobile: boolean }) {
  return (
    <div>
      <EscrowFlow />
      <div style={{ marginTop: isMobile ? 28 : 36 }}>
        <div style={{ display: "flex", alignItems: "center", gap: 10, marginBottom: 12 }}>
          <span style={{ fontSize: 11, letterSpacing: ".14em", textTransform: "uppercase", fontWeight: 700, color: "var(--ink-62)" }}>Good to know</span>
          <span style={{ flex: 1, height: 1, background: "var(--line)" }} />
        </div>
        <FaqAccordion />
      </div>
    </div>
  );
}

const FAQS: { q: string; a: string }[] = [
  { q: "What if the seller never delivers?", a: "You reclaim the full amount yourself after the timeout you chose. An escrow never auto-pays the seller." },
  { q: "Can Q402 touch my funds?", a: "No. The vault is non-custodial. Only your signature moves the funds; Q402 only sponsors the gas and never holds them." },
  { q: "What does it cost to fund or settle?", a: "Gas is on us. Q402 sponsors every escrow action, so you never need to hold a native gas token." },
  { q: "Who can settle a dispute?", a: "Only an arbiter you name at creation, and only if you add one. Without an arbiter it is release-or-refund only." },
  { q: "Which tokens and chains?", a: "USDC and USDT on chains with a deployed vault — use the chain selector when creating an escrow to see what's currently live. More chains as their vaults deploy." },
];

function FaqAccordion() {
  const [open, setOpen] = useState<number | null>(0);
  return (
    <div className="card" style={{ overflow: "hidden" }}>
      {FAQS.map((it, i) => {
        const isOpen = open === i;
        return (
          <div key={it.q} style={{ borderTop: i === 0 ? "none" : "1px solid var(--line-soft)" }}>
            <button
              type="button"
              onClick={() => setOpen(isOpen ? null : i)}
              style={{
                width: "100%",
                display: "flex",
                alignItems: "center",
                gap: 12,
                padding: "15px 17px",
                background: isOpen ? "rgba(15,29,53,0.03)" : "transparent",
                border: "none",
                cursor: "pointer",
                textAlign: "left",
              }}
            >
              <span style={{ flex: 1, color: "var(--ink)", fontSize: 13.5, fontWeight: 600 }}>{it.q}</span>
              <span
                style={{
                  color: "var(--ink-55)",
                  transform: isOpen ? "rotate(180deg)" : "none",
                  transition: "transform .25s ease",
                  flexShrink: 0,
                  display: "grid",
                  placeItems: "center",
                }}
              >
                <IconChevron size={16} />
              </span>
            </button>
            <div style={{ display: "grid", gridTemplateRows: isOpen ? "1fr" : "0fr", transition: "grid-template-rows .28s cubic-bezier(.4,0,.2,1)" }}>
              <div style={{ overflow: "hidden" }}>
                <div style={{ padding: "0 17px 16px", color: "var(--ink-70)", fontSize: 13, lineHeight: 1.6, maxWidth: 720 }}>{it.a}</div>
              </div>
            </div>
          </div>
        );
      })}
    </div>
  );
}

/* Escrow flow diagram — restyled to white console tokens */
const MONO = 'ui-monospace, SFMono-Regular, "SF Mono", Menlo, monospace';

const FLOW_CSS = `
.escf-flow{display:flex;align-items:stretch;gap:0;}
@media(max-width:900px){.escf-flow{flex-direction:column;}}
.escf-node{flex:0 0 220px;border:1px solid var(--line);border-radius:var(--r-lg);
  background:var(--surface);
  padding:18px;display:flex;flex-direction:column;gap:12px;position:relative;}
@media(max-width:900px){.escf-node{flex:1 1 auto;}}
.escf-node-mid{border-color:rgba(15,29,53,0.22);
  box-shadow:var(--shadow-sm);}
.escf-ico{width:46px;height:46px;border-radius:var(--r-md);border:1px solid var(--line);
  display:flex;align-items:center;justify-content:center;color:var(--ok);background:var(--ok-bg);}
.escf-ico-warn{color:var(--warn);border-color:rgba(138,82,0,0.25);background:var(--warn-bg);}
.escf-ico-neutral{color:var(--ink-62);border-color:var(--line);background:var(--surface-alt);}
.escf-tag{font-weight:700;font-size:10.5px;letter-spacing:.14em;
  text-transform:uppercase;color:var(--ink-55);margin-bottom:8px;}
.escf-t{font-weight:700;font-size:16px;letter-spacing:-.02em;
  margin-bottom:7px;color:var(--ink);}
.escf-s{color:var(--ink-70);font-size:13px;line-height:1.5;}
.escf-addr{font-family:${MONO};font-size:11.5px;color:var(--ink-70);margin-top:auto;
  padding-top:14px;border-top:1px solid var(--line-soft);display:flex;align-items:center;gap:6px;}
.escf-addr-acc{color:var(--ok);font-weight:600;}
.escf-coin{width:14px;height:14px;display:block;}
.escf-link{flex:1 1 auto;min-width:72px;display:flex;flex-direction:column;
  align-items:center;justify-content:center;padding:0 10px;}
@media(max-width:900px){.escf-link{min-height:80px;padding:10px 0;}}
.escf-link-line{position:relative;width:100%;height:2px;border-radius:2px;
  background:var(--line);}
@media(max-width:900px){.escf-link-line{width:2px;height:auto;align-self:center;min-height:48px;}}
.escf-link-line::after{content:"";position:absolute;right:-1px;top:50%;
  transform:translateY(-50%) rotate(45deg);width:7px;height:7px;
  border-top:2px solid var(--ink-40);border-right:2px solid var(--ink-40);}
@media(max-width:900px){.escf-link-line::after{right:auto;left:50%;top:auto;bottom:-1px;
  transform:translateX(-50%) rotate(135deg);}}
.escf-link-dot{position:absolute;top:50%;left:0;width:8px;height:8px;border-radius:50%;
  background:var(--navy);transform:translate(-50%,-50%);
  animation:escTravelH 2.6s cubic-bezier(.6,0,.4,1) infinite;}
.escf-link-2 .escf-link-dot{animation-delay:1.3s;}
@keyframes escTravelH{0%{left:0;opacity:0;}9%{opacity:1;}88%{opacity:1;}100%{left:100%;opacity:0;}}
@media(max-width:900px){
  .escf-link-dot{top:0;left:50%;animation-name:escTravelV;}
  @keyframes escTravelV{0%{top:0;opacity:0;}9%{opacity:1;}88%{opacity:1;}100%{top:100%;opacity:0;}}
}
@media(prefers-reduced-motion:reduce){.escf-link-dot{animation:none;opacity:1;}}
.escf-link-top{font-weight:600;font-size:12px;letter-spacing:.03em;
  color:var(--ink-62);margin-bottom:12px;text-align:center;white-space:nowrap;}
.escf-link-bot{margin-top:12px;}
.escf-badge{font-weight:700;font-size:11px;letter-spacing:.08em;
  text-transform:uppercase;color:var(--ok);border:1px solid var(--ok);border-radius:999px;
  padding:4px 10px;background:var(--ok-bg);white-space:nowrap;}
.escf-badge-neutral{color:var(--ink-70);border-color:var(--line);background:var(--surface-alt);}
.escf-cap{margin-top:20px;color:var(--ink-62);font-size:13.5px;text-align:center;}
.escf-cap b{color:var(--ink);font-weight:600;}
`;

function EscrowFlow() {
  return (
    <div style={{ overflowX: "auto" }}>
      <style dangerouslySetInnerHTML={{ __html: FLOW_CSS }} />
      <div className="escf-flow">
        <div className="escf-node">
          <span className="escf-ico escf-ico-warn"><IconDoc size={22} /></span>
          <div>
            <div className="escf-tag">A · Buyer</div>
            <div className="escf-t">Create and fund</div>
            <div className="escf-s">Set the seller, amount, and an optional arbiter. Your Agent Wallet locks it in, gasless.</div>
          </div>
          <div className="escf-addr">escrow #7f3a</div>
        </div>

        <div className="escf-link escf-link-1">
          <div className="escf-link-top">lock</div>
          <div className="escf-link-line"><span className="escf-link-dot" /></div>
          <div className="escf-link-bot"><span className="escf-badge">$0 gas</span></div>
        </div>

        <div className="escf-node escf-node-mid">
          <span className="escf-ico"><IconLock size={22} /></span>
          <div>
            <div className="escf-tag">B · Non-custodial vault</div>
            <div className="escf-t">Holds the funds</div>
            <div className="escf-s">Funds sit here until it settles. Only your signature moves them; Q402 cannot.</div>
          </div>
          <div className="escf-addr escf-addr-acc">your signature</div>
        </div>

        <div className="escf-link escf-link-2">
          <div className="escf-link-top">on delivery</div>
          <div className="escf-link-line"><span className="escf-link-dot" /></div>
          <div className="escf-link-bot"><span className="escf-badge escf-badge-neutral">or timeout</span></div>
        </div>

        <div className="escf-node">
          <span className="escf-ico escf-ico-neutral"><IconCheck size={22} /></span>
          <div>
            <div className="escf-tag">C · Settle</div>
            <div className="escf-t">Release or refund</div>
            <div className="escf-s">Release to the seller on delivery, or reclaim the full amount after the timeout.</div>
          </div>
          <div className="escf-addr">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src="/usdc.svg" alt="" className="escf-coin" />+ 50.00 USDC
          </div>
        </div>
      </div>
      <p className="escf-cap"><b>One vault, only your signature.</b> Q402 sponsors the gas and never holds your funds.</p>
    </div>
  );
}

function TrustLine({ label }: { label: string }) {
  return (
    <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
      <IconCheck size={13} color="var(--ok)" />
      <span>{label}</span>
    </div>
  );
}

/* Glyphs */
function base(size: number, color: string | undefined, children: React.ReactNode) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke={color ?? "currentColor"} strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round">
      {children}
    </svg>
  );
}
function IconDoc({ size = 20, color }: { size?: number; color?: string }) {
  return base(size, color, (<><path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z" /><path d="M14 3v5h5" /><path d="M9.5 13.5h5M12 11v5" /></>));
}
function IconLock({ size = 20, color }: { size?: number; color?: string }) {
  return base(size, color, (<><rect x="5" y="11" width="14" height="9" rx="2" /><path d="M8 11V8a4 4 0 0 1 8 0v3" /><path d="M12 15v2" /></>));
}
function IconCheck({ size = 20, color }: { size?: number; color?: string }) {
  return base(size, color, (<><path d="M12 3a9 9 0 1 0 9 9" /><path d="M8.5 12l2.5 2.5L21 5" /></>));
}
function IconShield({ size = 20, color }: { size?: number; color?: string }) {
  return base(size, color, (<><path d="M12 3l7 3v5c0 4.5-3 8-7 10-4-2-7-5.5-7-10V6z" /><path d="M9 12l2 2 4-4" /></>));
}
function IconClock({ size = 20, color }: { size?: number; color?: string }) {
  return base(size, color, (<><circle cx="12" cy="12" r="9" /><path d="M12 7v5l3.5 2" /></>));
}
function IconChevron({ size = 20, color }: { size?: number; color?: string }) {
  return base(size, color, (<path d="M6 9l6 6 6-6" />));
}
