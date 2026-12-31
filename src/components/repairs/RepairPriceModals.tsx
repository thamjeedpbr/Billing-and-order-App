"use client";
import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { Alert, Button, Checkbox, Choice, Field, Input } from "@/components/ui";
import { Modal } from "@/components/ui/Modal";
import { toast } from "@/components/ui/toast";
import { fmtDate } from "@/lib/format";
import { isDeviceKind } from "@/lib/repair-device-names";
import { addDeviceListAction, deviceListBrandsAction, removeRepairBrandAction, renameRepairBrandAction } from "@/app/(app)/repairs/prices/actions";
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

type Found = Extract<Awaited<ReturnType<typeof deviceListBrandsAction>>, { ok: true }>["data"];
/** "Add devices from online": brands and model names of one kind of item, ticked by brand. Names there already are not added again. */
export function DeviceListModal({ onClose }: { onClose: () => void }) {
  const { reload, options, query } = useRepairPrices(), router = useRouter();
  const kinds = options.categories.filter((c) => isDeviceKind(c.key));
  const [kind, setKind] = useState(kinds.some((c) => c.key === query.category) ? query.category : kinds[0]?.key ?? "");
  const [list, setList] = useState<Found | null>(null);
  const [on, setOn] = useState<string[]>([]), [busy, setBusy] = useState(false), [err, setErr] = useState<string | null>(null);
  useEffect(() => {
    if (!isDeviceKind(kind)) return;
    let live = true; const failed = "Could not load the list. Try again.";
    deviceListBrandsAction({ kind }).then((r) => {
      if (!live) return;
      if (!r.ok) { setErr(firstError(r.error)); return; }
      setList(r.data); setOn(r.data.brands.filter((b) => !b.removed && b.left).map((b) => b.name));
    }, () => live && setErr(failed));
    return () => { live = false; };
  }, [kind]);
  const pickKind = (k: string) => { if (k === kind) return; setKind(k); setList(null); setOn([]); setErr(null); };
  const open = list?.brands.filter((b) => b.left) ?? [], total = open.filter((b) => on.includes(b.name)).reduce((n, b) => n + b.left, 0);
  const add = async () => {
    if (!isDeviceKind(kind)) return;
    setBusy(true); setErr(null); const r = await addDeviceListAction({ kind, brands: on }); setBusy(false);
    if (!r.ok) { setErr(firstError(r.error)); return; }
    toast(r.data.added ? `${r.data.added.toLocaleString("en-IN")} models added` : "Nothing new to add"); reload(); onClose();
    if (kind !== query.category) router.push(`/repairs/prices?cat=${kind}`);
  };
  return (
    <Modal title="Add devices from online" onClose={busy ? () => {} : onClose} width="w-[640px]">
      <div className="flex flex-col gap-3 text-[14px]">
        {!kinds.length ? <p className="text-ink-soft">There are lists for phones, tablets, laptops, desktops and smart watches. Switch one of them on under Settings › Repair › Items.</p> : <>
          <div role="group" aria-label="Item" className="grid grid-cols-2 gap-2 sm:grid-cols-5">{kinds.map((c) => <Choice key={c.key} on={c.key === kind} disabled={busy} onClick={() => pickKind(c.key)}>{c.name}</Choice>)}</div>
          <p className="text-[13px] text-ink-soft">Tick the brands you repair. Only names are added, without prices. Models you already have, renamed or removed are left as they are.</p>
        </>}
        {!!kinds.length && !list && !err && <p className="text-ink-soft">Getting the list…</p>}
        {list && <>
          {open.length ? <>
            <div className="flex gap-2"><Button type="button" variant="ghost" onClick={() => setOn(open.map((b) => b.name))}>Tick all</Button><Button type="button" variant="ghost" onClick={() => setOn([])}>Clear</Button></div>
            <div className="grid grid-cols-2 gap-x-4 gap-y-1.5 sm:grid-cols-3">{list.brands.map((b) => <Checkbox key={b.name} label={b.left ? `${b.name} (${b.left.toLocaleString("en-IN")})` : `${b.name} (all added)`} disabled={!b.left} checked={on.includes(b.name)} onChange={(e) => setOn((xs) => (e.target.checked ? [...xs, b.name] : xs.filter((x) => x !== b.name)))} />)}</div>
          </> : <p className="font-medium">You have every model of this list.</p>}
          <p className="text-[12.5px] text-ink-soft">{list.online ? "Checked online just now for the newest models." : `Models up to ${fmtDate(list.upTo)}.`} Add any other yourself with + Add model. Sources: Google Play, Apple, linux-hardware.org (CC BY 4.0).</p>
        </>}
        {err && <Alert>{err}</Alert>}
        <div className="flex justify-end gap-2"><Button type="button" variant="secondary" onClick={onClose} disabled={busy}>Back</Button><Button type="button" disabled={busy || !total} onClick={() => void add()}>{busy ? "Adding…" : `Add ${total.toLocaleString("en-IN")} models`}</Button></div>
      </div>
    </Modal>
  );
}
