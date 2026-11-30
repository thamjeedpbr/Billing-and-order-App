"use client";
import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import type { DeductionCondition, DeductionMethod, DeductionRounding, DeductionSlab } from "@/lib/db/schema/hrm";
import { saveStarterRule, setStarterRuleActive } from "@/lib/services/deduction-starters";
import { baseText, condText, figuresInput, figuresOf, RuleFigures, type Figures } from "@/components/hrm/DeductionRules";
import { Alert, Button, Field, Input, Select } from "@/components/ui";
import { Modal } from "@/components/ui/Modal";
import { toast } from "@/components/ui/toast";
import { num2 } from "@/lib/format";

/** docs/32 §7.6 — Super admin › Payroll rules: one country's starter rules, with New / Edit / Retire. */

export type StarterRow = {
  id: number; countryCode: string; key: string; name: string; shortName: string | null; baseParts: string[]; method: DeductionMethod;
  employeePct: string; employerPct: string; employeeFixed: string; employerFixed: string; slabs: DeductionSlab[];
  baseMin: string | null; baseMax: string | null; rounding: DeductionRounding; conditions: DeductionCondition[];
  payableName: string; employerHeadName: string | null; dueDay: number; onWhenLoaded: boolean; isActive: boolean;
};
type Country = { code: string; name: string };
const n = (v: string | number | null | undefined) => Number(v ?? 0);
const pctText = (v: string | number) => `${Number(v).toLocaleString("en-US", { maximumFractionDigits: 4 })}%`;

export function StarterRulesView({ rows, country, countries, sym }: { rows: StarterRow[]; country: string; countries: Country[]; sym: string }) {
  const router = useRouter();
  const [edit, setEdit] = useState<StarterRow | "new" | null>(null);
  const [pending, start] = useTransition();
  const money = (v: string | number) => `${sym}${num2(v)}`;
  const retire = (r: StarterRow) => start(async () => {
    const res = await setStarterRuleActive({ id: r.id, active: !r.isActive });
    if (res.ok) { toast(r.isActive ? `${r.name} retired — new businesses won't get it` : `${r.name} is back`); router.refresh(); } else toast(res.error.message, "error");
  });
  return (
    <>
      <div className="flex justify-end px-3.5 py-2.5"><Button onClick={() => setEdit("new")}>+ New rule</Button></div>
      {rows.length > 0 && <div className="overflow-x-auto">
        <table className="dt">
          <thead><tr><th>Rule</th><th>Worked out on</th><th className="text-right">Taken from salary</th><th className="text-right">Business pays on top</th><th>Limits and who it applies to</th><th>Owed on</th><th>Due</th><th /></tr></thead>
          <tbody>{rows.map((r) => {
            const limits = [
              r.baseMin && r.baseMax ? `Base ${money(r.baseMin)} – ${money(r.baseMax)}` : r.baseMax ? `Base up to ${money(r.baseMax)}` : r.baseMin ? `Base at least ${money(r.baseMin)}` : null,
              ...r.conditions.map((c) => condText(c, [])),
            ].filter(Boolean) as string[];
            const take = r.method === "percent" ? (n(r.employeePct) ? pctText(r.employeePct) : null) : r.method === "fixed" ? (n(r.employeeFixed) ? `${money(r.employeeFixed)} fixed` : null) : "Slab";
            const top = r.method === "percent" ? (n(r.employerPct) ? pctText(r.employerPct) : null) : n(r.employerFixed) ? `${money(r.employerFixed)} fixed` : null;
            return (
              <tr key={r.id} className={r.isActive ? "" : "text-ink-soft"}>
                <td><button className="text-left font-semibold text-ink hover:text-accent-2" onClick={() => setEdit(r)}>{r.name}{r.shortName && r.shortName !== r.name ? ` (${r.shortName})` : ""}</button>
                  <span className="block text-[12px] text-ink-soft">{r.key}{r.onWhenLoaded ? "" : " · loaded turned off"}{r.isActive ? "" : " · retired"}</span></td>
                <td>{r.method === "fixed" ? "—" : baseText(r.baseParts, [])}</td>
                <td className="text-right tabular-nums">{take ?? <span className="text-ink-soft">—</span>}</td>
                <td className="text-right tabular-nums">{top ?? <span className="text-ink-soft">—</span>}</td>
                <td>{limits[0] ?? "Everyone"}{limits.length > 1 && <span className="block text-[12px] text-ink-soft">{limits.slice(1).join(" · ")}</span>}</td>
                <td>{r.payableName}{r.employerHeadName && <span className="block text-[12px] text-ink-soft">share: {r.employerHeadName}</span>}</td>
                <td>{r.dueDay}th</td>
                <td><button className="rounded px-2 py-1 text-[12px] font-semibold text-accent-2 hover:bg-sel" disabled={pending} onClick={() => retire(r)}>{r.isActive ? "Retire" : "Bring back"}</button></td>
              </tr>
            );
          })}</tbody>
        </table>
      </div>}
      {edit && <StarterModal rule={edit === "new" ? null : edit} country={country} countries={countries} sym={sym} onClose={() => setEdit(null)} />}
    </>
  );
}

type Form = Figures & { countryCode: string; key: string; name: string; shortName: string; payableName: string; employerHeadName: string; dueDay: string; onWhenLoaded: boolean };

