"use client";
import { useState } from "react";
import { Button, EmptyState } from "@/components/ui";
import { groupLabel, priceKey } from "@/lib/repair-price-shape";
import type { RepairIssue } from "@/lib/services/repair-prices";
import { useRepairPrices } from "./RepairPriceEdits";
import { IssuePanel, PriceCell } from "./RepairPricePanels";

export function AddIssueButton() {
  const { rights, query } = useRepairPrices();
  const [open, setOpen] = useState(false);
  if (!rights.charges) return null;
  return <><Button type="button" hotkey="F2" data-hotkey="new" onClick={() => setOpen(true)}>+ Add issue</Button>{open && <IssuePanel item={query.category} onClose={() => setOpen(false)} />}</>;
}

/** Repairs › Repair prices › Issues & default charges: one row per issue, its default charge for each price group. */
export function RepairIssues() {
  const p = useRepairPrices(), { options: o, rights } = p;
  const [open, setOpen] = useState<RepairIssue | null>(null);
  const groups = rights.see ? o.groups : [];
  const items = (c: RepairIssue) => (c.usedFor ? c.usedFor.map((k) => o.categories.find((x) => x.key === k)?.name ?? k) : ["All items"]);
  if (!o.charges.length) return <EmptyState title="No issues yet" hint="Add the repairs you do, like Display change or Battery change, with what you charge." />;
  const name = (c: RepairIssue) => (rights.charges ? <button type="button" onClick={() => setOpen(c)} className="py-1 text-left font-semibold text-accent hover:underline">{c.name}</button> : <b className="font-semibold">{c.name}</b>);
  return (<>
    <p className="mb-2 text-[13px] text-ink-soft max-sm:mt-2">Set the charge once here. Every model uses it until the model gets its own price.</p>
    <div className="overflow-x-auto rounded-[10px] border border-line bg-white max-sm:hidden"><table className="dt">
      <thead><tr><th>Issue</th>{groups.map((g) => <th key={g.id} className="num">{groupLabel(g)}</th>)}<th>Used for</th><th>On every job</th></tr></thead>
      <tbody>{o.charges.map((c, i) => <tr key={c.id}><td className="!py-1">{name(c)}</td>
        {groups.map((g, n) => <td key={g.id} className="num !py-1"><PriceCell r={p.defaults} k={priceKey(c.id, g.id)} row={i} col={n} label={`${c.name}, ${groupLabel(g)}`} /></td>)}
        <td className="!py-1"><span className="flex flex-wrap gap-1">{items(c).map((x) => <span key={x} className="rounded-md bg-brand-soft px-2 py-0.5 text-[12.5px] font-medium text-accent-2">{x}</span>)}</span></td>
        <td className="!py-1">{c.onNewJobs ? "Yes" : <span className="text-ink-soft">No</span>}</td></tr>)}</tbody>
    </table></div>
    {/* phones: tap an issue to change it */}
    <ul className="flex flex-col gap-2.5 sm:hidden">{o.charges.map((c) => <li key={c.id}>
      <button type="button" disabled={!rights.charges} onClick={() => setOpen(c)} className="flex w-full items-center gap-3 rounded-xl border border-line bg-white px-3.5 py-3 text-left shadow-[var(--shadow)]">
        <span className="min-w-0 flex-1"><b className="block text-[15px] font-semibold">{c.name}</b><span className="block text-[13px] text-ink-soft">{items(c).join(", ")}{c.onNewJobs ? ", on every job" : ""}</span></span>
        <span className="shrink-0 text-right text-[13px] tabular-nums">{groups.map((g) => { const k = priceKey(c.id, g.id), v = p.price(p.defaults, k) || p.usual(p.defaults, k); return v ? <span key={g.id} className="block"><span className="text-ink-soft">{groupLabel(g)}</span> <b className="font-semibold">{v}</b></span> : null; })}</span>
      </button></li>)}</ul>
    {open && <IssuePanel key={open.id} issue={open} item={p.query.category} onClose={() => setOpen(null)} />}
  </>);
}
