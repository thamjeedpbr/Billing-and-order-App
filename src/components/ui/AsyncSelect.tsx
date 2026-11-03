"use client";
import { useCallback, useEffect, useId, useRef, useState } from "react";
import { lookup } from "@/lib/services/lookups";
import type { LookupOption, LookupParams, LookupSource } from "@/lib/lookups";

const cx = (...c: Array<string | false | undefined | null>) => c.filter(Boolean).join(" ");
const TAG_TONE: Record<string, string> = {
  Supplier: "bg-brand-soft text-brand-2 ring-[#cdd9ff]",
  Customer: "bg-brand-soft text-accent ring-[#c9d9f8]",
  "Customer & supplier": "bg-brand-soft text-accent-2 ring-[#c9d9f8]",
};

/**
 * Searchable, server-paginated dropdown for any `lookup()` source (services/lookups.ts): type to search, scroll to
 * load the next page, arrows + Enter to pick, Esc to close. Works inside a plain `<form>` — the chosen id is posted
 * under `name` (blank when cleared), and `required` uses the browser's own validation.
 *
 *   <AsyncSelect source="contacts" params={{ kind: "supplier" }} name="contactId" defaultValue={initial} />
 *
 * Pass `value` + `onChange` to control it; otherwise `defaultValue` seeds it (resolve a saved id with `lookupOne`).
 */
