"use client";
import { useMessages } from "@/components/messages/MessageTemplates";
import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { saveStaffPay, removeStaffPay, saveStaffPayItem, removeStaffPayItem, saveStaffBenefit, removeStaffBenefit, useStaffBenefit as giveStaffBenefit } from "@/lib/services/payroll-actions";
import { Alert, Badge, Button, Card, Checkbox, Field, Input, Select, Textarea } from "@/components/ui";
import { Modal } from "@/components/ui/Modal";
import { toast } from "@/components/ui/toast";
import { useConfirm } from "@/components/ui/useConfirm";
import { fmtDate, num2 } from "@/lib/format";
import { useTimeZone } from "@/components/phone/CountryContext";
import { BASIS_LABELS, BASIS_NAMES, CYCLE_LABELS } from "@/lib/hrm-labels";
import type { PayBasis, PayCycle, DayRule, BenefitKind } from "@/lib/db/schema";
import type { FeeOptions } from "./PapersPanel";
import { plainSigns } from "@/lib/currency-signs";

export type PayRowView = {
  id: number; effectiveFrom: string; basis: PayBasis; rate: string; payCycle: PayCycle; hoursPerDay: string; dayRule: DayRule;
  overtimeRate: string | null; advanceRecovery: string | null; salaryCategoryId: number | null; category: string | null; notes: string | null;
};
export type PayItemView = { id: number; kind: "earning" | "deduction"; name: string; amount: string; startsOn: string | null; endsOn: string | null; active: boolean };
export type BenefitView = {
  id: number; benefitTypeId: number; type: string; kind: BenefitKind; calc: "fixed" | "percent_of_basic"; everyMonths: number | null; amount: string | null;
  provider: string | null; policyNo: string | null; coverAmount: string | null; startsOn: string | null; endsOn: string | null; nextDueOn: string | null;
  active: boolean; notes: string | null; lastUsedOn: string | null;
};
export type PayslipView = { id: number; runId: number; runNo: string; periodFrom: string; periodTo: string; gross: string; net: string; status: string };
export type BenefitTypeView = { id: number; name: string; kind: BenefitKind; calc: "fixed" | "percent_of_basic"; everyMonths: number | null; remindDays: number };

const PICK: Record<PayBasis, string> = { hourly: "by the hour", daily: "by the day", weekly: "by the week", monthly: "a month", yearly: "a year" };
const days = (from: string, to: string) => Math.round((Date.parse(to) - Date.parse(from)) / 86_400_000);
const btn = "rounded px-2 py-1 text-[12px] font-semibold text-brand hover:bg-sel";
const btnRed = "rounded px-2 py-1 text-[12px] font-semibold text-accent-2 hover:bg-sel";
const fx = (v: string | null | undefined) => (v == null || v === "" ? "" : String(Number(v)));

