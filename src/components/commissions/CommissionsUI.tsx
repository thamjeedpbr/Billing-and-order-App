"use client";
import { payChoices } from "@/lib/payments/branch-accounts";
import Link from "next/link";
import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Alert, Button, Checkbox, Field, Input, Select } from "@/components/ui";
import { Toggle } from "@/components/store/StoreUI";
import { Modal } from "@/components/ui/Modal";
import { toast } from "@/components/ui/toast";
import { InfiniteTable, type Col, type Page } from "@/components/ui/InfiniteTable";
import { fmt } from "@/components/documents/money";
import { getAccountsForMethod, type PaymentAccountOption, type PaymentMethodOption } from "@/components/payments/CollectPaymentModal";
import { payCommissionAction, recalculateCommissionsAction, saveAgentModeAction, saveCommissionRuleAction, stopCommissionRuleAction } from "@/app/(app)/commissions/actions";
import { AGENT_MODES, AGENT_MODE_LABEL, COMMISSION_BASES_FOR, COMMISSION_BASIS_LABEL as BASIS_LABEL, COMMISSION_MODULE_LABEL as MODULE_LABEL, type AgentMode, type CommissionBasis, type CommissionModule } from "@/lib/commission-rules";
import type { EntryRow } from "@/lib/services/commissions";
import { plainSigns } from "@/lib/currency-signs";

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
  const [locationId, setLocationId] = useState(String(opts.defaultLocationId ?? opts.locations[0]?.id ?? ""));
  const choices = payChoices(opts.methods, opts.accounts, Number(locationId) || null); // a branch's own payment accounts
  const cash = choices.methods.filter((m) => m.kind !== "credit");
  const [amount, setAmount] = useState(Number(pending).toFixed(2));
  const [paidOn, setPaidOn] = useState(today());
  const [picked, setMethodId] = useState("");
  const methodId = cash.some((m) => String(m.id) === picked) ? picked : String(cash[0]?.id ?? "");
  const method = cash.find((m) => String(m.id) === methodId);
  const accounts = method ? getAccountsForMethod(method, choices.accounts) : [];
  const [accountId, setAccountId] = useState("");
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
          {opts.locations.length > 1 && <Field label="Location"><Select value={locationId} onChange={(e) => { setLocationId(e.target.value); setAccountId(""); }}>{opts.locations.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}</Select></Field>}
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
  const [usedOnly, setUsedOnly] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const save = () => start(async () => {
    const r = await saveCommissionRuleAction({ userId, module, basis, rateType, rate, usedOnly: module === "sale" && usedOnly });
    if (!r.ok) { setErr(r.error.fieldErrors ? Object.values(r.error.fieldErrors).flat().join(" ") || r.error.message : r.error.message); return; }
    toast("Rule saved"); onClose(); router.refresh();
  });
  return (
    <Modal title="New commission rule" onClose={onClose}>
      <div className="flex flex-col gap-3">
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Staff"><Select value={userId} onChange={(e) => setUserId(e.target.value)}>{staff.map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}</Select></Field>
          <Field label="Earns on"><Select value={module} onChange={(e) => { const m = e.target.value as CommissionModule; setModule(m); setBasis(COMMISSION_BASES_FOR[m][0]!); }}>{modules.map((m) => <option key={m} value={m}>{MODULE_LABEL[m]}</option>)}</Select></Field>
          <Field label="Worked out on" hint={basis === "profit" ? "Bill before tax minus the cost of the stock it used" : basis === "labour" ? "Only the labour / service lines of the job bill" : basis === "order_paid" ? "Earned only as the bill is paid — part payments earn their share, dated when the money comes in" : "The bill before tax, after discounts, minus returns"}>
            <Select value={basis} onChange={(e) => setBasis(e.target.value as CommissionBasis)}>{COMMISSION_BASES_FOR[module].map((b) => <option key={b} value={b}>{BASIS_LABEL[b]}</option>)}</Select>
          </Field>
          <Field label="Rate"><div className="flex gap-1.5">
            <Input type="number" min="0" step="any" value={rate} onChange={(e) => setRate(e.target.value)} placeholder="0" />
            <Select value={rateType} onChange={(e) => setRateType(e.target.value as "percentage" | "fixed")} className="!w-36"><option value="percentage">%</option><option value="fixed">{plainSigns(sym)} per bill</option></Select>
          </div></Field>
        </div>
        {module === "sale" && <div><Checkbox label="Only used / second-hand items" checked={usedOnly} onChange={(e) => setUsedOnly(e.target.checked)} />
          <p className="mt-0.5 text-[12px] text-ink-soft">Earns only on the used devices / second-hand items on the bill (their share of any bill discount comes off). Kept apart from their normal sales rule.</p></div>}
        <p className="text-[12.5px] text-ink-soft">A person has one rule per module (plus one &ldquo;used items only&rdquo; sales rule): saving replaces their current one from now on. Bills already made keep the rule they were made under.</p>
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
  const src = (r: EntryRow) => (r.jobId ? `/repairs/${r.jobId}` : r.rentalId ? `/rentals/${r.rentalId}` : r.sourceId == null ? null : `/sales/${r.sourceId}`);
  const cols: Col<EntryRow>[] = [
    { key: "date", label: "Date", render: (r) => <span className="tabular-nums">{r.entryDate}</span> },
    ...(showName ? [{ key: "who", label: "Staff", render: (r: EntryRow) => <span className="font-medium">{r.name}</span> }] : []),
    { key: "src", label: "Bill", render: (r) => { const to = src(r); return <div className="min-w-0">{to ? <Link href={to} className="font-semibold text-accent hover:underline">{r.docNo ?? `#${r.sourceId}`}</Link> : <span className="text-ink-soft">—</span>}{r.note && <div className="text-[11.5px] text-ink-soft">{r.note}</div>}</div>; } },
    { key: "rule", label: "Rule", render: (r) => <span className="text-ink-soft">{MODULE_LABEL[r.module as CommissionModule] ?? r.module} · {BASIS_LABEL[r.basis as CommissionBasis] ?? r.basis} · {r.rateType === "fixed" ? fmt(r.rate, sym) : `${Number(r.rate)}%`}</span> },
    { key: "base", label: "On", align: "right", render: (r) => <span className="tabular-nums text-ink-soft">{fmt(r.baseAmount, sym)}</span> },
    { key: "amt", label: "Commission", align: "right", render: (r) => <span className={`font-semibold tabular-nums ${Number(r.amount) < 0 ? "text-stop" : ""}`}>{fmt(r.amount, sym)}</span> },
  ];
  return <InfiniteTable columns={cols} initial={initial} loadMore={loadMore} rowKey={(r) => r.id} empty={empty} />;
}

