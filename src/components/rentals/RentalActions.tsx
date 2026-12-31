"use client";
import { EditRentalBill, type RentalBill } from "./EditRentalBill";
import { MultiPayField, splitProblem, type SplitLine } from "@/components/payments/MultiPay";
import { asPayments } from "@/lib/payments/multi-pay";
import { createContext, useContext, useEffect, useRef, useState, useTransition, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import Decimal from "decimal.js";
import { addRentalItem, adjustRental, cancelOptions, cancelRental, collectRentalMoney, confirmPreview, confirmRental, deleteDraftRental, extendRental, handOverRental, interimRentalBill, previewExtend, previewTakeBack, refundRental, searchRentable, setRentalDetails, settleRental, swapCandidates, swapImpact, swapRentalUnit, takeBackRental } from "@/app/(app)/rentals/actions";
import { Alert, Button, Checkbox, Field, Input, LinkButton, Select, Textarea } from "@/components/ui";
import { Modal } from "@/components/ui/Modal";
import { toast } from "@/components/ui/toast";
import { fmt, fmtPlain } from "@/components/documents/money";
import { fmtDateTime } from "@/lib/format";
import { useTimeZone } from "@/components/phone/CountryContext";
import { fromLocalInput, toLocalInput } from "./util";
import { SignaturePad, saveSignature, type PadHandle } from "@/components/shared/Signature";
import { AccountPick, type MethodLite } from "@/components/payments/AccountPick";
import type { PaymentAccountOption } from "@/components/payments/CollectPaymentModal";
import { plainSigns } from "@/lib/currency-signs";

type Method = MethodLite;
/** the business's money accounts, for "Into account" under every money row (AccountPick) */
const Accounts = createContext<PaymentAccountOption[]>([]);
export type ActionRental = {
  id: number; rentNo: string; status: string; endAt: string; depositRequired: string; cancellationFee: number;
  money: { total: string; held: string; advanceLeft: string; due: string | null; billStatus: string | null };
  outBookings: Array<{ id: number; name: string; serial: string | null; qty: string; endAt: string; bulk: boolean }>;
  locationId: number; startAt: string; earlyReturn: "full" | "requote"; billedUntil: string | null; idProofMissing: boolean;
  /** a day or more of rent not yet billed and the period still running ("Bill so far") */
  interimDue: boolean;
  /** lines still booked / out (per-line extend) */
  liveLines: Array<{ id: number; name: string; serial: string | null; endAt: string }>;
  /** unit bookings that can be swapped */
  swappable: Array<{ id: number; name: string; serial: string | null; status: string }>;
  addons: Array<{ id: number; name: string; qty: string }>;
  discountType: "fixed" | "percentage" | null; discountValue: string;
  /** lines for the insurance switch (Change discount / insurance) */
  lines: Array<{ id: number; name: string; serial: string | null; insurance: boolean; hasInsurance: boolean }>;
  /** what the shop owes the customer now (unused advance / deposit of a finished rental) */
  owed: { advance: string; deposit: string; total: string };
  /** it was handed over (cancel offers "time used" / "full charge") */
  started: boolean;
  /** unit-tracked lines with no unit yet (Confirm shows the picker) */
  unpinned: number;
  /** commission agent picker (empty = the biller earns / module off) and this rental's own insurance terms */
  agents: Array<{ id: number; name: string }>; agentId: number | null; insuranceTerms: string | null; insuranceDefault: string;
  /** a quote with no bill and no money: it can be deleted outright */
  deletable: boolean;
  /** Edit bill on a billed rental; null = not billed, or locked (the Money box says why) */
  bill: RentalBill | null;
};
export type ActionPerms = { discount: boolean; swap: boolean; update: boolean; confirm: boolean; handover: boolean; extend: boolean; takeBack: boolean; bill: boolean; cancel: boolean; depositCollect: boolean; depositApply: boolean; depositRefund: boolean; chargeDamage: boolean; waiveLateFee: boolean; refund: boolean; remove: boolean;
  /** Edit bill: change the rent, leave the rest due, give other money than the deposit back */ editPrice: boolean; credit: boolean; payRefund: boolean };

const D = (v: string | number | null | undefined) => { try { return new Decimal(v || 0); } catch { return new Decimal(0); } };

type Open = null | "handover" | "money" | "extend" | "takeback" | "settle" | "cancel" | "swap" | "additem" | "interim" | "adjust" | "confirm" | "refund" | "details" | "edit-bill";
/** `initial`: a modal to open straight away (the rentals list's row actions link here with ?do=money / cancel / refund). */
export function RentalActions({ r, can, methods, accounts = [], sym, initial = null }: { r: ActionRental; can: ActionPerms; methods: Method[]; accounts?: PaymentAccountOption[]; sym: string; initial?: string | null }) {
  const router = useRouter();
  const s0 = r.status;
  const allowed: Record<string, boolean> = {
    money: ["confirmed", "out", "returned"].includes(s0) && can.handover, cancel: ["draft", "confirmed", "out", "returned"].includes(s0) && can.cancel && r.money.billStatus !== "final",
    refund: can.refund && Number(r.owed.total) > 0, "edit-bill": !!r.bill, handover: s0 === "confirmed" && can.handover, takeback: s0 === "out" && can.takeBack, settle: s0 === "returned" && can.bill,
  };
  const [open, setOpen] = useState<Open>(initial && allowed[initial] ? (initial as Open) : null);
  const [pending, start] = useTransition();
  const done = (msg: string) => { setOpen(null); toast(msg); router.refresh(); };
  const close = () => setOpen(null);
  const run = <T,>(p: Promise<{ ok: true; data: T } | { ok: false; error: { message: string } }>, msg: string | ((d: T) => string)) => start(async () => {
    const res = await p;
    if (res.ok) done(typeof msg === "function" ? msg(res.data) : msg); else toast(res.error.message, "error");
  });
  const s = r.status;
  return (<Accounts.Provider value={accounts}>
    {s === "draft" && can.confirm && <Button variant="money" disabled={pending} onClick={() => (r.unpinned > 0 ? setOpen("confirm") : run(confirmRental({ id: r.id, units: [] }), `${r.rentNo} booked`))}>Confirm</Button>}
    {allowed.refund && <Button variant="secondary" onClick={() => setOpen("refund")}>Refund</Button>}
    {s === "confirmed" && can.handover && <Button variant="money" onClick={() => setOpen("handover")} hotkey="F2" data-hotkey="new">Hand over</Button>}
    {s === "out" && can.takeBack && <Button variant="money" onClick={() => setOpen("takeback")} hotkey="F2" data-hotkey="new">Take back</Button>}
    {s === "returned" && can.bill && <Button variant="money" onClick={() => setOpen("settle")} hotkey="F2" data-hotkey="new">Bill & settle</Button>}
    {allowed["edit-bill"] && <Button variant="secondary" onClick={() => setOpen("edit-bill")}>Edit bill</Button>}
    {(s === "confirmed" || s === "out") && can.extend && <Button variant="secondary" onClick={() => setOpen("extend")}>Extend</Button>}
    {(s === "confirmed" || s === "out") && can.swap && r.swappable.length > 0 && <Button variant="secondary" onClick={() => setOpen("swap")}>Swap unit</Button>}
    {(s === "confirmed" || s === "out") && can.update && <Button variant="secondary" onClick={() => setOpen("additem")}>Add item</Button>}
    {s === "out" && can.bill && r.interimDue && <Button variant="secondary" onClick={() => setOpen("interim")}>Bill so far</Button>}
    {(s === "draft" || s === "confirmed") && can.update && <LinkButton href={`/rentals/${r.id}/edit`}>Edit</LinkButton>}
    {["confirmed", "out", "returned"].includes(s) && can.update && r.money.billStatus !== "final" && <Button variant="secondary" onClick={() => setOpen("adjust")}>Discount / insurance</Button>}
    {["confirmed", "out", "returned"].includes(s) && can.handover && <Button variant="secondary" onClick={() => setOpen("money")}>Take money</Button>}
    <LinkButton href={`/rentals/${r.id}/agreement`} target="_blank" variant="ghost">{s === "draft" ? "Print quote" : "Print agreement"}</LinkButton>
    {s !== "cancelled" && can.update && (r.agents.length > 0 || s !== "closed") && <Button variant="ghost" onClick={() => setOpen("details")}>{r.agents.length ? "Agent & terms" : "Insurance terms"}</Button>}
    {allowed.cancel && <Button variant="ghost" className="!text-red-700" onClick={() => setOpen("cancel")}>Cancel rental</Button>}
    {s === "draft" && r.deletable && can.remove && <Button variant="ghost" className="!text-red-700" disabled={pending} onClick={() => { if (window.confirm(`Delete the quote ${r.rentNo}? Nothing of it is kept.`)) start(async () => { const res = await deleteDraftRental({ id: r.id }); if (res.ok) { toast(`${r.rentNo} deleted`); router.push("/rentals"); router.refresh(); } else toast(res.error.message, "error"); }); }}>Delete quote</Button>}

    {open === "confirm" && <ConfirmUnits r={r} pending={pending} onClose={close} onSubmit={(units) => run(confirmRental({ id: r.id, units }), `${r.rentNo} booked`)} />}
    {open === "refund" && <Refund r={r} can={can} methods={methods} sym={sym} pending={pending} onClose={close} onSubmit={(v) => run(refundRental(v), (d) => (v.to === "wallet" ? `${fmt(d.refunded, sym)} left in the wallet` : `${fmt(d.refunded, sym)} refunded`))} />}
    {open === "details" && <Details r={r} pending={pending} onClose={close} onSubmit={(v) => run(setRentalDetails(v), "Saved")} />}

    {open === "handover" && <HandOver r={r} can={can} methods={methods} sym={sym} pending={pending} onClose={close} onSubmit={(v) => run(handOverRental(v), "Handed over")} />}
    {open === "money" && <TakeMoney r={r} can={can} methods={methods} sym={sym} pending={pending} onClose={close} onSubmit={(v) => run(collectRentalMoney(v), "Money recorded")} />}
    {open === "extend" && <Extend r={r} sym={sym} pending={pending} onClose={close} onSubmit={(endAt, lineIds, mode) => run(extendRental({ id: r.id, endAt, lineIds, mode }), (d) => `Extended (${Number(d.delta) >= 0 ? "+" : ""}${fmt(d.delta, sym)})`)} />}
    {open === "takeback" && <TakeBack r={r} can={can} sym={sym} pending={pending} onClose={close} onSubmit={(items, addons, discount) => run(takeBackRental({ id: r.id, items, addons, discount }), (d) => (d.allBack ? "All back — bill & settle next" : "Taken back"))} />}
    {open === "adjust" && <Adjust r={r} can={can} sym={sym} pending={pending} onClose={close} onSubmit={(v) => run(adjustRental(v), "Rental changed — the bill follows")} />}
    {open === "swap" && <Swap r={r} pending={pending} onClose={close} onSubmit={(v) => run(swapRentalUnit(v), (d) => `Swapped to ${d.serial}${d.affected.length ? ` — ${d.affected.length} later booking${d.affected.length === 1 ? "" : "s"} to re-plan` : ""}`)} />}
    {open === "additem" && <AddItem r={r} sym={sym} pending={pending} onClose={close} onSubmit={(v) => run(addRentalItem(v), r.status === "out" ? "Item added and handed over" : "Item added")} />}
    {open === "interim" && <Interim r={r} methods={methods} sym={sym} pending={pending} onClose={close} onSubmit={(v) => run(interimRentalBill(v), (d) => `Bill ${d.docNo ?? ""} for ${fmt(d.total, sym)}`)} />}
    {open === "settle" && <Settle r={r} can={can} methods={methods} sym={sym} pending={pending} onClose={close} onDiscount={can.update && r.money.billStatus !== "final" ? () => setOpen("adjust") : undefined} onSubmit={(v) => run(settleRental(v), (d) => (d.closed ? `Settled — bill ${d.docNo ?? ""}` : `Bill ${d.docNo ?? ""} done; deposit still held`))} />}
    {open === "edit-bill" && r.bill && <EditRentalBill id={r.id} rentNo={r.rentNo} bill={r.bill} can={can} methods={methods.map((m) => ({ ...m, kind: m.kind ?? "" }))} accounts={accounts} sym={sym} onClose={close} />}
    {open === "cancel" && <Cancel r={r} sym={sym} pending={pending} onClose={close} onSubmit={(v) => run(cancelRental(v), "Rental cancelled")} />}
  </Accounts.Provider>);
}

function MoneyRow({ label, amount, method, onAmount, onMethod, methods, account, onAccount, out = false, hint, sym = "", split = null, onSplit }: { label: string; amount: string; method: number; onAmount: (v: string) => void; onMethod: (v: number) => void; methods: Method[]; account: number | null; onAccount: (v: number | null) => void; /** money going out (a refund): "From account" */ out?: boolean; hint?: ReactNode;
  /** Multi-pay, where the money may come in several ways at once */ sym?: string; split?: SplitLine[] | null; onSplit?: (l: SplitLine[] | null) => void }) {
  const accounts = useContext(Accounts);
  return (<>
    <Field label={label} hint={typeof hint === "string" ? hint : undefined}>
      <div className={split ? "" : "grid grid-cols-[1fr_150px] gap-2"}>
        <Input inputMode="decimal" value={amount} onChange={(e) => onAmount(e.target.value)} placeholder="0" />
        {!split && <Select value={method} onChange={(e) => onMethod(Number(e.target.value))} aria-label={`${label} method`}>{methods.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}</Select>}
      </div>
    </Field>
    {!split && <AccountRow methods={methods} methodId={method} value={account} onChange={onAccount} label={out ? "From account" : undefined} />}
    {onSplit && <MultiPayField split={split} total={D(amount).toFixed(2)} sym={sym} methods={methods} accounts={accounts} paying={out}
      onSplit={(l, sum) => { onSplit(l); if (l && D(amount).lte(0)) onAmount(sum); }} />}
  </>);
}
function AccountRow({ methods, methodId, value, onChange, label }: { methods: Method[]; methodId: number; value: number | null; onChange: (v: number | null) => void; label?: string }) {
  return <AccountPick methods={methods} accounts={useContext(Accounts)} methodId={methodId} value={value} onChange={onChange} label={label} />;
}
const money = (amount: string, method: number, account: number | null, ref = "") => (D(amount).gt(0) ? { paymentMethodId: method, accountId: account, amount: Number(D(amount).toFixed(2)), referenceNo: ref.trim() || null } : null);
const Footer = ({ onClose, pending, label, disabled, variant = "money" }: { onClose: () => void; pending: boolean; label: string; disabled?: boolean; variant?: "money" | "danger" | "primary" }) => (
  <div className="mt-3 flex justify-end gap-2"><Button type="button" variant="secondary" onClick={onClose}>Back</Button><Button type="submit" variant={variant} disabled={pending || disabled}>{pending ? "Saving…" : label}</Button></div>
);

function HandOver({ r, can, methods, sym, pending, onClose, onSubmit }: { r: ActionRental; can: ActionPerms; methods: Method[]; sym: string; pending: boolean; onClose: () => void; onSubmit: (v: { id: number; deposit: ReturnType<typeof money>; advance: ReturnType<typeof money>; note: string | null }) => void }) {
  const owed = Decimal.max(D(r.depositRequired).minus(r.money.held), 0);
  const [dep, setDep] = useState(owed.gt(0) ? owed.toFixed(2) : ""); const [depM, setDepM] = useState(methods[0]?.id ?? 0); const [depA, setDepA] = useState<number | null>(null);
  const [adv, setAdv] = useState(""); const [advM, setAdvM] = useState(methods[0]?.id ?? 0); const [advA, setAdvA] = useState<number | null>(null);
  const [note, setNote] = useState("");
  // the customer's signature (optional unless Settings › Rental asks for it) is saved first, then the hand over runs
  const pad = useRef<PadHandle>(null); const [signing, setSigning] = useState(false);
  const submit = async () => {
    const sig = await pad.current?.toFile("handover");
    if (sig) {
      setSigning(true); const up = await saveSignature("rental", r.id, sig); setSigning(false);
      if (!up.ok) { toast(up.error.message, "error"); return; }
    }
    onSubmit({ id: r.id, deposit: can.depositCollect ? money(dep, depM, depA) : null, advance: money(adv, advM, advA), note: note || null });
  };
  return (
    <Modal title={`Hand over ${r.rentNo}`} onClose={onClose} width="w-[620px]">
      <form onSubmit={(e) => { e.preventDefault(); void submit(); }} className="flex flex-col gap-3">
        <p className="text-[13px] text-ink-soft">Every booked item goes out now. Units are marked rented. Print the agreement for the customer to sign. Add hand-over photos under ID proof &amp; photos (kind “Before”).</p>
        {r.idProofMissing && <Alert>The customer&apos;s ID proof is required before hand over — add it under ID proof &amp; photos first.</Alert>}
        {can.depositCollect && <MoneyRow label={`Deposit (asked ${fmt(r.depositRequired, sym)}, held ${fmt(r.money.held, sym)})`} amount={dep} method={depM} onAmount={setDep} onMethod={setDepM} methods={methods} account={depA} onAccount={setDepA} />}
        <MoneyRow label="Advance (goes to the customer's wallet, used at settle)" amount={adv} method={advM} onAmount={setAdv} onMethod={setAdvM} methods={methods} account={advA} onAccount={setAdvA} />
        <Field label="Handover note"><Textarea rows={2} value={note} onChange={(e) => setNote(e.target.value)} placeholder="Condition, accessories given…" /></Field>
        <div className="flex flex-col gap-1"><span className="text-[13.5px] font-medium text-ink-soft">Customer signature</span><SignaturePad ref={pad} height={140} /></div>
        {(D(dep).gt(0) || D(adv).gt(0)) && <div className="flex items-baseline justify-between rounded-md bg-brand-soft px-3 py-2"><span className="font-semibold">Take from the customer now</span><span className="text-[18px] font-semibold tabular-nums">{fmt((can.depositCollect ? D(dep) : D(0)).plus(D(adv)).toFixed(2), sym)}</span></div>}
        <Footer onClose={onClose} pending={pending || signing} label="Hand over" />
      </form>
    </Modal>
  );
}

function TakeMoney({ r, can, methods, sym, pending, onClose, onSubmit }: { r: ActionRental; can: ActionPerms; methods: Method[]; sym: string; pending: boolean; onClose: () => void; onSubmit: (v: { id: number; kind: "deposit" | "advance"; money: NonNullable<ReturnType<typeof money>> }) => void }) {
  const [kind, setKind] = useState<"deposit" | "advance">(can.depositCollect ? "deposit" : "advance");
  // what is still owed of each is filled in; staff change it when the customer gives something else
  const owed = { deposit: Decimal.max(D(r.depositRequired).minus(r.money.held), 0), advance: r.money.due != null ? D(r.money.due) : Decimal.max(D(r.money.total).minus(r.money.advanceLeft), 0) };
  const start = (k: "deposit" | "advance") => (owed[k].gt(0) ? owed[k].toFixed(2) : "");
  const [amt, setAmt] = useState(() => start(kind)); const [m, setM] = useState(methods[0]?.id ?? 0); const [a, setA] = useState<number | null>(null); const [ref, setRef] = useState("");
  const cash = methods.find((x) => x.id === m)?.kind === "cash";
  return (
    <Modal title={`Take money — ${r.rentNo}`} onClose={onClose}>
      <form onSubmit={(e) => { e.preventDefault(); const x = money(amt, m, a, cash ? "" : ref); if (x) onSubmit({ id: r.id, kind, money: x }); }} className="flex flex-col gap-3">
        <Field label="What is it"><Select value={kind} onChange={(e) => { const k = e.target.value as "deposit" | "advance"; setKind(k); setAmt(start(k)); }}>{can.depositCollect && <option value="deposit">Deposit — held, refundable (held now {fmtPlain(r.money.held, sym)})</option>}<option value="advance">Advance — towards the bill</option></Select></Field>
        <MoneyRow label="Amount" amount={amt} method={m} onAmount={setAmt} onMethod={setM} methods={methods} account={a} onAccount={setA} hint={owed[kind].gt(0) ? `${fmt(owed[kind].toFixed(2), sym)} still to take` : undefined} />
        {!cash && <Field label="Reference (optional)"><Input value={ref} onChange={(e) => setRef(e.target.value)} placeholder="UPI / card ref" maxLength={80} /></Field>}
        <Footer onClose={onClose} pending={pending} label="Record" disabled={!D(amt).gt(0)} />
      </form>
    </Modal>
  );
}

type ExtendOpt = { before: string; after: string; delta: string; problem: string | null };
function ExtendChoice({ value, chosen, onPick, sym, title, hint, o }: { value: "requote" | "same_tier"; chosen: string; onPick: (v: "requote" | "same_tier") => void; sym: string; title: string; hint: string; o: ExtendOpt }) {
  return (
    <label className={`flex cursor-pointer items-start gap-2 rounded-md border px-3 py-2 text-[13px] ${chosen === value ? "border-accent bg-sel" : "border-line"}`}>
      <input type="radio" name="extend-mode" checked={chosen === value} onChange={() => onPick(value)} className="mt-0.5" />
      <span className="flex-1"><b>{title}</b><span className="block text-[12px] text-ink-soft">{hint}</span></span>
      <span className="tabular-nums">{o.problem ? "—" : <>+{fmt(o.delta, sym)}<span className="block text-right text-[11px] text-ink-soft">total {fmt(o.after, sym)}</span></>}</span>
    </label>
  );
}
function Extend({ r, sym, pending, onClose, onSubmit }: { r: ActionRental; sym: string; pending: boolean; onClose: () => void; onSubmit: (endAt: string, lineIds: number[], mode: "requote" | "same_tier") => void }) {
  const tz = useTimeZone();
  const [end, setEnd] = useState(toLocalInput(new Date(new Date(r.endAt).getTime() + 86400000)));
  const [ticked, setTicked] = useState<Set<number>>(new Set(r.liveLines.map((l) => l.id)));
  const [pv, setPv] = useState<{ requote: ExtendOpt; sameTier: ExtendOpt } | null>(null);
  // the extra time is charged one of two ways (Quikpair): the whole period re-priced at the cheapest mix, or the
  // rental's own tier repeated — staff pick; the cheaper one is chosen until they do
  const [mode, setMode] = useState<"" | "requote" | "same_tier">("");
  const iso = fromLocalInput(end);
  const all = ticked.size === r.liveLines.length;
  const lineIds = all ? [] : [...ticked];
  const key = lineIds.join(",");
  useEffect(() => {
    if (!iso || !ticked.size) return;
    const t = setTimeout(async () => {
      const res = await previewExtend({ id: r.id, endAt: iso, lineIds: key ? key.split(",").map(Number) : [], mode: "requote" });
      const bad: ExtendOpt = { before: "0", after: "0", delta: "0", problem: res.ok ? null : res.error.message };
      setPv(res.ok ? res.data.options : { requote: bad, sameTier: bad });
    }, 250);
    return () => clearTimeout(t);
  }, [iso, r.id, key, ticked.size]);
  const cheaper: "requote" | "same_tier" = pv && !pv.sameTier.problem && D(pv.sameTier.delta).lt(D(pv.requote.delta)) ? "same_tier" : "requote";
  const chosen = mode || cheaper;
  const problem = pv ? (chosen === "same_tier" ? pv.sameTier : pv.requote).problem : null;
  return (
    <Modal title={`Extend ${r.rentNo}`} onClose={onClose}>
      <form onSubmit={(e) => { e.preventDefault(); if (iso && ticked.size) onSubmit(iso, lineIds, chosen); }} className="flex flex-col gap-3">
        <p className="text-[13px] text-ink-soft">Now due back {fmtDateTime(r.endAt, tz)}. Tick the items that stay longer.</p>
        {r.liveLines.length > 1 && <ul className="flex flex-col gap-1 rounded-md border border-line px-3 py-2 text-[13px]">{r.liveLines.map((l) => (
          <li key={l.id}><label className="flex items-center gap-2"><input type="checkbox" checked={ticked.has(l.id)} onChange={(e) => setTicked((x) => { const n = new Set(x); if (e.target.checked) n.add(l.id); else n.delete(l.id); return n; })} />
            <span className="flex-1">{l.name}{l.serial ? <span className="font-mono text-[11.5px] text-ink-soft"> · {l.serial}</span> : null}</span><span className="text-[12px] text-ink-soft">due {fmtDateTime(l.endAt, tz)}</span></label></li>
        ))}</ul>}
        <Field label="New end" required><Input type="datetime-local" value={end} onChange={(e) => setEnd(e.target.value)} required /></Field>
        {!ticked.size ? <Alert>Tick at least one item.</Alert> : pv?.requote.problem && pv.sameTier.problem ? <Alert>{pv.requote.problem}</Alert> : pv && <div className="flex flex-col gap-1.5">
          <span className="text-[12.5px] font-medium text-ink-soft">Charge the extra time as</span>
          <ExtendChoice value="same_tier" chosen={chosen} onPick={setMode} sym={sym} title="Same tier repeated" hint="More of the tier the rental is on (e.g. 2 more days)" o={pv.sameTier} />
          <ExtendChoice value="requote" chosen={chosen} onPick={setMode} sym={sym} title="Cheapest re-quote" hint="The whole period priced again at the cheapest mix" o={pv.requote} />
          <span className="text-[11.5px] text-ink-soft">Rental total now {fmt(pv.requote.before, sym)}.</span>
        </div>}
        {problem && <Alert>{problem}</Alert>}
        <Footer onClose={onClose} pending={pending} label="Extend" disabled={!pv || !!problem || !ticked.size} />
      </form>
    </Modal>
  );
}

type LateMode = "same_tier" | "requote";
type BackItem = { bookingId: number; returnedAt: string; condition: "good" | "damaged" | "lost"; damageCharge: number; waiveLateFee: boolean; waiveReason: string | null; qty: number | null; badQty: number | null; note: string | null; lateMode: LateMode | null };
type Discount = { type: "fixed" | "percentage"; value: number; reason: string | null } | null;
type LateOpts = { sameTier: { label: string; amount: string }; requote: { label: string; amount: string } } | null;
const cheaperLate = (o: LateOpts): LateMode => (o && D(o.sameTier.amount).lt(D(o.requote.amount)) ? "same_tier" : "requote");

/** Discount on the rental (fixed or %); used at take back and in "Discount / insurance". */
function DiscountRow({ sym, type, value, onType, onValue }: { sym: string; type: "fixed" | "percentage"; value: string; onType: (v: "fixed" | "percentage") => void; onValue: (v: string) => void }) {
  return (
    <div className="grid grid-cols-[1fr_90px] gap-2">
      <Input inputMode="decimal" value={value} onChange={(e) => onValue(e.target.value)} placeholder="0" aria-label="Discount" />
      <Select value={type} onChange={(e) => onType(e.target.value as "fixed" | "percentage")} aria-label="Discount type"><option value="fixed">{plainSigns(sym)}</option><option value="percentage">%</option></Select>
    </div>
  );
}
type BackAddon = { id: number; qtyReturned: number; condition: "good" | "damaged" | "missing"; charge: number };
function TakeBack({ r, can, sym, pending, onClose, onSubmit }: { r: ActionRental; can: ActionPerms; sym: string; pending: boolean; onClose: () => void; onSubmit: (items: BackItem[], addons: BackAddon[], discount: Discount) => void }) {
  const tz = useTimeZone();
  const [rows, setRows] = useState(r.outBookings.map((b) => ({ ...b, tick: true, back: toLocalInput(new Date()), condition: "good" as BackItem["condition"], damage: "", waive: false, why: "", bad: "", note: "", qtyBack: "", lateMode: "" as "" | LateMode })));
  const [discType, setDiscType] = useState<"fixed" | "percentage">(r.discountType ?? "fixed");
  const [discValue, setDiscValue] = useState(D(r.discountValue).gt(0) ? String(Number(r.discountValue)) : "");
  const [ads, setAds] = useState(r.addons.map((a) => ({ ...a, back: String(Number(a.qty)), condition: "good" as BackAddon["condition"], charge: "" })));
  // a bulk line can come back in part (qty back now); the rest stays out on the rental
  const partial = (x: (typeof rows)[number]) => x.bulk && x.qtyBack !== "" && D(x.qtyBack).lt(D(x.qty));
  const allBack = rows.every((x) => x.tick && !partial(x));
  const [pv, setPv] = useState<{ charges: string; items: Array<{ bookingId: number; lateLabel: string; lateFee: string; lateHours: number; options: LateOpts }>; problem: string | null } | null>(null);
  // late time: staff pick "same tier repeated" or "cheapest re-quote" (the cheaper one until they do)
  const modeOf = (x: (typeof rows)[number]): LateMode | null => { const o = pv?.items.find((p) => p.bookingId === x.id)?.options ?? null; return o ? x.lateMode || cheaperLate(o) : null; };
  const items = rows.filter((x) => x.tick).map((x) => ({ bookingId: x.id, returnedAt: fromLocalInput(x.back) || new Date().toISOString(), condition: x.condition, damageCharge: Number(D(x.damage).toFixed(2)), waiveLateFee: x.waive, waiveReason: x.why || null, qty: x.bulk && x.qtyBack !== "" ? Number(D(x.qtyBack).toFixed(4)) : null, badQty: x.bulk && x.condition !== "good" && x.bad !== "" ? Number(D(x.bad).toFixed(4)) : null, note: x.note || null, lateMode: modeOf(x) }));
  const addonsOut: BackAddon[] = allBack ? ads.map((a) => ({ id: a.id, qtyReturned: Number(D(a.back).toFixed(4)), condition: a.condition, charge: Number(D(a.charge).toFixed(2)) })) : [];
  const body = JSON.stringify(items.map((i) => ({ ...i, lateMode: null })));
  useEffect(() => {
    const list = JSON.parse(body) as BackItem[];
    const t = setTimeout(async () => {
      if (!list.length) { setPv(null); return; }
      const res = await previewTakeBack({ id: r.id, items: list.map((i) => ({ ...i, waiveLateFee: false, damageCharge: 0, condition: "good" as const, badQty: null })), addons: [] }); setPv(res.ok ? res.data : { charges: "0", items: [], problem: res.error.message }); }, 250);
    return () => clearTimeout(t);
  }, [body, r.id]);
  const set = (i: number, p: Partial<(typeof rows)[number]>) => setRows((xs) => xs.map((x, j) => (j === i ? { ...x, ...p } : x)));
  return (
    <Modal title={`Take back ${r.rentNo}`} onClose={onClose} width="w-[760px]">
      <form onSubmit={(e) => { e.preventDefault(); if (items.length) onSubmit(items, addonsOut, can.discount ? { type: discType, value: Number(D(discValue).toFixed(2)), reason: null } : null); }} className="flex flex-col gap-3">
        {pv?.problem && <Alert>{pv.problem}</Alert>}
        <div className="overflow-auto rounded-md border border-line">
          <table className="dt">
            <thead><tr><th className="w-8">{rows.length > 1 && <input type="checkbox" checked={rows.every((x) => x.tick)} onChange={(e) => setRows((xs) => xs.map((x) => ({ ...x, tick: e.target.checked })))} aria-label="Take back all" />}</th><th>Item</th><th className="w-48">Back at</th><th className="w-32">Condition</th><th>Late fee</th>{can.chargeDamage && <th className="w-28 num">Damage / loss charge</th>}</tr></thead>
            <tbody>{rows.map((x, i) => {
              const late = pv?.items.find((p) => p.bookingId === x.id);
              return (
                <tr key={x.id}>
                  <td><input type="checkbox" checked={x.tick} onChange={(e) => set(i, { tick: e.target.checked })} aria-label="Take back" /></td>
                  <td><div className="font-medium">{x.name}</div><div className="text-[11px] text-ink-soft">{x.serial ?? `qty ${Number(x.qty)}`} · due {fmtDateTime(x.endAt, tz)}</div>
                    {x.bulk && Number(x.qty) > 1 && <label className="mt-1 flex items-center gap-1 text-[12px] text-ink-soft">Back now <Input value={x.qtyBack} onChange={(e) => set(i, { qtyBack: e.target.value })} inputMode="decimal" placeholder={`all ${Number(x.qty)}`} className="!h-[26px] w-20 text-right text-[12px] tabular-nums" aria-label="Qty back now" />{partial(x) && <span>· {D(x.qty).minus(D(x.qtyBack)).toString()} stay out</span>}</label>}
                    <Input value={x.note} onChange={(e) => set(i, { note: e.target.value })} placeholder="condition note" className="mt-1 !h-[26px] text-[12px]" /></td>
                  <td><Input type="datetime-local" value={x.back} onChange={(e) => set(i, { back: e.target.value })} className="!h-[30px]" /></td>
                  <td><Select value={x.condition} onChange={(e) => set(i, { condition: e.target.value as BackItem["condition"] })} className="!h-[30px]"><option value="good">Good</option><option value="damaged">Damaged</option><option value="lost">Lost</option></Select>
                    {x.bulk && x.condition !== "good" && <Input value={x.bad} onChange={(e) => set(i, { bad: e.target.value })} inputMode="decimal" placeholder={`how many (all ${Number(x.qty)})`} className="mt-1 !h-[26px] text-[12px]" aria-label="Damaged or lost qty" />}</td>
                  <td className="text-[12.5px]">{late && late.lateHours > 0 ? <>
                    {late.options ? <div className={`flex flex-col gap-0.5 ${x.waive ? "line-through opacity-60" : ""}`}>
                      <span className="text-[11.5px] text-ink-soft">{late.lateHours} h late — charge as</span>
                      {(["same_tier", "requote"] as const).map((m) => <label key={m} className="flex items-center gap-1 text-[12px]"><input type="radio" name={`late-${x.id}`} checked={modeOf(x) === m} onChange={() => set(i, { lateMode: m })} />
                        <span className="flex-1">{m === "same_tier" ? `Same tier (${late.options!.sameTier.label})` : "Cheapest re-quote"}</span><b className="tabular-nums text-accent-2">{fmt(m === "same_tier" ? late.options!.sameTier.amount : late.options!.requote.amount, sym)}</b></label>)}
                    </div> : <><span className={x.waive ? "line-through" : "font-semibold text-accent-2"}>{fmt(late.lateFee, sym)}</span> <span className="text-ink-soft">({late.lateLabel} late)</span></>}
                    {can.waiveLateFee && <div className="mt-1 flex items-center gap-2"><label className="flex items-center gap-1 text-[12px]"><input type="checkbox" checked={x.waive} onChange={(e) => set(i, { waive: e.target.checked })} />Waive</label>{x.waive && <Input value={x.why} onChange={(e) => set(i, { why: e.target.value })} placeholder="why?" className="!h-[28px]" />}</div>}
                  </> : <span className="text-ink-soft">{late ? "on time" : "…"}</span>}</td>
                  {can.chargeDamage && <td><Input value={x.damage} onChange={(e) => set(i, { damage: e.target.value })} inputMode="decimal" placeholder="0" className="!h-[30px] text-right tabular-nums" disabled={x.condition === "good"} /></td>}
                </tr>
              );
            })}</tbody>
          </table>
        </div>
        {ads.length > 0 && (allBack ? <div className="overflow-auto rounded-md border border-line">
          <table className="dt"><thead><tr><th>Add-on</th><th className="w-24 num">Back</th><th className="w-32">Condition</th>{can.chargeDamage && <th className="w-28 num">Charge</th>}</tr></thead>
            <tbody>{ads.map((a, i) => (
              <tr key={a.id}><td>{a.name} <span className="text-ink-soft">× {Number(a.qty)}</span></td>
                <td><Input value={a.back} onChange={(e) => setAds((xs) => xs.map((y, j) => (j === i ? { ...y, back: e.target.value } : y)))} inputMode="decimal" className="!h-[30px] text-right tabular-nums" /></td>
                <td><Select value={a.condition} onChange={(e) => setAds((xs) => xs.map((y, j) => (j === i ? { ...y, condition: e.target.value as BackAddon["condition"] } : y)))} className="!h-[30px]"><option value="good">Good</option><option value="damaged">Damaged</option><option value="missing">Missing</option></Select></td>
                {can.chargeDamage && <td><Input value={a.charge} onChange={(e) => setAds((xs) => xs.map((y, j) => (j === i ? { ...y, charge: e.target.value } : y)))} inputMode="decimal" placeholder="0" className="!h-[30px] text-right tabular-nums" /></td>}
              </tr>))}</tbody></table>
        </div> : <p className="text-[12px] text-ink-soft">The add-ons checklist comes with the last items back.</p>)}
        {can.discount && allBack && <Field label="Discount on the bill (optional)" hint="Changes the rental's discount; logged"><DiscountRow sym={sym} type={discType} value={discValue} onType={setDiscType} onValue={setDiscValue} /></Field>}
        <p className="text-[12px] text-ink-soft">Back early: {r.earlyReturn === "requote" ? "the item is re-priced to the actual time" : "the full booked period stays charged"}. A lost unit — or the damaged / lost part of a bulk item — is written off from the fleet stock (adjustment “Rental loss” / “Rental damage”). Add return photos under ID proof &amp; photos (kind “After”).</p>
        <Footer onClose={onClose} pending={pending} label="Take back" disabled={!items.length} />
      </form>
    </Modal>
  );
}

function Settle({ r, can, methods, sym, pending, onClose, onDiscount, onSubmit }: { r: ActionRental; can: ActionPerms; methods: Method[]; sym: string; pending: boolean; onClose: () => void; onDiscount?: () => void; onSubmit: (v: { id: number; useDeposit: boolean; payments: Array<{ paymentMethodId: number; accountId: number | null; amount: number; referenceNo: string | null; tendered: null }>; refund: { paymentMethodId: number; accountId: number | null } | null }) => void }) {
  const final = r.money.billStatus === "final";
  const total = D(r.money.total), held = D(r.money.held);
  const fromWallet = final ? new Decimal(0) : Decimal.min(D(r.money.advanceLeft), total);
  const dueBefore = final ? D(r.money.due) : Decimal.max(total.minus(fromWallet), 0);
  const [useDep, setUseDep] = useState(can.depositApply && held.gt(0));
  const depositUse = useDep ? Decimal.min(held, dueBefore) : new Decimal(0);
  const rest = dueBefore.minus(depositUse);
  const [split, setSplit] = useState<SplitLine[] | null>(null); // Multi-pay
  const [amt, setAmt] = useState(rest.gt(0) ? rest.toFixed(2) : ""); const [m, setM] = useState(methods[0]?.id ?? 0); const [a, setA] = useState<number | null>(null);
  // the amount follows what is left to pay when the deposit switch changes it (state adjusted during render, no effect)
  const restKey = rest.toFixed(2);
  const [restSeen, setRestSeen] = useState(restKey);
  if (restSeen !== restKey) { setRestSeen(restKey); setAmt(rest.gt(0) ? restKey : ""); }
  const left = held.minus(depositUse);
  const [refund, setRefund] = useState(can.depositRefund && left.gt(0)); const [rm, setRm] = useState(methods[0]?.id ?? 0); const [ra, setRa] = useState<number | null>(null);
  return (
    <Modal title={`Bill & settle ${r.rentNo}`} onClose={onClose}>
      <form onSubmit={(e) => { e.preventDefault(); onSubmit({ id: r.id, useDeposit: useDep, payments: split ? asPayments(split) : D(amt).gt(0) ? [{ paymentMethodId: m, accountId: a, amount: Number(D(amt).toFixed(2)), referenceNo: null, tendered: null }] : [], refund: refund && left.gt(0) ? { paymentMethodId: rm, accountId: ra } : null }); }} className="flex flex-col gap-3">
        <dl className="grid grid-cols-[1fr_auto] gap-y-1 rounded-md bg-zebra px-3 py-2 text-[13px]">
          <dt>Bill total{onDiscount && <button type="button" className="ml-2 text-[12px] font-normal text-accent hover:underline" onClick={onDiscount}>change discount</button>}</dt><dd className="text-right tabular-nums font-semibold">{fmt(total, sym)}</dd>
          {final ? <><dt className="text-ink-soft">Still due on the bill</dt><dd className="text-right tabular-nums">{fmt(dueBefore, sym)}</dd></>
            : <><dt className="text-ink-soft">Advance applied (wallet)</dt><dd className="text-right tabular-nums">−{fmt(fromWallet, sym)}</dd></>}
          <dt className="text-ink-soft">Deposit held</dt><dd className="text-right tabular-nums">{fmt(held, sym)}</dd>
        </dl>
        {held.gt(0) && can.depositApply && <Checkbox label={`Use the deposit for the balance (${fmt(depositUse, sym)})`} checked={useDep} onChange={(e) => setUseDep(e.target.checked)} />}
        <MoneyRow label={`Collect now (balance ${fmt(rest, sym)})`} amount={amt} method={m} onAmount={setAmt} onMethod={setM} methods={methods} account={a} onAccount={setA} sym={sym} split={split} onSplit={setSplit} />
        {left.gt(0) && can.depositRefund && <div className="flex flex-col gap-2"><Checkbox label={`Refund the rest of the deposit (${fmt(left, sym)})`} checked={refund} onChange={(e) => setRefund(e.target.checked)} />
          {refund && <Field label="Refund by"><Select value={rm} onChange={(e) => setRm(Number(e.target.value))}>{methods.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}</Select></Field>}
          {refund && <AccountRow methods={methods} methodId={rm} value={ra} onChange={setRa} label="From account" />}</div>}
        <p className="text-[12px] text-ink-soft">{final ? "The bill is already final." : "The bill is finalised now (it gets its bill number)."} Anything not collected stays due on the customer&apos;s account.</p>
        <Footer onClose={onClose} pending={pending} label={final ? "Settle" : "Bill & settle"} disabled={!!splitProblem(split, D(amt), sym)} />
      </form>
    </Modal>
  );
}

/** Change the discount and insurance after hand over (until the bill is final); a reason is asked and logged. */
function Adjust({ r, can, sym, pending, onClose, onSubmit }: { r: ActionRental; can: ActionPerms; sym: string; pending: boolean; onClose: () => void; onSubmit: (v: { id: number; discount: Discount; insurance: Array<{ lineId: number; insurance: boolean }>; reason: string }) => void }) {
  const [type, setType] = useState<"fixed" | "percentage">(r.discountType ?? "fixed");
  const [value, setValue] = useState(D(r.discountValue).gt(0) ? String(Number(r.discountValue)) : "");
  const [ins, setIns] = useState<Record<number, boolean>>(Object.fromEntries(r.lines.map((l) => [l.id, l.insurance])));
  const [reason, setReason] = useState("");
  const changed = r.lines.filter((l) => ins[l.id] !== l.insurance).map((l) => ({ lineId: l.id, insurance: !!ins[l.id] }));
  const withIns = r.lines.filter((l) => l.hasInsurance || l.insurance);
  return (
    <Modal title={`Discount / insurance — ${r.rentNo}`} onClose={onClose}>
      <form onSubmit={(e) => { e.preventDefault(); onSubmit({ id: r.id, discount: can.discount ? { type, value: Number(D(value).toFixed(2)), reason: null } : null, insurance: changed, reason }); }} className="flex flex-col gap-3">
        {can.discount ? <Field label="Discount on the rental"><DiscountRow sym={sym} type={type} value={value} onType={setType} onValue={setValue} /></Field>
          : <p className="text-[12.5px] text-ink-soft">Changing the discount needs permission (rental.discount).</p>}
        {withIns.length > 0 && <div className="flex flex-col gap-1"><span className="text-[13.5px] font-medium text-ink-soft">Insurance</span>
          {withIns.map((l) => <Checkbox key={l.id} label={`${l.name}${l.serial ? ` · ${l.serial}` : ""}`} checked={!!ins[l.id]} onChange={(e) => setIns((x) => ({ ...x, [l.id]: e.target.checked }))} />)}</div>}
        <Field label="Why" required><Input value={reason} onChange={(e) => setReason(e.target.value)} required placeholder="e.g. regular customer, asked for cover" /></Field>
        <p className="text-[12px] text-ink-soft">The rental bill follows. Every change is kept in the audit log and on the timeline.</p>
        <Footer onClose={onClose} pending={pending} label="Save" variant="primary" disabled={!reason.trim()} />
      </form>
    </Modal>
  );
}

type CancelCharge = "none" | "fee" | "used" | "full";
type CancelOpts = { started: boolean; fee: string; full: string | null; used: string | null; usedLines: Array<{ id: number; name: string; label: string; rent: string }> };
function Cancel({ r, sym, pending, onClose, onSubmit }: { r: ActionRental; sym: string; pending: boolean; onClose: () => void; onSubmit: (v: { id: number; reason: string; fee: number; charge: CancelCharge }) => void }) {
  const [reason, setReason] = useState(""); const [fee, setFee] = useState(r.status === "draft" ? "" : r.cancellationFee ? String(r.cancellationFee) : "");
  const [opts, setOpts] = useState<CancelOpts | null>(null);
  const [charge, setCharge] = useState<CancelCharge>(r.status === "draft" ? "none" : r.started ? "used" : r.cancellationFee ? "fee" : "none");
  useEffect(() => { let live = true; if (r.status !== "draft") cancelOptions({ id: r.id }).then((res) => { if (live && res.ok) setOpts(res.data); }); return () => { live = false; }; }, [r.id, r.status]);
  const row = (v: CancelCharge, title: string, hint: string, amount: string | null) => (
    <label key={v} className={`flex cursor-pointer items-start gap-2 rounded-md border px-3 py-2 text-[13px] ${charge === v ? "border-accent bg-sel" : "border-line"}`}>
      <input type="radio" name="cancel-charge" checked={charge === v} onChange={() => setCharge(v)} className="mt-0.5" />
      <span className="flex-1"><b>{title}</b><span className="block text-[12px] text-ink-soft">{hint}</span></span>
      {amount != null && <span className="tabular-nums font-semibold">{fmt(amount, sym)}</span>}
    </label>
  );
  const feeBad = charge === "fee" && !D(fee).gt(0);
  return (
    <Modal title={`Cancel ${r.rentNo}`} onClose={onClose}>
      <form onSubmit={(e) => { e.preventDefault(); onSubmit({ id: r.id, reason, fee: charge === "fee" ? Number(D(fee).toFixed(2)) : 0, charge }); }} className="flex flex-col gap-3">
        {r.outBookings.length > 0 && <Alert>Items are still with the customer — take them back first.</Alert>}
        <Field label="Why" required><Input value={reason} onChange={(e) => setReason(e.target.value)} required autoFocus /></Field>
        {r.status !== "draft" && <div className="flex flex-col gap-1.5">
          <span className="text-[12.5px] font-medium text-ink-soft">What does the customer pay?</span>
          {r.started && row("used", "Only the time used", opts?.usedLines.length ? opts.usedLines.map((l) => `${l.name}: ${l.label}`).join(" · ") : "Each item priced again for the time it was out", opts?.used ?? null)}
          {r.started && row("full", "The full charge", "The whole booked period stays charged", opts?.full ?? null)}
          {row("fee", "A cancellation fee", "A fixed fee, billed now", D(fee).gt(0) ? D(fee).toFixed(2) : null)}
          {charge === "fee" && <Input inputMode="decimal" value={fee} onChange={(e) => setFee(e.target.value)} placeholder={`Fee (${sym})`} aria-label="Cancellation fee" />}
          {row("none", "Nothing", "No bill — the booking is simply dropped", "0")}
        </div>}
        {(charge === "used" || charge === "full") && <p className="text-[12px] text-ink-soft">The bill is made now. The advance pays it first, then the deposit; anything left of the deposit is owed to the customer — give it back with Refund.</p>}
        {(charge === "none" || charge === "fee") && D(r.money.held).gt(0) && <Alert tone="info">A deposit of {fmt(r.money.held, sym)} is held.{charge === "fee" ? " It pays the fee (after any advance);" : ""} What is left of it is owed to the customer — give it back with Refund, now or after cancelling.</Alert>}
        <Footer onClose={onClose} pending={pending} label="Cancel rental" variant="danger" disabled={!reason.trim() || feeBad} />
      </form>
    </Modal>
  );
}

/** Confirm a quote whose unit lines have no unit yet: the units that will be assigned, changeable before confirming. */
type UnitPick = { lineId: number; productId: number; name: string; assigned: { id: number; serial: string } | null; options: Array<{ id: number; serial: string }> };
function ConfirmUnits({ r, pending, onClose, onSubmit }: { r: ActionRental; pending: boolean; onClose: () => void; onSubmit: (units: Array<{ lineId: number; serialId: number }>) => void }) {
  const [picks, setPicks] = useState<UnitPick[] | null>(null);
  const [chosen, setChosen] = useState<Record<number, number | null>>({});
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    confirmPreview({ id: r.id }).then((res) => {
      if (!live) return;
      if (!res.ok) { setErr(res.error.message); setPicks([]); return; }
      setPicks(res.data); setChosen(Object.fromEntries(res.data.map((p) => [p.lineId, p.assigned?.id ?? null])));
    });
    return () => { live = false; };
  }, [r.id]);
  const taken = (lineId: number) => new Set(Object.entries(chosen).filter(([k, v]) => Number(k) !== lineId && v != null).map(([, v]) => v as number));
  const missing = picks?.some((p) => chosen[p.lineId] == null) ?? true;
  return (
    <Modal title={`Confirm ${r.rentNo}`} onClose={onClose}>
      <form onSubmit={(e) => { e.preventDefault(); if (picks) onSubmit(picks.filter((p) => chosen[p.lineId] != null).map((p) => ({ lineId: p.lineId, serialId: chosen[p.lineId]! }))); }} className="flex flex-col gap-3">
        <p className="text-[13px] text-ink-soft">These units will be booked for the customer. Change one if another unit should go out.</p>
        {err && <Alert>{err}</Alert>}
        {picks == null ? <p className="text-[13px] text-ink-soft">Finding free units…</p> : picks.map((p) => (
          <Field key={p.lineId} label={p.name} hint={!p.options.length ? "No unit of this item is free for those dates" : undefined}>
            <Select value={chosen[p.lineId] ?? ""} onChange={(e) => setChosen((c) => ({ ...c, [p.lineId]: e.target.value ? Number(e.target.value) : null }))} disabled={!p.options.length}>
              {chosen[p.lineId] == null && <option value="">No free unit</option>}
              {p.options.map((u) => <option key={u.id} value={u.id} disabled={taken(p.lineId).has(u.id)}>{u.serial}{u.id === p.assigned?.id ? " (first free)" : ""}</option>)}
            </Select>
          </Field>
        ))}
        <Footer onClose={onClose} pending={pending} label="Confirm" disabled={picks == null || missing} />
      </form>
    </Modal>
  );
}

