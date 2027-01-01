"use client";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { InCard } from "./RowActions";

/**
 * Server-paged grid with scroll-to-load-more (Quikpair useInfiniteScroll pattern).
 * First page is server-rendered data passed as `initial`; further pages come from a bound server action.
 * Sorting/filters stay in the URL (server-side); `sort` + `sortLink` (URL with __SORT__ placeholder) render the header links.
 */
/**
 * `mobile`: where the column goes in the phone card (< 640 px), which replaces the table there:
 * title (first line) · sub (small grey lines, at most two) · value (right, bold) · badge (right, under the value) · hide.
 * Left out on every column → worked out: first column = title, last right-aligned = value, a status/payment column =
 * badge, the next two = sub, "act" = the row of buttons under the card, "pick" hidden.
 */
export type MobileSlot = "title" | "sub" | "value" | "badge" | "actions" | "hide";
/** `card`: a shorter version of the cell for the phone card (falls back to `render`). */
export type Col<T> = { key: string; label: ReactNode; sort?: string; align?: "right"; className?: string; mobile?: MobileSlot; card?: (row: T, index: number) => ReactNode; render: (row: T, index: number) => ReactNode };

const BADGE_KEYS = new Set(["pay", "status", "state", "payment"]);
/** Each column's place in the phone card (see `MobileSlot`). */
export function mobileSlots<T>(columns: Col<T>[]): Map<string, MobileSlot> {
  const m = new Map<string, MobileSlot>();
  if (columns.some((c) => c.mobile)) { for (const c of columns) m.set(c.key, c.mobile ?? (c.key === "act" ? "actions" : "hide")); return m; }
  const rest = columns.filter((c) => {
    if (c.key === "pick") { m.set(c.key, "hide"); return false; }
    if (c.key === "act") { m.set(c.key, "actions"); return false; }
    return true;
  });
  const title = rest[0]; if (title) m.set(title.key, "title");
  const value = [...rest].reverse().find((c) => c !== title && c.align === "right"); if (value) m.set(value.key, "value");
  const badge = rest.find((c) => c !== title && c !== value && BADGE_KEYS.has(c.key)); if (badge) m.set(badge.key, "badge");
  let subs = 0;
  for (const c of rest) if (!m.has(c.key)) m.set(c.key, subs++ < 2 ? "sub" : "hide");
  return m;
}
export type Page<T> = { rows: T[]; total: number; page: number; pageSize: number };

/**
 * Keyboard row cursor (docs/mockups/ui-polish.html §1): ↑/↓ move the blue row, Enter opens it, Space ticks its box,
 * and a letter clicks the row's button marked `data-row-key="<letter>"` (P print, W WhatsApp…). `hints` are those
 * letters, shown in the footer and in the "?" key list. Off while typing in a field or while a dialog is open.
 */
export type RowKeys = { hints?: Array<[key: string, label: string]> };
const TYPING = /^(INPUT|TEXTAREA|SELECT)$/;