function StarterModal({ rule, country, countries, sym, onClose }: { rule: StarterRow | null; country: string; countries: Country[]; sym: string; onClose: () => void }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [err, setErr] = useState<{ message: string; fieldErrors?: Record<string, string[]> } | null>(null);
  const [f, setF] = useState<Form>(() => ({
    ...figuresOf(rule), countryCode: rule?.countryCode ?? country, key: rule?.key ?? "", name: rule?.name ?? "", shortName: rule?.shortName ?? "",
    payableName: rule?.payableName ?? "", employerHeadName: rule?.employerHeadName ?? "", dueDay: String(rule?.dueDay ?? 15), onWhenLoaded: rule?.onWhenLoaded ?? true,
  }));
  const [words, setWords] = useState("");
  const up = (p: Partial<Form>) => setF((x) => ({ ...x, ...p }));
  const fe = (k: string) => err?.fieldErrors?.[k];
  const short = f.shortName.trim() || f.name.trim() || "Rule";
  const pays = f.method === "percent" ? n(f.employerPct) > 0 : n(f.employerFixed) > 0;
  const named = f.baseParts.filter((p) => p.startsWith("named:"));
  const addNamed = () => {
    const w = words.split(/[,|]/).map((x) => x.trim().toLowerCase()).filter(Boolean).join("|");
    if (!w) return;
    up({ baseParts: [...f.baseParts.filter((p) => p !== `named:${w}`), `named:${w}`] }); setWords("");
  };
  const save = (e: React.FormEvent) => {
    e.preventDefault();
    start(async () => {
      const res = await saveStarterRule({
        id: rule?.id ?? null, countryCode: f.countryCode, key: f.key, name: f.name, shortName: f.shortName, ...figuresInput(f),
        payableName: f.payableName, employerHeadName: f.employerHeadName, dueDay: f.dueDay, onWhenLoaded: f.onWhenLoaded,
      } as never);
      if (res.ok) {
        toast(`${f.name} saved — businesses get it on their next load`); onClose();
        router.push(`/admin/payroll-rules?country=${f.countryCode}`); router.refresh();
      } else setErr(res.error);
    });
  };
  return (
    <Modal title={rule ? `Edit ${rule.name}` : "New standard rule"} onClose={onClose} width="w-[640px]">
      <form onSubmit={save} className="flex max-h-[80vh] flex-col">
        <div className="flex flex-col gap-3 overflow-y-auto p-4">
          {err && <Alert>{err.message}</Alert>}
          <div className="grid grid-cols-[minmax(0,1fr)_160px] gap-3">
            <Field label="Country" error={fe("countryCode")} required>
              <Select value={f.countryCode} onChange={(e) => up({ countryCode: e.target.value })}>
                {countries.map((c) => <option key={c.code} value={c.code}>{c.name}</option>)}
              </Select>
            </Field>
            <Field label="Key" hint={rule ? "can't change" : "never changes"} error={fe("key")} required>
              <Input value={f.key} disabled={!!rule} onChange={(e) => up({ key: e.target.value })} placeholder={`${f.countryCode.toLowerCase()}_lwf`} maxLength={40} />
            </Field>
          </div>
          <div className="grid grid-cols-[minmax(0,1fr)_140px] gap-3">
            <Field label="Name" error={fe("name")} required><Input value={f.name} onChange={(e) => up({ name: e.target.value })} autoFocus placeholder="e.g. Labour welfare fund" /></Field>
            <Field label="Short name" hint="for the payroll grid" error={fe("shortName")}><Input value={f.shortName} onChange={(e) => up({ shortName: e.target.value })} placeholder="LWF" maxLength={16} /></Field>
          </div>

          <RuleFigures f={f} up={up} fe={fe} sym={sym} short={short} locations={null} country={f.countryCode}
            baseOptions={[["basic", "Basic"], ...named.map((p): [string, string] => [p, `Allowance named “${p.slice(6).replace(/\|/g, " / ")}”`]), ["all_allowances", "All allowances"], ["overtime", "Overtime"], ["extras", "Extra earnings"]]}
            baseExtra={<div className="mt-1.5 flex items-center gap-2 text-[12.5px]">
              <span className="text-ink-soft">An allowance by name:</span>
              <input className="h-7 w-[220px] rounded-md border border-line bg-white px-2 text-[13px] focus:border-accent focus:outline-none" value={words} onChange={(e) => setWords(e.target.value)}
                onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); addNamed(); } }} placeholder="housing, hra, rent" />
              <button type="button" className="rounded px-2 py-1 text-[12px] font-semibold text-brand hover:bg-sel" onClick={addNamed}>+ Add</button>
              <span className="text-ink-soft">— the business&apos;s first allowance type with one of these words</span>
            </div>} />

          <div className="grid grid-cols-[minmax(0,1fr)_minmax(0,1fr)_120px] gap-3">
            <Field label="Owed on (account name)" error={fe("payableName")} required><Input value={f.payableName} onChange={(e) => up({ payableName: e.target.value })} placeholder={`${short} payable`} /></Field>
            {pays ? <Field label="Business share expense head" error={fe("employerHeadName")}><Input value={f.employerHeadName} onChange={(e) => up({ employerHeadName: e.target.value })} placeholder={`${short} — business share`} /></Field> : <div />}
            <Field label="Due by (day)" error={fe("dueDay")}><Input type="number" min={1} max={31} value={f.dueDay} onChange={(e) => up({ dueDay: e.target.value })} /></Field>
          </div>
          <p className="-mt-1 text-[12px] text-ink-soft">A business that has no account or head with these names gets new ones when it loads the rule.</p>
          <label className="flex items-center gap-2 text-[13.5px]"><input type="checkbox" checked={f.onWhenLoaded} onChange={(e) => up({ onWhenLoaded: e.target.checked })} /> Turned on when a business loads it</label>
        </div>
        <div className="flex items-center justify-end gap-2 border-t border-line-soft bg-well px-4 py-3">
          <Button type="button" variant="secondary" onClick={onClose}>Cancel</Button>
          <Button type="submit" disabled={pending}>{pending ? "Saving…" : "Save"}</Button>
        </div>
      </form>
    </Modal>
  );
}
