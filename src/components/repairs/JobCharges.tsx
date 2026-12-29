"use client";
import { useEffect, useRef, useState } from "react";
import { Badge, Input } from "@/components/ui";
import { fmt } from "@/components/documents/money";
import { readPrice, type PriceSource } from "@/lib/repair-price-shape";
import type { JobCharges } from "@/lib/services/repair-prices";
import type { RepairSettings } from "@/lib/services/repair-settings";
import { jobChargesAction } from "@/app/(app)/repairs/actions";

/** What was ticked and typed on one item. Amounts belong to one customer and model (`for`), ticks stay with the item. */
export type ChargePicks = { ticks: Record<number, boolean>; own: Record<number, string>; for: string };
export const NO_PICKS: ChargePicks = { ticks: {}, own: {}, for: "" };
type Item = { brand: string; model: string; deviceType: string; /** What's wrong */ problems: string[]; charges: ChargePicks };
type Line = { id: number; name: string; list: string; amount: string; on: boolean; /** on the form: on every job, for a picked issue, or ticked by hand */ shown: boolean; from: PriceSource };
/** An issue picked under "What's wrong" brings its charge. */
const picked = (d: Item, name: string) => d.problems.some((p) => p.trim().toLowerCase() === name.toLowerCase());

/** labour on a warranty job is free or at the normal price (Settings › Repair) */
export const labourFree = (s: RepairSettings, kind: string | null | undefined) => !!kind && (kind === "product" ? s.productWarrantyLabour ?? s.warrantyLabour : s.warrantyLabour) === "free";

/** The charges of Repair prices for each item of a job form: read when the customer, brand or model changes, kept while the form is open. */
export function useJobCharges(contactId: number | null, locationId: number | null, items: Item[]) {
  const [known, setKnown] = useState<Record<string, JobCharges>>({});
  const asked = useRef(new Set<string>());
  const keyOf = (d: Item) => (contactId && d.brand.trim() && d.model.trim() ? [contactId, locationId ?? 0, d.deviceType, d.brand.trim().toLowerCase(), d.model.trim().toLowerCase()].join("|") : "");
  const missing = items.map((d) => ({ d, key: keyOf(d) })).filter((x) => x.key && !known[x.key]);
  const wanted = missing.map((x) => x.key).join("\n");
  useEffect(() => {
    if (!wanted) return;
    const t = setTimeout(() => {
      for (const { d, key } of missing) {
        if (asked.current.has(key)) continue;
        asked.current.add(key);
        jobChargesAction({ contactId: contactId!, locationId, brand: d.brand, model: d.model, deviceType: d.deviceType })
          .then((r) => setKnown((k) => ({ ...k, [key]: r })), () => { asked.current.delete(key); setKnown((k) => ({ ...k, [key]: { group: null, charges: [] } })); });
      }
    }, 250);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `wanted` says which prices are missing
  }, [wanted]);
  const of = (d: Item) => known[keyOf(d)];
  const lines = (d: Item): Line[] => (of(d)?.charges ?? []).map((c) => ({ id: c.chargeTypeId, name: c.name, list: c.amount, from: c.from, shown: c.onNewJobs || picked(d, c.name) || !!d.charges.ticks[c.chargeTypeId], on: d.charges.ticks[c.chargeTypeId] ?? (c.onNewJobs || picked(d, c.name)), amount: (d.charges.for === keyOf(d) ? d.charges.own[c.chargeTypeId] : undefined) ?? c.amount }));
  const ticked = (d: Item) => lines(d).filter((l) => l.on);
  return {
    /** prices still on their way: saving now would leave the charges out */ loading: missing.length > 0,
    of, lines, ready: (d: Item) => !!of(d),
    sum: (d: Item, free = false) => (free ? 0 : ticked(d).reduce((a, l) => a + (Number((readPrice(l.amount) as { value?: string }).value) || 0), 0)),
    bad: (d: Item) => ticked(d).some((l) => { const p = readPrice(l.amount); return !p.ok || p.value === ""; }),
    /** for the server: an amount only where it was changed */
    send: (d: Item) => ticked(d).map((l) => ({ chargeTypeId: l.id, amount: l.amount === l.list ? null : (readPrice(l.amount) as { value: string }).value })),
    tick: (d: Item, id: number, on: boolean): ChargePicks => ({ ...d.charges, ticks: { ...d.charges.ticks, [id]: on } }),
    type: (d: Item, id: number, v: string): ChargePicks => ({ ...d.charges, for: keyOf(d), own: { ...(d.charges.for === keyOf(d) ? d.charges.own : {}), [id]: v } }),
  };
}
export type JobChargesApi = ReturnType<typeof useJobCharges>;