/** docs/32 §5, §7 — one person's pay: what they get now and since when, benefits, fixed extras / deductions, advance owed, payslips. */
export function PayPanel({ userId, name, mobile, today, sym, history, items, benefits, payslips, advance, categories, benefitTypes, fee, canEdit }: {
  userId: number; name: string; mobile: string | null; today: string; sym: string; history: PayRowView[]; items: PayItemView[]; benefits: BenefitView[];
  payslips: PayslipView[]; advance: string; categories: Array<{ id: number; name: string }>; benefitTypes: BenefitTypeView[]; fee: FeeOptions | null; canEdit: boolean;
}) {
  const tz = useTimeZone();
  const router = useRouter();
  const { ask, confirmDialog } = useConfirm();
  const [, start] = useTransition();
  const [modal, setModal] = useState<
    | { k: "pay"; row?: PayRowView } | { k: "history" } | { k: "item"; item?: PayItemView } | { k: "benefit"; b?: BenefitView } | { k: "use"; b: BenefitView } | null
  >(null);
  const sorted = [...history].sort((a, b) => b.effectiveFrom.localeCompare(a.effectiveFrom));
  const current = sorted.find((r) => r.effectiveFrom <= today) ?? null;
  const next = sorted.filter((r) => r.effectiveFrom > today).at(-1) ?? null;
  const before = current ? sorted[sorted.indexOf(current) + 1] : null;
  const m = (v: string | number | null | undefined) => `${sym}${num2(v)}`;
  const done = (msg: string) => { setModal(null); toast(msg); router.refresh(); };
  const removeItem = async (i: PayItemView) => {
    if (!(await ask({ title: `Remove ${i.name}?`, message: "Runs already approved keep it; new runs won't include it.", confirmLabel: "Remove", danger: true }))) return;
    start(async () => {
      const r = await removeStaffPayItem({ id: i.id });
      if (r.ok) done("Removed"); else toast(r.error.message, "error");
    });
  };
  const removeBenefit = async (b: BenefitView) => {
    if (!(await ask({ title: `Remove ${b.type}?`, message: "What was given or paid already stays in Expenses.", confirmLabel: "Remove", danger: true }))) return;
    start(async () => {
      const r = await removeStaffBenefit({ id: b.id });
      if (r.ok) done("Removed"); else toast(r.error.message, "error");
    });
  };

  const benefitState = (b: BenefitView) => {
    const on = b.kind === "cover" ? b.endsOn : b.kind === "entitlement" ? b.nextDueOn : null;
    if (!on) return null;
    const d = days(today, on), lead = benefitTypes.find((t) => t.id === b.benefitTypeId)?.remindDays ?? 30;
    const word = b.kind === "cover" ? (d < 0 ? `ended ${fmtDate(on, tz)}` : `ends ${fmtDate(on, tz)}`) : d < 0 ? `was due ${fmtDate(on, tz)}` : `due ${fmtDate(on, tz)}`;
    return d < 0 ? <Badge tone="red">{word}</Badge> : d <= lead ? <Badge tone="amber">{word}</Badge> : <span className="text-[12.5px] tabular-nums">{word}</span>;
  };
  const { fill } = useMessages();
  const whatsapp = (p: PayslipView) => {
    const text = fill("staff.payslip", { staff: name, period: `${fmtDate(p.periodFrom, tz)} – ${fmtDate(p.periodTo, tz)}`, run_no: p.runNo, gross: m(p.gross), net: m(p.net), deductions_line: "", advance_line: "" });
    const to = (mobile ?? "").replace(/\D/g, "");
    return `https://wa.me/${to}?text=${encodeURIComponent(plainSigns(text))}`;
  };
  const sub = "flex items-center justify-between gap-2 border-t border-line-soft bg-well px-3 py-1.5 text-[12.5px] font-semibold text-ink-soft";

  return (
    <Card className="flex flex-col gap-0 !p-0">
      <div className="flex items-center justify-between gap-2 px-3 py-2">
        <h2>Pay &amp; benefits</h2>
        <div className="flex gap-1">
          {sorted.length > 0 && <button className={btn} onClick={() => setModal({ k: "history" })}>Pay history ({sorted.length})</button>}
          {canEdit && <Button variant={current ? "secondary" : "primary"} onClick={() => setModal({ k: "pay" })}>{current ? "Change pay" : "Set pay"}</Button>}
        </div>
      </div>
      <div className="flex flex-wrap items-end gap-x-8 gap-y-2 px-3 pb-3">
        {current ? (
          <>
            <div><div className="text-[12px] text-ink-soft">{BASIS_NAMES[current.basis]}</div>
              <div className="text-[20px] font-semibold tabular-nums">{m(current.rate)} <span className="text-[13px] font-medium text-ink-soft">{BASIS_LABELS[current.basis]} · {CYCLE_LABELS[current.payCycle].toLowerCase()}</span></div></div>
            <div className="text-[13px]"><div className="text-[12px] text-ink-soft">Since</div><b>{fmtDate(current.effectiveFrom, tz)}</b>{before && <span className="text-ink-soft"> (was {num2(before.rate)} {BASIS_LABELS[before.basis]})</span>}</div>
          </>
        ) : <p className="text-[13px] text-ink-soft">No pay set yet — set what they are paid (by the hour, day, week, month or year) so payroll runs can pay them.</p>}
        <div className="text-[13px]"><div className="text-[12px] text-ink-soft">Advance owed</div><b className="tabular-nums">{m(advance)}</b>
          {current?.advanceRecovery && Number(advance) > 0 && <span className="text-ink-soft"> · set off up to {num2(current.advanceRecovery)} a pay</span>}</div>
        {next && <div className="text-[13px]"><Badge tone="blue">from {fmtDate(next.effectiveFrom, tz)}</Badge> <span className="tabular-nums">{num2(next.rate)} {BASIS_LABELS[next.basis]}</span></div>}
      </div>

      <div className={sub}><span>Benefits</span>{canEdit && benefitTypes.length > 0 && <button className={btn} onClick={() => setModal({ k: "benefit" })}>+ Add benefit</button>}</div>
      {benefits.length === 0 && <p className="px-3 py-2 text-[13px] text-ink-soft">None — allowances (housing, transport), a ticket home every two years, medical insurance…</p>}
      {benefits.map((b) => (
        <div key={b.id} className={`flex flex-wrap items-center gap-x-3 gap-y-1 border-t border-line-soft px-3 py-2 text-[13px] ${b.active ? "" : "opacity-60"}`}>
          <Badge tone={b.kind === "allowance" ? "blue" : "neutral"}>{b.kind === "allowance" ? "allowance" : b.kind === "cover" ? "cover" : `every ${b.everyMonths} months`}</Badge>
          <span className="font-medium">{b.type}</span>
          <span className="text-[12px] text-ink-soft">{[b.provider, b.policyNo, b.kind === "entitlement" && b.amount && `up to ${m(b.amount)}`, b.kind === "cover" && b.amount && `premium ${m(b.amount)}`, b.lastUsedOn && `last given ${fmtDate(b.lastUsedOn, tz)}`, !b.active && "stopped"].filter(Boolean).join(" · ")}</span>
          <span className="ml-auto tabular-nums">{b.kind === "allowance" ? (b.calc === "percent_of_basic" ? `${fx(b.amount)}% of basic` : `${m(b.amount)} a month`) : benefitState(b)}</span>
          {canEdit && <span className="flex">
            {b.kind !== "allowance" && b.active && <button className={btn} onClick={() => setModal({ k: "use", b })}>{b.kind === "cover" ? "Renew" : "Give now"}</button>}
            <button className={btn} onClick={() => setModal({ k: "benefit", b })}>Edit</button>
            <button className={btnRed} onClick={() => removeBenefit(b)}>Remove</button>
          </span>}
        </div>
      ))}

      <div className={sub}><span>Extras &amp; deductions every pay</span>{canEdit && <button className={btn} onClick={() => setModal({ k: "item" })}>+ Add</button>}</div>
      {items.length === 0 && <p className="px-3 py-2 text-[13px] text-ink-soft">None — e.g. a mess charge taken each month, or a bonus for three months.</p>}
      {items.map((i) => (
        <div key={i.id} className={`flex flex-wrap items-center gap-x-3 border-t border-line-soft px-3 py-2 text-[13px] ${i.active ? "" : "opacity-60"}`}>
          <Badge tone={i.kind === "deduction" ? "red" : "blue"}>{i.kind}</Badge><span className="font-medium">{i.name}</span>
          <span className="text-[12px] text-ink-soft">{[i.startsOn && `from ${fmtDate(i.startsOn, tz)}`, i.endsOn && `until ${fmtDate(i.endsOn, tz)}`, !i.active && "stopped"].filter(Boolean).join(" · ")}</span>
          <span className="ml-auto tabular-nums">{i.kind === "deduction" ? "− " : ""}{m(i.amount)}</span>
          {canEdit && <span className="flex"><button className={btn} onClick={() => setModal({ k: "item", item: i })}>Edit</button><button className={btnRed} onClick={() => removeItem(i)}>Remove</button></span>}
        </div>
      ))}

      {payslips.length > 0 && <>
        <div className={sub}><span>Payslips</span></div>
        <div className="overflow-x-auto"><table className="dt">
          <thead><tr><th>Period</th><th>Run</th><th className="text-right">Gross</th><th className="text-right">Net</th><th /><th /></tr></thead>
          <tbody>{payslips.map((p) => (
            <tr key={p.id}>
              <td className="whitespace-nowrap">{fmtDate(p.periodFrom, tz)} – {fmtDate(p.periodTo, tz)}</td>
              <td><Link href={`/staff/payroll/${p.runId}`} className="font-mono text-[12.5px] text-brand hover:underline">{p.runNo}</Link></td>
              <td className="text-right tabular-nums">{num2(p.gross)}</td><td className="text-right tabular-nums">{num2(p.net)}</td>
              <td>{p.status === "paid" ? <Badge tone="blue">paid</Badge> : <Badge tone="amber">approved</Badge>}</td>
              <td className="whitespace-nowrap text-right">
                <a className={btn} href={`/print/payslip/${p.id}`} target="_blank" rel="noreferrer">Payslip</a>
                {mobile && <a className={btn} href={whatsapp(p)} target="_blank" rel="noreferrer">WhatsApp</a>}
              </td>
            </tr>
          ))}</tbody>
        </table></div>
      </>}

      {confirmDialog}
      {modal?.k === "pay" && <PayModal userId={userId} name={name} sym={sym} today={today} last={current ?? sorted[0] ?? null} categories={categories} onClose={() => setModal(null)} onSaved={() => done("Pay saved")} />}
      {modal?.k === "history" && <HistoryModal rows={sorted} sym={sym} canEdit={canEdit} onClose={() => setModal(null)} onRemoved={() => done("Pay row removed")} />}
      {modal?.k === "item" && <ItemModal userId={userId} sym={sym} item={modal.item} onClose={() => setModal(null)} onSaved={() => done("Saved")} />}
      {modal?.k === "benefit" && <BenefitModal userId={userId} sym={sym} b={modal.b} types={benefitTypes} onClose={() => setModal(null)} onSaved={() => done("Benefit saved")} />}
      {modal?.k === "use" && <UseModal userId={userId} sym={sym} today={today} b={modal.b} fee={fee} onClose={() => setModal(null)} onSaved={() => done(modal.b.kind === "cover" ? "Renewed" : "Given — next due date moved on")} />}
    </Card>
  );
}

