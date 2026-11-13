"use client";
import Link from "next/link";
import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Alert, Button, Field, Input, Select } from "@/components/ui";
import { Modal } from "@/components/ui/Modal";
import { toast } from "@/components/ui/toast";
import { InfiniteTable, type Col, type Page } from "@/components/ui/InfiniteTable";
import { fmt } from "@/components/documents/money";
import { getAccountsForMethod, type PaymentAccountOption, type PaymentMethodOption } from "@/components/payments/CollectPaymentModal";
import { payCommissionAction, saveCommissionRuleAction, stopCommissionRuleAction } from "@/app/(app)/commissions/actions";
import { COMMISSION_BASES_FOR, COMMISSION_BASIS_LABEL as BASIS_LABEL, COMMISSION_MODULE_LABEL as MODULE_LABEL, type CommissionBasis, type CommissionModule } from "@/lib/commission-rules";
import type { EntryRow } from "@/lib/services/commissions";

/** Staff commissions screens (modules/commissions.md): payout sheet, rules editor, ledger grid. */
const today = () => new Date().toLocaleDateString("en-CA");

// ───────────────────────────── payout ─────────────────────────────
export type PayoutOptions = { methods: PaymentMethodOption[]; accounts: PaymentAccountOption[]; locations: Array<{ id: number; name: string }>; defaultLocationId: number | null };

export function PayButton({ userId, name, pending, sym, opts, from, to }: { userId: number; name: string; pending: string; sym: string; opts: PayoutOptions; from?: string; to?: string }) {
  const [open, setOpen] = useState(false);
  if (Number(pending) <= 0.005) return null;
  return (<>
    <Button variant="secondary" className="h-8 px-2" onClick={() => setOpen(true)}>Pay</Button>
    {open && <PayoutModal userId={userId} name={name} pending={pending} sym={sym} opts={opts} from={from} to={to} onClose={() => setOpen(false)} />}
  </>);
}

function PayoutModal({ userId, name, pending, sym, opts, from, to, onClose }: { userId: number; name: string; pending: string; sym: string; opts: PayoutOptions; from?: string; to?: string; onClose: () => void }) {
  const router = useRouter(); const [busy, start] = useTransition();
  const cash = opts.methods.filter((m) => m.kind !== "credit");
  const [amount, setAmount] = useState(Number(pending).toFixed(2));
  const [paidOn, setPaidOn] = useState(today());
  const [methodId, setMethodId] = useState(String(cash[0]?.id ?? ""));
  const method = cash.find((m) => String(m.id) === methodId);
  const accounts = method ? getAccountsForMethod(method, opts.accounts) : [];
  const [accountId, setAccountId] = useState("");
  const [locationId, setLocationId] = useState(String(opts.defaultLocationId ?? opts.locations[0]?.id ?? ""));
  const [note, setNote] = useState("");
  const [err, setErr] = useState<string | null>(null);
  const save = () => start(async () => {
    const r = await payCommissionAction({ userId, amount, paidOn, locationId, paymentMethodId: methodId, accountId: accountId || null, periodFrom: from || null, periodTo: to || null, note });
    if (!r.ok) { setErr(r.error.fieldErrors ? Object.values(r.error.fieldErrors).flat().join(" ") || r.error.message : r.error.message); return; }
    toast(`Paid — expense ${r.data.docNo}`); onClose(); router.refresh();
  });
  return (
    <Modal title={`Pay commission — ${name}`} onClose={onClose}>
      <div className="flex flex-col gap-3">
        <p className="text-[13.5px] text-ink-soft">Pending {fmt(pending, sym)}. This records an expense (Staff commission) paid now.</p>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Amount"><Input type="number" min="0" step="any" value={amount} onChange={(e) => setAmount(e.target.value)} /></Field>
          <Field label="Paid on"><Input type="date" value={paidOn} onChange={(e) => setPaidOn(e.target.value)} /></Field>
          <Field label="Paid by"><Select value={methodId} onChange={(e) => { setMethodId(e.target.value); setAccountId(""); }}>{cash.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}</Select></Field>
          {accounts.length > 0 && <Field label="From account"><Select value={accountId} onChange={(e) => setAccountId(e.target.value)}><option value="">Default</option>{accounts.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}</Select></Field>}
          {opts.locations.length > 1 && <Field label="Location"><Select value={locationId} onChange={(e) => setLocationId(e.target.value)}>{opts.locations.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}</Select></Field>}
          <Field label="Note"><Input value={note} onChange={(e) => setNote(e.target.value)} placeholder="Optional" /></Field>
        </div>
        {err && <Alert>{err}</Alert>}
        <div className="flex justify-end gap-2"><Button variant="secondary" onClick={onClose}>Back</Button><Button variant="money" disabled={busy} onClick={save}>{busy ? "Saving…" : "Pay"}</Button></div>
      </div>
    </Modal>
  );
}

// ───────────────────────────── rules ─────────────────────────────
export type RuleRow = { id: number; userId: number; name: string; module: string; basis: string; rateType: string; rate: string; isActive: boolean; createdAt: string; deactivatedAt: string | null };

export function NewRuleButton({ staff, modules, sym }: { staff: Array<{ id: number; name: string }>; modules: CommissionModule[]; sym: string }) {
  const [open, setOpen] = useState(false);
  return (<>
    <Button variant="primary" hotkey="F2" data-hotkey="new" onClick={() => setOpen(true)}>New rule</Button>
    {open && <RuleModal staff={staff} modules={modules} sym={sym} onClose={() => setOpen(false)} />}
  </>);
}

