"use client";
import { useState } from "react";
import Link from "next/link";
import { Badge, Button, Field, Input, Select } from "@/components/ui";
import { Modal } from "@/components/ui/Modal";
import { toast } from "@/components/ui/toast";
import { useConfirm } from "@/components/ui/useConfirm";
import { fieldError, Toggle, useRun } from "@/components/store/StoreUI";
import { deleteTableAction, newTableCodeAction, saveLinkAction } from "@/app/(app)/qr-menu/actions";
import type { MenuTable } from "@/lib/services/qr-menu";
import type { ActionResult } from "@/lib/validation/common";
import type { LinkOptions } from "./TablesCodes";

type Loc = { id: number; name: string };
const SMALL = "rounded-md px-2 py-1.5 text-[13px] text-accent hover:bg-brand-soft";

/** docs/41 §4a — links to share: each opens the menu on a price group, for a sales agent, or both, or neither. */
export function MenuLinks({ links, locations, first, origin, options, agentsOff, canEdit }: { links: MenuTable[]; locations: Loc[]; first: number; origin: string; options: LinkOptions; /** the shop has commissions, but agents are switched off */ agentsOff: boolean; canEdit: boolean }) {
  const [modal, setModal] = useState<"add" | MenuTable | null>(null);
  const { run, busy } = useRun();
  const copy = async (token: string, /** just made: a browser that won't copy by itself is no error */ made = false) => { try { await navigator.clipboard.writeText(`${origin}/m/${token}`); toast("Link copied"); } catch { if (made) toast("Link made. Press Copy link to copy it."); else toast("Your browser didn't allow copying.", "error"); } };
  return (
    <section className="mt-3 flex flex-col gap-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div><h2 className="text-[16px] font-semibold">Menu links</h2><p className="text-[13px] text-ink-soft">Send one on WhatsApp or print its code. Orders ring here like any other, for pickup.</p></div>
        {canEdit && locations.length > 0 && <Button type="button" variant="secondary" onClick={() => setModal("add")}>New link</Button>}
      </div>
      {links.length > 0 && <ul className="gbox divide-y divide-line-soft">{links.map((t) => (
        <li key={t.id} className="flex min-h-12 flex-wrap items-center gap-x-3 gap-y-1 px-4 py-1.5 text-[14px]">
          <span className="flex min-w-[140px] flex-1 flex-wrap items-center gap-x-2 gap-y-1 max-sm:min-w-[70%]"><b className="font-medium">{t.name}</b><Badge>{t.priceGroup ?? "Normal price"}</Badge>{t.agentId && <Badge tone="blue">Agent: {t.agent}</Badge>}{locations.length > 1 && <span className="text-[12.5px] text-ink-soft">{locations.find((l) => l.id === t.locationId)?.name}</span>}</span>
          {t.token && <span className="flex flex-wrap gap-1.5 max-sm:order-last max-sm:-ml-2"><a href={`/m/${t.token}`} target="_blank" rel="noreferrer" className={SMALL}>Open menu</a><button type="button" onClick={() => copy(t.token!)} className={SMALL}>Copy link</button><a href={`/qr-menu/codes?id=${t.id}`} target="_blank" className={SMALL}>Print</a></span>}
          {canEdit && <Button type="button" variant="ghost" className="max-sm:order-last" onClick={() => setModal(t)}>Change</Button>}
          <Toggle on={t.enabled} disabled={!canEdit || busy} label={`The link ${t.name} works`} onChange={(enabled) => run(() => saveLinkAction({ id: t.id, name: t.name, locationId: t.locationId, priceGroupId: t.priceGroupId, agentId: t.agentId, enabled }), enabled ? `${t.name} works` : `${t.name} is off`)} />
        </li>))}</ul>}
      {modal && <EditLink key={modal === "add" ? 0 : modal.id} t={modal === "add" ? null : modal} locations={locations} first={first} options={options} agentsOff={agentsOff} onCopy={(token) => copy(token, true)} onClose={() => setModal(null)} />}
    </section>
  );
}

