"use client";
import { useEffect, useState } from "react";
import { Alert, Button, Checkbox, Field, Input } from "@/components/ui";
import { Modal } from "@/components/ui/Modal";
import { toast } from "@/components/ui/toast";
import { fmtDate } from "@/lib/format";
import { addPhoneListAction, phoneListBrandsAction, removeRepairBrandAction, renameRepairBrandAction, saveChargeTypesAction } from "@/app/(app)/repairs/prices/actions";
import { useRepairPrices } from "./RepairPriceEdits";

const firstError = (e: { message: string; fieldErrors?: Record<string, string[]> }) => Object.values(e.fieldErrors ?? {})[0]?.[0] ?? e.message;

export function BrandModal({ brand, onClose, onRemoved }: { brand: { id: number; name: string }; onClose: () => void; onRemoved: () => void }) {
  const { rights, reload } = useRepairPrices();
  const [name, setName] = useState(brand.name), [busy, setBusy] = useState(false), [sure, setSure] = useState(false), [err, setErr] = useState<string | null>(null);
  const rename = async () => {
    setBusy(true); const r = await renameRepairBrandAction({ id: brand.id, name }); setBusy(false);
    if (!r.ok) { setErr(firstError(r.error)); return; }
    toast("Brand renamed"); reload(); onClose();
  };
  const remove = async () => {
    setBusy(true); const r = await removeRepairBrandAction({ id: brand.id }); setBusy(false);
    if (!r.ok) { setErr(firstError(r.error)); return; }
    toast(`${brand.name} and its ${r.data.models} model${r.data.models === 1 ? "" : "s"} removed`); onRemoved(); onClose();
  };
  return (
    <Modal title="Edit brand" onClose={onClose}>
      <form data-hotkey-form className="flex flex-col gap-3 text-[14px]" onSubmit={(e) => { e.preventDefault(); void rename(); }}>
        <Field label="Brand name"><Input value={name} onChange={(e) => setName(e.target.value)} maxLength={80} disabled={!rights.rename} autoFocus /></Field>
        {sure && <Alert>Remove {brand.name} with all its models and their prices? Old repair jobs keep their brand and model.</Alert>}
        {err && <Alert>{err}</Alert>}
        <div className="flex flex-wrap justify-end gap-2">
          {rights.remove && (sure ? <Button type="button" variant="danger" className="mr-auto" disabled={busy} onClick={() => void remove()}>Yes, remove</Button> : <Button type="button" variant="ghost" className="mr-auto !text-stop" onClick={() => setSure(true)}>Remove brand</Button>)}
          <Button type="button" variant="secondary" onClick={onClose}>Back</Button>
          {rights.rename && <Button type="submit" disabled={busy || !name.trim() || name.trim() === brand.name}>Save name</Button>}
        </div>
      </form>
    </Modal>
  );
}

