"use client";
import { useId, useRef, useState, useTransition, type KeyboardEvent, type ReactNode } from "react";
import { Field, Input } from "@/components/ui";
import { Icon } from "@/components/shell/icons";

/**
 * Fields that suggest as you type (Brand, Model, What's wrong on a repair job), like Quikpair: one plain field, and
 * the matching names come up under it. Enter takes the first match, ↑ ↓ move, Tab or Esc keeps what was typed, ↓ on an empty field opens the whole list.
 */
const low = (x: string) => x.trim().toLowerCase();
/** Names holding every typed word, the ones that start with the text first. */
export function matches(options: string[], q: string, max = 30): string[] {
  const t = low(q), words = t.split(/\s+/).filter(Boolean);
  const hit = options.filter((o) => { const l = low(o); return words.every((w) => l.includes(w)); });
  const rank = (o: string) => (low(o) === t ? 0 : low(o).startsWith(t) ? 1 : 2);
  return hit.map((o, i) => ({ o, i })).sort((a, b) => rank(a.o) - rank(b.o) || a.i - b.i).slice(0, max).map((x) => x.o);
}

function List({ id, rows, at, setAt, pick, add, none, side }: { /** shown at the right of a name, e.g. its price */ side?: (name: string) => string | undefined; id: string; rows: string[]; at: number; setAt: (i: number) => void; pick: (i: number) => void; /** the last row: put the typed text in */ add?: ReactNode; none?: string }) {
  const row = (i: number) => ({ id: `${id}-${i}`, role: "option" as const, "aria-selected": i === at, onMouseEnter: () => setAt(i), onMouseDown: (e: { preventDefault: () => void }) => e.preventDefault(), onClick: (e: { preventDefault: () => void }) => { e.preventDefault(); pick(i); } });
  const look = (i: number) => `flex min-h-9 cursor-pointer items-center px-3 py-1.5 text-[14px] max-sm:min-h-11 ${i === at ? "bg-brand-soft" : ""}`;
  return (
    <ul id={id} role="listbox" className="absolute inset-x-0 top-[calc(100%+4px)] z-30 max-h-64 overflow-y-auto rounded-lg border border-line bg-white py-1 shadow-lg">
      {rows.map((o, i) => <li key={o} {...row(i)} className={look(i)}><span className="min-w-0 flex-1 truncate text-ink">{o}</span>{side?.(o) && <span className="shrink-0 pl-3 text-[13px] text-ink-soft tabular-nums">{side(o)}</span>}</li>)}
      {add ? <li {...row(rows.length)} className={`${look(rows.length)} font-medium text-accent ${rows.length ? "border-t border-line-soft" : ""}`}><span className="min-w-0 truncate">{add}</span></li>
        : !rows.length && <li className="px-3 py-2 text-[13px] text-ink-soft">{none}</li>}
    </ul>
  );
}

/** ↑ ↓ Enter Esc for both fields. Enter never sends the form from here. */
function keys(e: KeyboardEvent, o: { open: boolean; setOpen: (v: boolean) => void; at: number; setAt: (i: number) => void; count: number; pick: (i: number) => void; /** the list stays open after a pick */ stay?: boolean }) {
  if (e.key === "ArrowDown") { e.preventDefault(); if (!o.open) { o.setOpen(true); o.setAt(0); } else o.setAt(Math.min(o.at + 1, o.count - 1)); }
  else if (e.key === "ArrowUp") { e.preventDefault(); o.setAt(Math.max(o.at - 1, 0)); }
  else if (e.key === "Enter") { e.preventDefault(); if (o.open && o.at >= 0 && o.at < o.count) o.pick(o.at); if (!o.stay) o.setOpen(false); }
  else if (e.key === "Escape" && o.open) { e.preventDefault(); e.stopPropagation(); o.setOpen(false); }
}

/**
 * One name. `only`: it has to be one of the options (Settings › Repair, "Pick from the list only"); then `onAdd`, when
 * given, puts a new name in the list and returns it as saved.
 */
export function SuggestInput({ label, value, onChange, options, only = false, onAdd, placeholder = "Type to search", max, disabled, autoFocus }: {
  label: string; value: string; onChange: (v: string) => void; options: string[]; only?: boolean; onAdd?: (name: string) => Promise<string | null>; placeholder?: string; max: number; disabled?: boolean; autoFocus?: boolean;
}) {
  const id = useId();
  const [open, setOpen] = useState(false); const [at, setAt] = useState(-1);
  const [touched, setTouched] = useState(false); const [focus, setFocus] = useState(false);
  const [pending, start] = useTransition();
  // an empty field shows the whole list, a long one as it is scrolled for
  const rows = matches(options, value, value.trim() ? 60 : 400), exact = options.find((o) => low(o) === low(value));
  const canAdd = only && !!onAdd && !!value.trim() && !exact;
  const pick = (i: number) => {
    setOpen(false);
    if (rows[i] !== undefined) { onChange(rows[i]!); return; }
    if (canAdd && !pending) start(async () => { const made = await onAdd!(value.trim()); if (made) onChange(made); });
  };
  const wrong = only && touched && !focus && !pending && !!value.trim() && !exact;
  return (
    <Field label={label} error={wrong ? ["Not in the list, pick one"] : undefined}>
      <div className="relative">
        <Input value={value} disabled={disabled} autoFocus={autoFocus} maxLength={max} placeholder={placeholder} autoComplete="off" role="combobox" aria-label={label} aria-autocomplete="list" aria-expanded={open} aria-controls={id} aria-activedescendant={open && at >= 0 ? `${id}-${at}` : undefined}
          onChange={(e) => { onChange(e.target.value); setTouched(true); setOpen(!!e.target.value.trim()); setAt(0); }}
          onFocus={() => setFocus(true)} onClick={() => { if (options.length || only) { setOpen(true); setAt(-1); } }}
          onBlur={() => { setFocus(false); setOpen(false); if (exact && exact !== value) onChange(exact); }}
          onKeyDown={(e) => keys(e, { open, setOpen, at, setAt, count: rows.length + (canAdd ? 1 : 0), pick })} />
        {/* typing freely: nothing matches = nothing to show, the name is simply new */}
        {open && (rows.length > 0 || only) && !(rows.length === 1 && rows[0] === value) && <List id={id} rows={rows} at={at} setAt={setAt} pick={pick} add={canAdd ? `+ Add “${value.trim()}”` : undefined} none={value.trim() ? `No ${label.toLowerCase()} like that` : `No ${label.toLowerCase()}s in the list yet`} />}
      </div>
    </Field>
  );
}