/** Give back what the customer is owed (unused advance, or the deposit of a finished rental): cash or to their wallet. */
function Refund({ r, can, methods, sym, pending, onClose, onSubmit }: { r: ActionRental; can: ActionPerms; methods: Method[]; sym: string; pending: boolean; onClose: () => void; onSubmit: (v: { id: number; to: "cash" | "wallet"; amount: number; paymentMethodId: number | null; accountId: number | null; referenceNo: string | null; note: string | null }) => void }) {
  const max = can.depositRefund ? D(r.owed.total) : D(r.owed.advance);
  const [to, setTo] = useState<"cash" | "wallet">("cash");
  const [amt, setAmt] = useState(max.toFixed(2)); const [m, setM] = useState(methods[0]?.id ?? 0); const [a, setA] = useState<number | null>(null);
  const [ref, setRef] = useState(""); const [note, setNote] = useState("");
  const bad = !D(amt).gt(0) || D(amt).gt(max.plus(0.005));
  return (
    <Modal title={`Refund — ${r.rentNo}`} onClose={onClose}>
      <form onSubmit={(e) => { e.preventDefault(); if (!bad) onSubmit({ id: r.id, to, amount: Number(D(amt).toFixed(2)), paymentMethodId: to === "cash" ? m : null, accountId: to === "cash" ? a : null, referenceNo: ref || null, note: note || null }); }} className="flex flex-col gap-3">
        <dl className="grid grid-cols-[1fr_auto] gap-y-1 rounded-md bg-zebra px-3 py-2 text-[13px]">
          {D(r.owed.deposit).gt(0) && <><dt className="text-ink-soft">Deposit still held</dt><dd className="text-right tabular-nums">{fmt(r.owed.deposit, sym)}</dd></>}
          {D(r.owed.advance).gt(0) && <><dt className="text-ink-soft">Advance not used</dt><dd className="text-right tabular-nums">{fmt(r.owed.advance, sym)}</dd></>}
          <dt className="font-semibold">We owe the customer</dt><dd className="text-right font-semibold tabular-nums">{fmt(r.owed.total, sym)}</dd>
        </dl>
        {!can.depositRefund && D(r.owed.deposit).gt(0) && <p className="text-[12px] text-ink-soft">Refunding the deposit needs permission (rental.deposit_refund).</p>}
        <Field label="Give it back as"><Select value={to} onChange={(e) => setTo(e.target.value as "cash" | "wallet")}><option value="cash">Money back now (cash, UPI, bank…)</option><option value="wallet">Keep it in the customer&apos;s wallet</option></Select></Field>
        {to === "cash" ? <MoneyRow label="Amount" amount={amt} method={m} onAmount={setAmt} onMethod={setM} methods={methods} account={a} onAccount={setA} out />
          : <Field label="Amount"><Input inputMode="decimal" value={amt} onChange={(e) => setAmt(e.target.value)} /></Field>}
        {to === "cash" && <Field label="Reference"><Input value={ref} onChange={(e) => setRef(e.target.value)} placeholder="UPI / cheque no. (optional)" /></Field>}
        <Field label="Note"><Input value={note} onChange={(e) => setNote(e.target.value)} placeholder="Optional" /></Field>
        {to === "wallet" && <p className="text-[12px] text-ink-soft">Wallet money pays the customer&apos;s next bill. No cash leaves the shop.</p>}
        <Footer onClose={onClose} pending={pending} label={to === "cash" ? "Refund" : "Keep in wallet"} disabled={bad} />
      </form>
    </Modal>
  );
}

