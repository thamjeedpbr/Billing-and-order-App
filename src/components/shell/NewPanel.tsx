"use client";
import { useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import type { QUICK_NEW, QuickGroup } from "./nav";
import { Icon } from "./icons";

type Quick = (typeof QUICK_NEW)[number];

const ORDER: QuickGroup[] = ["Sales", "Purchases", "People", "Inventory", "Money", "Lanes"];
/** Tile colour per section (literal classes so Tailwind keeps them). */
const TONE: Record<QuickGroup, string> = {
  Sales: "bg-blue-50 text-blue-600 ring-blue-100",
  Purchases: "bg-amber-50 text-amber-600 ring-amber-100",
  People: "bg-emerald-50 text-emerald-600 ring-emerald-100",
  Inventory: "bg-violet-50 text-violet-600 ring-violet-100",
  Money: "bg-rose-50 text-rose-600 ring-rose-100",
  Lanes: "bg-sky-50 text-sky-600 ring-sky-100",
};

/**
 * "+ New" as a right-side panel: search, sections, keyboard (↑ ↓ Enter, Esc). Opened from the header button or Alt+N.
 * Mounted only while open, so the search starts empty each time.
 */
export function NewPanel({ items, onClose }: { items: Quick[]; onClose: () => void }) {
  const router = useRouter();
  const [q, setQ] = useState("");
  const [active, setActive] = useState(0);
  const [closing, setClosing] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLDivElement>(null);

  const live = useMemo(() => {
    const t = q.trim().toLowerCase();
    return items.filter((i) => !i.soon && (!t || `${i.label} ${i.desc} ${i.group}`.toLowerCase().includes(t)));
  }, [items, q]);
  const groups = ORDER.map((g) => ({ g, rows: live.filter((i) => i.group === g) })).filter((x) => x.rows.length);
  const flat = groups.flatMap((x) => x.rows); // display order = keyboard order
  const soon = items.filter((i) => i.soon && !q.trim());

  const close = () => { setClosing(true); setTimeout(onClose, 140); };
  const go = (i: Quick) => { onClose(); router.push(i.href); };

  useEffect(() => { input.current?.focus(); }, []);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") { e.stopPropagation(); e.preventDefault(); close(); }
    };
    document.addEventListener("keydown", onKey, true); // capture: runs before the page's own Esc = back
    return () => document.removeEventListener("keydown", onKey, true);
  });
  useEffect(() => { list.current?.querySelector(`[data-i="${active}"]`)?.scrollIntoView({ block: "nearest" }); }, [active]);

  const onInputKey = (e: React.KeyboardEvent) => {
    if (e.key === "ArrowDown") { e.preventDefault(); setActive((a) => Math.min(a + 1, flat.length - 1)); }
    else if (e.key === "ArrowUp") { e.preventDefault(); setActive((a) => Math.max(a - 1, 0)); }
    else if (e.key === "Enter") { const i = flat[active]; if (i) { e.preventDefault(); go(i); } }
  };

  let n = -1;
  return (
    <div className="fixed inset-0 z-[60]" role="dialog" aria-modal="true" aria-label="Create new">
      <button aria-label="Close" onClick={close} className={`absolute inset-0 bg-slate-900/30 backdrop-blur-[2px] ${closing ? "animate-[fade-out_.14s_ease-in_forwards]" : "animate-[fade-in_.16s_ease-out]"}`} />
      <aside className={`absolute inset-y-0 right-0 flex w-[400px] max-w-[92vw] flex-col bg-white shadow-2xl ${closing ? "animate-[slide-out_.14s_ease-in_forwards]" : "animate-[slide-in_.2s_cubic-bezier(.2,.8,.2,1)]"}`}>
        <div className="border-b border-line-soft px-5 pt-5 pb-4">
          <div className="flex items-start justify-between gap-3">
            <div>
              <h2 className="text-[17px] font-semibold tracking-tight text-ink">Create new</h2>
              <p className="text-[12.5px] text-ink-soft">What would you like to add?</p>
            </div>
            <button onClick={close} aria-label="Close" className="-mt-1 -mr-2 flex h-8 w-8 items-center justify-center rounded-md text-ink-soft hover:bg-zebra hover:text-ink"><Icon name="x" className="h-5 w-5" /></button>
          </div>
          <label className="mt-3 flex h-10 items-center gap-2 rounded-lg border border-line bg-zebra px-3 focus-within:border-brand focus-within:bg-white focus-within:ring-3 focus-within:ring-brand/15">
            <Icon name="search" className="h-4 w-4 text-ink-soft" />
            <input ref={input} value={q} onChange={(e) => { setQ(e.target.value); setActive(0); }} onKeyDown={onInputKey}
              placeholder="Search — invoice, customer, product…" className="h-full min-w-0 flex-1 bg-transparent text-[13.5px] !outline-none placeholder:text-ink-soft/70" />
          </label>
        </div>

        <div ref={list} className="min-h-0 flex-1 overflow-y-auto px-3 py-3">
          {flat.length === 0 && <p className="px-2 py-10 text-center text-[13px] text-ink-soft">Nothing matches &ldquo;{q}&rdquo;</p>}
          {groups.map(({ g, rows }) => (
            <section key={g} className="mb-3">
              <h3 className="px-2 pb-1 text-[10.5px] font-semibold uppercase tracking-wider text-ink-soft">{g}</h3>
              {rows.map((i) => {
                const idx = ++n; const on = idx === active;
                return (
                  <Link key={i.href} href={i.href} data-i={idx} onClick={onClose} onMouseMove={() => setActive(idx)}
                    className={`group flex items-center gap-3 rounded-lg px-2 py-2 transition-colors ${on ? "bg-brand-soft" : ""}`}>
                    <span className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-xl ring-1 ${TONE[i.group]}`}><Icon name={i.icon} className="h-5 w-5" /></span>
                    <span className="min-w-0 flex-1">
                      <span className={`block text-[13.5px] font-semibold ${on ? "text-brand-2" : "text-ink"}`}>{i.label}</span>
                      <span className="block truncate text-[12px] text-ink-soft">{i.desc}</span>
                    </span>
                    <Icon name="back" className={`h-4 w-4 shrink-0 rotate-180 transition-all ${on ? "translate-x-0 text-brand opacity-100" : "-translate-x-1 opacity-0"}`} />
                  </Link>
                );
              })}
            </section>
          ))}
          {soon.length > 0 && (
            <section className="mb-3">
              <h3 className="px-2 pb-1 text-[10.5px] font-semibold uppercase tracking-wider text-ink-soft">Coming soon</h3>
              {soon.map((i) => (
                <div key={i.href} className="flex items-center gap-3 rounded-lg px-2 py-2 opacity-50">
                  <span className="flex h-10 w-10 items-center justify-center rounded-xl bg-zebra text-ink-soft ring-1 ring-line"><Icon name={i.icon} className="h-5 w-5" /></span>
                  <span className="text-[13.5px] font-medium">{i.label}</span>
                </div>
              ))}
            </section>
          )}
        </div>

        <div className="flex items-center gap-3 border-t border-line-soft bg-zebra px-5 py-2.5 text-[11.5px] text-ink-soft">
          <span><span className="kbd">↑</span> <span className="kbd">↓</span> move</span>
          <span><span className="kbd">Enter</span> open</span>
          <span><span className="kbd">Esc</span> close</span>
          <span className="ml-auto"><span className="kbd">Alt+N</span></span>
        </div>
      </aside>
    </div>
  );
}
