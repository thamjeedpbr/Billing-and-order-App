"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { Modal } from "@/components/ui/Modal";
import { Button, Choice, Field, Input, Select } from "@/components/ui";
import { toast } from "@/components/ui/toast";
import { fmt } from "@/components/documents/money";
import { fmtDate } from "@/lib/format";
import { chargedFrom, lastDay, leftToCharge, monthOf, monthsDue, nextMonth, type DepreciationMethod, type DepreciationPlan } from "@/lib/accounts/depreciation";
import { removeAsset, saveAsset } from "@/lib/services/fixed-asset-actions";
import type { AssetRow } from "@/lib/services/fixed-assets";

type Props = { asset?: AssetRow; types: Array<{ id: number; name: string }>; sym: string; fyStartMonth: number; today: string; /** this node posts depreciation (not a synced PC) */ here: boolean; label: string };
const num = (v: string | null | undefined) => (v == null || Number(v) === 0 ? "" : String(Number(v)));
const METHODS: Array<[DepreciationMethod, string]> = [["straight", "Same amount every month"], ["reducing", "Reducing % a year"], ["none", "None"]];

/** How an asset loses value, and an older asset's own details (modules/accounting.md §Fixed assets). */
export function AssetEditor(p: Props) {
  const [open, setOpen] = useState(false);
  return (<>
    {p.asset ? <button type="button" onClick={() => setOpen(true)} className="whitespace-nowrap text-[12.5px] font-medium text-brand hover:underline">{p.label}</button>
      : <Button type="button" variant="secondary" onClick={() => setOpen(true)}>{p.label}</Button>}
    {open && <AssetForm {...p} close={() => setOpen(false)} />}
  </>);
}

function AssetForm({ asset: a, types, sym, fyStartMonth, today, here, close }: Props & { close: () => void }) {
  const router = useRouter();
  const bought = a?.documentId != null, posted = a?.posted ?? [];
  const [f, setF] = useState({ name: a?.name ?? "", ledgerId: String(a?.ledgerId ?? types[0]?.id ?? ""), cost: num(a?.cost), inUseFrom: a?.inUseFrom ?? "", lifeYears: num(a?.lifeYears), yearlyRate: num(a?.yearlyRate), scrapValue: num(a?.scrapValue), openingDepreciation: num(a?.openingDepreciation), openingUpto: a?.openingUpto ?? "" });
  const [method, setMethod] = useState<DepreciationMethod>(a?.method ?? "straight");
  const [restart, setRestart] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<Record<string, string[]>>({});
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF((x) => ({ ...x, [k]: e.target.value }));
  const fixed = posted.length > 0 && !restart; // its first months are posted: only what comes next can change

  const done = (res: Awaited<ReturnType<typeof saveAsset>>, msg: string) => {
    setBusy(false);
    if (!res.ok) { setErr(res.error.fieldErrors ?? {}); toast(res.error.message, "error"); return; }
    toast(msg); close(); router.refresh();
  };
  const save = async (e: { preventDefault: () => void }) => {
    e.preventDefault(); setBusy(true); setErr({});
    done(await saveAsset({ id: a?.id ?? null, ...f, method, restart }), "Asset saved");
  };
  const remove = async () => {
    if (!a || !window.confirm(`Take ${a.name} off the list?${posted.length ? " Its posted depreciation is taken back." : ""}`)) return;
    setBusy(true); done(await removeAsset({ id: a.id }), "Asset removed");
  };

  return (
    <Modal title={a?.name ?? "Add an older asset"} onClose={close}>
      <form onSubmit={save} className="flex flex-col gap-3 text-left">
        <Field label="Name" required error={err.name}><Input value={f.name} onChange={set("name")} required autoFocus={!a} placeholder="e.g. Delivery van" /></Field>
        {!bought && <Field label="Type" required error={err.ledgerId}><Select value={f.ledgerId} onChange={set("ledgerId")} disabled={fixed}>{types.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}</Select></Field>}
        <div className="grid grid-cols-2 gap-2">
          <Field label="Cost (before tax)" required error={err.cost}><Input value={f.cost} onChange={set("cost")} disabled={bought} required inputMode="decimal" /></Field>
          <Field label="In use from" required error={err.inUseFrom}><Input type="date" value={f.inUseFrom} onChange={set("inUseFrom")} max={today} disabled={fixed} required /></Field>
        </div>
        {!bought && <div className="grid grid-cols-2 gap-2">
          <Field label="Depreciation already charged" error={err.openingDepreciation}><Input value={f.openingDepreciation} onChange={set("openingDepreciation")} disabled={fixed} inputMode="decimal" placeholder="0" /></Field>
          <Field label="Charged up to" error={err.openingUpto}><Input type="date" value={f.openingUpto} onChange={set("openingUpto")} max={today} disabled={fixed} /></Field>
        </div>}
        <Field label="How it loses value" error={err.method}><div className="grid grid-cols-[1.5fr_1.2fr_.7fr] gap-2 max-sm:grid-cols-1">{METHODS.map(([k, label]) => <Choice key={k} on={method === k} onClick={() => setMethod(k)} className="!text-[12.5px]">{label}</Choice>)}</div></Field>
        {method !== "none" && <div className="grid grid-cols-2 gap-2">
          {method === "straight" ? <Field label="Years of use" required error={err.lifeYears}><Input value={f.lifeYears} onChange={set("lifeYears")} required inputMode="decimal" placeholder="e.g. 5" /></Field>
            : <Field label="% a year" required error={err.yearlyRate}><Input value={f.yearlyRate} onChange={set("yearlyRate")} required inputMode="decimal" placeholder="e.g. 15" /></Field>}
          <Field label="Value at the end" error={err.scrapValue}><Input value={f.scrapValue} onChange={set("scrapValue")} inputMode="decimal" placeholder="0" /></Field>
        </div>}
        <Preview plan={{ ...f, method, scrapValue: f.scrapValue || 0, openingDepreciation: f.openingDepreciation || 0, openingUpto: f.openingUpto || null }} posted={restart ? [] : posted} sym={sym} fyStartMonth={fyStartMonth} today={today} />
        {posted.length > 0 && here && <label className="flex items-start gap-2 text-[13px]"><input type="checkbox" checked={restart} onChange={(e) => setRestart(e.target.checked)} className="mt-0.5" /><span>Work it out again from the start<span className="block text-[12px] text-ink-soft">For a wrong entry. The {posted.length === 1 ? "month" : `${posted.length} months`} already posted {posted.length === 1 ? "is" : "are"} taken back and posted again. Otherwise a change counts from the next month.</span></span></label>}
        {!bought && !a && <p className="text-[11.5px] text-ink-soft">This adds the asset to the list only. Its value belongs in the opening balance of its type in the chart of accounts.</p>}
        <div className="flex items-center justify-between gap-2">
          {a && !bought ? <Button type="button" variant="ghost" onClick={() => void remove()} disabled={busy} className="text-red-700">Remove</Button> : <span />}
          <span className="flex gap-2"><Button type="button" variant="secondary" onClick={close}>Cancel</Button><Button type="submit" disabled={busy}>{busy ? "Saving…" : "Save"}</Button></span>
        </div>
      </form>
    </Modal>
  );
}