// ───────────────────────────── recalculate a period ─────────────────────────────
/** Re-run the commission sync for every bill in a period (fills in bills billed before a rule existed). */
export function RecalcButton({ from, to }: { from?: string; to?: string }) {
  const [open, setOpen] = useState(false);
  return (<>
    <Button variant="secondary" onClick={() => setOpen(true)}>Recalculate period</Button>
    {open && <RecalcModal from={from} to={to} onClose={() => setOpen(false)} />}
  </>);
}
function RecalcModal({ from, to, onClose }: { from?: string; to?: string; onClose: () => void }) {
  const router = useRouter(); const [busy, start] = useTransition();
  const [f, setF] = useState(from || `${today().slice(0, 7)}-01`);
  const [t, setT] = useState(to || today());
  const [err, setErr] = useState<string | null>(null);
  const run = () => start(async () => {
    const r = await recalculateCommissionsAction({ from: f, to: t });
    if (!r.ok) { setErr(r.error.fieldErrors ? Object.values(r.error.fieldErrors).flat().join(" ") || r.error.message : r.error.message); return; }
    toast(`${r.data.bills} bills checked, ${r.data.bills_changed} corrected`); onClose(); router.refresh();
  });
  return (
    <Modal title="Recalculate commissions" onClose={onClose}>
      <div className="flex flex-col gap-3">
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Bills from"><Input type="date" value={f} onChange={(e) => setF(e.target.value)} /></Field>
          <Field label="To"><Input type="date" value={t} onChange={(e) => setT(e.target.value)} /></Field>
        </div>
        <p className="text-[12.5px] text-ink-soft">Every bill dated in these days is checked again. A bill made before its seller had a rule takes the rule they have now; anything out of step is corrected with a new entry dated today. Nothing already earned is deleted.</p>
        {err && <Alert>{err}</Alert>}
        <div className="flex justify-end gap-2"><Button variant="secondary" onClick={onClose}>Back</Button><Button disabled={busy || !f || !t} onClick={run}>{busy ? "Working…" : "Recalculate"}</Button></div>
      </div>
    </Modal>
  );
}

// ───────────────────────────── who earns on a sale ─────────────────────────────
export function AgentModeForm({ value }: { value: AgentMode }) {
  const router = useRouter(); const [busy, start] = useTransition();
  const [mode, setMode] = useState<AgentMode>(value);
  const on = mode !== "logged_in_user";
  const save = (m: AgentMode) => { const was = mode; setMode(m); start(async () => {
    const r = await saveAgentModeAction({ agentMode: m });
    if (!r.ok) { setMode(was); toast(r.error.message, "error"); } else { toast("Saved"); router.refresh(); }
  }); };
  return (
    <div className="gbox flex flex-wrap items-center gap-3 p-3 text-[13px]">
      <span className="flex items-center gap-2 font-semibold"><Toggle on={on} disabled={busy} label="Sales agents on bills" onChange={(v) => save(v ? "selected_user" : "logged_in_user")} />Sales agents on bills</span>
      {on && <Select aria-label="Who can be picked" value={mode} onChange={(e) => save(e.target.value as AgentMode)} disabled={busy} className="!w-80">{AGENT_MODES.filter((m) => m !== "logged_in_user").map((m) => <option key={m} value={m}>{AGENT_MODE_LABEL[m]}</option>)}</Select>}
      <span className="text-[12px] text-ink-soft">{!on ? "Off: no agent box on the POS, the bill screen or menu links. The person who bills it earns." : mode === "dedicated_agents" ? "Mark sales agents under Settings › Users (Commission agent). No agent picked = the biller earns." : "Any staff member can be picked on the bill. No agent picked = the biller earns."}</span>
    </div>
  );
}