/** Who earns the commission on this rental, and insurance terms written for this one rental. */
function Details({ r, pending, onClose, onSubmit }: { r: ActionRental; pending: boolean; onClose: () => void; onSubmit: (v: { id: number; commissionAgentId?: number | null; insuranceTerms?: string | null }) => void }) {
  const [agent, setAgent] = useState<number | null>(r.agentId);
  const [terms, setTerms] = useState(r.insuranceTerms ?? "");
  const canTerms = r.status !== "closed";
  return (
    <Modal title={`${r.agents.length ? "Agent & terms" : "Insurance terms"} — ${r.rentNo}`} onClose={onClose}>
      <form onSubmit={(e) => { e.preventDefault(); onSubmit({ id: r.id, ...(r.agents.length ? { commissionAgentId: agent } : {}), ...(canTerms ? { insuranceTerms: terms.trim() || null } : {}) }); }} className="flex flex-col gap-3">
        {r.agents.length > 0 && <Field label="Commission agent" hint="Earns the rental commission on this rental's bills"><Select value={agent ?? ""} onChange={(e) => setAgent(e.target.value ? Number(e.target.value) : null)}><option value="">Whoever made the rental</option>{r.agents.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}</Select></Field>}
        {canTerms && <Field label="Insurance terms for this rental" hint="Leave empty to print the item's / the shop's terms"><Textarea rows={4} value={terms} onChange={(e) => setTerms(e.target.value)} placeholder={r.insuranceDefault || "What the insurance covers, and what the customer still pays"} /></Field>}
        <Footer onClose={onClose} pending={pending} label="Save" variant="primary" />
      </form>
    </Modal>
  );
}