export function ChargesModal({ onClose }: { onClose: () => void }) {
  const { options, reload } = useRepairPrices();
  const [rows, setRows] = useState(() => [...options.charges.map((c) => ({ key: c.id, id: c.id as number | null, name: c.name, onNewJobs: c.onNewJobs })), { key: -1, id: null as number | null, name: "", onNewJobs: true }]);
  const [busy, setBusy] = useState(false), [err, setErr] = useState<string | null>(null);
  const set = (key: number, p: Partial<(typeof rows)[number]>) => setRows((xs) => xs.map((x) => (x.key === key ? { ...x, ...p } : x)));
  const gone = options.charges.filter((c) => !rows.some((r) => r.id === c.id));
  const save = async () => {
    setBusy(true); setErr(null);
    const r = await saveChargeTypesAction({ charges: rows.filter((x) => x.id || x.name.trim()).map(({ id, name, onNewJobs }) => ({ id, name, onNewJobs })) });
    setBusy(false);
    if (!r.ok) { setErr(firstError(r.error)); return; }
    toast("Charges saved"); reload(); onClose();
  };
  return (
    <Modal title="Repair charges" onClose={onClose} width="w-[520px]">
      <form data-hotkey-form className="flex flex-col gap-2.5 text-[14px]" onSubmit={(e) => { e.preventDefault(); void save(); }}>
        <p className="text-[12.5px] text-ink-soft">Each charge is a column of the price list and a line on the repair bill.</p>
        {rows.map((r) => (
          <div key={r.key} className="flex flex-wrap items-center gap-2">
            <Input value={r.name} onChange={(e) => set(r.key, { name: e.target.value })} maxLength={60} placeholder="New charge, e.g. Water damage check" aria-label="Charge name" className="min-w-0 flex-1" autoFocus={r.key === -1} />
            <Checkbox label="Ticked on new jobs" checked={r.onNewJobs} onChange={(e) => set(r.key, { onNewJobs: e.target.checked })} />
            <button type="button" aria-label={`Remove ${r.name || "this row"}`} onClick={() => setRows((xs) => xs.filter((x) => x.key !== r.key))} className="h-8 min-w-8 rounded-md text-[17px] text-ink-soft hover:bg-sel hover:text-stop max-sm:h-11 max-sm:min-w-11">×</button>
          </div>
        ))}
        <Button type="button" variant="ghost" className="self-start" onClick={() => setRows((xs) => [...xs, { key: Math.min(0, ...xs.map((x) => x.key)) - 1, id: null, name: "", onNewJobs: true }])}>+ Another charge</Button>
        {gone.length > 0 && <Alert>{gone.map((c) => c.name).join(", ")} and {gone.length === 1 ? "its" : "their"} prices leave the list. Lines already on a job stay.</Alert>}
        {err && <Alert>{err}</Alert>}
        <div className="flex justify-end gap-2"><Button type="button" variant="secondary" onClick={onClose}>Back</Button><Button type="submit" disabled={busy}>{busy ? "Saving…" : "Save"}</Button></div>
      </form>
    </Modal>
  );
}

export function PhoneListModal({ onClose }: { onClose: () => void }) {
  const { reload } = useRepairPrices();
  const [list, setList] = useState<Awaited<ReturnType<typeof phoneListBrandsAction>> | null>(null);
  const [on, setOn] = useState<string[]>([]), [busy, setBusy] = useState(false), [err, setErr] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    phoneListBrandsAction().then((l) => { if (live) { setList(l); setOn(l.brands.filter((b) => !b.removed).map((b) => b.name)); } }, () => live && setErr("Could not load the list. Try again."));
    return () => { live = false; };
  }, []);
  const total = list?.brands.filter((b) => on.includes(b.name)).reduce((n, b) => n + b.models, 0) ?? 0;
  const add = async () => {
    setBusy(true); setErr(null); const r = await addPhoneListAction({ brands: on }); setBusy(false);
    if (!r.ok) { setErr(firstError(r.error)); return; }
    toast(r.data.added ? `${r.data.added.toLocaleString("en-IN")} models added` : "Nothing new to add"); reload(); onClose();
  };
  return (
    <Modal title="Add ready-made phone list" onClose={busy ? () => {} : onClose} width="w-[640px]">
      <div className="flex flex-col gap-3 text-[14px]">
        <p className="text-[13px] text-ink-soft">Tick the brands you repair. Only names are added, without prices. Models you already have, renamed or removed are left as they are.</p>
        {!list && !err && <p className="text-ink-soft">Loading…</p>}
        {list && <>
          <div className="flex gap-2"><Button type="button" variant="ghost" onClick={() => setOn(list.brands.map((b) => b.name))}>Tick all</Button><Button type="button" variant="ghost" onClick={() => setOn([])}>Clear</Button></div>
          <div className="grid grid-cols-2 gap-x-4 gap-y-1.5 sm:grid-cols-3">{list.brands.map((b) => <Checkbox key={b.name} label={`${b.name} (${b.models})`} checked={on.includes(b.name)} onChange={(e) => setOn((xs) => (e.target.checked ? [...xs, b.name] : xs.filter((x) => x !== b.name)))} />)}</div>
          <p className="text-[12.5px] text-ink-soft">Phones up to {fmtDate(list.upTo)}. Add newer ones yourself with + Add model.</p>
        </>}
        {err && <Alert>{err}</Alert>}
        <div className="flex justify-end gap-2"><Button type="button" variant="secondary" onClick={onClose} disabled={busy}>Back</Button><Button type="button" disabled={busy || !on.length} onClick={() => void add()}>{busy ? "Adding…" : `Add ${total.toLocaleString("en-IN")} models`}</Button></div>
      </div>
    </Modal>
  );
}
