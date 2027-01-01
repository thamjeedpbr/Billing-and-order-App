"use client";
import { useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import Decimal from "decimal.js";
import { confirmTransfer, saveTransfer, takeBackTransfer } from "@/app/(app)/money/transfer/actions";
import type { TransferPage, TransferRow } from "@/lib/services/transfers";
import { fromAccounts, isAccountOf, ownsAccounts, REASONS, REASON_TEXT, toAccounts, type Reason } from "@/lib/payments/transfers";
import { Alert, Badge, Button, Field, Input, Select } from "@/components/ui";
import { Modal } from "@/components/ui/Modal";
import { toast } from "@/components/ui/toast";
import { fmt } from "@/components/documents/money";
import { fmtDateTime } from "@/lib/format";
import { useTimeZone } from "@/components/phone/CountryContext";

const D = (v: string | null | undefined) => { try { const d = new Decimal(v || 0); return d.isFinite() ? d : new Decimal(0); } catch { return new Decimal(0); } };
const OFFLINE = "Could not reach the server. Check the connection and try again.";
/** fields that show their own error */
const SHOWN = new Set(["fromAccountId", "toAccountId", "personId", "personName", "amount", "referenceNo", "note"]);
const EMPTY = { from: "", to: "", amount: "", change: "less" as "less" | "more", person: "", personName: "", ref: "", note: "" };

/** Transfer money (docs/mockups/daily-money-report.html, "Transfer"): the reason first, then only the accounts it may use. */
export function TransferMoney({ branches, mine, branchId, everyBranch, allowed, people, rows, sym, accounts, closed }: TransferPage) {
  const router = useRouter();
  const own = ownsAccounts(accounts, branchId);
  const others = branches.filter((b) => b.id !== branchId);
  // where another branch's money lands: its own accounts, or the master's when it has none ("branch:account")
  const sendTo = (from: { locationId: number | null } | null) => others.flatMap((b) => {
    const list = accounts.filter((a) => isAccountOf(accounts, a, b.id) && !(a.locationId == null && from && from.locationId == null));
    return list.length ? [{ ...b, list }] : [];
  });
  // only accounts that have somewhere to send to
  const leave = (r: Reason) => fromAccounts(accounts, branchId, everyBranch, r).filter((a) => (r === "self" || r === "master" ? toAccounts(accounts, branchId, everyBranch, r, a).length > 0 : r !== "branch" || sendTo(a).length > 0));
  const can = (r: Reason) => (r !== "master" || own) && leave(r).length > 0;
  const reasons = REASONS.filter((r) => allowed.includes(r));
  const [reason, setReason] = useState<Reason | null>(reasons.find(can) ?? null);
  const [f, setF] = useState(EMPTY);
  const [errors, setErrors] = useState<Record<string, string[]>>({});
  const [message, setMessage] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const key = useRef(crypto.randomUUID()); // one per transfer: a retry after a lost answer posts it once
  const set = (p: Partial<typeof EMPTY>) => { setF({ ...f, ...p }); setErrors({}); setMessage(null); };

  const byId = (id: string) => accounts.find((a) => String(a.id) === id) ?? null;
  const from = byId(f.from);
  const [toBranch, toId] = reason === "branch" ? f.to.split(":") : ["", f.to];
  const to = byId(toId ?? "");
  const two = reason === "self" || reason === "branch" || reason === "master";
  const amount = D(f.amount), up = reason === "adjust" && f.change === "more";
  const over = !up && from?.balance != null && amount.gt(D(from.balance));
  const person = f.person === "new" ? f.personName.trim() : f.person;
  const noteMissing = (reason === "adjust" || reason === "share") && f.note.trim().length < 3;
  const ready = !!reason && !!from && amount.gt(0) && (!two || !!to) && (reason !== "share" || !!person);
  const label = (a: { name: string; locationId: number | null }) => (a.locationId == null && own ? `Master: ${a.name}` : a.name);

  const pickReason = (r: Reason) => { setReason(r); set({ from: "", to: "", note: "" }); };
  const pickFrom = (id: string) => {
    const a = byId(id);
    const fits = !f.to || !a ? true : reason === "branch" ? sendTo(a).some((b) => b.list.some((x) => `${b.id}:${x.id}` === f.to)) : reason === "self" || reason === "master" ? toAccounts(accounts, branchId, everyBranch, reason, a).some((x) => String(x.id) === f.to) : true;
    set({ from: id, to: fits ? f.to : "" });
  };

  function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!ready || over || noteMissing || pending) return;
    setErrors({}); setMessage(null);
    start(async () => {
      try {
        const r = await saveTransfer({ reason: reason!, locationId: branchId, fromAccountId: from!.id, toAccountId: two ? to!.id : null, toLocationId: reason === "branch" ? Number(toBranch) : null, change: f.change,
          personId: reason === "share" && f.person !== "new" ? Number(f.person) : null, personName: reason === "share" && f.person === "new" ? person : null, amount: f.amount.trim(), referenceNo: f.ref || null, note: f.note || null, clientKey: key.current } as never);
        if (!r.ok) { const fe = r.error.fieldErrors ?? {}; setErrors(fe); setMessage(Object.keys(fe).some((k) => SHOWN.has(k)) ? null : Object.values(fe).flat()[0] ?? r.error.message); return; }
        key.current = crypto.randomUUID();
        toast(reason === "branch" ? `${r.data.docNo} sent. ${branches.find((b) => b.id === Number(toBranch))?.name} confirms it when it arrives.` : `${r.data.docNo} saved`);
        setF(EMPTY); router.refresh();
      } catch { setMessage(OFFLINE); }
    });
  }

  const after = (a: { name: string; locationId: number | null; balance: string | null }, change: Decimal) => a.balance != null && (
    <div className="flex justify-between gap-3 py-0.5"><span className="min-w-0 truncate">{label(a)}</span><span className="shrink-0 tabular-nums"><span className="text-ink-soft">{fmt(a.balance, sym)} → </span><b className="font-semibold">{fmt(D(a.balance).plus(change).toFixed(2), sym)}</b></span></div>);
  const options = (list: typeof accounts) => list.map((a) => <option key={a.id} value={a.id}>{label(a)}</option>);

  return (<>
    {mine.length > 1 && (
      <div className="mb-3 sm:w-64"><Select value={branchId} aria-label="Branch" onChange={(e) => {
        if ((f.amount || f.note) && !window.confirm("This transfer is not saved. Leave it?")) return;
        router.push(`/money/transfer?branch=${e.target.value}`);
      }}>{mine.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}</Select></div>)}
    <div className="grid items-start gap-4 lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
      {closed ? <div className="rounded-[10px] border border-line bg-white p-4"><p className="font-semibold">{branches.find((b) => b.id === branchId)?.name} is already closed for today</p><p className="mt-0.5 text-ink-soft">New transfers go into the next day.</p></div> : reasons.length === 0 ? <div className="rounded-[10px] border border-line bg-white p-4 text-ink-soft">You can confirm money sent to this branch. Ask the owner if you also need to send money.</div> : (
      <form onSubmit={submit} data-hotkey-form className="rounded-[10px] border border-line bg-white">
        <fieldset className="p-4">
          <legend className="float-left mb-2 w-full text-[15px] font-semibold">Reason</legend>
          <div className="clear-both grid gap-2 sm:grid-cols-2">
            {reasons.map((r) => { const ok = can(r); return (
              <label key={r} className={`flex items-start gap-2.5 rounded-lg border px-3 py-2.5 ${reason === r ? "border-accent bg-brand-soft" : "border-line"} ${ok ? "cursor-pointer" : "opacity-60"}`}>
                <input type="radio" name="reason" checked={reason === r} disabled={!ok} onChange={() => pickReason(r)} className="mt-0.5 h-4 w-4 shrink-0 accent-[var(--accent)]" />
                <span className="font-medium">{REASON_TEXT[r].label}<span className="block text-[12.5px] font-normal text-ink-soft">{ok ? REASON_TEXT[r].hint : REASON_TEXT[r].blocked}</span></span>
              </label>); })}
          </div>
        </fieldset>
        {reason && (<>
          <div className="grid gap-3 border-t border-line-soft p-4 sm:grid-cols-2">
            <Field label={reason === "adjust" ? "Account" : "From"} error={errors.fromAccountId}><Select value={f.from} onChange={(e) => pickFrom(e.target.value)}><option value="">Pick an account</option>{options(leave(reason))}</Select></Field>
            {reason === "adjust" && <Field label="What is wrong"><Select value={f.change} onChange={(e) => set({ change: e.target.value as "less" | "more" })}><option value="less">App shows too much</option><option value="more">App shows too little</option></Select></Field>}
            {reason === "share" && <Field label="Pay to" error={errors.personId}><Select value={f.person} onChange={(e) => set({ person: e.target.value })}><option value="">Pick a person</option>{people.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}<option value="new">+ New person</option></Select></Field>}
            {(reason === "self" || reason === "master") && <Field label="To" error={errors.toAccountId}><Select value={f.to} onChange={(e) => set({ to: e.target.value })}><option value="">Pick an account</option>{options(from ? toAccounts(accounts, branchId, everyBranch, reason, from) : leave(reason))}</Select></Field>}
            {reason === "branch" && <Field label="To" error={errors.toAccountId}><Select value={f.to} onChange={(e) => set({ to: e.target.value })}><option value="">Pick an account</option>{sendTo(from).map((b) => <optgroup key={b.id} label={b.name}>{b.list.map((a) => <option key={a.id} value={`${b.id}:${a.id}`}>{b.name}: {a.name}</option>)}</optgroup>)}</Select></Field>}
            {reason === "share" && f.person === "new" && <div className="sm:col-span-2"><Field label="Name of the owner or partner" error={errors.personName}><Input value={f.personName} onChange={(e) => set({ personName: e.target.value })} maxLength={80} /></Field></div>}
            <Field label={`Amount (${sym})`} error={errors.amount}><Input value={f.amount} onChange={(e) => set({ amount: e.target.value.replace(/[^0-9.]/g, "") })} inputMode="decimal" placeholder="0.00" autoComplete="off" /></Field>
            <Field label="Reference no. (optional)" error={errors.referenceNo}><Input value={f.ref} onChange={(e) => set({ ref: e.target.value })} maxLength={80} /></Field>
            <div className="sm:col-span-2"><Field label={reason === "adjust" ? "Why is it wrong?" : reason === "share" ? "For which period?" : "Note (optional)"} error={errors.note}><Input value={f.note} onChange={(e) => set({ note: e.target.value })} maxLength={300} placeholder={reason === "share" ? "For example, December 2026" : undefined} /></Field></div>
          </div>
          <div className="border-t border-line-soft px-4 py-3 text-[13.5px]">
            {!ready || !from ? <span className="text-ink-soft">Fill in the accounts and the amount to see the new balance.</span> : <>
              {after(from, up ? amount : amount.neg())}
              {to && reason !== "branch" && after(to, amount)}
              {reason === "branch" && <p className="text-ink-soft">{branches.find((b) => b.id === Number(toBranch))?.name} gets it after confirming.</p>}
              {reason === "share" && <p className="text-ink-soft">Taken from the owners&apos; profit. It is not counted as an expense.</p>}
              {reason === "adjust" && <p className="text-ink-soft">The difference goes to Cash Short / Excess in the accounts.</p>}
            </>}
          </div>
          {message && <div className="px-4 pb-3"><Alert>{message}</Alert></div>}
          <div className="flex flex-wrap items-center justify-end gap-2 border-t border-line-soft px-4 py-3">
            <span className="mr-auto text-[13px] text-ink-soft max-sm:w-full">{over ? <span className="text-stop">Only {fmt(Decimal.max(D(from!.balance), 0).toFixed(2), sym)} in {from!.name}</span> : ready && noteMissing ? (reason === "share" ? "Write the period" : "Write the reason") : ""}</span>
            <Button type="submit" hotkey="Ctrl+S" disabled={pending || !ready || over || noteMissing} className="max-sm:w-full">{pending ? "Saving…" : reason === "adjust" ? "Save adjustment" : reason === "share" ? "Pay share" : "Transfer"}</Button>
          </div>
        </>)}
      </form>)}
      <TodayList rows={rows} sym={sym} />
    </div>
  </>);
}