type Err = { message: string; fieldErrors?: Record<string, string[]> } | null;
const Footer = ({ onClose, pending, label }: { onClose: () => void; pending: boolean; label: string }) => (
  <div className="flex justify-end gap-2"><Button type="button" variant="secondary" onClick={onClose}>Cancel</Button><Button type="submit" disabled={pending}>{pending ? "Saving…" : label}</Button></div>
);

function PayModal({ userId, name, sym, today, last, categories, onClose, onSaved }: {
  userId: number; name: string; sym: string; today: string; last: PayRowView | null; categories: Array<{ id: number; name: string }>; onClose: () => void; onSaved: () => void;
}) {
  const [pending, start] = useTransition();
  const [err, setErr] = useState<Err>(null);
  const [basis, setBasis] = useState<PayBasis>(last?.basis ?? "monthly");
  const [cycle, setCycle] = useState<PayCycle>(last?.payCycle ?? "monthly");
  const fe = (k: string) => err?.fieldErrors?.[k];
  const pick = (b: PayBasis) => { setBasis(b); setCycle(b === "weekly" ? "weekly" : b === "yearly" ? "monthly" : cycle); };
  function submit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const fd = new FormData(e.currentTarget); const g = (k: string) => String(fd.get(k) ?? "");
    start(async () => {
      const r = await saveStaffPay({ userId, effectiveFrom: g("effectiveFrom"), basis, rate: g("rate"), payCycle: cycle, hoursPerDay: g("hoursPerDay"), dayRule: g("dayRule"),
        overtimeRate: g("overtimeRate"), advanceRecovery: g("advanceRecovery"), salaryCategoryId: g("salaryCategoryId"), notes: g("notes") } as never);
      if (r.ok) onSaved(); else setErr(r.error);
    });
  }
  return (
    <Modal title={`${last ? "Change pay" : "Set pay"} — ${name}`} onClose={onClose} width="w-[560px]">
      <form onSubmit={submit} className="flex flex-col gap-3 p-4">
        {err && <Alert>{err.message}</Alert>}
        <Field label="Pay is">
          <div className="flex flex-wrap gap-1">{(["hourly", "daily", "weekly", "monthly", "yearly"] as const).map((b) => (
            <button type="button" key={b} onClick={() => pick(b)} className={`rounded-md border px-3 py-1.5 text-[13px] font-medium ${basis === b ? "border-brand bg-brand text-white" : "border-line bg-white text-ink-soft hover:bg-sel"}`}>{PICK[b]}</button>
          ))}</div>
        </Field>
        <div className="grid grid-cols-2 gap-3">
          <Field label={`Pay ${BASIS_LABELS[basis]} (${sym})`} required error={fe("rate")}><Input name="rate" type="number" step="any" min={0} defaultValue={fx(last?.rate)} autoFocus /></Field>
          <Field label="From" required error={fe("effectiveFrom")} hint="Runs before this date keep the old pay"><Input name="effectiveFrom" type="date" defaultValue={last ? `${today.slice(0, 7)}-01` : today} /></Field>
          <Field label="Paid every" error={fe("payCycle")}>
            <Select value={cycle} onChange={(e) => setCycle(e.target.value as PayCycle)}>{(["weekly", "fortnightly", "monthly", "yearly"] as const).map((c) => <option key={c} value={c}>{CYCLE_LABELS[c]}</option>)}</Select>
          </Field>
          <Field label="Expense head" hint="Blank = Salaries & wages"><Select name="salaryCategoryId" defaultValue={last?.salaryCategoryId ?? ""}><option value="">Salaries &amp; wages</option>{categories.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</Select></Field>
          <Field label="Hours in a day" error={fe("hoursPerDay")} hint="For hourly pay and overtime"><Input name="hoursPerDay" type="number" step="any" min={1} max={24} defaultValue={fx(last?.hoursPerDay) || "8"} /></Field>
          <Field label="A month's day is" hint="For joiners, leavers and unpaid days"><Select name="dayRule" defaultValue={last?.dayRule ?? "calendar"}><option value="calendar">The month&apos;s real days</option><option value="fixed_30">Always 1/30 of the month</option></Select></Field>
          <Field label={`Overtime an hour (${sym})`} error={fe("overtimeRate")} hint="Blank = 1.5 × their hour rate"><Input name="overtimeRate" type="number" step="any" min={0} defaultValue={fx(last?.overtimeRate)} /></Field>
          <Field label={`Set off advances, at most a pay (${sym})`} error={fe("advanceRecovery")} hint="Blank = all they owe"><Input name="advanceRecovery" type="number" step="any" min={0} defaultValue={fx(last?.advanceRecovery)} /></Field>
        </div>
        <Field label="Notes"><Textarea name="notes" rows={2} /></Field>
        <p className="text-[12px] text-ink-soft">A run across the change pays each part at its own rate. The same From date again corrects that row.</p>
        <Footer onClose={onClose} pending={pending} label="Save" />
      </form>
    </Modal>
  );
}

