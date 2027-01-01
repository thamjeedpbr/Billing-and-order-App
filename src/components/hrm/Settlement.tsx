"use client";
import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { startSettlement, updateSettlement, approveSettlement, paySettlement, cancelSettlement, saveEosRule } from "@/lib/services/settlement-actions";
import { Alert, Button, Field, Input, LinkButton, Select, Textarea } from "@/components/ui";
import { Modal } from "@/components/ui/Modal";
import { toast } from "@/components/ui/toast";
import { useConfirm } from "@/components/ui/useConfirm";
import { num2 } from "@/lib/format";
import { eosCalc, eosDefaults, EOS_RULE_LABELS, type EosRule } from "@/lib/eos-calc";
import { REASON_LABELS } from "@/lib/hrm-labels";
import { EOS_RULES, LEAVING_REASONS, type LeavingReason, type SettlementLine, type SettlementStatus } from "@/lib/db/schema/hrm";
import type { PayMethods } from "./PayrollRun";

type Err = { message: string; fieldErrors?: Record<string, string[]> } | null;

/** docs/32 §9 — Leaving… on the staff page: last day, why, a note → a draft final settlement. */
export function LeavingButton({ userId, name, today }: { userId: number; name: string; today: string }) {
  const [open, setOpen] = useState(false);
  return <>
    <Button variant="secondary" onClick={() => setOpen(true)}>Leaving…</Button>
    {open && <LeavingModal userId={userId} name={name} today={today} onClose={() => setOpen(false)} />}
  </>;
}

function LeavingModal({ userId, name, today, onClose }: { userId: number; name: string; today: string; onClose: () => void }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [err, setErr] = useState<Err>(null);
  const fe = (k: string) => err?.fieldErrors?.[k];
  function submit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const fd = new FormData(e.currentTarget); const g = (k: string) => String(fd.get(k) ?? "");
    start(async () => {
      const r = await startSettlement({ userId, lastDay: g("lastDay"), reason: g("reason"), notes: g("notes") } as never);
      if (r.ok) { toast(`${r.data.no} worked out — check it, then approve`); router.push(`/staff/settlements/${r.data.id}`); } else setErr(r.error);
    });
  }
  return (
    <Modal title={`${name} is leaving`} onClose={onClose} width="w-[480px]">
      <form onSubmit={submit} className="flex flex-col gap-3 p-4">
        {err && <Alert>{err.message}</Alert>}
        <div className="grid grid-cols-2 gap-3">
          <Field label="Last working day" required error={fe("lastDay")}><Input type="date" name="lastDay" defaultValue={today} autoFocus /></Field>
          <Field label="Why" required error={fe("reason")}><Select name="reason" defaultValue="resigned">{LEAVING_REASONS.map((r) => <option key={r} value={r}>{REASON_LABELS[r]}</option>)}</Select></Field>
        </div>
        <Field label="Note"><Textarea name="notes" rows={2} placeholder="optional — e.g. notice served, handed over keys" /></Field>
        <p className="text-[12px] text-ink-soft">Works out the final settlement: salary to the last day, leave not taken, end of service and any advance they still owe. Nothing is posted until you approve it.</p>
        <div className="flex justify-end gap-2"><Button type="button" variant="secondary" onClick={onClose}>Cancel</Button><Button type="submit" disabled={pending}>{pending ? "Working out…" : "Work out the settlement"}</Button></div>
      </form>
    </Modal>
  );
}

const minus = (k: SettlementLine["key"]) => k === "deduct" || k === "advance";
const editable = (k: SettlementLine["key"]): k is "leave" | "eos" | "advance" => k === "leave" || k === "eos" || k === "advance";

