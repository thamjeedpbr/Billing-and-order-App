"use client";
import { useEffect, useRef, useState } from "react";
import { Modal } from "@/components/ui/Modal";
import { Button } from "@/components/ui";
import { normaliseSerial } from "@/lib/serials";

/** One unit as the picker shows it (services/serials.ts UnitChoice; also a sold unit on a return). */
export type PickUnit = { serialNumber: string; serial2?: string | null; receivedAt?: string | null; price?: number; label?: string };

/**
 * "Which unit?" (docs/25 M0 polish): pick the IMEI / serial of each unit from a list — in stock at this shop when
 * selling, sold on that line when taking a return. A scan in the search box ticks the unit that matches. `need`: how
 * many must be ticked (0 = any number, at least one). `load` returns the list for a search (debounced).
 */
export function UnitPicker({ title, need = 0, max, picked: initial = [], exclude = [], load, onPick, onClose, onSkip, confirmLabel = "Add" }: {
  title: string; need?: number; max?: number; picked?: string[]; exclude?: string[];
  load: (q: string) => Promise<PickUnit[]>; onPick: (units: PickUnit[]) => void; onClose: () => void; confirmLabel?: string;
  /** shown when serials are optional (Settings › Business › Require serial is off): carry on without picking */
  onSkip?: () => void;
}) {
  const [q, setQ] = useState("");
  const [rows, setRows] = useState<PickUnit[] | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [sel, setSel] = useState<Map<string, PickUnit>>(() => new Map(initial.map((n) => [n, { serialNumber: n }])));
  const box = useRef<HTMLInputElement>(null);
  const seq = useRef(0);
  const loadRef = useRef(load);
  useEffect(() => { loadRef.current = load; }, [load]);
  useEffect(() => {
    const my = ++seq.current;
    const t = setTimeout(() => {
      loadRef.current(q).then((r) => { if (my === seq.current) { setRows(r); setErr(null); } }).catch(() => { if (my === seq.current) setErr("Could not load the units — try again"); });
    }, q ? 250 : 0);
    return () => clearTimeout(t);
  }, [q]);
  // a unit the list knows more about (price, label) replaces the bare number that came in pre-ticked
  useEffect(() => {
    if (!rows) return;
    // eslint-disable-next-line react-hooks/set-state-in-effect -- enrich pre-ticked numbers once the list arrives
    setSel((m) => { let ch = false; const n = new Map(m); for (const r of rows) if (n.has(r.serialNumber) && !n.get(r.serialNumber)!.label && r.label) { n.set(r.serialNumber, r); ch = true; } return ch ? n : m; });
  }, [rows]);
  const cap = max ?? (need > 0 ? need : Infinity);
  const toggle = (u: PickUnit) => setSel((m) => {
    const n = new Map(m);
    if (n.has(u.serialNumber)) n.delete(u.serialNumber);
    else { if (n.size >= cap) { if (cap === 1) n.clear(); else return m; } n.set(u.serialNumber, u); }
    return n;
  });
  const listed = (rows ?? []).filter((r) => !exclude.includes(r.serialNumber) || sel.has(r.serialNumber));
  // ticked units the list no longer offers (e.g. already on this bill when it is edited) stay visible to untick
  const shown = rows && !q ? [...[...sel.values()].filter((u) => !listed.some((r) => r.serialNumber === u.serialNumber)), ...listed] : listed;
  const onEnter = () => {
    const n = normaliseSerial(q);
    const hit = shown.find((r) => r.serialNumber === n || r.serial2 === n) ?? (shown.length === 1 ? shown[0] : undefined);
    if (hit) { if (!sel.has(hit.serialNumber)) toggle(hit); setQ(""); box.current?.focus(); }
  };
  const ok = need > 0 ? sel.size === need : sel.size > 0;
  return (
    <Modal title={title} onClose={onClose} width="w-[480px]">
      <div className="flex flex-col gap-2">
        <input ref={box} autoFocus value={q} onChange={(e) => setQ(e.target.value)} placeholder="Scan or type part of the IMEI / serial"
          onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); onEnter(); } }}
          className="h-9 rounded border border-line px-2 font-mono text-[13px] focus:border-brand focus:outline-none" />
        <div className="text-[12px] text-ink-soft">{need > 0 ? `Pick ${need} unit${need === 1 ? "" : "s"} · ${sel.size} picked` : `${sel.size} picked`}</div>
        <div className="max-h-[50vh] min-h-[120px] overflow-auto rounded border border-line">
          {err ? <div className="p-3 text-[13px] text-[#C62828]">{err}</div>
            : rows == null ? <div className="p-3 text-[13px] text-ink-soft">Loading…</div>
            : !shown.length ? <div className="p-3 text-[13px] text-ink-soft">{q ? "No unit matches" : "No unit with a serial here"}</div>
            : <ul className="divide-y divide-line-soft">
              {shown.map((u) => (
                <li key={u.serialNumber}>
                  <label className="flex cursor-pointer items-center gap-2 px-3 py-2 hover:bg-zebra">
                    <input type="checkbox" checked={sel.has(u.serialNumber)} onChange={() => toggle(u)} />
                    <span className="min-w-0 flex-1">
                      <span className="block font-mono text-[13px]">{u.serialNumber}{u.serial2 ? <span className="text-ink-soft"> / {u.serial2}</span> : null}</span>
                      {u.label && <span className="block text-[11.5px] text-ink-soft">{u.label}</span>}
                    </span>
                    {u.price != null && <span className="text-[12.5px] tabular-nums">{u.price.toFixed(2)}</span>}
                  </label>
                </li>
              ))}
            </ul>}
        </div>
        <div className="flex justify-end gap-2 pt-1">
          {onSkip && <Button type="button" variant="ghost" className="mr-auto" onClick={onSkip}>Without serial</Button>}
          <Button type="button" variant="secondary" onClick={onClose}>Cancel</Button>
          <Button type="button" disabled={!ok} onClick={() => onPick([...sel.values()])}>{confirmLabel}{sel.size ? ` ${sel.size}` : ""}</Button>
        </div>
      </div>
    </Modal>
  );
}