function Swap({ r, pending, onClose, onSubmit }: { r: ActionRental; pending: boolean; onClose: () => void; onSubmit: (v: { id: number; bookingId: number; serialId: number | null; oldStatus: "in_stock" | "damaged" | "under_maintenance"; reason: string }) => void }) {
  const [bookingId, setBookingId] = useState(r.swappable[0]?.id ?? 0);
  const [units, setUnits] = useState<Array<{ id: number; serial: string }> | null>(null);
  const [serialId, setSerialId] = useState<number | null>(null);
  const [oldStatus, setOldStatus] = useState<"in_stock" | "damaged" | "under_maintenance">("damaged");
  const [reason, setReason] = useState("");
  const tz = useTimeZone();
  // the old unit's later bookings on other rentals: they lose their unit if it goes out of service
  const [impact, setImpact] = useState<Array<{ bookingId: number; rentalId: number; rentNo: string; customer: string; startAt: string; endAt: string }>>([]);
  useEffect(() => {
    let live = true;
    swapCandidates({ id: r.id, bookingId }).then((res) => { if (live) setUnits(res.ok ? res.data : []); });
    swapImpact({ id: r.id, bookingId }).then((res) => { if (live) setImpact(res.ok ? res.data : []); });
    return () => { live = false; };
  }, [bookingId, r.id]);
  return (
    <Modal title={`Swap a unit — ${r.rentNo}`} onClose={onClose}>
      <form onSubmit={(e) => { e.preventDefault(); onSubmit({ id: r.id, bookingId, serialId, oldStatus, reason }); }} className="flex flex-col gap-3">
        <Field label="Unit to replace"><Select value={bookingId} onChange={(e) => { setBookingId(Number(e.target.value)); setUnits(null); setSerialId(null); }}>{r.swappable.map((b) => <option key={b.id} value={b.id}>{b.name} · {b.serial} ({b.status === "out" ? "out" : "booked"})</option>)}</Select></Field>
        <Field label="New unit" hint={units && !units.length ? "No other unit is free for the rest of the period" : undefined}>
          <Select value={serialId ?? ""} onChange={(e) => setSerialId(e.target.value ? Number(e.target.value) : null)} disabled={!units?.length}>
            <option value="">{units == null ? "Loading…" : "First free unit"}</option>{units?.map((u) => <option key={u.id} value={u.id}>{u.serial}</option>)}
          </Select>
        </Field>
        <Field label="The old unit is"><Select value={oldStatus} onChange={(e) => setOldStatus(e.target.value as typeof oldStatus)}><option value="damaged">Damaged — out of service</option><option value="under_maintenance">Under maintenance</option><option value="in_stock">Fine — back in stock</option></Select></Field>
        {oldStatus !== "in_stock" && impact.length > 0 && <Alert tone="info"><b>{impact.length} later booking{impact.length === 1 ? "" : "s"} of this unit</b> will have no unit — swap or re-plan {impact.length === 1 ? "it" : "them"}:
          <ul className="mt-1 list-disc pl-4">{impact.map((x) => <li key={x.bookingId}><a href={`/rentals/${x.rentalId}`} target="_blank" rel="noreferrer" className="font-semibold underline">{x.rentNo}</a> · {x.customer} · {fmtDateTime(x.startAt, tz)} → {fmtDateTime(x.endAt, tz)}</li>)}</ul></Alert>}
        <Field label="Why" required><Input value={reason} onChange={(e) => setReason(e.target.value)} required placeholder="e.g. battery not charging" /></Field>
        <p className="text-[12px] text-ink-soft">The price stays the same. The new unit runs from now to the same end and is marked rented.</p>
        <Footer onClose={onClose} pending={pending} label="Swap" variant="primary" disabled={!reason.trim() || units?.length === 0} />
      </form>
    </Modal>
  );
}

