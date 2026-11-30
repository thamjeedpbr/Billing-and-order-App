"use client";
import { useState, useTransition } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { setDeductionOptOut } from "@/lib/services/deduction-actions";
import { Button, Card, Field, Input } from "@/components/ui";
import { Modal } from "@/components/ui/Modal";
import { toast } from "@/components/ui/toast";
import { num2 } from "@/lib/format";

type Line = { base: string; employee: string; employer: string };
type Rule = { id: number; name: string; shortName: string | null; line: Line | null; off: { reason: string | null } | null; why: string | null };
export type StaffDeductionsData = { month: string; salaryIs: string; hasPay: boolean; gross: string | null; rules: Rule[] };

/** docs/32 §7.6 — the staff page's Deductions card: the rules that apply to them this month, why one doesn't, and turning one off for them. */
export function StaffDeductions({ userId, name, data, sym, canEdit, canSettings }: { userId: number; name: string; data: StaffDeductionsData; sym: string; canEdit: boolean; canSettings: boolean }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [offFor, setOffFor] = useState<Rule | null>(null);
  const m = (v: string | number) => `${sym}${num2(v)}`;
  const first = name.split(" ")[0] || name;
  const turnOn = (r: Rule) => start(async () => {
    const res = await setDeductionOptOut({ userId, ruleId: r.id, off: false, reason: null });
    if (res.ok) { toast(`${r.name} is on for ${first} again`); router.refresh(); } else toast(res.error.message, "error");
  });
  const taken = data.rules.reduce((a, r) => a + Number(r.line?.employee ?? 0), 0);
  const ontop = data.rules.reduce((a, r) => a + Number(r.line?.employer ?? 0), 0);
  const label = new Date(`${data.month}-01T00:00:00Z`).toLocaleDateString("en-GB", { month: "long", year: "numeric", timeZone: "UTC" });

  return (
    <Card className="flex flex-col gap-0 !p-0">
      <div className="flex items-center justify-between gap-2 px-3 py-2">
        <h2>Deductions — {label}</h2>
        {canSettings && <Link href="/staff/settings/deductions" className="rounded px-2 py-1 text-[12px] font-semibold text-brand hover:bg-sel">Deduction rules</Link>}
      </div>
      {data.rules.length === 0 ? <p className="border-t border-line-soft px-3 py-2 text-[13px] text-ink-soft">No deduction rules are on for the business.</p> : <>
        {data.rules.map((r) => (
          <div key={r.id} className={`flex flex-wrap items-center gap-x-3 gap-y-1 border-t border-line-soft px-3 py-2 text-[13px] ${r.line ? "" : "text-ink-soft"}`}>
            <span className="font-medium text-ink">{r.name}</span>
            {r.line ? <span className="text-[12px] text-ink-soft">on {m(r.line.base)}{Number(r.line.employer) > 0 ? ` · business pays ${m(r.line.employer)} on top` : ""}</span>
              : <span className="text-[12px]">doesn&apos;t apply — {r.why}{r.off?.reason ? ` (${r.off.reason})` : ""}</span>}
            <span className="ml-auto tabular-nums">{r.line && Number(r.line.employee) > 0 ? `− ${m(r.line.employee)}` : ""}</span>
            {canEdit && (r.off ? <button className="rounded px-2 py-1 text-[12px] font-semibold text-accent-2 hover:bg-sel" disabled={pending} onClick={() => turnOn(r)}>Turn on again</button>
              : <button className="rounded px-2 py-1 text-[12px] font-semibold text-accent-2 hover:bg-sel" onClick={() => setOffFor(r)}>Turn off for {first}</button>)}
          </div>
        ))}
        <div className="flex justify-between border-t border-line-soft bg-well px-3 py-1.5 text-[12.5px] font-semibold">
          <span>{data.hasPay ? `On this month's pay${data.gross ? ` (gross ${m(data.gross)})` : ""}` : "No pay set for this month"}</span>
          <span className="tabular-nums">− {m(taken)} · business {m(ontop)}</span>
        </div>
      </>}
      {offFor && <TurnOffModal rule={offFor} first={first} onClose={() => setOffFor(null)} onDone={() => { setOffFor(null); router.refresh(); }} userId={userId} />}
    </Card>
  );
}

function TurnOffModal({ rule, first, userId, onClose, onDone }: { rule: Rule; first: string; userId: number; onClose: () => void; onDone: () => void }) {
  const [reason, setReason] = useState("");
  const [pending, start] = useTransition();
  const [err, setErr] = useState<string | null>(null);
  const go = (e: React.FormEvent) => {
    e.preventDefault();
    start(async () => {
      const r = await setDeductionOptOut({ userId, ruleId: rule.id, off: true, reason });
      if (r.ok) { toast(`${rule.name} is off for ${first}`); onDone(); } else setErr(r.error.message);
    });
  };
  return (
    <Modal title={`Turn ${rule.name} off for ${first}?`} onClose={onClose} width="w-[440px]">
      <form onSubmit={go} className="flex flex-col gap-3 p-4">
        <p className="text-[13px] text-ink-soft">New payroll runs won&apos;t take it from {first}&apos;s salary or add the business share. Runs already approved don&apos;t change.</p>
        <Field label="Why" error={err ? [err] : undefined}><Input value={reason} onChange={(e) => setReason(e.target.value)} autoFocus placeholder="e.g. joined after 58, opted out in writing" maxLength={200} /></Field>
        <div className="flex justify-end gap-2">
          <Button type="button" variant="secondary" onClick={onClose}>Cancel</Button>
          <Button type="submit" disabled={pending}>{pending ? "Saving…" : "Turn off"}</Button>
        </div>
      </form>
    </Modal>
  );
}