function HistoryModal({ rows, sym, canEdit, onClose, onRemoved }: { rows: PayRowView[]; sym: string; canEdit: boolean; onClose: () => void; onRemoved: () => void }) {
  const tz = useTimeZone();
  const { ask, confirmDialog } = useConfirm();
  const [, start] = useTransition();
  const remove = async (r: PayRowView) => {
    if (!(await ask({ title: "Remove this pay row?", message: "Use this for one entered by mistake. Runs already approved keep what they paid.", confirmLabel: "Remove", danger: true }))) return;
    start(async () => {
      const x = await removeStaffPay({ id: r.id });
      if (x.ok) onRemoved(); else toast(x.error.message, "error");
    });
  };
  return (
    <Modal title="Pay history" onClose={onClose} width="w-[620px]">
      <div className="p-4"><table className="dt">
        <thead><tr><th>From</th><th>Pay</th><th>Paid every</th><th>Head</th><th /></tr></thead>
        <tbody>{rows.map((r) => (
          <tr key={r.id}><td className="whitespace-nowrap">{fmtDate(r.effectiveFrom, tz)}</td><td className="tabular-nums">{sym}{num2(r.rate)} {BASIS_LABELS[r.basis]}</td><td>{CYCLE_LABELS[r.payCycle]}</td><td>{r.category ?? "Salaries & wages"}</td>
            <td className="text-right">{canEdit && <button className={btnRed} onClick={() => remove(r)}>Remove</button>}</td></tr>
        ))}</tbody>
      </table></div>
      {confirmDialog}
    </Modal>
  );
}