/**
 * Several names in one field (What's wrong, Handed in with…): the list opens on a click and narrows while typing; each
 * pick becomes a tag inside the field and the list stays open for the next. Anything else typed is kept too.
 */
export function SuggestTags({ label, options, value, onChange, canLearn = false, placeholder = "Select or type…", side }: { /** shown at the right of a name in the list */ side?: (name: string) => string | undefined; label: string; options: string[]; value: string[]; onChange: (v: string[]) => void; canLearn?: boolean; placeholder?: string }) {
  const id = useId(); const input = useRef<HTMLInputElement>(null);
  const [q, setQ] = useState(""); const [open, setOpen] = useState(false); const [at, setAt] = useState(0);
  const has = (v: string) => value.some((x) => low(x) === low(v));
  const text = q.trim(), rows = matches(options.filter((o) => !has(o)), q, 60);
  const canAdd = !!text && !has(text) && !options.some((o) => low(o) === low(text));
  const put = (v: string) => { const known = options.find((o) => low(o) === low(v)) ?? v; if (!has(known)) onChange([...value, known]); setQ(""); setAt(0); };
  const pick = (i: number) => { if (rows[i] !== undefined) put(rows[i]!); else if (canAdd) put(text); };
  return (
    <div className="flex flex-col gap-1.5">
      <label htmlFor={`${id}q`} className="text-[13.5px] font-medium text-ink-soft">{label}</label>
      <div className="relative">
        <div onMouseDown={(e) => { if ((e.target as Element).closest("button, input")) return; e.preventDefault(); input.current?.focus(); setOpen(true); }}
          className="flex min-h-[38px] cursor-text flex-wrap items-center gap-1.5 rounded-lg border border-line bg-white p-1 pr-16 focus-within:border-accent focus-within:ring-[3px] focus-within:ring-accent/15 max-sm:min-h-12">
          {value.map((v) => (
            <span key={v} className="flex h-7 max-w-full items-center gap-0.5 rounded-md bg-accent pl-2.5 text-[13.5px] font-medium text-white max-sm:h-9">
              <span className="truncate">{v}</span>
              <button type="button" aria-label={`Remove ${v}`} title="Remove" onClick={() => onChange(value.filter((x) => x !== v))} className="flex h-full w-7 items-center justify-center rounded-md hover:bg-white/20 max-sm:w-9">✕</button>
            </span>
          ))}
          <input ref={input} id={`${id}q`} value={q} maxLength={80} placeholder={value.length ? "" : placeholder} autoComplete="off" role="combobox" aria-autocomplete="list" aria-expanded={open} aria-controls={id} aria-activedescendant={open ? `${id}-${at}` : undefined}
            className="h-7 min-w-24 flex-1 bg-transparent px-1.5 text-[14px] text-ink !shadow-none !outline-none placeholder:text-ink-soft max-sm:h-9 max-sm:text-[16px]"
            onChange={(e) => { setQ(e.target.value); setOpen(true); setAt(0); }}
            onFocus={() => { setOpen(true); setAt(0); }} onClick={() => setOpen(true)}
            onBlur={() => { if (text) put(text); setOpen(false); }}
            onKeyDown={(e) => { if (e.key === "Backspace" && !q && value.length) { onChange(value.slice(0, -1)); return; } keys(e, { open, setOpen, at, setAt, count: rows.length + (canAdd ? 1 : 0), pick, stay: true }); }} />
          <span className="absolute right-1 top-0 flex h-[38px] items-center text-ink-soft max-sm:h-12">
            {value.length > 0 && <button type="button" aria-label={`Clear ${label}`} title="Clear" onClick={() => onChange([])} className="flex h-8 w-7 items-center justify-center rounded-md hover:bg-zebra hover:text-ink">✕</button>}
            <button type="button" tabIndex={-1} aria-label={`Show the ${label} list`} onMouseDown={(e) => { e.preventDefault(); if (open) setOpen(false); else { input.current?.focus(); setOpen(true); } }} className="flex h-8 w-7 items-center justify-center rounded-md hover:bg-zebra"><Icon name="chevron" className={`h-4 w-4 transition-transform ${open ? "rotate-180" : ""}`} /></button>
          </span>
        </div>
        {open && <List id={id} side={side} rows={rows} at={at} setAt={setAt} pick={pick} add={canAdd ? `+ Add “${text}”` : undefined} none={text ? "Already added" : options.length ? "All added" : "Nothing in the list yet, type it"} />}
      </div>
      {value.some((v) => !options.some((o) => low(o) === low(v))) && <span className="text-[11.5px] text-ink-soft">{canLearn ? "New ones are added to Settings › Repair when you save." : "New ones stay on this job only."}</span>}
    </div>
  );
}
