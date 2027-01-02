"use client";
import { useState } from "react";
import { Badge, Button, Choice, EmptyState, Field, Input, LinkButton, PageHeader, Select } from "@/components/ui";
import { Modal } from "@/components/ui/Modal";
import { toast } from "@/components/ui/toast";
import { useConfirm } from "@/components/ui/useConfirm";
import { fieldError, Toggle, useRun } from "@/components/store/StoreUI";
import { addTablesAction, deleteTableAction, newTableCodeAction, saveTableAction } from "@/app/(app)/qr-menu/actions";
import type { MenuTable } from "@/lib/services/qr-menu";
import { MenuLinks } from "./MenuLinks";
import type { ActionResult } from "@/lib/validation/common";

type Loc = { id: number; name: string };
export type LinkOptions = { groups: Loc[]; agents: Loc[] };
const kindOf = (t: MenuTable) => (t.kind === "area" ? "area" as const : "table" as const);
export function TablesCodes({ tables: all, locations, origin, options, agentsOff, canEdit }: { tables: MenuTable[]; locations: Loc[]; origin: string; options: LinkOptions; agentsOff: boolean; canEdit: boolean }) {
  const tables = all.filter((t) => t.kind !== "link"), links = all.filter((t) => t.kind === "link");
  const [modal, setModal] = useState<"add" | MenuTable | null>(null);
  const [loc, setLoc] = useState(0);
  const { run, busy } = useRun();
  const list = loc ? tables.filter((t) => t.locationId === loc) : tables;
  const copy = async (t: MenuTable) => { try { await navigator.clipboard.writeText(`${origin}/m/${t.token}`); toast("Link copied"); } catch { toast("Your browser didn't allow copying.", "error"); } };
  return (
    <div className="flex flex-col gap-3">
      <PageHeader title="Tables & codes" subtitle="Guests scan a table's code to open the menu"
        actions={<>{list.some((t) => t.token) && <LinkButton href={`/qr-menu/codes${loc ? `?loc=${loc}` : ""}`} target="_blank" prefetch={false}>Print all codes</LinkButton>}{canEdit && <Button type="button" data-hotkey="new" hotkey="F2" onClick={() => setModal("add")}>Add tables</Button>}</>} />
      {locations.length > 1 && <div className="max-w-xs"><Select aria-label="Shop" value={loc} onChange={(e) => setLoc(Number(e.target.value))}><option value={0}>All shops</option>{locations.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}</Select></div>}
      {!list.length ? <EmptyState title="No tables yet" hint="Add your tables, or an area such as Garden or Takeaway. Each gets its own code to print." action={canEdit ? <Button type="button" onClick={() => setModal("add")}>Add tables</Button> : undefined} />
        : <ul className="gbox divide-y divide-line-soft">{list.map((t) => (
          <li key={t.id} className="flex min-h-12 flex-wrap items-center gap-x-3 gap-y-1 px-4 py-1.5 text-[14px]">
            <span className="min-w-[140px] flex-1 max-sm:min-w-[70%]"><b className="font-medium">{t.name}</b>{t.kind === "area" && <span className="ml-2"><Badge>Area</Badge></span>}{locations.length > 1 && !loc && <span className="ml-2 text-[12.5px] text-ink-soft">{locations.find((l) => l.id === t.locationId)?.name}</span>}</span>
            {t.token ? <span className="flex flex-wrap gap-1.5 max-sm:order-last max-sm:-ml-2"><a href={`/m/${t.token}`} target="_blank" rel="noreferrer" className="rounded-md px-2 py-1.5 text-[13px] text-accent hover:bg-brand-soft">Open menu</a><button type="button" onClick={() => copy(t)} className="rounded-md px-2 py-1.5 text-[13px] text-accent hover:bg-brand-soft">Copy link</button><a href={`/qr-menu/codes?id=${t.id}`} target="_blank" className="rounded-md px-2 py-1.5 text-[13px] text-accent hover:bg-brand-soft">Print</a></span>
              : canEdit && <Button type="button" variant="secondary" disabled={busy} onClick={() => run(() => newTableCodeAction({ id: t.id }), "Code made")}>Make a code</Button>}
            {canEdit && <Button type="button" variant="ghost" className="max-sm:order-last" onClick={() => setModal(t)}>Change</Button>}
            <Toggle on={t.enabled} disabled={!canEdit || busy} label={`${t.name}'s code works`} onChange={(enabled) => run(() => saveTableAction({ id: t.id, name: t.name, kind: kindOf(t), enabled }), enabled ? `${t.name}'s code works` : `${t.name}'s code is off`)} />
          </li>))}</ul>}
      <MenuLinks links={loc ? links.filter((t) => t.locationId === loc) : links} locations={locations} first={loc || locations[0]?.id || 0} origin={origin} options={options} agentsOff={agentsOff} canEdit={canEdit} />
      {modal === "add" && <AddTables locations={locations} first={loc || locations[0]?.id || 0} onClose={() => setModal(null)} />}
      {modal && modal !== "add" && <EditTable key={modal.id} t={modal} onClose={() => setModal(null)} />}
    </div>
  );
}

