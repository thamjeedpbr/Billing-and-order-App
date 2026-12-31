"use client";
import { useEffect, useLayoutEffect, useRef, useState, type InputHTMLAttributes, type ReactNode } from "react";
import { createPortal } from "react-dom";

export type TypeAheadGroup<T> = { label: string; options: T[] };
export type TypeAheadExtra = { label: string; hint?: string; onSelect: (text: string) => void };

/**
 * Grid cell that searches as you type (Excel-style row entry). The list floats over the page (portal), so the grid's
 * scroll box never clips it. ↑ / ↓ move, Enter picks, Esc closes — those keys are consumed (preventDefault) while the
 * list is open so the grid's own Enter / arrow handling stays out of the way. `extras` are rows after the results, e.g.
 * "+ New expense head" or "Use as custom item".
 * `onEnterText`: Enter on typed text (a scanner, a camera) goes here first. Return null to skip (plain typing — the
 * highlighted option is picked at once), or a promise: true = handled (the cell resets), false = pick as usual from
 * the results for that text (searched now if the list hasn't caught up with a fast scanner yet).
 */
export function TypeAheadCell<T>({ value, search, optionKey, renderOption, onPick, extras, placeholder, className, inputProps, minChars = 0, onTextChange, onEnterText }: {
  value: string;
  search: (q: string) => Promise<Array<TypeAheadGroup<T>>>;
  optionKey: (o: T) => string;
  renderOption: (o: T, active: boolean) => ReactNode;
  onPick: (o: T) => void;
  extras?: (text: string) => TypeAheadExtra[];
  placeholder?: string; className?: string; minChars?: number;
  inputProps?: InputHTMLAttributes<HTMLInputElement> & Record<`data-${string}`, string>;
  onTextChange?: (text: string) => void;
  onEnterText?: (text: string) => Promise<boolean> | null;
}) {
  const [text, setText] = useState(value);
  const [open, setOpen] = useState(false);
  const [groups, setGroups] = useState<Array<TypeAheadGroup<T>>>([]);
  const [hi, setHi] = useState(0);
  const [loading, setLoading] = useState(false);
  const [pos, setPos] = useState<{ left: number; top: number; width: number; up: boolean } | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const seq = useRef(0);
  /** the text the shown results were searched for */
  const resultsFor = useRef<string | null>(null);
  const entering = useRef(false);
  /** The user typed since the last pick — the text is theirs, not `value`. */
  const [dirty, setDirty] = useState(false);
  // follow `value` (a pick, a reset) unless the user is mid-typing
  const [shown, setShown] = useState(value);
  const latest = useRef(value); // read on blur, after a pick may already have changed `value`
  useLayoutEffect(() => { latest.current = value; });
  if (shown !== value) { setShown(value); if (!dirty) setText(value); }

  const flat = groups.flatMap((g) => g.options);
  const extraRows = extras?.(text.trim()) ?? [];
  const total = flat.length + extraRows.length;

  const run = (q: string) => {
    if (q.trim().length < minChars) { setGroups([]); return; }
    const n = ++seq.current; setLoading(true);
    search(q).then((g) => { if (n === seq.current) { setGroups(g); setHi(0); resultsFor.current = q; } }).catch(() => {}).finally(() => { if (n === seq.current) setLoading(false); });
  };
  useEffect(() => {
    if (!open) return;
    const t = setTimeout(() => run(text), 160);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [text, open]);

  const place = () => {
    const r = input.current?.getBoundingClientRect(); if (!r) return;
    const up = window.innerHeight - r.bottom < 260 && r.top > 260;
    setPos({ left: r.left, top: up ? r.top : r.bottom, width: Math.max(r.width, 340), up });
  };
  useLayoutEffect(() => { if (open) place(); }, [open, groups.length]);
  useEffect(() => {
    if (!open) return;
    const h = () => place();
    window.addEventListener("scroll", h, true); window.addEventListener("resize", h);
    return () => { window.removeEventListener("scroll", h, true); window.removeEventListener("resize", h); };
  }, [open]);

  const close = () => { setOpen(false); setDirty(false); };
  const pick = (i: number) => {
    if (i < flat.length) { const o = flat[i]!; close(); setText(value); onPick(o); return; }
    const x = extraRows[i - flat.length]; if (x) { close(); x.onSelect(text.trim()); }
  };
  // read after an awaited onEnterText — the latest render's values, not the ones the key press saw
  const live = useRef({ text, hi, total, pick });
  useLayoutEffect(() => { live.current = { text, hi, total, pick }; });
  const enter = (typed: string, job: Promise<boolean>) => {
    entering.current = true;
    const fallback = () => {
      const L = live.current;
      if (L.text !== typed) return; // typed on meanwhile
      if (resultsFor.current === typed && L.total > 0) { L.pick(L.hi); return; }
      // a fast scanner beat the search: search now and take the first result (or the first extra row)
      search(typed).then((g) => {
        if (live.current.text !== typed) return;
        const first = g.flatMap((x) => x.options)[0];
        if (first !== undefined) { close(); setText(value); onPick(first); return; }
        const x = extras?.(typed.trim())[0]; if (x) { close(); x.onSelect(typed.trim()); }
      }).catch(() => {});
    };
    job.then((handled) => { if (handled) { close(); setText(latest.current); } else fallback(); }, fallback)
      .finally(() => { entering.current = false; });
  };

  return (
    <>
      <input
        ref={input}
        {...inputProps}
        value={text}
        placeholder={placeholder}
        autoComplete="off"
        className={className}
        onFocus={(e) => { e.currentTarget.select(); setOpen(true); inputProps?.onFocus?.(e); }}
        onBlur={(e) => { setTimeout(() => { close(); setText(latest.current); }, 120); inputProps?.onBlur?.(e); }}
        onChange={(e) => { setDirty(true); setText(e.target.value); setOpen(true); onTextChange?.(e.target.value); }}
        onKeyDown={(e) => {
          if (e.key === "Enter" && entering.current) { e.preventDefault(); return; }
          if (e.key === "Enter" && onEnterText && dirty && text.trim() && hi === 0) {
            const job = onEnterText(text.trim());
            if (job) { e.preventDefault(); enter(text, job); return; }
          }
          // Enter before the search has answered: wait for it. Else an item that is in the list goes in as a custom one
          // (its stock never moves), or the row left from the text before is picked.
          if (e.key === "Enter" && open && dirty && hi === 0 && text.trim() && text.trim().length >= minChars && resultsFor.current !== text) { e.preventDefault(); enter(text, Promise.resolve(false)); return; }
          if (open && total > 0) {
            if (e.key === "ArrowDown") { e.preventDefault(); setHi((h) => (h + 1) % total); return; }
            if (e.key === "ArrowUp") { e.preventDefault(); setHi((h) => (h - 1 + total) % total); return; }
            if (e.key === "Enter" && (dirty || !value)) { e.preventDefault(); pick(hi); return; }
          }
          if (e.key === "Escape" && open) { e.preventDefault(); e.stopPropagation(); setText(value); close(); return; }
          inputProps?.onKeyDown?.(e);
        }}
      />
      {open && pos && (dirty || !value || flat.length > 0) && (text.trim().length >= minChars || extraRows.length > 0) && typeof document !== "undefined" && createPortal(
        <div
          role="listbox"
          onMouseDown={(e) => e.preventDefault()}
          style={{ left: pos.left, width: pos.width, ...(pos.up ? { bottom: window.innerHeight - pos.top + 2 } : { top: pos.top + 2 }) }}
          className="fixed z-[200] max-h-[300px] overflow-auto rounded-md border border-line bg-white py-1 text-[13px] shadow-[0_12px_32px_rgba(16,24,40,.18)]"
        >
          {groups.map((g) => (
            <div key={g.label}>
              <div className="sticky top-0 bg-zebra px-2.5 py-1 text-[10.5px] font-semibold uppercase tracking-wider text-ink-soft">{g.label}</div>
              {g.options.map((o) => { const i = flat.indexOf(o); return (
                <div key={optionKey(o)} role="option" aria-selected={i === hi} onMouseMove={() => { if (hi !== i) setHi(i); }} onClick={() => pick(i)} className={`cursor-pointer px-2.5 py-1.5 ${i === hi ? "bg-sel" : ""}`}>{renderOption(o, i === hi)}</div>
              ); })}
            </div>
          ))}
          {!flat.length && !loading && <div className="px-2.5 py-1.5 text-ink-soft">{text.trim().length < minChars ? "Type to search…" : "No match"}</div>}
          {loading && !flat.length && <div className="px-2.5 py-1.5 text-ink-soft">Searching…</div>}
          {extraRows.map((x, k) => { const i = flat.length + k; return (
            <div key={x.label} role="option" aria-selected={i === hi} onMouseMove={() => { if (hi !== i) setHi(i); }} onClick={() => pick(i)} className={`flex cursor-pointer items-center justify-between border-t border-line-soft px-2.5 py-1.5 font-medium text-brand ${i === hi ? "bg-sel" : ""}`}>
              <span>{x.label}</span>{x.hint && <span className="text-[11px] font-normal text-ink-soft">{x.hint}</span>}
            </div>
          ); })}
        </div>,
        document.body,
      )}
    </>
  );
}
