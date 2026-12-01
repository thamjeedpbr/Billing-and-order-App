"use client";
import { useState } from "react";

export type SortItem = {
  key: string;
  label: string;
  shown: boolean;
  /** why it can't be hidden ("Always printed: ZATCA") — no Hide button */
  fixed?: string;
};

/**
 * A list the user drags into order (Settings › Print templates › Layout): drag a row by its handle, or use ↑ / ↓
 * (keyboard and touch — tablets don't drag HTML rows). Hide / Show beside each row unless it is fixed.
 */
export function SortList({ items, onMove, onToggle, label }: {
  items: SortItem[];
  onMove: (from: number, to: number) => void;
  onToggle: (key: string) => void;
  label: string;
}) {
  const [drag, setDrag] = useState<number | null>(null);
  const [over, setOver] = useState<number | null>(null);
  const drop = (to: number) => { if (drag !== null && drag !== to) onMove(drag, to); setDrag(null); setOver(null); };
  return (
    <ul aria-label={label} className="flex flex-col gap-1">
      {items.map((it, i) => (
        <li
          key={it.key}
          draggable
          onDragStart={(e) => { setDrag(i); e.dataTransfer.effectAllowed = "move"; e.dataTransfer.setData("text/plain", it.key); }}
          onDragOver={(e) => { e.preventDefault(); e.dataTransfer.dropEffect = "move"; if (over !== i) setOver(i); }}
          onDragLeave={() => setOver((o) => (o === i ? null : o))}
          onDrop={(e) => { e.preventDefault(); drop(i); }}
          onDragEnd={() => { setDrag(null); setOver(null); }}
          className={[
            "flex items-center gap-2 rounded border bg-white px-2 py-1.5 text-[13px]",
            over === i && drag !== null && drag !== i ? "border-accent ring-1 ring-accent" : "border-line",
            drag === i ? "opacity-50" : "",
            it.shown ? "" : "text-ink-soft",
          ].join(" ")}
        >
          <span aria-hidden className="cursor-grab select-none px-0.5 text-ink-soft" title="Drag to move">⠿</span>
          <span className={`flex-1 truncate ${it.shown ? "" : "line-through"}`} title={it.fixed}>{it.label}</span>
          {it.fixed
            ? <span className="text-[11.5px] text-ink-soft" title={it.fixed}>always</span>
            : <button type="button" onClick={() => onToggle(it.key)} className="rounded px-1.5 py-0.5 text-[12px] text-brand hover:bg-line-soft" aria-label={`${it.shown ? "Hide" : "Show"} ${it.label}`}>{it.shown ? "Hide" : "Show"}</button>}
          <button type="button" disabled={i === 0} onClick={() => onMove(i, i - 1)} className="rounded px-1 text-ink-soft hover:bg-line-soft disabled:opacity-30" aria-label={`Move ${it.label} up`}>↑</button>
          <button type="button" disabled={i === items.length - 1} onClick={() => onMove(i, i + 1)} className="rounded px-1 text-ink-soft hover:bg-line-soft disabled:opacity-30" aria-label={`Move ${it.label} down`}>↓</button>
        </li>
      ))}
    </ul>
  );
}

/** `list` with the item at `from` moved to `to`. */
export function moveItem<T>(list: readonly T[], from: number, to: number): T[] {
  const next = [...list];
  const [it] = next.splice(from, 1);
  next.splice(Math.max(0, Math.min(next.length, to)), 0, it as T);
  return next;
}
