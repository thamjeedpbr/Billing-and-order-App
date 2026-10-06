"use client";
import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { useRouter } from "next/navigation";
import { Modal } from "@/components/ui/Modal";
import { Alert, Button, Field, Input, Select } from "@/components/ui";
import { toast } from "@/components/ui/toast";
import { fmt } from "@/components/documents/money";
import { createExpenseHead } from "@/lib/services/money";
import { createJournal, salarySheet, type SalarySheet } from "@/lib/services/accounts";

const ym = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
/** Salary is posted on the last day of the month (or today, for the month that is still running). */
const postDate = (month: string) => {
  const [y, m] = month.split("-").map(Number) as [number, number];
  const last = new Date(y, m, 0); const today = new Date();
  const d = last > today ? today : last;
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};

/**
 * Post salaries (modules/accounting.md §Staff ledgers): one journal for the month — Dr salary head, Cr each staff
 * member — so every staff ledger shows the salary due; it is then paid (or set off against advances) from Money › Pay.
 * Amounts start from what was posted to each person last time.
 */
export function PostSalariesButton({ sym }: { sym: string }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button type="button" variant="secondary" onClick={() => setOpen(true)}>Post salaries</Button>
      {open && createPortal(<PostSalaries sym={sym} onClose={() => setOpen(false)} />, document.body)}
    </>
  );
}

function PostSalaries({ sym, onClose }: { sym: string; onClose: () => void }) {
  const router = useRouter();
  const [month, setMonth] = useState(() => ym(new Date()));
  const [date, setDate] = useState(() => postDate(ym(new Date())));
  const [sheet, setSheet] = useState<SalarySheet | null>(null);
  const [headId, setHeadId] = useState("");
  const [amounts, setAmounts] = useState<Record<number, string>>({});
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    salarySheet(month).then((s) => {
      if (!live) return;
      setSheet(s); setHeadId(s.headId ? String(s.headId) : "");
      setAmounts(Object.fromEntries(s.rows.map((r) => [r.userId, r.postedThisMonth ? "" : r.lastAmount ? String(Number(r.lastAmount)) : ""])));
    }, (e: unknown) => { if (live) setErr(e instanceof Error ? e.message : "Could not load staff"); });
    return () => { live = false; };
  }, [month]);

  const rows = sheet?.rows ?? [];
  const chosen = rows.filter((r) => Number(amounts[r.userId]) > 0);
  const total = chosen.reduce((a, r) => a + Number(amounts[r.userId]), 0);

  const makeHead = async () => {
    const res = await createExpenseHead({ name: "Salaries & wages" });
    if (!res.ok) { toast(res.error.message, "error"); return; }
    setSheet((s) => (s ? { ...s, heads: [...s.heads, res.data] } : s)); setHeadId(String(res.data.id));
  };

  const post = async () => {
    if (!sheet || !chosen.length) return;
    if (!headId) { toast("Pick the salary expense head", "error"); return; }
    setBusy(true); setErr(null);
    const narration = `Salary for ${sheet.label}`;
    const res = await createJournal({ date, locationId: null, narration, rows: chosen.map((r) => ({ drKey: `expense:${headId}`, crKey: `staff:${r.userId}`, amount: amounts[r.userId], narration })) });
    setBusy(false);
    if (!res.ok) { setErr(res.error.message); return; }
    toast(`${res.data.docNo} — salary for ${sheet.label} posted for ${chosen.length} staff · ${fmt(res.data.total, sym)}`);
    router.refresh(); onClose();
  };

  return (
    <Modal title="Post salaries" onClose={onClose} width="w-[760px]">
      <div className="flex flex-wrap items-end gap-2">
        <Field label="Month"><Input type="month" value={month} onChange={(e) => { setMonth(e.target.value); setDate(postDate(e.target.value)); setSheet(null); }} className="!w-[160px]" /></Field>
        <Field label="Post on"><Input type="date" value={date} onChange={(e) => setDate(e.target.value)} className="!w-[150px]" /></Field>
        <div className="min-w-[200px] flex-1">
          <Field label="Salary expense head">
            {sheet && !sheet.heads.length ? <Button type="button" variant="secondary" onClick={() => void makeHead()}>Create “Salaries &amp; wages”</Button> : (
              <Select value={headId} onChange={(e) => setHeadId(e.target.value)}>
                <option value="">— pick —</option>
                {(sheet?.heads ?? []).map((h) => <option key={h.id} value={h.id}>{h.name}</option>)}
              </Select>
            )}
          </Field>
        </div>
      </div>
      <p className="mt-2 text-[12px] text-ink-soft">Posts the salary as <b>due</b> to each person (Dr salary head, Cr staff). Pay it — or set it off against an advance — from Money › Pay › the staff member › <i>Pay balance / advance</i>. Leave an amount empty to skip that person.</p>
      {err && <div className="mt-2"><Alert>{err}</Alert></div>}
      <div className="mt-3 max-h-[50vh] overflow-auto rounded-md border border-line">
        <table className="dt">
          <thead><tr><th>Staff</th><th className="num">Balance now</th><th className="num">Last salary</th><th className="num w-[150px]">Salary for {sheet?.label ?? "…"}</th></tr></thead>
          <tbody>
            {!sheet && <tr><td colSpan={4} className="py-6 text-center text-ink-soft">Loading…</td></tr>}
            {sheet && !rows.length && <tr><td colSpan={4} className="py-6 text-center text-ink-soft">No active staff.</td></tr>}
            {rows.map((r) => {
              const b = Number(r.balance);
              return (
                <tr key={r.userId}>
                  <td><div className="font-medium">{r.name}</div><div className="text-[11px] text-ink-soft">{r.username}{r.postedThisMonth && <span className="ml-2 font-semibold text-amber-700">already posted {fmt(r.postedThisMonth, sym)} this month</span>}</div></td>
                  <td className="num text-[12.5px]">{Math.abs(b) < 0.005 ? "—" : b > 0 ? <span className="text-amber-700">{fmt(b, sym)} advance</span> : <span>{fmt(-b, sym)} payable</span>}</td>
                  <td className="num text-[12.5px] text-ink-soft">{r.lastAmount ? fmt(r.lastAmount, sym) : "—"}</td>
                  <td className="!p-0"><input value={amounts[r.userId] ?? ""} onChange={(e) => setAmounts((a) => ({ ...a, [r.userId]: e.target.value.replace(/[^\d.]/g, "") }))} onFocus={(e) => e.currentTarget.select()} inputMode="decimal" placeholder="0" aria-label={`Salary for ${r.name}`}
                    className="h-[32px] w-full border-0 bg-transparent px-2 text-right tabular-nums focus:bg-white focus:outline focus:outline-2 focus:outline-brand/50" /></td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <div className="mt-3 flex items-center justify-between">
        <span className="text-[13px]">{chosen.length} staff · <b className="tabular-nums">{fmt(total, sym)}</b></span>
        <div className="flex gap-2"><Button type="button" variant="ghost" onClick={onClose}>Close</Button><Button type="button" onClick={() => void post()} disabled={busy || !chosen.length || !headId}>{busy ? "Posting…" : `Post salary for ${sheet?.label ?? ""}`}</Button></div>
      </div>
    </Modal>
  );
}
