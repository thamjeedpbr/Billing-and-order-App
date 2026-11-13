"use client";
import { useEffect, useMemo, useRef, useState } from "react";
import { activeCountries, type CountryRow } from "@/lib/countries";

/**
 * The country-code dropdown of a phone field. Loaded only when the code button is clicked (PhoneInput imports it on
 * demand), so the country list is not part of every screen.
 */
export function CountryCodeList({ selected, home, onPick, onClose }: { selected: CountryRow; home: CountryRow; onPick: (c: CountryRow) => void; onClose: () => void }) {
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
    const away = (e: MouseEvent) => { if (box.current && !box.current.contains(e.target as Node)) onClose(); };
    document.addEventListener("mousedown", away);
    return () => document.removeEventListener("mousedown", away);
  }, [onClose]);
  return (
    <div ref={box} role="dialog" aria-label="Country code"
      className="absolute left-0 top-full z-50 mt-1 w-[280px] rounded-lg border border-line bg-white p-1.5 shadow-[var(--shadow)]"
      onKeyDown={(e) => { if (e.key === "Escape") { e.stopPropagation(); onClose(); } }}>
      <input autoFocus value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search country or code"
        onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); if (shown[0]) onPick(shown[0]); } }}
        className="mb-1 h-9 w-full rounded-md border border-line px-2.5 text-[14px] outline-none focus:border-accent" />
      <ul className="max-h-[260px] overflow-y-auto">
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
    </div>
  );
}
