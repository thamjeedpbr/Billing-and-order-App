"use client";
import { useState } from "react";
import { Button, Checkbox, Field, Input, Textarea } from "@/components/ui";
import { Modal } from "@/components/ui/Modal";
import { DEFAULT_ITEM_TYPES, fieldsText, parseFields, type ItemListKey, type RepairItemType } from "@/lib/services/repair-items";

const LISTS: Array<[ItemListKey, string]> = [["problems", "What's wrong"], ["accessories", "Handed in with"], ["missing", "Not handed in"], ["conditions", "Condition — yes / no"], ["risks", "Customer accepts"], ["qc", "Checks before Ready"]];
const lines = (v: string) => v.split("\n").map((x) => x.trim()).filter(Boolean);

/** Settings › Repair › What you repair: tick the kinds of item, put the usual one first, open one to change its fields and lists. */
export function ItemTypesEditor({ types, onChange }: { types: RepairItemType[]; onChange: (t: RepairItemType[]) => void }) {
  const [edit, setEdit] = useState<number | "new" | null>(null);
  const move = (i: number, by: -1 | 1) => { const next = [...types]; const [x] = next.splice(i, 1); next.splice(i + by, 0, x!); onChange(next); };
  const onCount = types.filter((t) => t.on).length;
  return (
    <section className="gbox mb-3 flex flex-col gap-2">
      <h2 className="text-[15px] font-semibold">What you repair</h2>
      <p className="text-[12.5px] text-ink-soft">Tick what comes to your shop: phones, cars, appliances, machines. Each kind has its own fields and lists on New job. The first one is picked when the form opens.</p>
      <ul className="grid grid-cols-1 gap-1.5 md:grid-cols-2">
        {types.map((t, i) => (
          <li key={t.key} className={`flex min-w-0 items-center gap-2 rounded-[10px] border px-2.5 py-1.5 ${t.on ? "border-line bg-white" : "border-line-soft bg-zebra text-ink-soft"}`}>
            <input type="checkbox" checked={t.on} disabled={t.on && onCount === 1} onChange={(e) => onChange(types.map((x, j) => (j === i ? { ...x, on: e.target.checked } : x)))} aria-label={`We repair ${t.label}`} className="h-5 w-5 shrink-0 accent-[var(--accent)]" />
            <span aria-hidden>{t.icon}</span>
            <button type="button" onClick={() => setEdit(i)} className="min-w-0 flex-1 text-left"><span className="block truncate text-[14px] font-semibold">{t.label}</span><span className="block truncate text-[12px] text-ink-soft">{[t.idLabel, ...t.fields.map((f) => f.label)].join(" · ")}</span></button>
            <button type="button" onClick={() => move(i, -1)} disabled={i === 0} aria-label={`Move ${t.label} up`} className="h-9 w-8 shrink-0 rounded text-ink-soft hover:bg-sel disabled:opacity-30">↑</button>
            <button type="button" onClick={() => move(i, 1)} disabled={i === types.length - 1} aria-label={`Move ${t.label} down`} className="h-9 w-8 shrink-0 rounded text-ink-soft hover:bg-sel disabled:opacity-30">↓</button>
            <Button type="button" variant="ghost" className="!h-9 !px-2" onClick={() => setEdit(i)}>Edit</Button>
          </li>
        ))}
      </ul>
      <Button type="button" variant="secondary" className="self-start" onClick={() => setEdit("new")}>+ Another kind of item</Button>
      {edit !== null && <TypeModal type={edit === "new" ? null : types[edit]!} taken={types.map((t) => t.key)} onClose={() => setEdit(null)}
        onSave={(t) => { onChange(edit === "new" ? [...types, t] : types.map((x, j) => (j === edit ? t : x))); setEdit(null); }}
        onRemove={edit !== "new" && !DEFAULT_ITEM_TYPES.some((d) => d.key === types[edit]!.key) ? () => { onChange(types.filter((_, j) => j !== edit)); setEdit(null); } : undefined} />}
    </section>
  );
}