function EditLink({ t, locations, first, options, agentsOff, onCopy, onClose }: { t: MenuTable | null; locations: Loc[]; first: number; options: LinkOptions; agentsOff: boolean; onCopy: (token: string) => Promise<void>; onClose: () => void }) {
  const [f, setF] = useState({ name: t?.name ?? "", locationId: t?.locationId ?? first, priceGroupId: t?.priceGroupId ?? 0, agentId: t?.agentId ?? 0 });
  const [res, setRes] = useState<ActionResult<unknown> | null>(null);
  const { run, busy } = useRun();
  const { ask, confirmDialog } = useConfirm();
  const up = (p: Partial<typeof f>) => setF({ ...f, ...p });
  // what the link already carries stays in the list, even if it can't be picked any more
  const withOld = (list: Loc[], id: number | null | undefined, name: string | null | undefined) => (id && !list.some((x) => x.id === id) ? [...list, { id, name: `${name ?? "?"} (not in use)` }] : list);
  const groups = withOld(options.groups, t?.priceGroupId, t?.priceGroup), agents = withOld(options.agents, t?.agentId, t?.agent);
  const save = async () => {
    const r = await run(() => saveLinkAction({ id: t?.id ?? null, name: f.name, locationId: f.locationId, priceGroupId: f.priceGroupId || null, agentId: f.agentId || null, enabled: t?.enabled ?? true }), t ? "Saved" : "");
    setRes(r); if (!r.ok) return;
    if (!t && r.data.token) await onCopy(r.data.token);
    onClose();
  };
  const newCode = async () => { if (t && await ask({ title: `New address for ${t.name}?`, message: "The link people already have stops working at once. You will have to send the new one.", confirmLabel: "Make a new address" })) { const r = await run(() => newTableCodeAction({ id: t.id }), "New address made"); if (r.ok) onClose(); } };
  const del = async () => { if (t && await ask({ title: `Delete ${t.name}?`, message: "The link stops working. Orders already placed stay.", confirmLabel: "Delete" })) { const r = await run(() => deleteTableAction({ id: t.id }), "Deleted"); if (r.ok) onClose(); } };
  return (
    <Modal title={t ? t.name : "New menu link"} onClose={onClose}>
      <form className="flex flex-col gap-3" onSubmit={(e) => { e.preventDefault(); void save(); }}>
        <Field label="Name" hint="Only your staff see it, on the order" error={fieldError(res, "name")}><Input autoFocus value={f.name} maxLength={40} placeholder="Example: Rahul wholesale" onChange={(e) => up({ name: e.target.value })} /></Field>
        {locations.length > 1 && <Field label="Shop that gets the orders" error={fieldError(res, "locationId")}><Select value={f.locationId} onChange={(e) => up({ locationId: Number(e.target.value) })}>{locations.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}</Select></Field>}
        <Field label="Price group" hint={f.priceGroupId ? "The menu opens on these prices. Guests can switch to the normal price and back." : "Guests see the normal prices, with nothing to choose."} error={fieldError(res, "priceGroupId")}><Select value={f.priceGroupId} onChange={(e) => up({ priceGroupId: Number(e.target.value) })}><option value={0}>Normal price</option>{groups.map((g) => <option key={g.id} value={g.id}>{g.name}</option>)}</Select></Field>
        {agents.length > 0 && <Field label="Sales agent" hint="Every order from this link counts for them" error={fieldError(res, "agentId")}><Select value={f.agentId} onChange={(e) => up({ agentId: Number(e.target.value) })}><option value={0}>No agent</option>{agents.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}</Select></Field>}
        {agentsOff && <p className="text-[12.5px] text-ink-soft">To give a link to a sales agent, switch on <Link href="/commissions/rules" className="text-accent">Sales agents on bills</Link> first.</p>}
        <div className="flex flex-wrap justify-between gap-2"><span className="flex gap-2">{t && <><Button type="button" variant="ghost" className="text-stop" disabled={busy} onClick={del}>Delete</Button><Button type="button" variant="secondary" disabled={busy} onClick={newCode}>New address</Button></>}</span><Button disabled={busy || !f.name.trim()}>{busy ? "Saving…" : t ? "Save" : "Make and copy link"}</Button></div>
      </form>
      {confirmDialog}
    </Modal>
  );
}