export function AsyncSelect({
  source, params, name, value, defaultValue = null, onChange, placeholder = "— pick —", searchPlaceholder = "Type to search…",
  required, disabled, clearable = true, autoFocus, className, id, "aria-label": ariaLabel, invalid, emptyText = "No matches",
}: {
  source: LookupSource;
  params?: LookupParams;
  name?: string;
  value?: LookupOption | null;
  defaultValue?: LookupOption | null;
  onChange?: (v: LookupOption | null) => void;
  placeholder?: string;
  searchPlaceholder?: string;
  required?: boolean;
  disabled?: boolean;
  clearable?: boolean;
  autoFocus?: boolean;
  className?: string;
  id?: string;
  "aria-label"?: string;
  invalid?: boolean;
  emptyText?: string;
}) {
  const [inner, setInner] = useState<LookupOption | null>(defaultValue);
  const selected = value !== undefined ? value : inner;
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState("");
  const [rows, setRows] = useState<LookupOption[]>([]);
  const [page, setPage] = useState(1);
  const [hasMore, setHasMore] = useState(false);
  const [loading, setLoading] = useState(false);
  const [hi, setHi] = useState(0);
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const search = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLUListElement>(null);
  const seq = useRef(0);
  const listId = useId();
  const paramsKey = JSON.stringify(params ?? {});

  const load = useCallback(async (text: string, p: number) => {
    const n = ++seq.current;
    setLoading(true);
    const r = await lookup(source, text, p, JSON.parse(paramsKey) as LookupParams).catch(() => ({ rows: [], hasMore: false }));
    if (n !== seq.current) return;
    setRows((old) => (p === 1 ? r.rows : [...old, ...r.rows.filter((x) => !old.some((o) => o.id === x.id))]));
    setHasMore(r.hasMore); setPage(p); setLoading(false);
    if (p === 1) setHi(0);
  }, [source, paramsKey]);

  // first page on open and on every (debounced) search change
  useEffect(() => {
    if (!open) return;
    const t = setTimeout(() => load(q, 1), q ? 200 : 0);
    return () => clearTimeout(t);
  }, [open, q, load]);

  // a new source/params set invalidates what was loaded — reset during render (not in an effect: no extra render pass)
  const loadedKey = `${source}|${paramsKey}`;
  const [loadedFor, setLoadedFor] = useState(loadedKey);
  if (loadedFor !== loadedKey) { setLoadedFor(loadedKey); setRows([]); setPage(1); }

  useEffect(() => {
    if (!open) return;
    const off = (e: PointerEvent) => { if (root.current && !root.current.contains(e.target as Node)) close(false); };
    document.addEventListener("pointerdown", off);
    return () => document.removeEventListener("pointerdown", off);
  });

  useEffect(() => { list.current?.querySelector<HTMLElement>(`[data-i="${hi}"]`)?.scrollIntoView({ block: "nearest" }); }, [hi]);

  function set(v: LookupOption | null) {
    if (value === undefined) setInner(v);
    onChange?.(v);
  }
  function openList() { if (disabled) return; setOpen(true); setQ(""); requestAnimationFrame(() => search.current?.focus()); }
  function close(refocus = true) { setOpen(false); setQ(""); if (refocus) trigger.current?.focus(); }
  function pick(v: LookupOption) { set(v); close(); }
  function more() { if (hasMore && !loading) load(q, page + 1); }

  function onKey(e: React.KeyboardEvent) {
    if (e.key === "ArrowDown") { e.preventDefault(); setHi((h) => { const n = Math.min(rows.length - 1, h + 1); if (n >= rows.length - 3) more(); return n; }); }
    else if (e.key === "ArrowUp") { e.preventDefault(); setHi((h) => Math.max(0, h - 1)); }
    else if (e.key === "Enter") { e.preventDefault(); const r = rows[hi]; if (r) pick(r); }
    else if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); close(); }
    else if (e.key === "Tab") close(false);
  }

  return (
    <div ref={root} className={cx("relative w-full", className)}>
      {/* carries the value into the form; opacity-0 (not display:none) so `required` still blocks submit */}
      {name && <input tabIndex={-1} aria-hidden name={name} value={selected ? String(selected.id) : ""} required={required} onChange={() => {}} onFocus={() => trigger.current?.focus()} className="pointer-events-none absolute inset-x-0 bottom-0 h-px w-full opacity-0" />}
      <button
        ref={trigger} type="button" id={id} disabled={disabled} autoFocus={autoFocus}
        aria-haspopup="listbox" aria-expanded={open} aria-controls={open ? listId : undefined} aria-label={ariaLabel}
        onClick={() => (open ? close() : openList())}
        onKeyDown={(e) => { if (e.key === "ArrowDown" || e.key === "Enter" || e.key === " ") { e.preventDefault(); openList(); } else if (/^[\w\d]$/.test(e.key) && !e.ctrlKey && !e.metaKey) { e.preventDefault(); openList(); setQ(e.key); } }}
        className={cx(
          "flex h-[30px] w-full items-center gap-1.5 rounded-md border bg-white pl-2.5 pr-1 text-left text-[13px] shadow-[inset_0_1px_1px_rgba(16,24,40,.04)] focus:outline-none focus:ring-2 disabled:bg-zebra disabled:text-ink-soft",
          invalid ? "border-red-400 focus:ring-red-200" : open ? "border-brand ring-2 ring-brand/20" : "border-line hover:border-[#c7ccd4] focus:border-brand focus:ring-brand/20",
        )}
      >
        <span className={cx("min-w-0 flex-1 truncate", !selected && "text-[#9ca3af]")}>{selected ? selected.label : placeholder}</span>
        {selected?.tag && <Tag text={selected.tag} />}
        {selected && clearable && !disabled && (
          <span role="button" tabIndex={-1} aria-label="Clear" title="Clear" onClick={(e) => { e.stopPropagation(); set(null); }} className="grid h-5 w-5 place-items-center rounded text-ink-soft hover:bg-zebra hover:text-ink">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2.2} className="h-3 w-3"><path strokeLinecap="round" d="M6 6l12 12M18 6 6 18" /></svg>
          </span>
        )}
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} className={cx("h-3.5 w-3.5 shrink-0 text-ink-soft transition-transform", open && "rotate-180")}><path strokeLinecap="round" strokeLinejoin="round" d="m6 9 6 6 6-6" /></svg>
      </button>

      {open && (
        <div className="absolute left-0 right-0 top-[calc(100%+4px)] z-50 min-w-[240px] overflow-hidden rounded-md border border-line bg-white shadow-[0_12px_32px_-8px_rgba(16,24,40,.25)]">
          <div className="relative border-b border-line-soft p-1.5">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} className="pointer-events-none absolute left-3.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-ink-soft"><circle cx="11" cy="11" r="7" /><path strokeLinecap="round" d="m20 20-3.5-3.5" /></svg>
            <input
              ref={search} value={q} onChange={(e) => setQ(e.target.value)} onKeyDown={onKey} placeholder={searchPlaceholder}
              role="combobox" aria-expanded aria-controls={listId} aria-activedescendant={rows[hi] ? `${listId}-${hi}` : undefined} aria-autocomplete="list"
              className="h-7 w-full rounded border border-line bg-white pl-7 pr-7 text-[13px] focus:border-brand focus:outline-none"
            />
            {loading && <span className="absolute right-3.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 animate-spin rounded-full border-2 border-line border-t-brand" />}
          </div>
          <ul ref={list} id={listId} role="listbox" onScroll={(e) => { const el = e.currentTarget; if (el.scrollTop + el.clientHeight >= el.scrollHeight - 40) more(); }} className="max-h-64 overflow-y-auto py-1">
            {rows.map((r, i) => (
              <li
                key={r.id} id={`${listId}-${i}`} data-i={i} role="option" aria-selected={selected?.id === r.id}
                onMouseEnter={() => setHi(i)} onMouseDown={(e) => e.preventDefault()} onClick={() => pick(r)}
                className={cx("flex cursor-pointer items-center gap-2 px-2.5 py-1.5", i === hi ? "bg-sel" : "", selected?.id === r.id && "font-semibold")}
              >
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-[13px] text-ink">{r.label}</span>
                  {r.hint && <span className="block truncate text-[11px] text-ink-soft">{r.hint}</span>}
                </span>
                {r.tag && <Tag text={r.tag} />}
                {selected?.id === r.id && <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2.4} className="h-3.5 w-3.5 shrink-0 text-brand"><path strokeLinecap="round" strokeLinejoin="round" d="m5 12 5 5 9-10" /></svg>}
              </li>
            ))}
            {!loading && rows.length === 0 && <li className="px-2.5 py-4 text-center text-[12px] text-ink-soft">{q ? `${emptyText} for “${q}”` : emptyText}</li>}
            {hasMore && <li className="px-2.5 py-1.5 text-center text-[11px] text-ink-soft"><button type="button" onClick={more} className="hover:text-brand">{loading ? "Loading…" : "Load more"}</button></li>}
          </ul>
        </div>
      )}
    </div>
  );
}

function Tag({ text }: { text: string }) {
  return <span className={cx("shrink-0 rounded-full px-1.5 py-px text-[10.5px] font-semibold ring-1 ring-inset", TAG_TONE[text] ?? "bg-[#f1f3f6] text-ink-soft ring-[#e3e6eb]")}>{text}</span>;
}