export function TodayList({ rows, sym, title = "Today", empty = "No transfers today", action }: { rows: TransferRow[]; sym: string; title?: string; empty?: string; action?: React.ReactNode }) {
  const tz = useTimeZone(), router = useRouter();
  const [ask, setAsk] = useState<{ kind: "confirm" | "back"; row: TransferRow } | null>(null);
  const [why, setWhy] = useState(""), [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const open = (kind: "confirm" | "back", row: TransferRow) => { setAsk({ kind, row }); setWhy(""); setError(null); };
  const go = (e: React.FormEvent) => {
    e.preventDefault(); if (!ask) return; setError(null);
    start(async () => {
      try {
        const r = ask.kind === "confirm" ? await confirmTransfer({ id: ask.row.id }) : await takeBackTransfer({ id: ask.row.id, reason: why });
        if (!r.ok) return setError(r.error.fieldErrors ? Object.values(r.error.fieldErrors).flat().join(", ") : r.error.message);
        toast(ask.kind === "confirm" ? `${ask.row.docNo} confirmed` : `${ask.row.docNo} taken back`);
        setAsk(null); router.refresh();
      } catch { setError(OFFLINE); }
    });
  };
  return (
    <section className={`rounded-[10px] border border-line bg-white ${rows.some((r) => r.canConfirm) ? "max-lg:order-first" : ""}`}>
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line-soft px-4 py-2.5"><h2 className="text-[15px] font-semibold">{title}</h2>{action}</div>
      {rows.length === 0 ? <p className="px-4 py-6 text-center text-ink-soft">{empty}</p> : rows.map((r) => (
        <div key={r.id} className="border-b border-line-soft px-4 py-2.5 last:border-b-0">
          <div className="flex items-start justify-between gap-3">
            <span className={`min-w-0 break-words font-medium ${r.state === "cancelled" ? "text-ink-soft line-through" : ""}`}>{r.line}</span>
            <span className={`shrink-0 font-semibold tabular-nums ${r.state === "cancelled" ? "text-ink-soft line-through" : ""}`}>{r.sign === "-" ? "−" : r.sign}{fmt(r.amount, sym)}</span>
          </div>
          <div className="mt-0.5 break-words text-[12.5px] text-ink-soft">{[r.branch, r.note, r.ref && `Ref. ${r.ref}`, r.docNo, `${fmtDateTime(r.at, tz)} by ${r.by}`].filter(Boolean).join(" · ")}</div>
          {r.state === "cancelled" && <div className="mt-1.5"><Badge>Cancelled</Badge></div>}
          {r.state === "waiting" && (
            <div className="mt-1.5 flex flex-wrap items-center gap-2">
              <Badge tone="amber">{r.sign === "+" ? "Waiting for you to confirm" : `Waiting for ${r.branch ?? "the branch"}`}</Badge>
              {r.canConfirm && <Button type="button" className="ml-auto" onClick={() => open("confirm", r)}>Confirm</Button>}
              {r.canTakeBack && <Button type="button" variant="secondary" className="ml-auto" onClick={() => open("back", r)}>Take back</Button>}
            </div>)}
        </div>))}
      {ask && (
        <Modal title={ask.kind === "confirm" ? "Confirm the money arrived" : "Take the money back"} onClose={() => setAsk(null)}>
          <form onSubmit={go} className="flex flex-col gap-3">
            <p>{ask.row.line}, <b className="font-semibold">{fmt(ask.row.amount, sym)}</b>. {ask.kind === "confirm" ? "Count it first. It is added to this branch's account when you confirm." : "It goes back to the account it left."}</p>
            {ask.kind === "back" && <Field label="Why?" required><Input value={why} onChange={(e) => setWhy(e.target.value)} maxLength={300} autoFocus /></Field>}
            {error && <Alert>{error}</Alert>}
            <div className="flex justify-end gap-2"><Button type="button" variant="secondary" onClick={() => setAsk(null)} className="max-sm:flex-1">Close</Button>
              <Button type="submit" disabled={pending || (ask.kind === "back" && why.trim().length < 3)} className="max-sm:flex-1">{pending ? "Saving…" : ask.kind === "confirm" ? "Money arrived" : "Take back"}</Button></div>
          </form>
        </Modal>)}
    </section>
  );
}