const Kind = ({ value, onChange }: { value: "table" | "area"; onChange: (k: "table" | "area") => void }) => <div className="grid grid-cols-2 gap-2"><Choice on={value === "table"} onClick={() => onChange("table")}>Table</Choice><Choice on={value === "area"} onClick={() => onChange("area")}>Area</Choice></div>;

function AddTables({ locations, first, onClose }: { locations: Loc[]; first: number; onClose: () => void }) {
  const [f, setF] = useState({ kind: "table" as "table" | "area", many: true, name: "Table", from: "1", to: "10", locationId: first });
  const [res, setRes] = useState<ActionResult<unknown> | null>(null);
  const { run, busy } = useRun();
  const up = (p: Partial<typeof f>) => setF({ ...f, ...p });
  const save = async () => { const r = await run(() => addTablesAction({ kind: f.kind, locationId: f.locationId, name: f.name, from: f.many ? f.from : null, to: f.many ? f.to : null }), (d) => `${d.added} added`); setRes(r); if (r.ok) onClose(); };
  const half = f.many && (f.from === "" || f.to === "");
  return (
    <Modal title="Add tables" onClose={onClose}>
      <form className="flex flex-col gap-3" onSubmit={(e) => { e.preventDefault(); void save(); }}>
        <Kind value={f.kind} onChange={(kind) => up(kind === "area" ? { kind, many: false, name: f.name === "Table" ? "" : f.name } : { kind, name: f.name || "Table" })} />
        <div className="grid grid-cols-2 gap-2"><Choice on={f.many} onClick={() => up({ many: true })}>Many, with numbers</Choice><Choice on={!f.many} onClick={() => up({ many: false })}>One</Choice></div>
        <Field label={f.many ? "Word before the number" : "Name"} error={fieldError(res, "name")}><Input autoFocus value={f.name} maxLength={40} placeholder={f.kind === "area" ? "Garden" : "Table"} onChange={(e) => up({ name: e.target.value })} /></Field>
        {f.many && <div className="grid grid-cols-2 gap-3"><Field label="From number" error={fieldError(res, "from")}><Input type="number" min={0} value={f.from} onChange={(e) => up({ from: e.target.value })} /></Field><Field label="To number" error={fieldError(res, "to")}><Input type="number" min={0} value={f.to} onChange={(e) => up({ to: e.target.value })} /></Field></div>}
        {locations.length > 1 && <Field label="Shop" error={fieldError(res, "locationId")}><Select value={f.locationId} onChange={(e) => up({ locationId: Number(e.target.value) })}>{locations.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}</Select></Field>}
        <div className="flex justify-end"><Button disabled={busy || half}>{busy ? "Adding…" : "Add"}</Button></div>
      </form>
    </Modal>
  );
}

function EditTable({ t, onClose }: { t: MenuTable; onClose: () => void }) {
  const [name, setName] = useState(t.name), [kind, setKind] = useState(kindOf(t));
  const [res, setRes] = useState<ActionResult<unknown> | null>(null);
  const { run, busy } = useRun();
  const { ask, confirmDialog } = useConfirm();
  const save = async () => { const r = await run(() => saveTableAction({ id: t.id, name, kind, enabled: t.enabled }), "Saved"); setRes(r); if (r.ok) onClose(); };
  const newCode = async () => { if (await ask({ title: `New code for ${t.name}?`, message: "The printed code stops working at once. You will have to print the new one.", confirmLabel: "Make a new code" })) { const r = await run(() => newTableCodeAction({ id: t.id }), "New code made. Print it now."); if (r.ok) onClose(); } };
  const del = async () => { if (await ask({ title: `Delete ${t.name}?`, message: "Its printed code stops working.", confirmLabel: "Delete" })) { const r = await run(() => deleteTableAction({ id: t.id }), "Deleted"); if (r.ok) onClose(); } };
  return (
    <Modal title={t.name} onClose={onClose}>
      <form className="flex flex-col gap-3" onSubmit={(e) => { e.preventDefault(); void save(); }}>
        <Kind value={kind} onChange={setKind} />
        <Field label="Name" error={fieldError(res, "name")}><Input value={name} maxLength={40} onChange={(e) => setName(e.target.value)} /></Field>
        <div className="flex flex-wrap justify-between gap-2"><span className="flex gap-2"><Button type="button" variant="ghost" className="text-stop" disabled={busy} onClick={del}>Delete</Button>{t.token && <Button type="button" variant="secondary" disabled={busy} onClick={newCode}>New code</Button>}</span><Button disabled={busy}>Save</Button></div>
      </form>
      {confirmDialog}
    </Modal>
  );
}
