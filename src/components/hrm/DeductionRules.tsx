"use client";
import { useEffect, useMemo, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import type { DeductionCondition, DeductionMethod, DeductionRounding, DeductionSlab, EmploymentType } from "@/lib/db/schema/hrm";
import { EMPLOYMENT_TYPES } from "@/lib/db/schema/hrm";
import { applyRules, type RuleIn } from "@/lib/deduction-calc";
import { EMPLOYMENT_LABELS } from "@/lib/hrm-labels";
import { loadDeductionPresets, removeDeductionRule, saveDeductionRule, setDeductionRuleActive, setSalaryIs } from "@/lib/services/deduction-actions";
import { Alert, Button, Field, Input, Select } from "@/components/ui";
import { Modal } from "@/components/ui/Modal";
import { toast } from "@/components/ui/toast";
import { useConfirm } from "@/components/ui/useConfirm";
import { num2 } from "@/lib/format";

/** docs/32 §7.6 — HR settings › Deduction rules: PF, ESI, GOSI … worked out on every payroll run. */

type Pick = { id: number; name: string };
export type RuleRow = {
  id: number; name: string; shortName: string | null; baseParts: string[]; method: DeductionMethod;
  employeePct: string; employerPct: string; employeeFixed: string; employerFixed: string; slabs: DeductionSlab[];
  baseMin: string | null; baseMax: string | null; rounding: DeductionRounding; conditions: DeductionCondition[];
  startsOn: string | null; endsOn: string | null; active: boolean; payableLedgerId: number | null; employerCategoryId: number | null; dueDay: number;
  preset: string | null; ledger: string | null; head: string | null;
  last: { month: string; people: number; employee: string; employer: string } | null;
};
type Data = { rules: RuleRow[]; types: Pick[]; ledgers: Pick[]; heads: Pick[]; locations: Pick[]; salaryIs: string; presetCountry: string | null; country: string };
type Err = { message: string; fieldErrors?: Record<string, string[]> } | null;

const GROSS = ["basic", "all_allowances", "overtime", "extras"];
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const n = (v: string | number | null | undefined) => Number(v ?? 0);
const pctText = (v: string | number) => `${Number(v).toLocaleString("en-US", { maximumFractionDigits: 4 })}%`;

export function baseText(parts: string[], types: Pick[]) {
  if (GROSS.every((p) => parts.includes(p))) return "Gross";
  const names = parts.map((p) => p === "basic" ? "Basic" : p === "all_allowances" ? "All allowances" : p === "overtime" ? "Overtime" : p === "extras" ? "Extra earnings"
    : p.startsWith("named:") ? `allowance named “${p.slice(6).split("|")[0]}”` : types.find((t) => `allowance:${t.id}` === p)?.name ?? "an allowance");
  return names.join(" + ") || "—";
}
export function condText(c: DeductionCondition, locations: Pick[]) {
  switch (c.field) {
    case "nationality": return `Nationality ${c.op === "is" ? "is" : "is not"} ${c.value.join(", ")}`;
    case "location": return `${c.op === "is" ? "At" : "Not at"} ${c.value.map((v) => locations.find((l) => l.id === Number(v))?.name ?? "?").join(", ")}`;
    case "employment_type": return `${c.op === "is" ? "Only" : "Not"} ${c.value.map((v) => EMPLOYMENT_LABELS[v as EmploymentType] ?? v).join(", ").toLowerCase()} staff`;
    case "gross": return `Only if gross ${c.op === "lte" ? "≤" : "≥"} ${num2(c.value)}`;
    case "months": return `${c.value.map((m) => MONTHS[m - 1]).join(", ")} only`;
  }
}

function Toggle({ on, disabled, onClick, label }: { on: boolean; disabled?: boolean; onClick: () => void; label: string }) {
  return (
    <button type="button" role="switch" aria-checked={on} aria-label={label} disabled={disabled} onClick={onClick}
      className={`relative inline-block h-5 w-9 rounded-full transition-colors disabled:opacity-50 ${on ? "bg-accent" : "bg-line"}`}>
      <span className={`absolute top-0.5 h-4 w-4 rounded-full bg-white shadow transition-all ${on ? "right-0.5" : "left-0.5"}`} />
    </button>
  );
}

export function DeductionRulesView({ data, sym, canEdit }: { data: Data; sym: string; canEdit: boolean }) {
  const router = useRouter();
  const [edit, setEdit] = useState<RuleRow | "new" | null>(null);
  const [pending, start] = useTransition();
  const { ask, confirmDialog } = useConfirm();
  useEffect(() => {
    if (!canEdit) return;
    const k = (e: KeyboardEvent) => { if (e.key === "F2" && !document.querySelector("[role=dialog]")) { e.preventDefault(); setEdit("new"); } };
    window.addEventListener("keydown", k); return () => window.removeEventListener("keydown", k);
  }, [canEdit]);
  const run = (p: Promise<{ ok: boolean; error?: { message: string } }>, done: string) => start(async () => { const r = await p; if (r.ok) { toast(done); router.refresh(); } else toast(r.error!.message, "error"); });
  const loadAgain = async () => {
    if (!(await ask({ title: `Load ${data.presetCountry} rules again?`, message: "Standard rules that were deleted come back, and the standard ones get the standard rates and limits again. Rules you added, on/off and accounts stay as they are.", confirmLabel: "Load them" }))) return;
    start(async () => { const r = await loadDeductionPresets({}); if (r.ok) { toast(`${r.data.added} added, ${r.data.reset} set back to the standard figures`); router.refresh(); } else toast(r.error.message, "error"); });
  };
  const money = (v: string | number) => `${sym}${num2(v)}`;

  return (
    <div className="flex flex-col gap-3">
      <div className="gbox !p-0">
        <h2 className="!m-0 flex flex-wrap items-center gap-2 border-b border-line-soft px-3.5 py-2.5 text-[14.5px] font-semibold">
          The salary you type on a person&apos;s pay is
          <span className="ml-auto inline-flex overflow-hidden rounded-lg border border-line bg-white">
            {(["gross", "ctc"] as const).map((v) => (
              <button key={v} type="button" disabled={!canEdit || pending} onClick={() => v !== data.salaryIs && run(setSalaryIs({ salaryIs: v }), v === "ctc" ? "Salaries are cost to company now" : "Salaries are gross now")}
                className={`border-l border-line px-3 py-1.5 text-[13px] font-medium first:border-l-0 ${data.salaryIs === v ? "bg-brand text-white" : "text-ink-soft hover:bg-sel"}`}>
                {v === "gross" ? "Gross salary" : "Cost to company (CTC)"}
              </button>
            ))}
          </span>
        </h2>
        <p className="px-3.5 py-2.5 text-[13px] text-ink-soft">Gross: the business&apos;s share is paid <b>on top</b> of the salary. CTC: the business&apos;s share is <b>inside</b> the salary, so payroll takes it out first to get the gross. Runs already approved don&apos;t change.</p>
      </div>

      <div className="flex flex-wrap items-center justify-end gap-2">
        {canEdit && data.presetCountry && <Button variant="secondary" onClick={loadAgain} disabled={pending}>Load {data.presetCountry} rules again</Button>}
        {canEdit && <Button onClick={() => setEdit("new")} hotkey="F2">New rule</Button>}
      </div>

      <div className="gbox !p-0 overflow-x-auto">
        {data.rules.length === 0 ? (
          <p className="p-4 text-[13px] text-ink-soft">No deduction rules{data.presetCountry ? "" : " — there are no standard ones for your country"}. Add one with New rule (F2): a percent of basic, a fixed amount a month, or slabs.</p>
        ) : (
          <table className="dt">
            <thead><tr><th>Rule</th><th>Worked out on</th><th className="text-right">Taken from salary</th><th className="text-right">Business pays on top</th><th>Limits and who it applies to</th><th>Owed to</th><th className="text-right">Last run</th><th /></tr></thead>
            <tbody>{data.rules.map((r) => {
              const limits = [
                r.baseMin && r.baseMax ? `Base ${money(r.baseMin)} – ${money(r.baseMax)}` : r.baseMax ? `Base up to ${money(r.baseMax)}` : r.baseMin ? `Base at least ${money(r.baseMin)}` : null,
                ...r.conditions.map((c) => condText(c, data.locations)),
                r.startsOn ? `from ${r.startsOn}` : null, r.endsOn ? `until ${r.endsOn}` : null,
              ].filter(Boolean) as string[];
              const top = r.method === "percent" ? (n(r.employerPct) ? pctText(r.employerPct) : null) : n(r.employerFixed) ? `${money(r.employerFixed)} fixed` : null;
              const take = r.method === "percent" ? (n(r.employeePct) ? pctText(r.employeePct) : null) : r.method === "fixed" ? (n(r.employeeFixed) ? `${money(r.employeeFixed)} fixed` : null) : "Slab";
              const slabMax = r.method === "slab" ? Math.max(0, ...r.slabs.map((x) => x.amount)) : 0;
              return (
                <tr key={r.id} className={r.active ? "" : "text-ink-soft"}>
                  <td>
                    {canEdit ? <button className="text-left font-semibold text-ink hover:text-accent-2" onClick={() => setEdit(r)}>{r.name}{r.shortName && r.shortName !== r.name ? ` (${r.shortName})` : ""}</button> : <b>{r.name}</b>}
                    <span className="block text-[12px] text-ink-soft">{r.preset ? `${data.presetCountry ?? ""} standard rule` : "added by you"}{r.active ? "" : " · off"}</span>
                  </td>
                  <td>{r.method === "fixed" ? "—" : baseText(r.baseParts, data.types)}</td>
                  <td className="text-right tabular-nums">{take ?? <span className="text-ink-soft">—</span>}{r.method === "slab" && slabMax > 0 && <span className="block text-[12px] text-ink-soft">up to {money(slabMax)} a month</span>}</td>
                  <td className="text-right tabular-nums">{top ?? <span className="text-ink-soft">—</span>}</td>
                  <td>{limits[0] ?? "Everyone"}{limits.length > 1 && <span className="block text-[12px] text-ink-soft">{limits.slice(1).join(" · ")}</span>}</td>
                  <td>{r.ledger ?? <span className="font-semibold text-stop">Pick an account</span>}{r.head && <span className="block text-[12px] text-ink-soft">share: {r.head}</span>}</td>
                  <td className="text-right tabular-nums">{r.last ? <>{money(n(r.last.employee) + n(r.last.employer))}<span className="block text-[12px] text-ink-soft">{r.last.month} · {r.last.people} {r.last.people === 1 ? "person" : "people"}</span></> : <span className="text-ink-soft">—</span>}</td>
                  <td><Toggle on={r.active} disabled={!canEdit || pending} label={`${r.name} on`} onClick={() => run(setDeductionRuleActive({ id: r.id, active: !r.active }), r.active ? `${r.name} is off` : `${r.name} is on`)} /></td>
                </tr>
              );
            })}</tbody>
          </table>
        )}
      </div>
      <p className="text-[12.5px] text-ink-soft">The standard rules are a starting point — check the rates against your state and the latest government notice. Income tax on salary (TDS) is not a rule here.</p>
      {edit && <RuleModal rule={edit === "new" ? null : edit} data={data} sym={sym} onClose={() => setEdit(null)} onDelete={async (r) => {
        if (!(await ask({ title: `Delete ${r.name}?`, message: "It stops applying to new payroll runs. Runs already approved keep what it took, and what is owed stays on Government dues.", confirmLabel: "Delete", danger: true }))) return;
        const res = await removeDeductionRule({ id: r.id });
        if (res.ok) { toast(`${r.name} deleted`); setEdit(null); router.refresh(); } else toast(res.error.message, "error");
      }} />}
      {confirmDialog}
    </div>
  );
}

type Form = Figures & {
  name: string; shortName: string; startsOn: string; endsOn: string; active: boolean;
  payableLedgerId: string; employerCategoryId: string; dueDay: string;
};
const s = (v: string | number | null | undefined) => (v == null ? "" : String(Number(v)));

function RuleModal({ rule, data, sym, onClose, onDelete }: { rule: RuleRow | null; data: Data; sym: string; onClose: () => void; onDelete: (r: RuleRow) => void }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [err, setErr] = useState<Err>(null);
  const [f, setF] = useState<Form>(() => ({
    name: rule?.name ?? "", shortName: rule?.shortName ?? "", ...figuresOf(rule),
    startsOn: rule?.startsOn ?? "", endsOn: rule?.endsOn ?? "", active: rule?.active ?? true,
    payableLedgerId: rule?.payableLedgerId ? String(rule.payableLedgerId) : "", employerCategoryId: rule?.employerCategoryId ? String(rule.employerCategoryId) : "", dueDay: String(rule?.dueDay ?? 15),
  }));
  const up = (p: Partial<Form>) => setF((x) => ({ ...x, ...p }));
  const fe = (k: string) => err?.fieldErrors?.[k];
  const short = f.shortName.trim() || f.name.trim() || "Rule";
  const save = (e: React.FormEvent) => {
    e.preventDefault();
    start(async () => {
      const res = await saveDeductionRule({
        id: rule?.id ?? null, name: f.name, shortName: f.shortName, ...figuresInput(f),
        startsOn: f.startsOn, endsOn: f.endsOn, active: f.active, payableLedgerId: f.payableLedgerId, employerCategoryId: f.employerCategoryId, dueDay: f.dueDay,
      } as never);
      if (res.ok) { toast(`${f.name} saved`); onClose(); router.refresh(); } else setErr(res.error);
    });
  };
  const pays = f.method === "fixed" ? n(f.employerFixed) > 0 : f.method === "percent" ? n(f.employerPct) > 0 : n(f.employerFixed) > 0;

  return (
    <Modal title={rule ? `Edit ${rule.name}` : "New deduction rule"} onClose={onClose} width="w-[640px]">
      <form onSubmit={save} className="flex max-h-[80vh] flex-col">
        <div className="flex flex-col gap-3 overflow-y-auto p-4">
          {err && <Alert>{err.message}</Alert>}
          <div className="grid grid-cols-[minmax(0,1fr)_140px] gap-3">
            <Field label="Name" error={fe("name")} required><Input value={f.name} onChange={(e) => up({ name: e.target.value })} autoFocus placeholder="e.g. Labour welfare fund" /></Field>
            <Field label="Short name" hint="for the payroll grid" error={fe("shortName")}><Input value={f.shortName} onChange={(e) => up({ shortName: e.target.value })} placeholder="LWF" maxLength={16} /></Field>
          </div>

          <RuleFigures f={f} up={up} fe={fe} sym={sym} short={short} locations={data.locations} country={data.country}
            baseOptions={[["basic", "Basic"], ...data.types.map((t): [string, string] => [`allowance:${t.id}`, t.name]), ["all_allowances", "All allowances"], ["overtime", "Overtime"], ["extras", "Extra earnings"]]} />

          <div className="grid grid-cols-3 gap-3">
            <Field label="Starts" error={fe("startsOn")}><Input type="date" value={f.startsOn} onChange={(e) => up({ startsOn: e.target.value })} /></Field>
            <Field label="Ends" error={fe("endsOn")}><Input type="date" value={f.endsOn} min={f.startsOn || undefined} onChange={(e) => up({ endsOn: e.target.value })} /></Field>
            <Field label="Due by (day of next month)" error={fe("dueDay")}><Input type="number" min={1} max={31} value={f.dueDay} onChange={(e) => up({ dueDay: e.target.value })} /></Field>
          </div>

          <div className="grid grid-cols-2 gap-3">
            <Field label="Owed to (until paid to the government)" error={fe("payableLedgerId")}>
              <Select value={f.payableLedgerId} onChange={(e) => up({ payableLedgerId: e.target.value })}>
                <option value="">New account: {short} payable</option>
                {data.ledgers.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}
              </Select>
            </Field>
            {pays && <Field label="Business share is an expense under" error={fe("employerCategoryId")}>
              <Select value={f.employerCategoryId} onChange={(e) => up({ employerCategoryId: e.target.value })}>
                <option value="">New head: {short} — business share</option>
                {data.heads.map((h) => <option key={h.id} value={h.id}>{h.name}</option>)}
              </Select>
            </Field>}
          </div>

          <label className="flex items-center gap-2 text-[13.5px]"><input type="checkbox" checked={f.active} onChange={(e) => up({ active: e.target.checked })} /> On — applied to new payroll runs</label>
        </div>
        <div className="flex items-center justify-end gap-2 border-t border-line-soft bg-well px-4 py-3">
          {rule && <button type="button" className="mr-auto rounded px-2 py-1 text-[13px] font-semibold text-stop hover:bg-sel" onClick={() => onDelete(rule)}>Delete</button>}
          <Button type="button" variant="secondary" onClick={onClose}>Cancel</Button>
          <Button type="submit" disabled={pending}>{pending ? "Saving…" : "Save"}</Button>
        </div>
      </form>
    </Modal>
  );
}

export type Figures = {
  baseParts: string[]; method: DeductionMethod; employeePct: string; employerPct: string; employeeFixed: string; employerFixed: string;
  slabs: Array<{ from: string; to: string; amount: string }>; baseMin: string; baseMax: string; rounding: DeductionRounding; conditions: DeductionCondition[];
};
export const figuresOf = (r: Partial<Omit<RuleRow, "slabs">> & { slabs?: DeductionSlab[] } | null): Figures => ({
  baseParts: r?.baseParts ?? ["basic"], method: r?.method ?? "percent",
  employeePct: s(r?.employeePct), employerPct: s(r?.employerPct), employeeFixed: s(r?.employeeFixed), employerFixed: s(r?.employerFixed),
  slabs: (r?.slabs ?? []).map((x) => ({ from: String(x.from), to: x.to == null ? "" : String(x.to), amount: String(x.amount) })),
  baseMin: s(r?.baseMin), baseMax: s(r?.baseMax), rounding: r?.rounding ?? "nearest", conditions: r?.conditions ?? [],
});
/** What the save actions take for the figures. */
export const figuresInput = (f: Figures) => ({
  baseParts: f.method === "fixed" ? [] : f.baseParts, method: f.method,
  employeePct: f.employeePct || 0, employerPct: f.employerPct || 0, employeeFixed: f.employeeFixed || 0, employerFixed: f.employerFixed || 0,
  slabs: f.slabs.map((x) => ({ from: x.from || 0, to: x.to === "" ? null : x.to, amount: x.amount || 0 })),
  baseMin: f.method === "percent" ? f.baseMin : null, baseMax: f.method === "percent" ? f.baseMax : null, rounding: f.rounding, conditions: f.conditions,
});

/**
 * The figures of a rule — how it is worked out, the base, rates or slabs, limits, rounding, who it applies to — and a
 * worked example. Shared by HR settings › Deduction rules and Super admin › Payroll rules (the country starter rules).
 */
export function RuleFigures<F extends Figures>({ f, up, fe, sym, short, locations, country, baseOptions, baseExtra }: {
  f: F; up: (p: Partial<F>) => void; fe: (k: string) => string[] | undefined; sym: string; short: string;
  /** null = no Location condition (starter rules: locations belong to a business) */
  locations: Pick[] | null; country: string; baseOptions: Array<[string, string]>; baseExtra?: React.ReactNode;
}) {
  const togglePart = (p: string) => up({ baseParts: f.baseParts.includes(p) ? f.baseParts.filter((x) => x !== p) : [...f.baseParts, p] } as Partial<F>);
  const setCond = (i: number, c: DeductionCondition | null) => up({ conditions: c ? f.conditions.map((x, j) => (j === i ? c : x)) : f.conditions.filter((_, j) => j !== i) } as Partial<F>);
  const money = (v: string | number) => `${sym}${num2(v)}`;
  const chip = (on: boolean) => `inline-flex h-7 items-center gap-1.5 rounded-full border px-2.5 text-[13px] ${on ? "border-accent bg-sel font-semibold text-brand-2" : "border-line bg-white"}`;
  const opt = (on: boolean) => `rounded-lg border px-2.5 py-2 text-left text-[13px] ${on ? "border-accent bg-sel" : "border-line bg-white hover:bg-well"}`;

  // a worked example: basic 20,000 + allowances 5,000, everyone the conditions let through
  const [ex, setEx] = useState({ basic: "20000", allow: "5000" });
  const example = useMemo(() => {
    const r: RuleIn = { id: 0, name: short, baseParts: f.baseParts.map((p) => (p.startsWith("named:") ? "all_allowances" : p)), method: f.method, employeePct: f.employeePct || "0", employerPct: f.employerPct || "0",
      employeeFixed: f.employeeFixed || "0", employerFixed: f.employerFixed || "0", slabs: f.slabs.map((x) => ({ from: n(x.from), to: x.to === "" ? null : n(x.to), amount: n(x.amount) })),
      baseMin: f.baseMin || null, baseMax: f.baseMax || null, rounding: f.rounding, conditions: f.conditions.filter((c) => c.field === "gross"), startsOn: null, endsOn: null };
    const parts = [{ type: "basic" as const, name: "Basic", amount: String(n(ex.basic)) }, { type: "allowance" as const, name: "Allowances", amount: String(n(ex.allow)) }];
    try { return applyRules({ parts, gross: n(ex.basic) + n(ex.allow), rules: [r], person: { nationality: null, locationId: null, employmentType: null }, periodFrom: "2031-01-01", periodTo: "2031-01-31" }); } catch { return null; }
  }, [f, ex, short]);

  const upf = (p: Partial<Figures>) => up(p as Partial<F>);
  return (<>
          <div>
            <div className="mb-1 text-[12.5px] font-medium text-ink-soft">How it is worked out</div>
            <div className="grid grid-cols-3 gap-2">
              {([["percent", "Percent of a base", "PF, ESI, GOSI"], ["fixed", "Fixed amount a month", "welfare funds"], ["slab", "Slabs", "professional tax"]] as const).map(([v, t, h]) => (
                <button key={v} type="button" className={opt(f.method === v)} onClick={() => upf({ method: v })}><b className="block text-[13.5px]">{t}</b><small className="text-ink-soft">{h}</small></button>
              ))}
            </div>
          </div>

          {f.method !== "fixed" && (
            <div>
              <div className="mb-1 text-[12.5px] font-medium text-ink-soft">Worked out on {fe("baseParts") && <span className="text-stop">— {fe("baseParts")![0]}</span>}</div>
              <div className="flex flex-wrap gap-1.5">
                {baseOptions.map(([v, l]) => (
                  <button key={v} type="button" className={chip(f.baseParts.includes(v))} onClick={() => togglePart(v)}>{f.baseParts.includes(v) ? "✓ " : ""}{l}</button>
                ))}
              </div>
              {baseExtra}
              <p className="mt-1 text-[12px] text-ink-soft">Basic is after unpaid leave. Pick Basic, All allowances, Overtime and Extra earnings for gross.</p>
            </div>
          )}

          {f.method === "percent" && <div className="grid grid-cols-2 gap-3">
            <Field label="Taken from salary %" error={fe("employeePct")}><Input type="number" min={0} max={100} step="any" value={f.employeePct} onChange={(e) => upf({ employeePct: e.target.value })} placeholder="0" /></Field>
            <Field label="Business pays on top %" error={fe("employerPct")}><Input type="number" min={0} max={100} step="any" value={f.employerPct} onChange={(e) => upf({ employerPct: e.target.value })} placeholder="0" /></Field>
          </div>}
          {f.method === "fixed" && <div className="grid grid-cols-2 gap-3">
            <Field label="Taken from salary, a month" error={fe("employeeFixed")}><Input type="number" min={0} step="any" value={f.employeeFixed} onChange={(e) => upf({ employeeFixed: e.target.value })} placeholder="0" /></Field>
            <Field label="Business pays on top, a month" error={fe("employerFixed")}><Input type="number" min={0} step="any" value={f.employerFixed} onChange={(e) => upf({ employerFixed: e.target.value })} placeholder="0" /></Field>
          </div>}
          {f.method === "slab" && (
            <div>
              <div className="mb-1 text-[12.5px] font-medium text-ink-soft">Slabs — the base a month, and what is taken from salary {fe("slabs") && <span className="text-stop">— {fe("slabs")![0]}</span>}</div>
              <table className="dt w-auto"><thead><tr><th>From</th><th>To</th><th className="text-right">Taken a month</th><th /></tr></thead>
                <tbody>{f.slabs.map((x, i) => (
                  <tr key={i}>
                    {(["from", "to", "amount"] as const).map((k) => (
                      <td key={k}><input className="h-7 w-[110px] rounded-md border border-line bg-white px-2 text-right text-[13px] tabular-nums focus:border-accent focus:outline-none" type="number" min={0} step="any"
                        value={x[k]} placeholder={k === "to" ? "and over" : "0"} onChange={(e) => upf({ slabs: f.slabs.map((y, j) => (j === i ? { ...y, [k]: e.target.value } : y)) })} /></td>
                    ))}
                    <td><button type="button" className="rounded px-2 py-1 text-[12px] font-semibold text-accent-2 hover:bg-sel" onClick={() => upf({ slabs: f.slabs.filter((_, j) => j !== i) })}>Remove</button></td>
                  </tr>))}</tbody></table>
              <button type="button" className="mt-1 rounded px-2 py-1 text-[12px] font-semibold text-brand hover:bg-sel" onClick={() => {
                const last = f.slabs.at(-1);
                upf({ slabs: [...f.slabs, { from: last?.to ? String(Math.floor(n(last.to)) + 1) : last ? "" : "0", to: "", amount: "" }] });
              }}>+ Add a slab</button>
            </div>
          )}

          <div className="grid grid-cols-3 gap-3">
            {f.method === "percent" && <>
              <Field label="Base at least, a month" error={fe("baseMin")}><Input type="number" min={0} step="any" value={f.baseMin} onChange={(e) => upf({ baseMin: e.target.value })} placeholder="no limit" /></Field>
              <Field label="Base at most, a month" error={fe("baseMax")}><Input type="number" min={0} step="any" value={f.baseMax} onChange={(e) => upf({ baseMax: e.target.value })} placeholder="no limit" /></Field>
            </>}
            <Field label="Rounding">
              <Select value={f.rounding} onChange={(e) => upf({ rounding: e.target.value as DeductionRounding })}>
                <option value="nearest">To the nearest whole</option><option value="up">Up to the next whole</option><option value="none">Exact (2 decimals)</option>
              </Select>
            </Field>
          </div>

          <div>
            <div className="mb-1 text-[12.5px] font-medium text-ink-soft">Applies only if {f.conditions.length === 0 && <span className="font-normal">— everyone, until you add a condition</span>}</div>
            <div className="flex flex-col gap-1.5">
              {f.conditions.map((c, i) => <ConditionRow key={i} c={c} locations={locations ?? []} onChange={(x) => setCond(i, x)} />)}
            </div>
            <div className="mt-1 flex flex-wrap gap-1">
              {([["nationality", "+ Nationality", { field: "nationality", op: "is", value: [country] }], ["gross", "+ Gross up to / from", { field: "gross", op: "lte", value: 21000 }],
                ...(locations ? [["location", "+ Location", { field: "location", op: "is", value: locations[0] ? [locations[0].id] : [] }]] : []), ["employment_type", "+ Employment type", { field: "employment_type", op: "is", value: ["permanent"] }],
                ["months", "+ Months", { field: "months", op: "in", value: [6, 12] }]] as Array<[string, string, DeductionCondition]>).map(([k, l, c]) => (
                <button key={k} type="button" className="rounded px-2 py-1 text-[12px] font-semibold text-brand hover:bg-sel" onClick={() => upf({ conditions: [...f.conditions, c] })}>{l}</button>
              ))}
            </div>
          </div>
          <div className="rounded-lg border border-line-soft bg-well px-3 py-2 text-[13px]">
            <div className="mb-1 flex flex-wrap items-center gap-2 font-semibold">Worked example — basic
              <input className="h-7 w-[90px] rounded-md border border-line bg-white px-2 text-right tabular-nums" type="number" value={ex.basic} onChange={(e) => setEx({ ...ex, basic: e.target.value })} />
              + allowances
              <input className="h-7 w-[90px] rounded-md border border-line bg-white px-2 text-right tabular-nums" type="number" value={ex.allow} onChange={(e) => setEx({ ...ex, allow: e.target.value })} />
              a month</div>
            {example?.lines[0] ? <div className="flex flex-wrap gap-x-5">
              {f.method !== "fixed" && <span>Base <b className="tabular-nums">{money(example.lines[0].base)}</b></span>}
              <span>Taken from salary <b className="tabular-nums">{money(example.lines[0].employee)}</b></span>
              <span>Business pays on top <b className="tabular-nums">{money(example.lines[0].employer)}</b></span>
            </div> : <div className="text-ink-soft">Nothing for this pay{example?.skipped[0] ? ` — ${example.skipped[0].why}` : ""}.</div>}
          </div>
  </>);
}

function ConditionRow({ c, locations, onChange }: { c: DeductionCondition; locations: Pick[]; onChange: (c: DeductionCondition | null) => void }) {
  const sel = "h-8 rounded-md border border-line bg-white px-2 text-[13px]";
  const remove = <button type="button" className="ml-auto rounded px-2 py-1 text-[12px] font-semibold text-accent-2 hover:bg-sel" onClick={() => onChange(null)}>Remove</button>;
  const toggle = <T,>(arr: T[], v: T) => (arr.includes(v) ? arr.filter((x) => x !== v) : [...arr, v]);
  const box = "flex flex-wrap items-center gap-2 rounded-lg border border-line-soft bg-white px-2 py-1.5 text-[13px]";
  switch (c.field) {
    case "nationality": return (
      <div className={box}><b>Nationality</b>
        <select className={sel} value={c.op} onChange={(e) => onChange({ ...c, op: e.target.value as "is" | "is_not" })}><option value="is">is</option><option value="is_not">is not</option></select>
        <input className={`${sel} w-[160px] uppercase`} defaultValue={c.value.join(", ")} placeholder="SA, AE" onBlur={(e) => onChange({ ...c, value: e.target.value.split(/[\s,]+/).map((x) => x.trim().toUpperCase()).filter(Boolean) })} />
        <span className="text-[12px] text-ink-soft">country codes, from the HR profile</span>{remove}
      </div>);
    case "gross": return (
      <div className={box}><b>Gross</b>
        <select className={sel} value={c.op} onChange={(e) => onChange({ ...c, op: e.target.value as "lte" | "gte" })}><option value="lte">up to</option><option value="gte">from</option></select>
        <input className={`${sel} w-[120px] text-right tabular-nums`} type="number" min={0} step="any" value={c.value} onChange={(e) => onChange({ ...c, value: Number(e.target.value) })} />
        <span className="text-[12px] text-ink-soft">a month, checked every run</span>{remove}
      </div>);
    case "location": return (
      <div className={box}><b>Location</b>
        <select className={sel} value={c.op} onChange={(e) => onChange({ ...c, op: e.target.value as "is" | "is_not" })}><option value="is">is</option><option value="is_not">is not</option></select>
        {locations.map((l) => <label key={l.id} className="flex items-center gap-1"><input type="checkbox" checked={c.value.map(Number).includes(l.id)} onChange={() => onChange({ ...c, value: toggle(c.value.map(Number), l.id) })} />{l.name}</label>)}{remove}
      </div>);
    case "employment_type": return (
      <div className={box}><b>Employment type</b>
        <select className={sel} value={c.op} onChange={(e) => onChange({ ...c, op: e.target.value as "is" | "is_not" })}><option value="is">is</option><option value="is_not">is not</option></select>
        {EMPLOYMENT_TYPES.map((t) => <label key={t} className="flex items-center gap-1"><input type="checkbox" checked={c.value.map(String).includes(t)} onChange={() => onChange({ ...c, value: toggle(c.value.map(String), t) })} />{EMPLOYMENT_LABELS[t]}</label>)}{remove}
      </div>);
    case "months": return (
      <div className={box}><b>Months</b>
        {MONTHS.map((m, i) => <button key={m} type="button" className={`rounded-full border px-2 py-0.5 text-[12px] ${c.value.includes(i + 1) ? "border-accent bg-sel font-semibold text-brand-2" : "border-line"}`} onClick={() => onChange({ ...c, value: toggle(c.value, i + 1).sort((a, b) => a - b) })}>{m}</button>)}{remove}
      </div>);
  }
}