const FROM: Record<PriceSource, (group: string) => string> = {
  own: () => "Set for this model", model_normal: (g) => `Model's Normal price, no ${g} price set`, default: () => "Default charge", default_normal: (g) => `Default Normal charge, no ${g} charge set`,
};
/** The price beside an issue in the "What's wrong" list. */
export const issuePrice = (api: JobChargesApi, d: Item, sym: string) => (name: string) => { const l = api.lines(d).find((x) => x.name.toLowerCase() === name.toLowerCase()); return l && fmt(l.list, sym); };

/** "Charges for iPhone 13": the charges on every job and those of the picked issues, each with a tick, an amount and where it comes from. */
export function JobChargesBox({ d, api, set, sym, canEdit, free = false }: { d: Item; api: JobChargesApi; set: (c: ChargePicks) => void; sym: string; canEdit: boolean; free?: boolean }) {
  const [all, setAll] = useState(false);
  const info = api.of(d);
  if (!info) return null;
  const every = api.lines(d), lines = all ? every : every.filter((l) => l.shown), rest = every.length - lines.length;
  return (
    <div className="flex flex-col gap-1 rounded-[10px] border border-line p-3">
      <div className="flex flex-wrap items-center gap-2"><b className="min-w-0 flex-1 text-[14px] font-semibold">Charges for {d.brand.trim()} {d.model.trim()}</b><Badge tone="blue">{info.group ?? "Normal"} prices</Badge></div>
      {!every.length ? <p className="text-[13px] text-ink-soft">No prices set for this model yet. Type the charges on the job as today.</p>
        : !lines.length && <p className="text-[13px] text-ink-soft">Pick what&apos;s wrong above and its charge comes here.</p>}
      {lines.map((l) => { const p = readPrice(l.amount), wrong = l.on && (!p.ok || p.value === ""); return (
        <div key={l.id} className="flex min-h-10 items-center gap-2.5 text-[14px] max-sm:min-h-12">
          <label className="flex min-w-0 flex-1 cursor-pointer items-center gap-2.5 py-1"><input type="checkbox" checked={l.on} onChange={(e) => set(api.tick(d, l.id, e.target.checked))} className="h-[18px] w-[18px] shrink-0 accent-[var(--accent)]" />
            <span className="min-w-0"><span className={`block truncate ${l.on ? "font-medium" : "text-ink-soft"}`}>{l.name}</span><span className="block text-[12px] text-ink-soft">{l.amount !== l.list ? `Changed here, the list says ${fmt(l.list, sym)}` : FROM[l.from](info.group ?? "")}</span></span></label>
          {free ? <span className="text-ink-soft">Free</span> : canEdit
            ? <Input aria-label={`${l.name} amount`} inputMode="decimal" value={l.amount} disabled={!l.on} onChange={(e) => set(api.type(d, l.id, e.target.value))} className={`!w-28 text-right tabular-nums ${wrong ? "!border-stop" : ""}`} />
            : <span className={`tabular-nums ${l.on ? "font-semibold" : "text-ink-soft"}`}>{fmt(l.amount, sym)}</span>}
        </div>); })}
      {rest > 0 && <button type="button" onClick={() => setAll(true)} className="self-start text-[13px] font-medium text-accent hover:underline max-sm:min-h-11">Show {rest} other charge{rest === 1 ? "" : "s"}</button>}
      {lines.length > 0 && <p className="text-[12.5px] text-ink-soft">{free ? "Warranty job: labour is free." : "Ticked charges go on the job's bill. Prices include tax."}</p>}
    </div>
  );
}
