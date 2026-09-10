"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { motion, AnimatePresence } from "framer-motion";
import type { NavDropdownItem } from "./NavDropdown";

interface Group {
  label: string;
  items: NavDropdownItem[];
}

export default function MobileMenu({
  groups,
  links,
  eventMode,
}: {
  groups: Group[];
  links: { href: string; label: string }[];
  eventMode: boolean;
}) {
  const [open, setOpen] = useState(false);

  useEffect(() => {
    if (!open) return;
    function onKey(e: KeyboardEvent) {
      if (e.key === "Escape") setOpen(false);
    }
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [open]);

  return (
    <div className="md:hidden">
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        aria-label="Toggle menu"
        aria-expanded={open}
        style={{
          width: 36, height: 36,
          display: "flex", alignItems: "center", justifyContent: "center",
          borderRadius: 9,
          border: "1.5px solid var(--q-on-navy-line)",
          background: "rgba(255,255,255,0.04)",
          color: "var(--q-on-navy-70)",
        }}
      >
        <svg viewBox="0 0 18 18" width={18} height={18} fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" aria-hidden>
          {open ? (
            <>
              <path d="M4 4l10 10" />
              <path d="M14 4L4 14" />
            </>
          ) : (
            <>
              <path d="M2.5 5h13" />
              <path d="M2.5 9h13" />
              <path d="M2.5 13h13" />
            </>
          )}
        </svg>
      </button>

      <AnimatePresence>
        {open && (
          <>
            <motion.div
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              transition={{ duration: 0.15 }}
              style={{
                position: "fixed", inset: 0, top: 72, zIndex: 40,
                background: "rgba(15,29,53,0.4)",
              }}
              onClick={() => setOpen(false)}
            />
            <motion.div
              initial={{ opacity: 0, y: -8 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: -8 }}
              transition={{ duration: 0.18, ease: "easeOut" }}
              style={{
                position: "fixed", top: 72, left: 0, right: 0, zIndex: 50,
                background: "var(--q-navy)",
                borderBottom: "1px solid var(--q-on-navy-line)",
                maxHeight: "calc(100vh - 72px)",
                overflowY: "auto",
              }}
            >
              <div
                style={{ padding: "20px 20px 28px", display: "flex", flexDirection: "column", gap: "20px" }}
                onClick={() => setOpen(false)}
              >
                {eventMode && (
                  <Link
                    href="/event"
                    style={{
                      display: "inline-flex", alignItems: "center",
                      fontSize: 15, fontWeight: 700, color: "var(--q-navy)",
                      background: "var(--q-yellow)", padding: "10px 16px", borderRadius: 999,
                      alignSelf: "flex-start",
                    }}
                  >
                    Free trial
                  </Link>
                )}

                {groups.map((g) => (
                  <div key={g.label}>
                    <div style={{
                      fontSize: 11, fontWeight: 700, letterSpacing: "0.12em",
                      textTransform: "uppercase", color: "var(--q-on-navy-55)",
                      marginBottom: 8,
                    }}>
                      {g.label}
                    </div>
                    <div style={{ display: "flex", flexDirection: "column" }}>
                      {g.items.map((item) => {
                        const inner = (
                          <>
                            <div style={{ minWidth: 0, flex: 1 }}>
                              <div style={{ fontSize: 15, fontWeight: 500, color: "var(--q-on-navy)" }}>
                                {item.label}
                              </div>
                              {item.description && (
                                <div style={{ fontSize: 13, color: "var(--q-on-navy-55)", marginTop: 2, lineHeight: 1.4 }}>
                                  {item.description}
                                </div>
                              )}
                            </div>
                            {item.external && (
                              <span style={{ color: "var(--q-on-navy-55)", fontSize: 12, flexShrink: 0 }} aria-hidden>&#8599;</span>
                            )}
                          </>
                        );
                        const cls = {
                          display: "flex", alignItems: "center", justifyContent: "space-between",
                          gap: 12, padding: "10px 0",
                          borderBottom: "1px solid var(--q-on-navy-line)",
                        } as React.CSSProperties;
                        return item.external ? (
                          <a key={item.href} href={item.href} target="_blank" rel="noreferrer" style={cls}>{inner}</a>
                        ) : (
                          <Link key={item.href} href={item.href} style={cls}>{inner}</Link>
                        );
                      })}
                    </div>
                  </div>
                ))}

                <div style={{ display: "flex", flexDirection: "column", borderTop: "1px solid var(--q-on-navy-line)", paddingTop: 12 }}>
                  {links.map((l) => (
                    <Link
                      key={l.href}
                      href={l.href}
                      style={{
                        padding: "10px 0", fontSize: 15, fontWeight: 500,
                        color: "var(--q-on-navy-70)",
                        borderBottom: "1px solid var(--q-on-navy-line)",
                      }}
                    >
                      {l.label}
                    </Link>
                  ))}
                </div>
              </div>
            </motion.div>
          </>
        )}
      </AnimatePresence>
    </div>
  );
}