type Found = { id: number; name: string; tracking: "unit" | "bulk"; free: string; total: string; units: Array<{ id: number; serial: string; free: boolean }> };
function AddItem({ r, sym, pending, onClose, onSubmit }: { r: ActionRental; sym: string; pending: boolean; onClose: () => void; onSubmit: (v: { id: number; productId: number; qty: number; serialId: number | null; insurance: boolean; depositAmount: null; endAt: string | null }) => void }) {
  const [q, setQ] = useState("");
  const [found, setFound] = useState<Found[]>([]);
  const [pick, setPick] = useState<Found | null>(null);
  const [qty, setQty] = useState("1"); const [serialId, setSerialId] = useState<number | null>(null); const [ins, setIns] = useState(false);
  const [end, setEnd] = useState(toLocalInput(r.endAt));
  const start = r.status === "out" ? new Date().toISOString() : r.startAt;
  const endIso = fromLocalInput(end);
  useEffect(() => {
    if (!endIso) return;
    const t = setTimeout(async () => { const res = await searchRentable({ q, locationId: r.locationId, start, end: endIso, excludeRentalId: null }); setFound(res.ok ? (res.data as Found[]) : []); }, 250);
    return () => clearTimeout(t);
  }, [q, endIso, r.locationId, start]);
  return (
    <Modal title={`Add an item — ${r.rentNo}`} onClose={onClose} width="w-[620px]">
      <form onSubmit={(e) => { e.preventDefault(); if (pick) onSubmit({ id: r.id, productId: pick.id, qty: Number(D(qty).toFixed(4)), serialId, insurance: ins, depositAmount: null, endAt: endIso || null }); }} className="flex flex-col gap-3">
        <p className="text-[13px] text-ink-soft">{r.status === "out" ? "It goes out now (handed over with this step) and is billed from now." : "It is booked from the rental's start."} Rates, deposit and availability come from the item.</p>
        <div className="grid grid-cols-[1fr_200px] gap-2">
          <Field label="Find an item"><Input value={q} onChange={(e) => { setQ(e.target.value); setPick(null); }} placeholder="Name or SKU" autoFocus /></Field>
          <Field label="Until"><Input type="datetime-local" value={end} onChange={(e) => setEnd(e.target.value)} /></Field>
        </div>
        {!pick ? <ul className="max-h-56 divide-y divide-line-soft overflow-auto rounded-md border border-line text-[13px]">{found.map((p) => (
          <li key={p.id}><button type="button" className="flex w-full items-center justify-between px-3 py-1.5 text-left hover:bg-zebra disabled:opacity-50" disabled={Number(p.free) <= 0} onClick={() => { setPick(p); setSerialId(null); setQty("1"); }}>
            <span className="font-medium">{p.name}</span><span className="text-[12px] text-ink-soft">{p.free} of {p.total} free</span></button></li>
        ))}{!found.length && <li className="px-3 py-2 text-ink-soft">Nothing found</li>}</ul> : (
          <div className="grid grid-cols-2 gap-2 rounded-md bg-zebra p-2">
            <div className="col-span-2 flex items-center justify-between text-[13px]"><b>{pick.name}</b><button type="button" className="text-accent hover:underline" onClick={() => setPick(null)}>change</button></div>
            {pick.tracking === "unit" ? <Field label="Unit"><Select value={serialId ?? ""} onChange={(e) => setSerialId(e.target.value ? Number(e.target.value) : null)}><option value="">First free unit</option>{pick.units.filter((u) => u.free).map((u) => <option key={u.id} value={u.id}>{u.serial}</option>)}</Select></Field>
              : <Field label={`Qty (${pick.free} free)`}><Input value={qty} onChange={(e) => setQty(e.target.value)} inputMode="decimal" /></Field>}
            <div className="flex items-end pb-2"><Checkbox label="Insurance" checked={ins} onChange={(e) => setIns(e.target.checked)} /></div>
          </div>
        )}
        <p className="text-[12px] text-ink-soft">Prices in {sym} are worked out by the server when you add it.</p>
        <Footer onClose={onClose} pending={pending} label="Add item" variant="primary" disabled={!pick || !endIso} />
      </form>
    </Modal>
  );
}