function ItemModal({ userId, sym, item, onClose, onSaved }: { userId: number; sym: string; item?: PayItemView; onClose: () => void; onSaved: () => void }) {
  const [pending, start] = useTransition();
  const [err, setErr] = useState<Err>(null);
  const [active, setActive] = useState(item?.active ?? true);
  const fe = (k: string) => err?.fieldErrors?.[k];
  function submit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const fd = new FormData(e.currentTarget); const g = (k: string) => String(fd.get(k) ?? "");
    start(async () => {
      const r = await saveStaffPayItem({ id: item?.id ?? null, userId, kind: g("kind"), name: g("name"), amount: g("amount"), startsOn: g("startsOn"), endsOn: g("endsOn"), active } as never);
      if (r.ok) onSaved(); else setErr(r.error);
    });
  }
  return (
    <Modal title={item ? `Edit ${item.name}` : "Add an extra or deduction"} onClose={onClose} width="w-[520px]">
      <form onSubmit={submit} className="flex flex-col gap-3 p-4">
        {err && <Alert>{err.message}</Alert>}
        <div className="grid grid-cols-2 gap-3">
          <Field label="It is"><Select name="kind" defaultValue={item?.kind ?? "deduction"}><option value="deduction">Taken from pay (deduction)</option><option value="earning">Added to pay (earning)</option></Select></Field>
          <Field label="Name" required error={fe("name")}><Input name="name" defaultValue={item?.name ?? ""} placeholder="Mess charge" autoFocus /></Field>
          <Field label={`Amount each pay (${sym})`} required error={fe("amount")}><Input name="amount" type="number" step="any" min={0} defaultValue={fx(item?.amount)} /></Field>
          <span />
          <Field label="From" hint="Blank = from now on"><Input name="startsOn" type="date" defaultValue={item?.startsOn ?? ""} /></Field>
          <Field label="Until" error={fe("endsOn")} hint="Blank = no end"><Input name="endsOn" type="date" defaultValue={item?.endsOn ?? ""} /></Field>
        </div>
        <Checkbox label="Active" checked={active} onChange={(e) => setActive(e.target.checked)} />
        <Footer onClose={onClose} pending={pending} label="Save" />
      </form>
    </Modal>
  );
}

