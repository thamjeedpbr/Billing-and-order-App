"use client";
import type { PaymentMethodOption } from "@/lib/payments/account-fit";
import { branchRepick, payChoices } from "@/lib/payments/branch-accounts";
import { useCallback, useEffect, useState, useTransition } from "react";
import { createPortal } from "react-dom";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { salaryDueList, paySalaryDue } from "@/lib/services/payroll-actions";
import type { SalaryDueRow } from "@/lib/services/payroll";
import { Alert, Badge, Button, Choice, Field, Input, Select } from "@/components/ui";
import { Modal } from "@/components/ui/Modal";
import { toast } from "@/components/ui/toast";
import { fmtDate, num2 } from "@/lib/format";
import { useTimeZone } from "@/components/phone/CountryContext";
import { localDay } from "@/lib/dates";
import { BASIS_LABELS } from "@/lib/hrm-labels";

type Opt = { id: number; name: string };
type Method = Opt & { kind?: string; defaultAccountId?: number | null; branches?: PaymentMethodOption["branches"] };
export type SalaryPayOptions = { methods: Method[]; accounts: Opt[]; locations: Opt[]; defaultLocationId: number | null; sym: string };

const perDay = (b: string) => b === "daily" || b === "hourly";
const monthName = (from: string, to: string) => from.endsWith("-01") && from.slice(0, 7) === to.slice(0, 7)
  ? new Date(`${from}T00:00:00Z`).toLocaleDateString("en-GB", { month: "long", year: "numeric", timeZone: "UTC" }) : null;

/**
 * docs/32 H2 — Salary due (docs/mockups/hrm-salary-due.html): everyone with pay set, when they were last paid and up
 * to which day, what is due from then to today, and Pay. Paying is a one-person payroll run, approved and paid at once.
 */
export function SalaryDue({ opts, onPaid }: { opts: SalaryPayOptions; onPaid?: () => void }) {
  const tz = useTimeZone();
  const router = useRouter();
  const [rows, setRows] = useState<SalaryDueRow[] | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [paying, setPaying] = useState<SalaryDueRow | null>(null);
  const load = useCallback(() => { salaryDueList().then(setRows, (e: unknown) => setErr(e instanceof Error ? e.message : "Could not load salaries")); }, []);
  useEffect(load, [load]);
  const today = localDay(new Date(), tz);

  if (err) return <Alert>{err}</Alert>;
  if (!rows) return <p className="py-3 text-[13px] text-ink-soft">Working out who is due…</p>;
  if (!rows.length) return <p className="py-2 text-[13px] text-ink-soft">Nobody has pay set yet — set it on their page under <Link href="/staff" className="font-semibold text-accent hover:underline">Staff</Link>, then their salary shows here.</p>;
  return (
    <div>
      <div className="overflow-x-auto"><table className="dt">
        <thead><tr><th>Staff member</th><th>Pay</th><th>Last paid</th><th>Due for</th><th className="text-right">To pay</th><th /></tr></thead>
        <tbody>{rows.map((r) => (
          <tr key={r.userId}>
            <td><div className="font-medium">{r.name}</div>{r.designation && <div className="text-[11.5px] text-ink-soft">{r.designation}</div>}</td>
            <td className="whitespace-nowrap tabular-nums">{num2(r.rate)} {BASIS_LABELS[r.basis]}</td>
            <td className="whitespace-nowrap">{r.lastPaidOn ? fmtDate(r.lastPaidOn, tz) : <span className="text-ink-soft">never</span>}
              {r.paidUpTo && <div className="text-[11.5px] text-ink-soft">up to {fmtDate(r.paidUpTo, tz)}{r.draftRunNo ? ` · in draft ${r.draftRunNo}` : ""}</div>}</td>
            {r.due ? <>
              <td className="whitespace-nowrap">{monthName(r.due.from, r.due.to) ?? `${fmtDate(r.due.from, tz)} – ${fmtDate(r.due.to, tz)}`}
                <div className="text-[11.5px] text-ink-soft">{perDay(r.basis) ? `${Number(r.due.units)} ${r.basis === "hourly" ? "hours" : "days"}` : r.due.early ? `ends ${fmtDate(r.due.to, tz)}` : `${Number(r.due.units)} days`}{Number(r.due.advance) > 0 ? ` · advance − ${num2(r.due.advance)}` : ""}</div></td>
              <td className="text-right font-semibold tabular-nums">{num2(r.due.net)}</td>
              <td className="text-right"><Button type="button" variant={r.due.early ? "secondary" : "primary"} className="!h-8" onClick={() => setPaying(r)}>{r.due.early ? "Pay early" : "Pay"}</Button></td>
            </> : <>
              <td colSpan={2} className="text-ink-soft">{r.paidUpTo && r.paidUpTo >= today ? `Paid up to ${fmtDate(r.paidUpTo, tz)}` : "Nothing due"}</td>
              <td className="text-right"><Badge tone="blue">paid</Badge></td>
            </>}
          </tr>
        ))}</tbody>
      </table></div>
      <p className="mt-2 text-[12px] text-ink-soft">Allowances, deductions and advances are worked out as in a payroll run, and it shows on their payslips and in Payroll. Someone without pay set isn’t listed.</p>
      {paying && createPortal(<PayModal row={paying} opts={opts} today={today} onClose={() => setPaying(null)}
        onPaid={(msg) => { setPaying(null); toast(msg); load(); router.refresh(); onPaid?.(); }} />, document.body)}
    </div>
  );
}