function TypeModal({ type, taken, onSave, onRemove, onClose }: { type: RepairItemType | null; taken: string[]; onSave: (t: RepairItemType) => void; onRemove?: () => void; onClose: () => void }) {
  const [t, setT] = useState<RepairItemType>(type ?? { key: "", label: "", icon: "🔧", on: true, idLabel: "Serial no.", idHint: "Scan or type", id2Label: null, brandHint: "", modelHint: "", lock: false, fields: [] });
  const [fields, setFields] = useState(fieldsText(t.fields));
  const [text, setText] = useState<Record<ItemListKey, string>>(() => Object.fromEntries(LISTS.map(([k]) => [k, (t[k] ?? []).join("\n")])) as Record<ItemListKey, string>);
  const [err, setErr] = useState("");
  const set = (p: Partial<RepairItemType>) => setT((x) => ({ ...x, ...p }));
  const save = () => {
    const label = t.label.trim(); if (!label) { setErr("Give it a name"); return; }
    let key = t.key;
    if (!key) { const base = label.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 34) || "item"; key = base; for (let n = 2; taken.includes(key); n++) key = `${base}_${n}`; }
    const own: Partial<Record<ItemListKey, string[]>> = {};
    for (const [k] of LISTS) { const l = lines(text[k]); if (l.length || (type?.[k] && k !== "problems" && k !== "qc")) own[k] = l; }
    const cleared = Object.fromEntries(LISTS.map(([k]) => [k, undefined])); // a list left empty goes back to the main one
    onSave({ ...t, ...cleared, key, label, icon: t.icon.trim() || "📦", id2Label: t.id2Label?.trim() || null, fields: parseFields(fields, t.fields), ...own });
  };
  return (
    <Modal title={type ? type.label : "Another kind of item"} onClose={onClose} width="w-[720px]">
      <div className="flex flex-col gap-3">
        <div className="grid grid-cols-[72px_1fr] gap-3 md:grid-cols-[72px_1fr_1fr_1fr]">
          <Field label="Icon"><Input value={t.icon} onChange={(e) => set({ icon: e.target.value })} maxLength={8} className="text-center text-[18px]" /></Field>
          <Field label="Name" required><Input value={t.label} onChange={(e) => set({ label: e.target.value })} maxLength={40} placeholder="Water pump" autoFocus={!type} /></Field>
          <div className="max-md:col-span-2"><Field label="Its number is called"><Input value={t.idLabel} onChange={(e) => set({ idLabel: e.target.value })} maxLength={40} placeholder="Registration no." /></Field></div>
          <div className="max-md:col-span-2"><Field label="Second number (optional)"><Input value={t.id2Label ?? ""} onChange={(e) => set({ id2Label: e.target.value })} maxLength={40} placeholder="Chassis no." /></Field></div>
        </div>
        <Field label="More fields to ask, one per line" hint="Plain text: Engine no. · A number: Kilometres (km) · A list: Fuel level: Empty, Half, Full"><Textarea rows={4} value={fields} onChange={(e) => setFields(e.target.value)} /></Field>
        <Checkbox label="Ask for the screen lock (PIN, password, pattern)" checked={t.lock} onChange={(e) => set({ lock: e.target.checked })} />
        <div className="grid gap-3 md:grid-cols-2">{LISTS.map(([k, l]) => <Field key={k} label={`${l} (one per line)`}><Textarea rows={5} value={text[k]} onChange={(e) => setText({ ...text, [k]: e.target.value })} placeholder={type && !type[k] ? "Empty = the main list below" : undefined} /></Field>)}</div>
        {err && <p className="text-[13px] text-stop">{err}</p>}
        <div className="flex justify-end gap-2">
          {onRemove && <Button type="button" variant="ghost" className="mr-auto !text-stop" onClick={onRemove}>Remove</Button>}
          <Button type="button" variant="secondary" onClick={onClose}>Back</Button><Button type="button" onClick={save}>Done</Button>
        </div>
        <p className="text-[12px] text-ink-soft">Press Save on the settings page to keep the changes.</p>
      </div>
    </Modal>
  );
}
