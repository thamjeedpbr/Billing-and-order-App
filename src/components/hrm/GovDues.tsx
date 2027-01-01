"use client";
import { payChoices } from "@/lib/payments/branch-accounts";
import { useEffect, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { loadDuesDetail, payGovernmentDues } from "@/lib/services/deduction-actions";
import { Alert, Button, Card, EmptyState, Field, Input, Select } from "@/components/ui";
import { Modal } from "@/components/ui/Modal";
import { toast } from "@/components/ui/toast";
import { fmtDate, num2 } from "@/lib/format";
import { useTimeZone } from "@/components/phone/CountryContext";
import type { DueRow } from "@/lib/services/deductions";

type PayOpts = { methods: Array<{ id: number; name: string; kind: string; defaultAccountId: number | null }>; accounts: Array<{ id: number; name: string }>; locations: Array<{ id: number; name: string }>; defaultLocationId: number | null };
type Err = { message: string; fieldErrors?: Record<string, string[]> } | null;
const monthName = (m: string) => new Date(`${m}-01T00:00:00Z`).toLocaleDateString("en-GB", { month: "short", year: "numeric", timeZone: "UTC" });

/** docs/32 §7.6 — Government dues: owed per rule per month, Pay (money out of the rule's payable account), Detail per person with a CSV. */
export function GovDues({ rows, totals, sym, today, pay }: { rows: DueRow[]; totals: { employee: string; employer: string; total: string; owed: string; late: number }; sym: string; today: string; pay: PayOpts | null }) {
  const tz = useTimeZone();
  const [paying, setPaying] = useState<DueRow | null>(null);
  const [detail, setDetail] = useState<DueRow | null>(null);
  if (!rows.length) return <EmptyState title="Nothing owed" hint="Deductions appear here once a payroll run with deduction rules is approved. Set the rules in HR settings › Deduction rules." />;
  return (
    <>
      {totals.late > 0 && <div className="mb-2"><Alert>{totals.late} {totals.late === 1 ? "month is" : "months are"} past the due date — pay them to avoid interest and penalties.</Alert></div>}
      <Card className="!p-0">
        <div className="overflow-x-auto"><table className="dt">
          <thead><tr><th>Month</th><th>Rule</th><th className="text-right">People</th><th className="text-right">From salaries</th><th className="text-right">Business share</th><th className="text-right">Total owed</th><th className="text-right">Paid</th><th>Due by</th><th /></tr></thead>
          <tbody>{rows.map((r) => {
            const owed = Number(r.owed);
            return (
              <tr key={`${r.ruleId}-${r.month}`}>
                <td className="whitespace-nowrap">{monthName(r.month)}</td>
                <td><b>{r.rule}</b>{r.ledger && <span className="block text-[12px] text-ink-soft">{r.ledger}</span>}</td>
                <td className="text-right tabular-nums">{r.people}</td>
                <td className="text-right tabular-nums">{num2(r.employee)}</td>
                <td className="text-right tabular-nums">{Number(r.employer) ? num2(r.employer) : "—"}</td>
                <td className="text-right font-semibold tabular-nums">{num2(r.total)}</td>
                <td className="text-right tabular-nums">{Number(r.paid) ? num2(r.paid) : "—"}</td>
                <td className={`whitespace-nowrap ${r.late ? "font-semibold text-stop" : ""}`}>{owed <= 0.005 ? <span className="text-ink-soft">paid</span> : <>{fmtDate(r.dueOn, tz)}{r.late ? " · late" : ""}</>}</td>
                <td className="whitespace-nowrap text-right">
                  {pay && owed > 0.005 && <button className="rounded px-2 py-1 text-[12px] font-semibold text-brand hover:bg-sel" onClick={() => setPaying(r)}>Pay {num2(r.owed)}</button>}
                  <button className="rounded px-2 py-1 text-[12px] font-semibold text-brand hover:bg-sel" onClick={() => setDetail(r)}>Detail</button>
                </td>
              </tr>
            );
          })}</tbody>
          <tfoot><tr className="bg-well font-semibold">
            <td colSpan={3} className="!pl-3">{sym}</td>
            <td className="text-right tabular-nums">{num2(totals.employee)}</td><td className="text-right tabular-nums">{num2(totals.employer)}</td><td className="text-right tabular-nums">{num2(totals.total)}</td>
            <td colSpan={3} className="tabular-nums">still owed {num2(totals.owed)}</td>
          </tr></tfoot>
        </table></div>
      </Card>
      <p className="mt-2 text-[12px] text-ink-soft">Filing the return on the government portal is done there — Detail gives the list to upload. Paid is set against the oldest month first.</p>
      {paying && pay && <PayDuesModal row={paying} sym={sym} today={today} pay={pay} onClose={() => setPaying(null)} />}
      {detail && <DetailModal row={detail} sym={sym} onClose={() => setDetail(null)} />}
    </>
  );
}

function PayDuesModal({ row, sym, today, pay, onClose }: { row: DueRow; sym: string; today: string; pay: PayOpts; onClose: () => void }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [err, setErr] = useState<Err>(null);
  const [locationId, setLocationId] = useState(String(pay.defaultLocationId ?? pay.locations[0]?.id ?? ""));
  const choices = payChoices(pay.methods, pay.accounts, Number(locationId) || null); // a branch's own payment accounts
  const methods = choices.methods.filter((m) => m.kind !== "credit");
  const fe = (k: string) => err?.fieldErrors?.[k];
  function submit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const fd = new FormData(e.currentTarget); const g = (k: string) => String(fd.get(k) ?? "");
    start(async () => {
      const r = await payGovernmentDues({ ruleId: row.ruleId, month: row.month, amount: g("amount"), date: g("date"), locationId: g("locationId"), paymentMethodId: g("paymentMethodId"), accountId: g("accountId"), referenceNo: g("referenceNo") } as never);
      if (r.ok) { toast(`Paid — ${r.data.docNo}`); onClose(); router.refresh(); } else setErr(r.error);
    });
  }
  return (
    <Modal title={`Pay ${row.rule} — ${monthName(row.month)}`} onClose={onClose} width="w-[480px]">
      <form onSubmit={submit} className="flex flex-col gap-3 p-4">
        {err && <Alert>{err.message}</Alert>}
        <div className="grid grid-cols-2 gap-3">
          <Field label={`Amount (${sym})`} required error={fe("amount")}><Input name="amount" type="number" step="0.01" min={0} defaultValue={row.owed} autoFocus /></Field>
          <Field label="Paid on" required error={fe("date")}><Input type="date" name="date" defaultValue={today} /></Field>
          <Field label="Paid by" required error={fe("paymentMethodId")}><Select key={methods.map((m) => m.id).join()} name="paymentMethodId" defaultValue={methods.find((m) => m.kind !== "cash")?.id ?? methods[0]?.id}>{methods.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}</Select></Field>
          <Field label="From account" hint="Blank = the method's own"><Select key={choices.accounts.map((a) => a.id).join()} name="accountId" defaultValue=""><option value="">—</option>{choices.accounts.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}</Select></Field>
          <Field label="Location" required error={fe("locationId")}><Select name="locationId" value={locationId} onChange={(e) => setLocationId(e.target.value)}>{pay.locations.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}</Select></Field>
          <Field label="Challan / reference" error={fe("referenceNo")}><Input name="referenceNo" placeholder="e.g. ECR or SADAD no." /></Field>
        </div>
        <p className="text-[12px] text-ink-soft">A payment out of <b>{row.ledger ?? "the rule's payable account"}</b> (a PV in Money). It clears what this rule owes, oldest month first.</p>
        <div className="flex justify-end gap-2"><Button type="button" variant="secondary" onClick={onClose}>Cancel</Button><Button type="submit" disabled={pending}>{pending ? "Paying…" : "Pay"}</Button></div>
      </form>
    </Modal>
  );
}