function Interim({ r, methods, sym, pending, onClose, onSubmit }: { r: ActionRental; methods: Method[]; sym: string; pending: boolean; onClose: () => void; onSubmit: (v: { id: number; upTo: string | null; useAdvance: boolean; payments: Array<{ paymentMethodId: number; accountId: number | null; amount: number; referenceNo: string | null; tendered: null }> }) => void }) {
  const tz = useTimeZone();
  const [upTo, setUpTo] = useState(toLocalInput(new Date()));
  const [useAdv, setUseAdv] = useState(true);
  const [split, setSplit] = useState<SplitLine[] | null>(null); // Multi-pay
  const [amt, setAmt] = useState(""); const [m, setM] = useState(methods[0]?.id ?? 0); const [a, setA] = useState<number | null>(null);
  return (
    <Modal title={`Bill so far — ${r.rentNo}`} onClose={onClose}>
      <form onSubmit={(e) => { e.preventDefault(); onSubmit({ id: r.id, upTo: fromLocalInput(upTo) || null, useAdvance: useAdv, payments: split ? asPayments(split) : D(amt).gt(0) ? [{ paymentMethodId: m, accountId: a, amount: Number(D(amt).toFixed(2)), referenceNo: null, tendered: null }] : [] }); }} className="flex flex-col gap-3">
        <p className="text-[13px] text-ink-soft">A final bill for the rent from {fmtDateTime(r.billedUntil ?? r.startAt, tz)} to the time below. The rental carries on; the last bill at return has only the rest.</p>
        <Field label="Bill up to"><Input type="datetime-local" value={upTo} onChange={(e) => setUpTo(e.target.value)} /></Field>
        {D(r.money.advanceLeft).gt(0) && <Checkbox label={`Use the advance (${fmt(r.money.advanceLeft, sym)} unused)`} checked={useAdv} onChange={(e) => setUseAdv(e.target.checked)} />}
        <MoneyRow label="Collect now (optional)" amount={amt} method={m} onAmount={setAmt} onMethod={setM} methods={methods} account={a} onAccount={setA} sym={sym} split={split} onSplit={setSplit} />
        <Footer onClose={onClose} pending={pending} label="Make the bill" disabled={!!splitProblem(split, D(amt), sym)} />
      </form>
    </Modal>
  );
}