function BenefitModal({ userId, sym, b, types, onClose, onSaved }: { userId: number; sym: string; b?: BenefitView; types: BenefitTypeView[]; onClose: () => void; onSaved: () => void }) {
  const [pending, start] = useTransition();
  const [err, setErr] = useState<Err>(null);
  const [typeId, setTypeId] = useState<number | "">(b?.benefitTypeId ?? "");
  const [active, setActive] = useState(b?.active ?? true);
  const t = types.find((x) => x.id === typeId);
  const fe = (k: string) => err?.fieldErrors?.[k];
  function submit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const fd = new FormData(e.currentTarget); const g = (k: string) => String(fd.get(k) ?? "");
    start(async () => {
      const r = await saveStaffBenefit({ id: b?.id ?? null, userId, benefitTypeId: typeId, amount: g("amount"), provider: g("provider"), policyNo: g("policyNo"), coverAmount: g("coverAmount"),
        startsOn: g("startsOn"), endsOn: g("endsOn"), nextDueOn: g("nextDueOn"), active, notes: g("notes") } as never);
      if (r.ok) onSaved(); else setErr(r.error);
    });
  }
  return (
    <Modal title={b ? `Edit ${b.type}` : "Add a benefit"} onClose={onClose} width="w-[560px]">
      <form onSubmit={submit} className="flex flex-col gap-3 p-4">
        {err && <Alert>{err.message}</Alert>}
        <Field label="Benefit" required error={fe("benefitTypeId")}>
          <Select value={typeId} onChange={(e) => setTypeId(e.target.value ? Number(e.target.value) : "")} disabled={!!b} autoFocus={!b}>
            <option value="">Pick…</option>{types.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}
          </Select>
        </Field>
        {t?.kind === "allowance" && (
          <Field label={t.calc === "percent_of_basic" ? "Percent of basic pay" : `Amount a month (${sym})`} required error={fe("amount")} hint="Joiners and leavers get their share of the month">
            <Input name="amount" type="number" step="any" min={0} defaultValue={fx(b?.amount)} autoFocus={!!b} />
          </Field>
        )}
        {t?.kind === "entitlement" && (
          <div className="grid grid-cols-2 gap-3">
            <Field label={`Worth up to (${sym})`} error={fe("amount")} hint="Optional"><Input name="amount" type="number" step="any" min={0} defaultValue={fx(b?.amount)} /></Field>
            <Field label="Next due" error={fe("nextDueOn")} hint={`Blank = joining date + ${t.everyMonths ?? 12} months`}><Input name="nextDueOn" type="date" defaultValue={b?.nextDueOn ?? ""} /></Field>
          </div>
        )}
        {t?.kind === "cover" && (
          <div className="grid grid-cols-2 gap-3">
            <Field label="Provider"><Input name="provider" defaultValue={b?.provider ?? ""} placeholder="Bupa" /></Field>
            <Field label="Policy no."><Input name="policyNo" defaultValue={b?.policyNo ?? ""} className="font-mono" /></Field>
            <Field label="Starts"><Input name="startsOn" type="date" defaultValue={b?.startsOn ?? ""} /></Field>
            <Field label="Ends" required error={fe("endsOn")}><Input name="endsOn" type="date" defaultValue={b?.endsOn ?? ""} /></Field>
            <Field label={`Premium (${sym})`} error={fe("amount")} hint="Optional"><Input name="amount" type="number" step="any" min={0} defaultValue={fx(b?.amount)} /></Field>
            <Field label={`Cover amount (${sym})`} error={fe("coverAmount")} hint="Optional"><Input name="coverAmount" type="number" step="any" min={0} defaultValue={fx(b?.coverAmount)} /></Field>
          </div>
        )}
        {t && <Field label="Notes"><Textarea name="notes" rows={2} defaultValue={b?.notes ?? ""} /></Field>}
        {b && <Checkbox label="Active (untick to stop it)" checked={active} onChange={(e) => setActive(e.target.checked)} />}
        <Footer onClose={onClose} pending={pending} label="Save" />
      </form>
    </Modal>
  );
}