function PayModal({ row, opts, today, onClose, onPaid }: { row: SalaryDueRow; opts: SalaryPayOptions; today: string; onClose: () => void; onPaid: (msg: string) => void }) {
  const tz = useTimeZone();
  const due = row.due!;
  const [pending, start] = useTransition();
  const [err, setErr] = useState<{ message: string; fieldErrors?: Record<string, string[]> } | null>(null);
  const [locationId, setLocationId] = useState(String(opts.defaultLocationId ?? ""));
  const choices = payChoices(opts.methods, opts.accounts, Number(locationId) || null); // a branch's own payment accounts
  const methods = choices.methods.filter((m) => m.kind !== "credit");
  const [method, setMethod] = useState<Method | null>(methods.find((m) => m.defaultAccountId) ?? methods[0] ?? null);
  const [accountId, setAccountId] = useState(method?.defaultAccountId ? String(method.defaultAccountId) : "");
  const [to, setTo] = useState(due.to);
  const [units, setUnits] = useState(perDay(row.basis) ? String(Number(due.units)) : "");
  const [advance, setAdvance] = useState(String(Number(due.advance)));
  const fe = (k: string) => err?.fieldErrors?.[k];
  // an estimate while typing; the server works it out exactly
  const gross = Number(due.gross), per = perDay(row.basis) && Number(due.units) ? gross / Number(due.units) : null;
  const estGross = per != null && units !== "" ? per * Number(units) : gross;
  const est = Math.max(0, estGross - Number(due.deductions) - Number(advance || 0));
  const changed = to !== due.to || (per != null && units !== String(Number(due.units)));
  function submit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const fd = new FormData(e.currentTarget); const g = (k: string) => String(fd.get(k) ?? "");
    start(async () => {
      const r = await paySalaryDue({ userId: row.userId, periodFrom: due.from, periodTo: to, units: per != null ? units : "", advance, paymentMethodId: method?.id ?? "", accountId,
        paidOn: g("paidOn"), locationId: g("locationId"), referenceNo: g("referenceNo") } as never);
      if (r.ok) onPaid(`${row.name} paid ${opts.sym}${num2(r.data.paid)}${r.data.docNo ? ` · ${r.data.docNo}` : ""}`); else setErr(r.error);
    });
  }
  return (
    <Modal title={`Pay ${row.name}`} onClose={onClose} width="w-[520px]" top>
      <form onSubmit={submit} className="flex flex-col gap-3 p-4">
        {err && <Alert>{err.message}</Alert>}
        <div className="rounded-[10px] border border-accent/25 bg-brand-soft px-4 py-3">
          <div className="text-[13px] text-ink-soft">{changed ? "About" : "Paid now"}</div>
          <div className="text-[26px] font-semibold tabular-nums text-brand">{opts.sym}{num2(changed ? est : Number(advance) === Number(due.advance) ? due.net : est)}</div>
          <div className="text-[12.5px] text-ink-soft">{changed ? "Worked out exactly when you pay" : due.parts.filter((p) => p.type !== "advance").map((p) => `${p.name} ${num2(p.amount)}`).join(" · ")}</div>
        </div>
        <div className="grid grid-cols-2 gap-3">
          <Field label="From"><Input type="date" value={due.from} disabled /></Field>
          <Field label="Up to" error={fe("periodTo")}><Input type="date" value={to} min={due.from} onChange={(e) => setTo(e.target.value)} /></Field>
          {per != null && <Field label={row.basis === "hourly" ? "Hours worked" : "Days worked"} error={fe("units")} hint="Fewer if they missed some"><Input type="number" step="any" min={0} value={units} onChange={(e) => setUnits(e.target.value)} autoFocus /></Field>}
          <Field label={`Advance set off (${opts.sym})`} error={fe("advance")} hint="0 = take none back"><Input type="number" step="any" min={0} value={advance} onChange={(e) => setAdvance(e.target.value)} /></Field>
        </div>
        <Field label="Paid by" error={fe("paymentMethodId")}>
          <div className="grid grid-cols-3 gap-2">{methods.slice(0, 6).map((m) => <Choice key={m.id} on={method?.id === m.id} onClick={() => { setMethod(m); setAccountId(m.defaultAccountId ? String(m.defaultAccountId) : ""); }} className="!h-9">{m.name}</Choice>)}</div>
        </Field>
        <div className="grid grid-cols-2 gap-3">
          {choices.accounts.length > 0 && <Field label="Paid from"><Select value={accountId} onChange={(e) => setAccountId(e.target.value)}><option value="">Usual account</option>{choices.accounts.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}</Select></Field>}
          <Field label="Date" error={fe("paidOn")}><Input type="date" name="paidOn" defaultValue={today} /></Field>
          {opts.locations.length > 1 && <Field label="Location"><Select name="locationId" value={locationId} onChange={(e) => {
            setLocationId(e.target.value);
            const next = branchRepick(payChoices(opts.methods, opts.accounts, Number(e.target.value) || null).methods.filter((m) => m.kind !== "credit"), method?.id);
            if (next) { setMethod(next.method); setAccountId(next.accountId ? String(next.accountId) : ""); }
          }}>{opts.locations.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}</Select></Field>}
          <Field label="Reference"><Input name="referenceNo" placeholder="optional" /></Field>
        </div>
        <p className="text-[12px] text-ink-soft">Posts a salary expense for {row.name} ({fmtDate(due.from, tz)} – {fmtDate(to, tz)}), sets off the advance, pays the rest and adds a payslip.</p>
        <div className="flex justify-end gap-2"><Button type="button" variant="secondary" onClick={onClose}>Cancel</Button><Button type="submit" disabled={pending || !method}>{pending ? "Paying…" : "Pay"}</Button></div>
      </form>
    </Modal>
  );
}

/** Expenses list: a Salary due button that opens the same list. */
export function SalaryDueButton({ opts }: { opts: SalaryPayOptions }) {
  const [open, setOpen] = useState(false);
  return <>
    <Button type="button" variant="secondary" onClick={() => setOpen(true)}>Salary due</Button>
    {open && <Modal title="Salary due" onClose={() => setOpen(false)} width="w-[880px]"><div className="p-4"><SalaryDue opts={opts} /></div></Modal>}
  </>;
}
