"use client";
import { useEffect, useLayoutEffect, useRef, type ReactNode, type RefObject } from "react";
import { createPortal } from "react-dom";

const GAP = 2, EDGE = 8;

/** Where a menu of this size goes: under its button with the right edges in line, above it when there is more room there, always inside the window. */
export function menuPlace(b: { top: number; bottom: number; right: number }, size: { width: number; height: number }, win: { width: number; height: number }) {
  const below = win.height - EDGE - (b.bottom + GAP), above = b.top - GAP - EDGE;
  const up = size.height > below && above > below;
  const maxHeight = Math.max(up ? above : below, 80), height = Math.min(size.height, maxHeight);
  const top = up ? b.top - GAP - height : Math.min(b.bottom + GAP, win.height - EDGE - height);
  const left = Math.min(b.right, win.width - EDGE) - size.width;
  return { top: Math.max(EDGE, top), left: Math.max(EDGE, left), maxHeight };
}

/**
 * The dropdown of a "···" or "Print" button. Drawn on <body>, so a scrolling table or a pinned bar can't cut it off.
 * Closes on a click outside, Esc, or when the page scrolls; ↑/↓ move through the choices.
 */
export function FloatMenu({ anchor, onClose, onClick, className = "", children }: { /** the button's wrapper */ anchor: RefObject<HTMLElement | null>; onClose: () => void; onClick?: () => void; className?: string; children: ReactNode }) {
  const menu = useRef<HTMLDivElement>(null);
  const close = useRef(onClose);
  useEffect(() => { close.current = onClose; });
  useLayoutEffect(() => {
    const el = menu.current; if (!el) return;
    let at = { top: 0, right: 0 }; // where the button was when the menu was placed
    const place = () => {
      const b = anchor.current?.getBoundingClientRect(); if (!b) return;
      at = { top: b.top, right: b.right };
      el.style.maxHeight = ""; // measure it at its full height
      const p = menuPlace(b, { width: el.offsetWidth, height: el.offsetHeight }, { width: window.innerWidth, height: window.innerHeight });
      Object.assign(el.style, { top: `${p.top}px`, left: `${p.left}px`, maxHeight: `${p.maxHeight}px`, visibility: "visible" });
    };
    place();
    const choices = () => [...el.querySelectorAll<HTMLElement>("[role='menuitem']")];
    choices()[0]?.focus({ preventScroll: true });
    const inside = (t: EventTarget | null) => t instanceof Node && (el.contains(t) || !!anchor.current?.contains(t));
    const down = (e: MouseEvent) => { if (!inside(e.target)) close.current(); };
    const key = (e: KeyboardEvent) => {
      if (e.key === "Escape") { e.stopPropagation(); close.current(); anchor.current?.querySelector<HTMLElement>("button")?.focus({ preventScroll: true }); return; }
      if ((e.key !== "ArrowDown" && e.key !== "ArrowUp") || (e.target as HTMLElement).tagName === "INPUT") return;
      const all = choices(); if (!all.length) return;
      e.preventDefault();
      const i = all.indexOf(document.activeElement as HTMLElement), step = e.key === "ArrowDown" ? 1 : -1;
      all[i < 0 ? 0 : (i + step + all.length) % all.length]!.focus();
    };
    // the button moved away under the menu: close it, unless something is being typed in it (a phone's keyboard scrolls the
    // page). A late scroll event with the button still in place (the end of a swipe) changes nothing.
    const scroll = () => {
      const b = anchor.current?.getBoundingClientRect(); if (!b || (Math.abs(b.top - at.top) < 2 && Math.abs(b.right - at.right) < 2)) return;
      if (document.activeElement?.tagName === "INPUT" && el.contains(document.activeElement)) place(); else close.current();
    };
    document.addEventListener("mousedown", down); document.addEventListener("keydown", key);
    window.addEventListener("scroll", scroll, true); window.addEventListener("resize", place);
    return () => {
      document.removeEventListener("mousedown", down); document.removeEventListener("keydown", key);
      window.removeEventListener("scroll", scroll, true); window.removeEventListener("resize", place);
    };
  }, [anchor]);
  return createPortal(
    <div ref={menu} role="menu" className={`menu overflow-y-auto !rounded-lg text-ink ${className}`} style={{ position: "fixed", zIndex: 130, visibility: "hidden" }} onClick={onClick}>{children}</div>,
    document.body);
}