export function InfiniteTable<T>({ columns, initial, loadMore, rowKey, rowHref, sort, sortLink, empty, selected, rowClassName, mobileCard, keys, topRows }: {
  columns: Col<T>[]; initial: Page<T>; loadMore: (page: number) => Promise<{ rows: T[]; total: number }>; rowKey: (r: T) => string | number; rowHref?: (r: T) => string;
  sort?: string; sortLink?: string; empty?: ReactNode; selected?: (r: T) => boolean; rowClassName?: (r: T) => string | undefined;
  /** Phones: draw each row as this card instead of the card built from the columns' slots. */
  mobileCard?: (r: T, i: number) => ReactNode;
  /** Turn on the keyboard row cursor (see RowKeys). */
  keys?: RowKeys;
  /** Rows the screen itself holds (new, not saved yet), above the server's; not counted in "Showing n of m". */
  topRows?: T[];
}) {
  const [rows, setRows] = useState(initial.rows); const [page, setPage] = useState(initial.page); const [total, setTotal] = useState(initial.total);
  const [loading, setLoading] = useState(false); const [error, setError] = useState<string | null>(null);
  const sentinel = useRef<HTMLDivElement>(null); const busy = useRef(false);
  // A new server render (filters/sort changed) resets the list — "adjust state during render" pattern.
  const [prev, setPrev] = useState(initial);
  const [cur, setCur] = useState(-1);
  if (prev !== initial) { setPrev(initial); setRows(initial.rows); setPage(initial.page); setTotal(initial.total); setError(null); setCur(-1); }
  const hasMore = rows.length < total;
  const more = useCallback(async () => {
    if (busy.current || !hasMore) return; busy.current = true; setLoading(true);
    try {
      const r = await loadMore(page + 1);
      // Offset paging on a live list can hand back a row we already show (a new row pushed it down a page): skip it.
      setRows((x) => { const seen = new Set(x.map(rowKey)); return [...x, ...r.rows.filter((row) => !seen.has(rowKey(row)))]; });
      // an empty page = the end, even if the count moved; -1 = a later page that wasn't counted again (noCount)
      setTotal((t) => (r.rows.length ? (r.total >= 0 ? r.total : t) : rows.length)); setPage((p) => p + 1);
    }
    catch (e) { setError((e as Error).message || "Could not load more"); }
    finally { busy.current = false; setLoading(false); }
  }, [hasMore, loadMore, page, rowKey, rows.length]);
  useEffect(() => {
    const el = sentinel.current; if (!el || !hasMore) return;
    const io = new IntersectionObserver((entries) => { if (entries.some((e) => e.isIntersecting)) void more(); }, { rootMargin: "300px 0px" });
    io.observe(el); return () => io.disconnect();
  }, [more, hasMore]);

  // ---- keyboard row cursor ----
  const router = useRouter();
  const tbody = useRef<HTMLTableSectionElement>(null);
  const live = useRef({ cur, rows, hasMore, more, rowHref });
  useEffect(() => { live.current = { cur, rows, hasMore, more, rowHref }; });
  useEffect(() => {
    if (!keys) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.ctrlKey || e.metaKey || e.altKey) return;
      const t = e.target as HTMLElement;
      if (TYPING.test(t.tagName) || t.isContentEditable) return;
      // a dialog, a quick window, an open menu or sheet has the keys
      if (document.querySelector("dialog[open], [data-hotkey-scope], [aria-modal='true'], [role='menu']")) return;
      const body = tbody.current; if (!body || body.offsetParent === null) return; // phones: the cards, not the table
      const { cur: c, rows: rs, hasMore: more_, more: loadNext, rowHref: href } = live.current;
      const onControl = !!t.closest("a,button,[role=button],summary");
      const tr = (i: number) => body.querySelectorAll<HTMLTableRowElement>("tr[data-row]")[i];
      if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        if (!rs.length) return;
        e.preventDefault();
        const next = e.key === "ArrowDown" ? Math.min(rs.length - 1, c + 1) : Math.max(0, c - 1);
        setCur(next);
        if (e.key === "ArrowDown" && next >= rs.length - 3 && more_) void loadNext();
        return;
      }
      if (c < 0 || onControl) return;
      const row = tr(c); if (!row) return;
      if (e.key === "Enter") { const h = href?.(rs[c]!); if (h) { e.preventDefault(); router.push(h); } }
      else if (e.key === " ") { const box = row.querySelector<HTMLInputElement>("input[type=checkbox]:not(:disabled)"); if (box) { e.preventDefault(); box.click(); } }
      else if (e.key.length === 1) { const w = row.querySelector<HTMLElement>(`[data-row-key="${CSS.escape(e.key.toLowerCase())}"]`);
        // the mark may sit on a wrapper around a component's own button (DeliverButton)
        const b = w && (w.matches("a,button") ? w : w.querySelector<HTMLElement>("a[href],button:not(:disabled)"));
        if (b) { e.preventDefault(); b.click(); } }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [keys, router]);
  useEffect(() => { if (cur >= 0) tbody.current?.querySelectorAll<HTMLElement>("tr[data-row]")[cur]?.scrollIntoView({ block: "nearest" }); }, [cur]);

  const all = topRows?.length ? [...topRows, ...rows] : rows;
  const slots = mobileSlots(columns);
  const inSlot = (slot: MobileSlot) => columns.filter((c) => slots.get(c.key) === slot);
  const [titleCols, subCols, valueCols, badgeCols, actionCols] = [inSlot("title"), inSlot("sub"), inSlot("value"), inSlot("badge"), inSlot("actions")];
  const cell = (c: Col<T>, r: T, i: number) => (c.card ?? c.render)(r, i);
  return (
    // no overflow here: the page (<main>) is the one scroll container, so the column headings can pin under the toolbar
    <div className="rounded-[10px] border border-line bg-white max-sm:rounded-none max-sm:border-0 max-sm:bg-transparent">
      {/* Phones: a two-line card per row (docs/24 §4); the table below takes over from 640 px */}
      <ul className="flex flex-col gap-2.5 sm:hidden">
        {all.length === 0 && <li>{empty ?? <div className="py-10 text-center text-ink-soft">Nothing here yet.</div>}</li>}
        {mobileCard && all.map((r, i) => <li key={rowKey(r)} data-card-href={rowHref?.(r)}><InCard value>{mobileCard(r, i)}</InCard></li>)}
        {!mobileCard && all.map((r, i) => (
          <li key={rowKey(r)} data-card-href={rowHref?.(r)} data-selected={selected?.(r) ? "true" : undefined}
            className={["flex flex-wrap items-start gap-x-3 gap-y-2.5 rounded-xl border border-line bg-white px-3.5 py-3 shadow-[var(--shadow)] data-[selected=true]:border-accent data-[selected=true]:bg-sel", rowHref ? "cursor-pointer active:bg-zebra" : "", rowClassName?.(r) ?? ""].join(" ")}>
            <div className="min-w-0 flex-1">
              {titleCols.map((c) => <div key={c.key} className="min-w-0 truncate text-[15px] font-semibold text-ink [&_*]:!whitespace-normal">{cell(c, r, i)}</div>)}
              {subCols.map((c) => <div key={c.key} className="mt-0.5 min-w-0 truncate text-[13px] text-ink-soft">{cell(c, r, i)}</div>)}
            </div>
            {(valueCols.length > 0 || badgeCols.length > 0) && (
              <div className="flex shrink-0 flex-col items-end gap-1 text-right">
                {valueCols.map((c) => <div key={c.key} className="text-[15px] font-semibold tabular-nums">{cell(c, r, i)}</div>)}
                {badgeCols.map((c) => <div key={c.key} className="text-[12.5px]">{cell(c, r, i)}</div>)}
              </div>
            )}
            {/* the row's buttons: RowActions / MoreMenu draw as one line of words here (CardRow) */}
            {actionCols.map((c) => <div key={c.key} className="card-foot w-full"><InCard value>{cell(c, r, i)}</InCard></div>)}
          </li>
        ))}
      </ul>
      <table className="dt max-sm:hidden">
        <thead><tr>{columns.map((c) => {
          const active = c.sort && sort && (sort === c.sort || sort === `-${c.sort}`); const desc = sort === `-${c.sort}`;
          return <th key={c.key} className={[c.align === "right" ? "num" : "", c.className ?? ""].join(" ")}>{c.sort && sortLink ? <Link prefetch={false} href={sortLink.replace("__SORT__", encodeURIComponent(active && !desc ? `-${c.sort}` : c.sort))} className={active ? "!text-brand-2" : ""}>{c.label}<span className={active ? "" : "opacity-30"}>{active && desc ? "▼" : "▲"}</span></Link> : c.label}</th>;
        })}</tr></thead>
        <tbody ref={tbody}>
          {all.length === 0 && <tr><td colSpan={columns.length} className="!p-0">{empty ?? <div className="py-10 text-center text-ink-soft">Nothing here yet.</div>}</td></tr>}
          {all.map((r, i) => <tr key={rowKey(r)} data-row="" data-href={rowHref?.(r)} data-selected={selected?.(r) ? "true" : undefined} data-cur={keys && cur === i ? "true" : undefined} className={rowClassName?.(r)}>{columns.map((c) => <td key={c.key} className={[c.align === "right" ? "num" : "", c.className ?? ""].join(" ")}>{c.render(r, i)}</td>)}</tr>)}
        </tbody>
      </table>
      <div ref={sentinel} className={`flex items-center justify-between border-t border-line-soft bg-zebra px-3 py-1.5 text-[12px] text-ink-soft max-sm:border-0 max-sm:bg-transparent max-sm:px-1 ${rows.length ? "" : "max-sm:hidden"}`}>
        <span className="flex items-center gap-3">
          {keys && rows.length > 0 && (
            <span className="flex items-center gap-3 max-lg:hidden" aria-label="Keys for this list">
              {([["↑ ↓", "move"], ...(rowHref ? [["Enter", "open"]] : []), ...(keys.hints ?? []), ["?", "all keys"]] as Array<[string, string]>).map(([k, l]) => (
                <span key={k} data-keyhelp={k === "?" ? undefined : `${k}|${l}`}><span className="kbd">{k}</span> {l}</span>
              ))}
            </span>
          )}
          <span>Showing {rows.length} of {total}</span>
        </span>
        {loading ? <span className="flex items-center gap-2"><span className="h-3 w-3 animate-spin rounded-full border-2 border-line border-t-brand" />Loading more…</span>
          : error ? <button onClick={() => void more()} className="text-red-700 hover:underline">{error} — retry</button>
          : hasMore ? <button onClick={() => void more()} className="text-brand hover:underline">Load more</button> : rows.length > 0 ? <span>End of list</span> : null}
      </div>
    </div>
  );
}