function UseModal({ userId, sym, today, b, fee, onClose, onSaved }: { userId: number; sym: string; today: string; b: BenefitView; fee: FeeOptions | null; onClose: () => void; onSaved: () => void }) {
  const [pending, start] = useTransition();
  const [err, setErr] = useState<Err>(null);
  const methods = fee?.methods.filter((x) => x.kind !== "credit") ?? [];
  const [paid, setPaid] = useState(methods.length > 0);
  const fe = (k: string) => err?.fieldErrors?.[k];
  const cover = b.kind === "cover";
  function submit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const fd = new FormData(e.currentTarget); const g = (k: string) => String(fd.get(k) ?? "");
    start(async () => {
      const r = await giveStaffBenefit({ staffBenefitId: b.id, userId, usedOn: g("usedOn"), amount: g("amount"), notes: g("notes"),
        pay: paid && fee ? { paymentMethodId: g("paymentMethodId"), accountId: g("accountId"), locationId: g("locationId") } : null,
        renew: cover ? { startsOn: g("startsOn"), endsOn: g("endsOn") } : null } as never);
      if (r.ok) onSaved(); else setErr(r.error);
    });
  }
  return (
    <Modal title={cover ? `Renew ${b.type}` : `Give ${b.type}`} onClose={onClose} width="w-[540px]">
      <form onSubmit={submit} className="flex flex-col gap-3 p-4">
        {err && <Alert>{err.message}</Alert>}
        <div className="grid grid-cols-2 gap-3">
          <Field label={cover ? "Renewed on" : "Given on"} required error={fe("usedOn")}><Input name="usedOn" type="date" defaultValue={today} /></Field>
          <Field label={`${cover ? "Premium" : "Cost"} (${sym})`} error={fe("amount")} hint="Blank = no cost to record"><Input name="amount" type="number" step="any" min={0} defaultValue={fx(b.amount)} autoFocus /></Field>
          {cover && <>
            <Field label="New start"><Input name="startsOn" type="date" defaultValue={b.endsOn ?? today} /></Field>
            <Field label="New end" required error={fe("endsOn") ?? fe("renew")}><Input name="endsOn" type="date" /></Field>
          </>}
        </div>
        {!cover && <p className="text-[12px] text-ink-soft">The next one falls due {b.everyMonths ?? 12} months after this date.</p>}
        {fee && methods.length > 0 && (
          <div className="rounded-md border border-line-soft p-3">
            <Checkbox label="We paid for it now (recorded as an expense for them)" checked={paid} onChange={(e) => setPaid(e.target.checked)} />
            {paid && (
              <div className="mt-2 grid grid-cols-2 gap-3">
                <Field label="Paid by" required error={fe("pay")}><Select name="paymentMethodId" defaultValue={methods[0]?.id}>{methods.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}</Select></Field>
                <Field label="From account" hint="Blank = the method's own"><Select name="accountId" defaultValue=""><option value="">—</option>{fee.accounts.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}</Select></Field>
                {fee.locations.length > 1 && <Field label="Location"><Select name="locationId" defaultValue={fee.defaultLocationId ?? ""}>{fee.locations.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}</Select></Field>}
              </div>
            )}
          </div>
        )}
        <Field label="Notes"><Textarea name="notes" rows={2} placeholder={cover ? "" : "Riyadh → Kochi, 12 Jan"} /></Field>
        <Footer onClose={onClose} pending={pending} label={cover ? "Renew" : "Save"} />
      </form>
    </Modal>
  );
}