/** docs/32 §9 — the settlement sheet: lines with their working, typed-over amounts, extras; Approve → Pay. */
export function SettlementSheet({ id, no, name, status, lines, total, owed, lastDay, reason, notes, sym, canEdit, canApprove, canPay, pay, today }: {
  id: number; no: string; name: string; status: SettlementStatus; lines: SettlementLine[]; total: string; owed: string; lastDay: string; reason: LeavingReason; notes: string | null;
  sym: string; canEdit: boolean; canApprove: boolean; canPay: boolean; pay: PayMethods | null; today: string;
}) {
  const router = useRouter();
  const { ask, confirmDialog } = useConfirm();
  const [pending, start] = useTransition();
  const [editing, setEditing] = useState<string | null>(null);
  const [adding, setAdding] = useState<"add" | "deduct" | null>(null);
  const [paying, setPaying] = useState(false);
  const draft = status === "draft", edit = draft && canEdit;

  const send = (input: Record<string, unknown>, done?: string) => start(async () => {
    const r = await updateSettlement({ id, ...input } as never);
    if (r.ok) { if (done) toast(done); setEditing(null); router.refresh(); } else toast(r.error.message, "error");
  });
  const setAmount = (l: SettlementLine, v: string) => {
    if (!editable(l.key)) return;
    if (v === "" || Number(v) === Number(l.amount)) { setEditing(null); return; }
    send({ set: { key: l.key, amount: v } });
  };
  const approve = async () => {
    if (!(await ask({ title: `Approve ${no}?`, message: `Posts ${sym}${num2(total)} for ${name}: salary as a payroll run, the rest as expenses, and sets off the advance. ${name}'s status and last day are set and their sign-in is turned off. To change it after, cancel it.`, confirmLabel: "Approve — post it", danger: false }))) return;
    start(async () => {
      const r = await approveSettlement({ id });
      if (r.ok) { toast(Number(r.data.owed) > 0.005 ? `Posted — ${sym}${num2(r.data.owed)} to pay` : "Posted — nothing left to pay"); router.refresh(); } else toast(r.error.message, "error");
    });
  };
  const cancel = async () => {
    if (!(await ask(draft
      ? { title: `Delete draft ${no}?`, message: "Nothing was posted. You can start a new settlement from their page.", confirmLabel: "Delete draft", danger: true }
      : { title: `Cancel ${no}?`, message: "Its salary run and expenses are cancelled; money already paid stays on their staff account. Their status and last day stay — change them on the HR profile if they are staying.", confirmLabel: "Cancel settlement", danger: true }))) return;
    start(async () => {
      const r = await cancelSettlement({ id });
      if (r.ok) { toast(draft ? "Draft deleted" : "Settlement cancelled"); router.refresh(); } else toast(r.error.message, "error");
    });
  };

  return (
    <div className="flex flex-col gap-3">
      {edit && (
        <div className="gbox flex flex-wrap items-end gap-3">
          <Field label="Last working day"><Input type="date" defaultValue={lastDay} key={lastDay} onBlur={(e) => e.target.value && e.target.value !== lastDay && send({ lastDay: e.target.value }, "Worked out again to the new last day")} /></Field>
          <Field label="Why"><Select value={reason} onChange={(e) => send({ reason: e.target.value }, "Worked out again")}>{LEAVING_REASONS.map((r) => <option key={r} value={r}>{REASON_LABELS[r]}</option>)}</Select></Field>
          <div className="min-w-[240px] flex-1"><Field label="Note"><Input defaultValue={notes ?? ""} key={notes ?? ""} onBlur={(e) => e.target.value !== (notes ?? "") && send({ notes: e.target.value })} placeholder="optional" /></Field></div>
        </div>
      )}
      <div className="gbox !p-0">
        <table className="dt">
          <thead><tr><th>What</th><th>Working</th><th className="text-right">{sym}</th><th /></tr></thead>
          <tbody>
            {lines.map((l, i) => (
              <tr key={`${l.key}-${i}`}>
                <td className="whitespace-nowrap font-medium">{l.name}{l.typed && <span className="ml-1.5 rounded-full bg-brand-soft px-1.5 py-px text-[10.5px] font-semibold text-brand-2" title={l.calc ? `Worked out: ${num2(l.calc)}` : undefined}>typed</span>}</td>
                <td className="text-[12.5px] text-ink-soft">{l.note}{l.typed && l.calc && <> · worked out {num2(l.calc)}</>}</td>
                <td className="whitespace-nowrap text-right tabular-nums">
                  {editing === `${i}` && editable(l.key)
                    ? <input autoFocus type="number" step="any" min={0} defaultValue={Number(l.amount)} onBlur={(e) => setAmount(l, e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") (e.target as HTMLInputElement).blur(); if (e.key === "Escape") setEditing(null); }}
                        className="h-7 w-[110px] rounded-md border border-line bg-white px-2 text-right text-[13px] tabular-nums focus:border-accent focus:outline-none focus:ring-2 focus:ring-sel" aria-label={`Amount for ${l.name}`} />
                    : <span className={minus(l.key) ? "text-ink-soft" : ""}>{minus(l.key) ? "− " : ""}{num2(l.amount)}</span>}
                </td>
                <td className="whitespace-nowrap text-right">
                  {edit && editable(l.key) && <button className="rounded px-2 py-1 text-[12px] font-semibold text-brand hover:bg-sel" disabled={pending} onClick={() => setEditing(`${i}`)}>Edit</button>}
                  {edit && editable(l.key) && l.typed && <button className="rounded px-2 py-1 text-[12px] font-semibold text-accent hover:bg-sel" disabled={pending} title="Put back the worked-out amount" onClick={() => send({ set: { key: l.key, amount: null } })}>↺</button>}
                  {edit && (l.key === "add" || l.key === "deduct") && <button className="rounded px-2 py-1 text-[12px] font-semibold text-accent-2 hover:bg-sel" disabled={pending} onClick={() => send({ remove: i })}>Remove</button>}
                </td>
              </tr>
            ))}
            {!lines.length && <tr><td colSpan={4} className="py-4 text-center text-ink-soft">Nothing is due — no salary, leave or end of service.</td></tr>}
          </tbody>
          <tfoot><tr className="bg-well text-[14px] font-semibold">
            <td colSpan={2} className="!pl-3">{Number(total) < 0 ? "They owe" : "To pay them"}</td>
            <td className={`text-right tabular-nums ${Number(total) < 0 ? "text-red-700" : ""}`}>{sym}{num2(Math.abs(Number(total)))}</td><td />
          </tr></tfoot>
        </table>
        {status !== "cancelled" && (
          <div className="flex flex-wrap items-center gap-2 border-t border-line px-3 py-2">
            {edit && <><Button variant="secondary" onClick={() => setAdding("add")} disabled={pending}>Add amount</Button><Button variant="secondary" onClick={() => setAdding("deduct")} disabled={pending}>Add deduction</Button></>}
            {status === "approved" && <span className="text-[13px] text-ink-soft">Still to pay <b className="text-ink">{sym}{num2(owed)}</b></span>}
            {status === "paid" && <span className="text-[13px] text-ink-soft">Paid in full</span>}
            <span className="ml-auto flex gap-2 max-sm:grid max-sm:w-full max-sm:grid-cols-2 max-sm:[&>:last-child:nth-child(odd)]:col-span-2">
              <LinkButton href={`/print/settlement/${id}`} target="_blank" rel="noreferrer" prefetch={false}>Print</LinkButton>
              {(draft ? canEdit : canApprove) && <Button variant="secondary" onClick={cancel} disabled={pending}>{draft ? "Delete draft" : "Cancel settlement"}</Button>}
              {draft && edit && <Button variant="secondary" onClick={() => send({}, "Worked out again")} disabled={pending}>Work out again</Button>}
              {draft && canApprove && <Button onClick={approve} disabled={pending || Number(total) < 0}>Approve — post it</Button>}
              {status === "approved" && canPay && pay && Number(owed) > 0.005 && <Button onClick={() => setPaying(true)} disabled={pending}>Pay {sym}{num2(owed)}</Button>}
            </span>
          </div>
        )}
      </div>
      {draft && Number(total) < 0 && <Alert>They owe more than they get. Reduce the deductions or the advance set off (Edit), and collect the rest from them.</Alert>}
      {confirmDialog}
      {adding && <ExtraModal id={id} kind={adding} sym={sym} onClose={() => setAdding(null)} onDone={() => { setAdding(null); router.refresh(); }} />}
      {paying && pay && <SettlementPayModal id={id} owed={owed} sym={sym} pay={pay} today={today} onClose={() => setPaying(false)} onPaid={() => { setPaying(false); router.refresh(); }} />}
    </div>
  );
}

function ExtraModal({ id, kind, sym, onClose, onDone }: { id: number; kind: "add" | "deduct"; sym: string; onClose: () => void; onDone: () => void }) {
  const [pending, start] = useTransition();
  const [err, setErr] = useState<Err>(null);
  const fe = (k: string) => err?.fieldErrors?.[`add.${k}`] ?? err?.fieldErrors?.[k];
  function submit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const fd = new FormData(e.currentTarget); const g = (k: string) => String(fd.get(k) ?? "");
    start(async () => {
      const r = await updateSettlement({ id, add: { key: kind, name: g("name"), amount: g("amount"), note: g("note") } } as never);
      if (r.ok) onDone(); else setErr(r.error);
    });
  }
  return (
    <Modal title={kind === "add" ? "Add an amount" : "Add a deduction"} onClose={onClose} width="w-[440px]">
      <form onSubmit={submit} className="flex flex-col gap-3 p-4">
        {err && <Alert>{err.message}</Alert>}
        <Field label="What" required error={fe("name")}><Input name="name" autoFocus placeholder={kind === "add" ? "Air ticket home, bonus, notice pay" : "Uniform not returned, loan, notice not served"} /></Field>
        <Field label={`Amount (${sym})`} required error={fe("amount")}><Input name="amount" type="number" step="any" min={0} /></Field>
        <Field label="Note"><Input name="note" placeholder="optional" /></Field>
        <div className="flex justify-end gap-2"><Button type="button" variant="secondary" onClick={onClose}>Cancel</Button><Button type="submit" disabled={pending}>{kind === "add" ? "Add" : "Deduct"}</Button></div>
      </form>
    </Modal>
  );
}

function SettlementPayModal({ id, owed, sym, pay, today, onClose, onPaid }: { id: number; owed: string; sym: string; pay: PayMethods; today: string; onClose: () => void; onPaid: () => void }) {
  const [pending, start] = useTransition();
  const [err, setErr] = useState<Err>(null);
  const methods = pay.methods.filter((m) => m.kind !== "credit");
  const [method, setMethod] = useState<number | "">(methods.find((m) => m.defaultAccountId)?.id ?? methods[0]?.id ?? "");
  const fe = (k: string) => err?.fieldErrors?.[k];
  const sum = `${sym}${num2(owed)}`;
  function submit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const fd = new FormData(e.currentTarget); const g = (k: string) => String(fd.get(k) ?? "");
    start(async () => {
      const r = await paySettlement({ id, paymentMethodId: method, accountId: g("accountId"), paidOn: g("paidOn"), referenceNo: g("referenceNo") } as never);
      if (r.ok) { toast(`Paid ${sym}${num2(r.data.paid)}`); onPaid(); } else setErr(r.error);
    });
  }
  return (
    <Modal title={`Pay the settlement — ${sum}`} onClose={onClose} width="w-[480px]">
      <form onSubmit={submit} className="flex flex-col gap-3 p-4">
        {err && <Alert>{err.message}</Alert>}
        <div className="grid grid-cols-2 gap-3">
          <Field label="Paid by" required error={fe("paymentMethodId")}><Select value={method} onChange={(e) => setMethod(Number(e.target.value))} autoFocus>{methods.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}</Select></Field>
          <Field label="From account" hint="Blank = the method's own"><Select name="accountId" defaultValue=""><option value="">—</option>{pay.accounts.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}</Select></Field>
          <Field label="Paid on" required error={fe("paidOn")}><Input type="date" name="paidOn" defaultValue={today} /></Field>
          <Field label="Reference"><Input name="referenceNo" placeholder="optional" /></Field>
        </div>
        <p className="text-[12px] text-ink-soft">Paid on their staff account, against each posted line. Cash from the drawer goes on the open register.</p>
        <div className="flex justify-end gap-2"><Button type="button" variant="secondary" onClick={onClose}>Cancel</Button><Button type="submit" disabled={pending || !method}>{pending ? "Paying…" : `Pay ${sum}`}</Button></div>
      </form>
    </Modal>
  );
}

