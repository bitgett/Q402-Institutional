"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { motion, AnimatePresence } from "framer-motion";

export interface NavDropdownItem {
  href: string;
  label: string;
  description?: string;
  external?: boolean;
}

export default function NavDropdown({ label, items }: { label: string; items: NavDropdownItem[] }) {
  const [open, setOpen] = useState(false);
  const wrapperRef = useRef<HTMLDivElement | null>(null);
  const pathname = usePathname();

  const active = items.some((i) => {
    if (i.external) return false;
    const base = i.href.split("#")[0];
    return base && base !== "/" && pathname === base;
  });

  useEffect(() => {
    if (!open) return;
    function onDocMouseDown(e: MouseEvent) {
      if (!wrapperRef.current) return;
      if (!wrapperRef.current.contains(e.target as Node)) setOpen(false);
    }
    function onKey(e: KeyboardEvent) {
      if (e.key === "Escape") setOpen(false);
    }
    document.addEventListener("mousedown", onDocMouseDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDocMouseDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  return (
    <div
      ref={wrapperRef}
      style={{ position: "relative" }}
      onMouseEnter={() => setOpen(true)}
      onMouseLeave={() => setOpen(false)}
    >
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        aria-haspopup="menu"
        aria-expanded={open}
        style={{
          display: "inline-flex", alignItems: "center", gap: "6px",
          padding: "8px 12px", borderRadius: 9,
          fontSize: "14.5px", fontWeight: 500,
          color: open || active ? "#fff" : "var(--q-on-navy-70)",
          background: open || active ? "rgba(255,255,255,0.06)" : "transparent",
          border: "none", cursor: "pointer",
        }}
      >
        {label}
        <svg
          width={12} height={12} viewBox="0 0 12 12"
          fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden
          style={{ transition: "transform 0.2s", transform: open ? "rotate(180deg)" : "rotate(0deg)" }}
        >
          <path d="M2.5 4.5L6 8l3.5-3.5" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      </button>

      <AnimatePresence>
        {open && (
          <motion.div
            initial={{ opacity: 0, y: -6 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -6 }}
            transition={{ duration: 0.16, ease: "easeOut" }}
            style={{ position: "absolute", left: 0, top: "100%", paddingTop: 12, width: 280, zIndex: 70 }}
            role="menu"
          >
            <div style={{
              borderRadius: 16, border: "1px solid rgba(255,255,255,0.10)",
              background: "linear-gradient(180deg,#0C1524,#0A1120)",
              padding: 8, overflow: "hidden",
              boxShadow: "0 34px 90px -24px rgba(0,0,0,0.78), inset 0 1px 0 rgba(255,255,255,0.04)",
            }}>
              {items.map((item) => {
                const isActive = !item.external && item.href.split("#")[0] === pathname && pathname !== "/";
                const rowStyle: React.CSSProperties = {
                  display: "flex", alignItems: "flex-start", gap: 12,
                  borderRadius: 12, padding: "10px 14px",
                  background: isActive ? "rgba(255,255,255,0.05)" : "transparent",
                  transition: "background 0.12s",
                };
                const inner = (
                  <div style={{ minWidth: 0, flex: 1 }}>
                    <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                      <span style={{ fontSize: 14, fontWeight: 700, letterSpacing: "-0.01em", color: "#fff" }}>
                        {item.label}
                      </span>
                      {item.external && (
                        <span style={{ color: "rgba(255,255,255,0.25)", fontSize: 11, marginLeft: "auto" }} aria-hidden>&#8599;</span>
                      )}
                    </div>
                    {item.description && (
                      <span style={{ display: "block", fontSize: 12.5, color: "rgba(255,255,255,0.45)", lineHeight: 1.4, marginTop: 2 }}>
                        {item.description}
                      </span>
                    )}
                  </div>
                );
                if (item.external) {
                  return (
                    <a
                      key={item.href} href={item.href} target="_blank" rel="noreferrer"
                      role="menuitem" style={rowStyle}
                      onMouseEnter={(e) => { (e.currentTarget as HTMLElement).style.background = "rgba(255,255,255,0.06)"; }}
                      onMouseLeave={(e) => { (e.currentTarget as HTMLElement).style.background = isActive ? "rgba(255,255,255,0.05)" : "transparent"; }}
                    >
                      {inner}
                    </a>
                  );
                }
                return (
                  <Link
                    key={item.href} href={item.href}
                    role="menuitem" style={rowStyle}
                    onMouseEnter={(e) => { (e.currentTarget as HTMLElement).style.background = "rgba(255,255,255,0.06)"; }}
                    onMouseLeave={(e) => { (e.currentTarget as HTMLElement).style.background = isActive ? "rgba(255,255,255,0.05)" : "transparent"; }}
                  >
                    {inner}
                  </Link>
                );
              })}
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}
