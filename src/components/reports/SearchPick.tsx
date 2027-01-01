"use client";
import { useMemo, useRef, useState } from "react";
import type { FilterOption } from "@/lib/reports/types";

/**
 * A report filter you type into (docs/mockups/investment-statement.html §1): search by name or by any part of the
 * phone number (the hint), pick with ↑ ↓ and Enter or a click, Esc to close. Picking sets the hidden input and
 * submits the filter form, like a select does.
 */
export function SearchPick({ name, label, placeholder, options, value }: { name: string; label: string; placeholder: string; options: FilterOption[]; value: string; "aria-label"?: string }) {
  const [picked, setPicked] = useState(value);
  const chosen = options.find((o) => o.value === picked);
  const [q, setQ] = useState("");
  const [open, setOpen] = useState(false);
  const [at, setAt] = useState(0);
  const hidden = useRef<HTMLInputElement>(null);
  const list = useMemo(() => {
    const t = q.trim().toLowerCase(), digits = t.replace(/\D/g, "");
    if (!t) return options.slice(0, 50);
    return options.filter((o) => o.label.toLowerCase().includes(t) || (digits.length >= 2 && (o.hint ?? "").replace(/\D/g, "").includes(digits))).slice(0, 50);
  }, [q, options]);
  const pick = (o: FilterOption) => {
    setOpen(false); setQ("");
    if (!hidden.current) return;
    hidden.current.value = o.value;
    setPicked(o.value);
    // in the phone filter sheet it waits for Apply, with the others
    if (!hidden.current.closest(".phone-filters")) hidden.current.form?.requestSubmit();
  };
  return (
    <div className="relative w-72 max-sm:w-full">
      <input ref={hidden} type="hidden" name={name} defaultValue={value} />
      <input role="combobox" aria-label={label} aria-expanded={open} aria-controls={`${name}-list`} autoComplete="off"
        value={open ? q : chosen ? `${chosen.label}${chosen.hint ? ` · ${chosen.hint}` : ""}` : q}
        placeholder={placeholder}
        onFocus={(e) => { setOpen(true); setAt(0); e.currentTarget.select(); }}
        onBlur={() => setTimeout(() => setOpen(false), 120)}
        onChange={(e) => { setQ(e.target.value); setOpen(true); setAt(0); }}
        onKeyDown={(e) => {
          if (e.key === "ArrowDown") { e.preventDefault(); setOpen(true); setAt((i) => Math.min(i + 1, list.length - 1)); }
          else if (e.key === "ArrowUp") { e.preventDefault(); setAt((i) => Math.max(i - 1, 0)); }
          else if (e.key === "Enter") { e.preventDefault(); if (open && list[at]) pick(list[at]!); }
          else if (e.key === "Escape") { e.stopPropagation(); setOpen(false); setQ(""); e.currentTarget.blur(); }
        }}
        className="h-[34px] w-full rounded-lg border border-line bg-white px-2.5 text-[13.5px] text-ink placeholder:text-ink-soft focus:border-brand focus:outline-none" />
      {open && (
        <ul id={`${name}-list`} role="listbox" className="absolute left-0 top-full z-30 mt-1 max-h-80 w-[min(24rem,calc(100vw-2rem))] overflow-auto rounded-lg border border-line bg-white py-1 shadow-lg">
          {list.length ? list.map((o, i) => (
            <li key={o.value} role="option" aria-selected={i === at} onMouseDown={(e) => { e.preventDefault(); pick(o); }} onMouseEnter={() => setAt(i)}
              className={`flex cursor-pointer items-center justify-between gap-3 px-3 py-1.5 ${i === at ? "bg-brand-soft" : ""}`}>
              <span className="min-w-0">
                <span className={`block truncate text-[13.5px] ${o.value === value ? "font-semibold text-brand" : "font-medium text-ink"}`}>{o.label}</span>
                {o.hint && <span className="block truncate text-[12px] tabular-nums text-ink-soft">{o.hint}</span>}
              </span>
              {o.aside && <span className="shrink-0 text-right text-[12.5px] tabular-nums text-ink">{o.aside}</span>}
            </li>
          )) : <li className="px-3 py-2 text-[13px] text-ink-soft">No {label.toLowerCase()} matches “{q}”. Try part of the name or phone.</li>}
          {list.length > 0 && <li aria-hidden className="mt-1 border-t border-line-soft px-3 pt-1.5 text-[11.5px] text-ink-soft max-lg:hidden">↑ ↓ to move · Enter to open · Esc to close</li>}
        </ul>
      )}
    </div>
  );
}
