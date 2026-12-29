"use client";
import { useEffect, useState } from "react";
import { Alert, Button, Checkbox, Field, Input } from "@/components/ui";
import { Modal } from "@/components/ui/Modal";
import { toast } from "@/components/ui/toast";
import { fmtDate } from "@/lib/format";
import { addPhoneListAction, phoneListBrandsAction, removeRepairBrandAction, renameRepairBrandAction } from "@/app/(app)/repairs/prices/actions";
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