// ───────────────────────── HR settings › End of service ─────────────────────────

type Pick = { id: number; name: string; on: boolean };
const pct = (x: number) => String(Math.round(x * 10000) / 100);
const DIVISORS = [{ v: 30, l: "30 (a calendar month)" }, { v: 26, l: "26 (working days, India)" }, { v: 365 / 12, l: "365 ÷ 12 (UAE)" }];

/** docs/32 §9 — the end-of-service rule: bands, resignation shares, minimum, day, cap; which allowances count and which leave is paid out. */
export function EosRuleForm({ rule: initial, benefits, leaves, sym, canEdit }: { rule: EosRule & { saved: boolean }; benefits: Pick[]; leaves: Array<Pick & { paid: boolean }>; sym: string; canEdit: boolean }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [err, setErr] = useState<Err>(null);
  const [r, setR] = useState<EosRule>(initial);
  const [inEos, setInEos] = useState(() => new Set(benefits.filter((b) => b.on).map((b) => b.id)));
  const [encash, setEncash] = useState(() => new Set(leaves.filter((b) => b.on).map((b) => b.id)));
  const up = (p: Partial<EosRule>) => setR((x) => ({ ...x, ...p }));
  const n = (v: string) => (v === "" ? 0 : Number(v));
  const toggle = (set: Set<number>, put: (s: Set<number>) => void, id: number) => { const s = new Set(set); if (s.has(id)) s.delete(id); else s.add(id); put(s); };
  const none = r.rule === "none";

  const save = () => start(async () => {
    const res = await saveEosRule({ ...r, inEosTypeIds: [...inEos], encashTypeIds: [...encash] } as never);
    if (res.ok) { setErr(null); toast("End-of-service rule saved"); router.refresh(); } else setErr(res.error);
  });
  // a worked example so the numbers can be checked as they are typed
  const ex = (years: number) => {
    const joined = new Date(Date.UTC(2020, 0, 1)), last = new Date(joined.getTime() + Math.round(years * 365) * 86_400_000 - 86_400_000);
    const j = joined.toISOString().slice(0, 10), l = last.toISOString().slice(0, 10);
    return { ended: eosCalc(r, 3000, j, l, "terminated"), resigned: eosCalc(r, 3000, j, l, "resigned") };
  };
  const cell = "h-7 w-[70px] rounded-md border border-line bg-white px-2 text-right text-[13px] tabular-nums focus:border-accent focus:outline-none focus:ring-2 focus:ring-sel disabled:bg-well";

  return (
    <div className="flex flex-col gap-3">
      {!initial.saved && <Alert tone="info">Not saved yet — these are the starting figures for your country. Check them with your adviser, change what is needed and save.</Alert>}
      {err && <Alert>{err.message}</Alert>}
      <div className="grid grid-cols-1 gap-3 lg:grid-cols-[minmax(0,1fr)_320px]">
        <div className="flex min-w-0 flex-col gap-3">
          <div className="gbox flex flex-col gap-3">
            <Field label="Rule" hint="Picking a country puts in its starting figures">
              <Select value={r.rule} disabled={!canEdit} onChange={(e) => setR(eosDefaults(e.target.value))}>{EOS_RULES.map((k) => <option key={k} value={k}>{EOS_RULE_LABELS[k]}</option>)}</Select>
            </Field>
            {!none && <>
              <div>
                <h3 className="mb-1 text-[13px] font-semibold">Days of wage for each year of service</h3>
                <table className="dt w-auto"><thead><tr><th>From year</th><th>To year</th><th className="text-right">Days a year</th><th /></tr></thead>
                  <tbody>{r.tiers.map((t, i) => (
                    <tr key={i}>
                      <td><input className={cell} type="number" min={0} step="any" disabled={!canEdit} value={t.from} onChange={(e) => up({ tiers: r.tiers.map((x, j) => (j === i ? { ...x, from: n(e.target.value) } : x)) })} /></td>
                      <td><input className={cell} type="number" min={0} step="any" disabled={!canEdit} value={t.to ?? ""} placeholder="and on" onChange={(e) => up({ tiers: r.tiers.map((x, j) => (j === i ? { ...x, to: e.target.value === "" ? null : n(e.target.value) } : x)) })} /></td>
                      <td className="text-right"><input className={cell} type="number" min={0} step="any" disabled={!canEdit} value={t.days} onChange={(e) => up({ tiers: r.tiers.map((x, j) => (j === i ? { ...x, days: n(e.target.value) } : x)) })} /></td>
                      <td>{canEdit && <button className="rounded px-2 py-1 text-[12px] font-semibold text-accent-2 hover:bg-sel" onClick={() => up({ tiers: r.tiers.filter((_, j) => j !== i) })}>Remove</button>}</td>
                    </tr>))}</tbody></table>
                {canEdit && <button className="mt-1 rounded px-2 py-1 text-[12px] font-semibold text-brand hover:bg-sel" onClick={() => up({ tiers: [...r.tiers, { from: r.tiers.at(-1)?.to ?? 0, to: null, days: 30 }] })}>+ Add a band</button>}
              </div>
              <div>
                <h3 className="mb-1 text-[13px] font-semibold">When they resign, they get</h3>
                {r.resign.length === 0 && <p className="text-[12.5px] text-ink-soft">The full amount, the same as when ended by us.</p>}
                {r.resign.length > 0 && <table className="dt w-auto"><thead><tr><th>From year</th><th>To year</th><th className="text-right">Share %</th><th /></tr></thead>
                  <tbody>{r.resign.map((t, i) => (
                    <tr key={i}>
                      <td><input className={cell} type="number" min={0} step="any" disabled={!canEdit} value={t.from} onChange={(e) => up({ resign: r.resign.map((x, j) => (j === i ? { ...x, from: n(e.target.value) } : x)) })} /></td>
                      <td><input className={cell} type="number" min={0} step="any" disabled={!canEdit} value={t.to ?? ""} placeholder="and on" onChange={(e) => up({ resign: r.resign.map((x, j) => (j === i ? { ...x, to: e.target.value === "" ? null : n(e.target.value) } : x)) })} /></td>
                      <td className="text-right"><input className={cell} type="number" min={0} max={100} step="any" disabled={!canEdit} defaultValue={pct(t.share)} key={`${r.rule}-${i}-${t.share}`} onBlur={(e) => up({ resign: r.resign.map((x, j) => (j === i ? { ...x, share: Math.min(1, n(e.target.value) / 100) } : x)) })} /></td>
                      <td>{canEdit && <button className="rounded px-2 py-1 text-[12px] font-semibold text-accent-2 hover:bg-sel" onClick={() => up({ resign: r.resign.filter((_, j) => j !== i) })}>Remove</button>}</td>
                    </tr>))}</tbody></table>}
                {canEdit && <button className="mt-1 rounded px-2 py-1 text-[12px] font-semibold text-brand hover:bg-sel" onClick={() => up({ resign: [...r.resign, { from: r.resign.at(-1)?.to ?? 0, to: null, share: 1 }] })}>+ Add a resignation band</button>}
              </div>
              <div className="grid grid-cols-2 gap-3 md:grid-cols-3">
                <Field label="Nothing under (years)"><Input type="number" min={0} step="any" disabled={!canEdit} value={r.minYears} onChange={(e) => up({ minYears: n(e.target.value) })} /></Field>
                <Field label="A day's wage = month ÷">
                  <Select disabled={!canEdit} value={String(DIVISORS.find((d) => Math.abs(d.v - r.dayDivisor) < 0.001)?.v ?? r.dayDivisor)} onChange={(e) => up({ dayDivisor: Number(e.target.value) })}>
                    {DIVISORS.map((d) => <option key={d.l} value={String(d.v)}>{d.l}</option>)}
                    {!DIVISORS.some((d) => Math.abs(d.v - r.dayDivisor) < 0.001) && <option value={String(r.dayDivisor)}>{r.dayDivisor}</option>}
                  </Select>
                </Field>
                <Field label="At most (months of wage)" hint="Blank = no cap"><Input type="number" min={0} step="any" disabled={!canEdit} value={r.capMonths ?? ""} onChange={(e) => up({ capMonths: e.target.value === "" ? null : n(e.target.value) })} /></Field>
                <Field label={`At most (${sym})`} hint="Blank = no cap"><Input type="number" min={0} step="any" disabled={!canEdit} value={r.capAmount ?? ""} onChange={(e) => up({ capAmount: e.target.value === "" ? null : n(e.target.value) })} /></Field>
              </div>
              <label className="flex items-center gap-2 text-[13px]"><input type="checkbox" disabled={!canEdit} checked={r.completedYears} onChange={(e) => up({ completedYears: e.target.checked })} />Count completed years only (more than six months counts as a year)</label>
            </>}
          </div>
          {!none && <div className="gbox flex flex-col gap-2">
            <h3 className="text-[13px] font-semibold">The wage it is worked on = basic pay +</h3>
            {benefits.length === 0 && <p className="text-[12.5px] text-ink-soft">No allowance types yet — add them in Benefit types.</p>}
            {benefits.map((b) => <label key={b.id} className="flex items-center gap-2 text-[13px]"><input type="checkbox" disabled={!canEdit} checked={inEos.has(b.id)} onChange={() => toggle(inEos, setInEos, b.id)} />{b.name}</label>)}
            <p className="text-[12px] text-ink-soft">Daily-wage staff: a month = daily rate × 30.</p>
          </div>}
          <div className="gbox flex flex-col gap-2">
            <h3 className="text-[13px] font-semibold">Leave paid out on leaving (a day = month ÷ 30)</h3>
            {leaves.map((b) => <label key={b.id} className="flex items-center gap-2 text-[13px]"><input type="checkbox" disabled={!canEdit} checked={encash.has(b.id)} onChange={() => toggle(encash, setEncash, b.id)} />{b.name}{!b.paid && <span className="text-ink-soft">(unpaid leave)</span>}</label>)}
            <p className="text-[12px] text-ink-soft">Days left of the other types lapse.</p>
          </div>
          {canEdit && <div className="flex justify-end"><Button onClick={save} disabled={pending}>{pending ? "Saving…" : "Save rule"}</Button></div>}
        </div>
        {!none && <div className="gbox h-fit text-[12.5px]">
          <h3 className="mb-2 text-[13px] font-semibold">Check it — wage {sym}3,000 a month</h3>
          <table className="dt"><thead><tr><th>Service</th><th className="text-right">Ended by us</th><th className="text-right">Resigned</th></tr></thead>
            <tbody>{[0.5, 1, 2, 3, 5, 7, 10, 15].map((y) => { const e = ex(y); return (
              <tr key={y}><td>{y < 1 ? "6 months" : `${y} year${y === 1 ? "" : "s"}`}</td><td className="text-right tabular-nums">{num2(e.ended.amount)}</td><td className="text-right tabular-nums">{num2(e.resigned.amount)}</td></tr>
            ); })}</tbody></table>
          <p className="mt-2 text-ink-soft">These figures are a starting point. Labour law changes — check the rule with your adviser.</p>
        </div>}
      </div>
    </div>
  );
}

