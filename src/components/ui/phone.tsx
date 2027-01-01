"use client";
import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { Suspense, useEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { Icon } from "@/components/shell/icons";

/**
 * Phones (< 640 px): the pieces of the Quikpair-style phone layout (docs/24 §4) — a bottom sheet, the filter button of a
 * list and the round header button. Desktop and tablets never show these.
 */

/** A sheet from the bottom of the screen. Drawn on <body>, so a pinned or scrolling parent can't clip it. */
export function BottomSheet({ title, onClose, children, footer, action }: { title: ReactNode; onClose: () => void; children: ReactNode; footer?: ReactNode; /** beside the ✕ (Clear) */ action?: ReactNode }) {
  useEffect(() => {
    // a dialog or sheet opened from inside this one takes Esc first
    const k = (e: KeyboardEvent) => { if (e.key === "Escape" && !document.querySelector("dialog[open]")) { e.stopPropagation(); onClose(); } };
    window.addEventListener("keydown", k, true); return () => window.removeEventListener("keydown", k, true);
  }, [onClose]);
  return createPortal(
    <div className="fixed inset-0 z-[140] flex items-end justify-center bg-title/40 sm:items-center animate-[fade-in_.16s_ease-out]" role="dialog" aria-modal="true" onClick={(e) => { e.stopPropagation(); if (e.target === e.currentTarget) onClose(); }}>
      <div className="flex max-h-[88dvh] w-full max-w-[640px] flex-col rounded-t-[20px] bg-white sm:max-w-[460px] sm:overflow-hidden sm:rounded-2xl text-ink animate-[sheet-up_.18s_ease-out]">
        <div className="mx-auto mt-2 h-[5px] w-10 shrink-0 rounded-full bg-line sm:hidden" aria-hidden />
        <header className="flex h-12 shrink-0 items-center gap-2 border-b border-line-soft pl-4 pr-2 text-[17px] font-semibold">
          <span className="min-w-0 flex-1 truncate">{title}</span>{action}
          <button type="button" onClick={onClose} aria-label="Close" className="grid h-10 w-10 place-items-center rounded-lg text-ink-soft active:bg-zebra"><Icon name="x" className="h-5 w-5" /></button>
        </header>
        <div className={`min-h-0 flex-1 overflow-y-auto p-4 ${footer ? "" : "pb-[max(1rem,env(safe-area-inset-bottom))]"}`}>{children}</div>
        {footer && <div className="shrink-0 border-t border-line bg-white p-3 pb-[max(.75rem,env(safe-area-inset-bottom))]">{footer}</div>}
      </div>
    </div>, document.body);
}

/** One filter in the sheet (built from the toolbar by `Toolbar` in ui/index.tsx). */
export type SheetItem =
  /** a choice made of links (Segmented / LinkTabs): shown as a dropdown */
  | { k: "links"; label: string; value: string; options: Array<{ value: string; label: string; href: string }> }
  /** a named field of the toolbar's form: select, date, number, picker */
  | { k: "field"; label?: string; node: ReactNode }
  /** a link that switches one filter on or off ("Payment due"), or leaves the page ("Export CSV") */
  | { k: "link"; label: string; href: string; on: boolean }
  | { k: "node"; node: ReactNode };

/** URL params that are not "a filter is on": the search, the paging and how the list is laid out. */
const NOT_FILTERS = new Set(["q", "page", "sort", "view", "more"]);
const queryOf = (href: string) => new URLSearchParams(href.split("#")[0]!.split("?")[1] ?? "");
const pathOf = (href: string) => href.split(/[?#]/)[0]!;
/** Carry over to `cur` what changes between two links of the same choice. */
function applyDiff(cur: URLSearchParams, from: URLSearchParams, to: URLSearchParams) {
  for (const k of new Set([...from.keys(), ...to.keys()])) if (from.get(k) !== to.get(k)) { const v = to.get(k); if (v === null) cur.delete(k); else cur.set(k, v); }
}

/**
 * Phones: the square blue button beside a list's search box and the sheet it opens (Quikpair's filter sheet) — every
 * filter of the list as one labelled dropdown or field per line. Nothing changes until "Apply filters"; "Clear" takes
 * them all off and keeps the search.
 */
export function FilterSheet({ items, bar, tabParam }: { /** the URL param of the page's own phone tabs: not a filter, Clear keeps it */ tabParam?: string; items: SheetItem[]; /** a page without a search box: what is chosen now, in words, on the button */ bar?: string }) {
  const [open, setOpen] = useState(false);
  return (<>
    <button type="button" onClick={() => setOpen(true)} aria-label="Filters" aria-haspopup="dialog"
      className={`relative order-2 shrink-0 sm:hidden ${bar ? "flex h-[52px] w-full items-center gap-2.5 rounded-2xl border border-line bg-white px-3.5 text-[15px] font-medium text-ink shadow-[var(--shadow)] active:bg-zebra" : "grid h-12 w-12 place-items-center rounded-xl bg-accent text-white active:bg-accent-2"}`}>
      {bar && <span className="min-w-0 flex-1 truncate text-left">{bar}</span>}{bar ? <span className="-mr-1.5 grid h-9 w-9 shrink-0 place-items-center rounded-[10px] bg-accent text-white"><Icon name="sliders" className="h-[18px] w-[18px]" /></span> : <Icon name="sliders" className="h-5 w-5 shrink-0" />}
      <Suspense fallback={null}><FilterDot tabParam={tabParam} /></Suspense>
    </button>
    {open && <Suspense fallback={null}><Sheet items={items} tabParam={tabParam} onClose={() => setOpen(false)} /></Suspense>}
  </>);
}
function FilterDot({ tabParam }: { tabParam?: string }) {
  const sp = useSearchParams();
  return [...sp].some(([k, v]) => v && !NOT_FILTERS.has(k) && k !== tabParam) ? <span className="absolute -right-1 -top-1 h-3.5 w-3.5 rounded-full border-2 border-white bg-stop" aria-label="Filters on" /> : null;
}
/** The page header's own tabs (Order wise / Item wise, Products / Categories…), hidden on a phone list: they go in the sheet. */
function headerTabs(): SheetItem[] {
  const links = [...document.querySelectorAll<HTMLAnchorElement>("main .phone-ph .phone-tabs a[href]")].filter((a) => a.offsetParent === null);
  if (links.length < 2) return [];
  const options = links.map((a, i) => ({ value: String(i), label: a.textContent?.trim() ?? "", href: a.getAttribute("href")! }));
  const now = links.findIndex((a) => a.getAttribute("aria-current") === "page");
  return [{ k: "links", label: "Show", value: String(Math.max(0, now)), options }];
}
const LABEL = "mb-1.5 block text-[14px] font-medium text-ink";
const FIELD = "h-12 w-full rounded-xl border border-line bg-white px-3 text-[16px] text-ink focus:border-accent focus:outline-none focus:ring-[3px] focus:ring-accent/15";
function Sheet({ items, tabParam, onClose }: { tabParam?: string; items: SheetItem[]; onClose: () => void }) {
  const router = useRouter(); const path = usePathname(); const sp = useSearchParams();
  const [all] = useState<SheetItem[]>(() => [...headerTabs(), ...items]);
  const [picked, setPicked] = useState<Record<number, string>>({});
  const [flipped, setFlipped] = useState<Record<number, boolean>>({});
  const form = useRef<HTMLFormElement>(null);
  // "Pick dates" among the periods: the two dates show under it
  const hasDates = items.some((i) => i.k === "field" && /^(from|to)\b/i.test(i.label ?? ""));
  const go = (q: URLSearchParams, to = path) => { for (const [k, v] of [...q]) if (!v) q.delete(k); q.delete("page"); const s = q.toString(); onClose(); router.push(s ? `${to}?${s}` : to); };
  const apply = () => {
    const cur = new URLSearchParams(sp.toString()); let to = path;
    all.forEach((it, i) => {
      if (it.k === "links") {
        const was = it.options.find((o) => o.value === it.value), now = it.options.find((o) => o.value === (picked[i] ?? it.value));
        if (!now || now === was) return;
        if (pathOf(now.href) && pathOf(now.href) !== path) to = pathOf(now.href);
        applyDiff(cur, was ? queryOf(was.href) : new URLSearchParams(sp.toString()), queryOf(now.href));
      } else if (it.k === "link" && flipped[i]) applyDiff(cur, new URLSearchParams(sp.toString()), queryOf(it.href));
    });
    if (to !== path) { onClose(); router.push(to); return; } // another page (Categories, Units…) has its own filters
    const f = form.current;
    if (f) {
      const data = new FormData(f);
      for (const n of new Set([...f.elements].map((e) => (e as HTMLInputElement).name).filter(Boolean))) { const v = String(data.get(n) ?? ""); if (v) cur.set(n, v); else cur.delete(n); }
    }
    go(cur);
  };
  const clear = () => { const keep = new URLSearchParams(); for (const k of ["q", "view", ...(tabParam ? [tabParam] : [])]) { const v = sp.get(k); if (v) keep.set(k, v); } go(keep); };
  const outside = all.filter((i): i is Extract<SheetItem, { k: "link" }> => i.k === "link" && !!pathOf(i.href) && pathOf(i.href) !== path);
  return (
    <BottomSheet title="Filters" onClose={onClose}
      footer={<div className="flex gap-2.5">
        <button type="button" onClick={clear} className="h-12 flex-1 rounded-xl border border-line bg-white text-[16px] font-semibold text-ink active:bg-zebra">Clear</button>
        <button type="button" onClick={apply} className="flex h-12 flex-[1.4] items-center justify-center gap-2 rounded-xl bg-accent text-[16px] font-semibold text-white active:bg-accent-2"><Icon name="check" className="h-5 w-5" />Apply filters</button>
      </div>}>
      <form ref={form} className="phone-filters flex flex-col gap-4" onSubmit={(e) => { e.preventDefault(); apply(); }}>
        {all.map((it, i) => {
          if (it.k === "links") {
            const v = picked[i] ?? it.value;
            return (
              <div key={i}>
                <label className="block"><span className={LABEL}>{it.label}</span>
                  <select value={v} onChange={(e) => setPicked((p) => ({ ...p, [i]: e.target.value }))} className={FIELD}>
                    {!it.options.some((o) => o.value === it.value) && <option value={it.value}>Any</option>}
                    {it.options.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
                  </select>
                </label>
                {v === "custom" && !hasDates && (
                  <div className="mt-3 grid grid-cols-2 gap-2.5">
                    <label><span className={LABEL}>From</span><input type="date" name="from" defaultValue={sp.get("from") ?? ""} className={FIELD} /></label>
                    <label><span className={LABEL}>To</span><input type="date" name="to" defaultValue={sp.get("to") ?? ""} className={FIELD} /></label>
                  </div>
                )}
              </div>
            );
          }
          if (it.k === "field") return <div key={i} className="pf-field">{it.label && <span className={LABEL}>{it.label}</span>}{it.node}</div>;
          if (it.k === "node") return <div key={i}>{it.node}</div>;
          if (outside.includes(it)) return null;
          return (
            <label key={i} className="flex h-12 items-center justify-between rounded-xl border border-line px-3 text-[15.5px] font-medium">{it.label}
              <input type="checkbox" checked={flipped[i] ? !it.on : it.on} onChange={() => setFlipped((f) => ({ ...f, [i]: !f[i] }))} className="h-5 w-5 accent-[var(--brand)]" />
            </label>
          );
        })}
        {outside.length > 0 && <div className="grid grid-cols-2 gap-2 border-t border-line-soft pt-4">{outside.map((l) => <Link key={l.href} href={l.href} onClick={onClose} className="grid h-11 place-items-center rounded-xl bg-brand-soft px-2 text-center text-[14px] font-semibold text-accent-2">{l.label}</Link>)}</div>}
      </form>
    </BottomSheet>
  );
}

/** The round "+" of a list's blue bar. */
export function PhoneNew({ href, label }: { href: string; label: string }) {
  return <Link href={href} aria-label={label} className="grid h-10 w-10 shrink-0 place-items-center rounded-full bg-white text-brand active:bg-brand-soft"><Icon name="plus" className="h-5 w-5" /></Link>;
}
