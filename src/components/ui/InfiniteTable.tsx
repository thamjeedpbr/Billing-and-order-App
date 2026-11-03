"use client";
import Link from "next/link";
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";

/**
 * Server-paged grid with scroll-to-load-more (Quikpair useInfiniteScroll pattern).
 * First page is server-rendered data passed as `initial`; further pages come from a bound server action.
 * Sorting/filters stay in the URL (server-side); `sort` + `sortLink` (URL with __SORT__ placeholder) render the header links.
 */
export type Col<T> = { key: string; label: ReactNode; sort?: string; align?: "right"; className?: string; render: (row: T, index: number) => ReactNode };
export type Page<T> = { rows: T[]; total: number; page: number; pageSize: number };

export function InfiniteTable<T>({ columns, initial, loadMore, rowKey, rowHref, sort, sortLink, empty, selected, rowClassName }: {
  columns: Col<T>[]; initial: Page<T>; loadMore: (page: number) => Promise<{ rows: T[]; total: number }>; rowKey: (r: T) => string | number; rowHref?: (r: T) => string;
  sort?: string; sortLink?: string; empty?: ReactNode; selected?: (r: T) => boolean; rowClassName?: (r: T) => string | undefined;
}) {
  const [rows, setRows] = useState(initial.rows); const [page, setPage] = useState(initial.page); const [total, setTotal] = useState(initial.total);
  const [loading, setLoading] = useState(false); const [error, setError] = useState<string | null>(null);
  const sentinel = useRef<HTMLDivElement>(null); const busy = useRef(false);
  // A new server render (filters/sort changed) resets the list — "adjust state during render" pattern.
  const [prev, setPrev] = useState(initial);
  if (prev !== initial) { setPrev(initial); setRows(initial.rows); setPage(initial.page); setTotal(initial.total); setError(null); }
  const hasMore = rows.length < total;
  const more = useCallback(async () => {
    if (busy.current || !hasMore) return; busy.current = true; setLoading(true);
    try {
      const r = await loadMore(page + 1);
      // Offset paging on a live list can hand back a row we already show (a new row pushed it down a page): skip it.
      setRows((x) => { const seen = new Set(x.map(rowKey)); return [...x, ...r.rows.filter((row) => !seen.has(rowKey(row)))]; });
      setTotal(r.rows.length ? r.total : rows.length); setPage((p) => p + 1); // an empty page = the end, even if the count moved
    }
    catch (e) { setError((e as Error).message || "Could not load more"); }
    finally { busy.current = false; setLoading(false); }
  }, [hasMore, loadMore, page, rowKey, rows.length]);
  useEffect(() => {
    const el = sentinel.current; if (!el || !hasMore) return;
    const io = new IntersectionObserver((entries) => { if (entries.some((e) => e.isIntersecting)) void more(); }, { rootMargin: "300px 0px" });
    io.observe(el); return () => io.disconnect();
  }, [more, hasMore]);

  return (
    // no overflow here: the page (<main>) is the one scroll container, so the column headings can pin under the toolbar
    <div className="rounded-[10px] border border-line bg-white">
      <table className="dt">
        <thead><tr>{columns.map((c) => {
          const active = c.sort && sort && (sort === c.sort || sort === `-${c.sort}`); const desc = sort === `-${c.sort}`;
          return <th key={c.key} className={[c.align === "right" ? "num" : "", c.className ?? ""].join(" ")}>{c.sort && sortLink ? <Link prefetch={false} href={sortLink.replace("__SORT__", encodeURIComponent(active && !desc ? `-${c.sort}` : c.sort))} className={active ? "!text-brand-2" : ""}>{c.label}<span className={active ? "" : "opacity-30"}>{active && desc ? "▼" : "▲"}</span></Link> : c.label}</th>;
        })}</tr></thead>
        <tbody>
          {rows.length === 0 && <tr><td colSpan={columns.length} className="!p-0">{empty ?? <div className="py-10 text-center text-ink-soft">Nothing here yet.</div>}</td></tr>}
          {rows.map((r, i) => <tr key={rowKey(r)} data-href={rowHref?.(r)} data-selected={selected?.(r) ? "true" : undefined} className={rowClassName?.(r)}>{columns.map((c) => <td key={c.key} className={[c.align === "right" ? "num" : "", c.className ?? ""].join(" ")}>{c.render(r, i)}</td>)}</tr>)}
        </tbody>
      </table>
      <div ref={sentinel} className="flex items-center justify-between border-t border-line-soft bg-zebra px-3 py-1.5 text-[12px] text-ink-soft">
        <span>Showing {rows.length} of {total}</span>
        {loading ? <span className="flex items-center gap-2"><span className="h-3 w-3 animate-spin rounded-full border-2 border-line border-t-brand" />Loading more…</span>
          : error ? <button onClick={() => void more()} className="text-red-700 hover:underline">{error} — retry</button>
          : hasMore ? <button onClick={() => void more()} className="text-brand hover:underline">Load more</button> : rows.length > 0 ? <span>End of list</span> : null}
      </div>
    </div>
  );
}
