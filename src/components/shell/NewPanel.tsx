"use client";
import { openQuickHref } from "@/lib/quick-windows";
import { useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import type { QUICK_NEW, QuickGroup } from "./nav";
import { Icon } from "./icons";

type Quick = (typeof QUICK_NEW)[number];

const ORDER: QuickGroup[] = ["Sell", "Money", "Buy and stock", "People and more"];

/**
 * The Actions panel: every action a user can start, in one place, from any page. Slides in from the right under
 * the Actions button (or Alt+N). Search, groups, keyboard (↑ ↓ Enter, Esc). Mounted only while open, so the
 * search starts empty each time.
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

  const close = () => { setClosing(true); setTimeout(onClose, 140); };
  const go = (i: Quick) => { onClose(); if (!openQuickHref(i.href)) router.push(i.href); };

  useEffect(() => { if (window.matchMedia("(min-width: 640px)").matches) input.current?.focus(); }, []); // on a phone the keyboard would cover the list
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
    <div className="fixed inset-x-0 top-[52px] bottom-0 z-[60] max-sm:top-0 max-sm:z-[130]" role="dialog" aria-modal="true" aria-label="All actions">
      <button aria-label="Close" onClick={close} className={`absolute inset-0 bg-brand/25 ${closing ? "animate-[fade-out_.14s_ease-in_forwards]" : "animate-[fade-in_.16s_ease-out]"}`} />
      <aside className={`absolute inset-y-0 right-0 flex w-[400px] max-w-[94vw] flex-col bg-white max-sm:inset-x-0 max-sm:top-auto max-sm:max-h-[86dvh] max-sm:w-full max-sm:max-w-full max-sm:rounded-t-[20px] shadow-[-16px_0_40px_rgba(11,61,145,.22)] ${closing ? "animate-[slide-out_.14s_ease-in_forwards]" : "animate-[slide-in_.2s_cubic-bezier(.2,.8,.2,1)] max-sm:animate-[sheet-up_.18s_ease-out]"}`}>
        <div className="mx-auto mt-2 h-[5px] w-10 shrink-0 rounded-full bg-line sm:hidden" aria-hidden />
        <div className="px-3.5 pt-3 pb-2">
          <div className="flex items-center justify-between gap-3">
            <h2 className="text-[16px] font-semibold tracking-tight text-ink">All actions</h2>
            <button onClick={close} aria-label="Close" className="-mr-1 flex h-8 w-8 items-center justify-center rounded-md text-ink-soft hover:bg-zebra hover:text-ink"><Icon name="x" className="h-4 w-4" /></button>
          </div>
          <label className="mt-2 flex h-9 items-center gap-2 rounded-lg border border-line bg-white px-2.5 focus-within:border-accent focus-within:ring-[3px] focus-within:ring-accent/15">
            <Icon name="search" className="h-4 w-4 text-ink-soft" />
            <input ref={input} value={q} onChange={(e) => { setQ(e.target.value); setActive(0); }} onKeyDown={onInputKey}
              placeholder="Type to find an action" className="h-full min-w-0 flex-1 bg-transparent text-[14px] !outline-none placeholder:text-ink-soft/70" />
          </label>
        </div>

        <div ref={list} className="min-h-0 flex-1 overflow-y-auto px-2 pb-2 [column-count:2] max-sm:px-3 max-sm:pb-[max(.75rem,env(safe-area-inset-bottom))] max-sm:[column-count:1] [column-gap:4px] [&>section]:[break-inside:avoid]">
          {flat.length === 0 && <p className="px-2 py-10 text-center text-[13.5px] text-ink-soft">Nothing matches &ldquo;{q}&rdquo;</p>}
          {groups.map(({ g, rows }) => (
            <section key={g} className="mb-1">
              <h3 className="px-2 pt-2 pb-0.5 text-[12px] font-semibold text-ink-soft">{g}</h3>
              <div className="sm:contents max-sm:grid max-sm:grid-cols-3 max-sm:gap-2">{rows.map((i) => {
                const idx = ++n; const on = idx === active;
                const go = i.home && i.group === "Sell" && idx === 0;
                return (
                  <Link key={i.href} href={i.href} data-i={idx} onClick={onClose} onMouseMove={() => setActive(idx)} title={i.desc}
                    className={`flex h-[34px] items-center gap-2.5 rounded-md px-2 text-[14px] font-medium whitespace-nowrap max-sm:h-[82px] max-sm:flex-col max-sm:justify-center max-sm:gap-1.5 max-sm:rounded-xl max-sm:border max-sm:border-line max-sm:px-1 max-sm:text-[13px] ${go ? "bg-accent text-white" : on ? "bg-brand-soft text-accent-2 max-sm:bg-white max-sm:text-ink" : "text-ink hover:bg-zebra"}`}>
                    <Icon name={i.icon} className={`h-[18px] w-[18px] shrink-0 max-sm:h-6 max-sm:w-6 ${go ? "text-white" : "text-accent"}`} />
                    <span className="truncate max-sm:max-w-full max-sm:whitespace-normal max-sm:text-center max-sm:leading-tight">{i.label}</span>
                    {i.hotkey && <span className={`kbd ml-auto ${go ? "text-white" : "text-ink-soft"}`}>{i.hotkey}</span>}
                  </Link>
                );
              })}</div>
            </section>
          ))}
        </div>

        <div className="flex items-center gap-3 border-t border-line-soft px-3.5 py-2 text-[12px] text-ink-soft max-sm:hidden">
          <span><span className="kbd">↑</span> <span className="kbd">↓</span> move</span>
          <span><span className="kbd">Enter</span> open</span>
          <span><span className="kbd">Esc</span> close</span>
          <span className="ml-auto"><span className="kbd">Alt+N</span> from anywhere</span>
        </div>
      </aside>
    </div>
  );
}
