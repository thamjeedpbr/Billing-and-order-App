"use client";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { activeCountries, type CountryRow } from "@/lib/countries";

/**
 * The country-code dropdown of a phone field. Loaded only when the code button is clicked (PhoneInput imports it on
 * demand), so the country list is not part of every screen.
 * It floats above the page (a portal on <body>, fixed under the field — or above it when there is no room below), so a
 * sheet or modal around the field never clips it or grows a scrollbar.
 */
const W = 288, H = 330, GAP = 4, EDGE = 8;
export function CountryCodeList({ selected, home, anchor, onPick, onClose }: { selected: CountryRow; home: CountryRow; anchor: HTMLElement | null; onPick: (c: CountryRow) => void; onClose: () => void }) {
  const [pos, setPos] = useState<{ top: number; left: number; up: boolean } | null>(null);
  useLayoutEffect(() => {
    if (!anchor) return;
    const place = () => {
      const r = anchor.getBoundingClientRect();
      const up = window.innerHeight - r.bottom < H + GAP && r.top > window.innerHeight - r.bottom;
      setPos({ top: up ? r.top - GAP : r.bottom + GAP, left: Math.max(EDGE, Math.min(r.left, window.innerWidth - W - EDGE)), up });
    };
    place();
    window.addEventListener("resize", place); window.addEventListener("scroll", place, true);
    return () => { window.removeEventListener("resize", place); window.removeEventListener("scroll", place, true); };
  }, [anchor]);
  const [q, setQ] = useState("");
  const box = useRef<HTMLDivElement>(null);
  const list = useMemo(() => {
    const all = activeCountries(selected.id);
    // the business's own country first, then the rest in order
    return [home, ...all.filter((c) => c.id !== home.id)];
  }, [home, selected.id]);
  const term = q.trim().toLowerCase().replace(/^\+/, "");
  const shown = term ? list.filter((c) => c.name.toLowerCase().includes(term) || c.code.toLowerCase() === term || c.dialCode.startsWith(term)) : list;
  useEffect(() => {
    // a click outside closes it (a click on the field's own code button toggles it there instead)
    const away = (e: MouseEvent) => { const n = e.target as Node; if (box.current && !box.current.contains(n) && !anchor?.contains(n)) onClose(); };
    document.addEventListener("mousedown", away);
    return () => document.removeEventListener("mousedown", away);
  }, [onClose, anchor]);
  if (!pos) return null;
  return createPortal(
    <div ref={box} role="dialog" aria-label="Country code" data-country-list=""
      style={{ top: pos.top, left: pos.left, width: W, transform: pos.up ? "translateY(-100%)" : undefined }}
      className="fixed z-[1000] max-w-[calc(100vw-16px)] rounded-lg border border-line bg-white p-1.5 shadow-[var(--shadow)]"
      onKeyDown={(e) => { if (e.key === "Escape") { e.stopPropagation(); onClose(); } }}>
      <input autoFocus value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search country or code"
        onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); if (shown[0]) onPick(shown[0]); } }}
        className="mb-1 h-9 w-full rounded-md border border-line px-2.5 text-[14px] outline-none focus:border-accent" />
      <ul className="max-h-[270px] overflow-y-auto overscroll-contain">
        {shown.map((c) => (
          <li key={c.id}>
            <button type="button" onClick={() => onPick(c)}
              className={`flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-[13.5px] hover:bg-zebra ${c.id === selected.id ? "bg-brand-soft font-semibold" : ""}`}>
              <span className="w-6">{c.flag}</span><span className="flex-1 truncate">{c.name}</span><span className="tabular-nums text-ink-soft">+{c.dialCode}</span>
            </button>
          </li>
        ))}
        {!shown.length && <li className="px-2 py-2 text-[13px] text-ink-soft">No country found</li>}
      </ul>
    </div>,
    document.body,
  );
}