/** What Save leads to, worked out by the same rules that post it. */
function Preview({ plan, posted, sym, fyStartMonth, today }: { plan: DepreciationPlan; posted: AssetRow["posted"]; sym: string; fyStartMonth: number; today: string }) {
  const ok = (v: unknown, max = Infinity) => { const n = Number(v); return v !== "" && v != null && Number.isFinite(n) && n > 0 && n <= max; };
  const zeroOk = (v: unknown) => Number.isFinite(Number(v)) && Number(v) >= 0;
  if (plan.method === "none") return <Line>It keeps its value. Nothing is posted.</Line>;
  if (!ok(plan.cost) || !/^\d{4}-\d{2}-\d{2}$/.test(plan.inUseFrom) || !zeroOk(plan.scrapValue) || !zeroOk(plan.openingDepreciation) || (plan.method === "straight" ? !ok(plan.lifeYears, 100) : !ok(plan.yearlyRate, 100))) return null;
  if (leftToCharge(plan, posted).lte(0)) return <Line>Nothing is left to charge.</Line>;
  const now = monthOf(today), first = monthOf(chargedFrom(plan));
  const from = first > now ? first : now;
  // a whole month from here on: the first one may be charged by the day
  const due = monthsDue(plan, posted, { upTo: nextMonth(from), fyStartMonth }).due;
  const month = due.at(-1);
  if (!month) return <Line>Nothing is left to charge.</Line>;
  const back = due.filter((d) => d.month < now).length;
  return <Line>{fmt(month.amount, sym)} a month{plan.method === "straight" ? `, until ${fmtDate(lastDay(plan))}` : ", less each year"}.{back > 0 && ` Saving posts ${back === 1 ? "1 month" : `${back} months`} that ${back === 1 ? "is" : "are"} already over.`}</Line>;
}
const Line = ({ children }: { children: React.ReactNode }) => <p className="rounded-lg bg-brand-soft px-3 py-2 text-[13px] font-medium text-accent-2">{children}</p>;