function RuleModal({ staff, modules, sym, onClose }: { staff: Array<{ id: number; name: string }>; modules: CommissionModule[]; sym: string; onClose: () => void }) {
  const router = useRouter(); const [busy, start] = useTransition();
  const [userId, setUserId] = useState(String(staff[0]?.id ?? ""));
  const [module, setModule] = useState<CommissionModule>(modules[0] ?? "sale");
  const [basis, setBasis] = useState<CommissionBasis>(COMMISSION_BASES_FOR[modules[0] ?? "sale"][0]!);
  const [rateType, setRateType] = useState<"percentage" | "fixed">("percentage");
  const [rate, setRate] = useState("");
  const [err, setErr] = useState<string | null>(null);
  const save = () => start(async () => {
    const r = await saveCommissionRuleAction({ userId, module, basis, rateType, rate });
    if (!r.ok) { setErr(r.error.fieldErrors ? Object.values(r.error.fieldErrors).flat().join(" ") || r.error.message : r.error.message); return; }
    toast("Rule saved"); onClose(); router.refresh();
  });
  return (
    <Modal title="New commission rule" onClose={onClose}>
      <div className="flex flex-col gap-3">
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Staff"><Select value={userId} onChange={(e) => setUserId(e.target.value)}>{staff.map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}</Select></Field>
          <Field label="Earns on"><Select value={module} onChange={(e) => { const m = e.target.value as CommissionModule; setModule(m); setBasis(COMMISSION_BASES_FOR[m][0]!); }}>{modules.map((m) => <option key={m} value={m}>{MODULE_LABEL[m]}</option>)}</Select></Field>
          <Field label="Worked out on" hint={basis === "profit" ? "Bill before tax minus the cost of the stock it used" : basis === "labour" ? "Only the labour / service lines of the job bill" : "The bill before tax, after discounts, minus returns"}>
            <Select value={basis} onChange={(e) => setBasis(e.target.value as CommissionBasis)}>{COMMISSION_BASES_FOR[module].map((b) => <option key={b} value={b}>{BASIS_LABEL[b]}</option>)}</Select>
          </Field>
          <Field label="Rate"><div className="flex gap-1.5">
            <Input type="number" min="0" step="any" value={rate} onChange={(e) => setRate(e.target.value)} placeholder="0" />
            <Select value={rateType} onChange={(e) => setRateType(e.target.value as "percentage" | "fixed")} className="!w-36"><option value="percentage">%</option><option value="fixed">{sym} per bill</option></Select>
          </div></Field>
        </div>
        <p className="text-[12.5px] text-ink-soft">A person has one rule per module: saving replaces their current one from now on. Bills already made keep the rule they were made under.</p>
        {err && <Alert>{err}</Alert>}
        <div className="flex justify-end gap-2"><Button variant="secondary" onClick={onClose}>Back</Button><Button disabled={busy || !userId || rate === ""} onClick={save}>{busy ? "Saving…" : "Save rule"}</Button></div>
      </div>
    </Modal>
  );
}

export function StopRuleButton({ id }: { id: number }) {
  const router = useRouter(); const [busy, start] = useTransition();
  return <Button variant="ghost" className="h-8 px-2 !text-red-700" disabled={busy} onClick={() => start(async () => {
    const r = await stopCommissionRuleAction({ id });
    if (!r.ok) toast(r.error.message, "error"); else { toast("Rule stopped"); router.refresh(); }
  })}>Stop</Button>;
}

// ───────────────────────────── ledger ─────────────────────────────
export function EntriesTable({ initial, loadMore, sym, showName, empty }: { initial: Page<EntryRow>; loadMore: (page: number) => Promise<{ rows: EntryRow[]; total: number }>; sym: string; showName: boolean; empty: React.ReactNode }) {
  const src = (r: EntryRow) => (r.jobId ? `/repairs/${r.jobId}` : r.rentalId ? `/rentals/${r.rentalId}` : `/sales/${r.sourceId}`);
  const cols: Col<EntryRow>[] = [
    { key: "date", label: "Date", render: (r) => <span className="tabular-nums">{r.entryDate}</span> },
    ...(showName ? [{ key: "who", label: "Staff", render: (r: EntryRow) => <span className="font-medium">{r.name}</span> }] : []),
    { key: "src", label: "Bill", render: (r) => <div className="min-w-0"><Link href={src(r)} className="font-semibold text-accent hover:underline">{r.docNo ?? `#${r.sourceId}`}</Link>{r.note && <div className="text-[11.5px] text-ink-soft">{r.note}</div>}</div> },
    { key: "rule", label: "Rule", render: (r) => <span className="text-ink-soft">{MODULE_LABEL[r.module as CommissionModule] ?? r.module} · {BASIS_LABEL[r.basis as CommissionBasis] ?? r.basis} · {r.rateType === "fixed" ? fmt(r.rate, sym) : `${Number(r.rate)}%`}</span> },
    { key: "base", label: "On", align: "right", render: (r) => <span className="tabular-nums text-ink-soft">{fmt(r.baseAmount, sym)}</span> },
    { key: "amt", label: "Commission", align: "right", render: (r) => <span className={`font-semibold tabular-nums ${Number(r.amount) < 0 ? "text-stop" : ""}`}>{fmt(r.amount, sym)}</span> },
  ];
  return <InfiniteTable columns={cols} initial={initial} loadMore={loadMore} rowKey={(r) => r.id} empty={empty} />;
}