type Detail = NonNullable<Awaited<ReturnType<typeof loadDuesDetail>>>;
function DetailModal({ row, sym, onClose }: { row: DueRow; sym: string; onClose: () => void }) {
  const [d, setD] = useState<Detail | null | "loading">("loading");
  useEffect(() => {
    let live = true;
    loadDuesDetail({ ruleId: row.ruleId, month: row.month }).then((x) => { if (live) setD(x); }, () => { if (live) setD(null); });
    return () => { live = false; };
  }, [row.ruleId, row.month]);
  const csv = () => {
    if (!d || d === "loading") return;
    const cell = (v: string | number | null) => { const t = v == null ? "" : String(v); return /[",\r\n]/.test(t) ? `"${t.replace(/"/g, '""')}"` : t; };
    const lines = [["Name", "Code", "Nationality", "Run", "Gross", "Base", "From salary", "Business share", "Total"],
      ...d.rows.map((r) => [r.name, r.code, r.nationality, r.runNo, Number(r.gross).toFixed(2), Number(r.base).toFixed(2), Number(r.employee).toFixed(2), Number(r.employer).toFixed(2), (Number(r.employee) + Number(r.employer)).toFixed(2)])];
    const blob = new Blob([lines.map((l) => l.map(cell).join(",")).join("\r\n") + "\r\n"], { type: "text/csv" });
    const a = document.createElement("a"); a.href = URL.createObjectURL(blob); a.download = `${row.rule.replace(/[^\w-]+/g, "-").toLowerCase()}-${row.month}.csv`; a.click(); URL.revokeObjectURL(a.href);
  };
  return (
    <Modal title={`${row.rule} — ${monthName(row.month)}`} onClose={onClose} width="w-[760px]">
      <div className="flex max-h-[75vh] flex-col">
        <div className="overflow-auto">
          {d === "loading" ? <p className="p-4 text-[13px] text-ink-soft">Loading…</p> : !d ? <p className="p-4 text-[13px] text-stop">Couldn&apos;t load the list.</p> : (
            <table className="dt">
              <thead><tr><th>Staff member</th><th>Code</th><th>Run</th><th className="text-right">Gross</th><th className="text-right">Base</th><th className="text-right">From salary</th><th className="text-right">Business share</th></tr></thead>
              <tbody>{d.rows.map((r, i) => (
                <tr key={i}><td>{r.name}{r.nationality && <span className="ml-1 text-[11.5px] text-ink-soft">{r.nationality}</span>}</td><td className="font-mono text-[12px]">{r.code ?? "—"}</td><td className="font-mono text-[12px]">{r.runNo}</td>
                  <td className="text-right tabular-nums">{num2(r.gross)}</td><td className="text-right tabular-nums">{num2(r.base)}</td><td className="text-right tabular-nums">{num2(r.employee)}</td><td className="text-right tabular-nums">{num2(r.employer)}</td></tr>
              ))}</tbody>
              <tfoot><tr className="bg-well font-semibold"><td colSpan={5} className="!pl-3">{d.rows.length} {d.rows.length === 1 ? "person" : "people"} · {sym}</td>
                <td className="text-right tabular-nums">{num2(d.rows.reduce((a, r) => a + Number(r.employee), 0))}</td><td className="text-right tabular-nums">{num2(d.rows.reduce((a, r) => a + Number(r.employer), 0))}</td></tr></tfoot>
            </table>
          )}
        </div>
        <div className="flex justify-end gap-2 border-t border-line-soft bg-well px-4 py-3">
          <Button type="button" variant="secondary" onClick={onClose}>Close</Button>
          <Button type="button" onClick={csv} disabled={!d || d === "loading"}>Download CSV</Button>
        </div>
      </div>
    </Modal>
  );
}
