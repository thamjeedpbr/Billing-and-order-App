"use client";
import { useEffect, useRef, useState, useTransition, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import Decimal from "decimal.js";
import { addRentalItem, cancelRental, collectRentalMoney, confirmRental, extendRental, handOverRental, interimRentalBill, previewExtend, previewTakeBack, searchRentable, settleRental, swapCandidates, swapRentalUnit, takeBackRental } from "@/app/(app)/rentals/actions";
import { Alert, Button, Checkbox, Field, Input, LinkButton, Select, Textarea } from "@/components/ui";
import { Modal } from "@/components/ui/Modal";
import { toast } from "@/components/ui/toast";
import { fmt } from "@/components/documents/money";
import { fmtDateTime } from "@/lib/format";
import { useTimeZone } from "@/components/phone/CountryContext";
import { fromLocalInput, toLocalInput } from "./util";
import { SignaturePad, saveSignature, type PadHandle } from "@/components/shared/Signature";

type Method = { id: number; name: string };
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
};
export type ActionPerms = { swap: boolean; update: boolean; confirm: boolean; handover: boolean; extend: boolean; takeBack: boolean; bill: boolean; cancel: boolean; depositCollect: boolean; depositApply: boolean; depositRefund: boolean; chargeDamage: boolean; waiveLateFee: boolean };

const D = (v: string | number | null | undefined) => { try { return new Decimal(v || 0); } catch { return new Decimal(0); } };

export function RentalActions({ r, can, methods, sym }: { r: ActionRental; can: ActionPerms; methods: Method[]; sym: string }) {
  const router = useRouter();
  const [open, setOpen] = useState<null | "handover" | "money" | "extend" | "takeback" | "settle" | "cancel" | "swap" | "additem" | "interim">(null);
  const [pending, start] = useTransition();
  const done = (msg: string) => { setOpen(null); toast(msg); router.refresh(); };
  const close = () => setOpen(null);
  const run = <T,>(p: Promise<{ ok: true; data: T } | { ok: false; error: { message: string } }>, msg: string | ((d: T) => string)) => start(async () => {
    const res = await p;
    if (res.ok) done(typeof msg === "function" ? msg(res.data) : msg); else toast(res.error.message, "error");
  });
  const s = r.status;
  return (<>
    {s === "draft" && can.confirm && <Button variant="money" disabled={pending} onClick={() => run(confirmRental({ id: r.id }), `${r.rentNo} booked`)}>Confirm</Button>}
    {s === "confirmed" && can.handover && <Button variant="money" onClick={() => setOpen("handover")} hotkey="F2" data-hotkey="new">Hand over</Button>}
    {s === "out" && can.takeBack && <Button variant="money" onClick={() => setOpen("takeback")} hotkey="F2" data-hotkey="new">Take back</Button>}
    {s === "returned" && can.bill && <Button variant="money" onClick={() => setOpen("settle")} hotkey="F2" data-hotkey="new">Bill & settle</Button>}
    {(s === "confirmed" || s === "out") && can.extend && <Button variant="secondary" onClick={() => setOpen("extend")}>Extend</Button>}
    {(s === "confirmed" || s === "out") && can.swap && r.swappable.length > 0 && <Button variant="secondary" onClick={() => setOpen("swap")}>Swap unit</Button>}
    {(s === "confirmed" || s === "out") && can.update && <Button variant="secondary" onClick={() => setOpen("additem")}>Add item</Button>}
    {s === "out" && can.bill && r.interimDue && <Button variant="secondary" onClick={() => setOpen("interim")}>Bill so far</Button>}
    {(s === "draft" || s === "confirmed") && can.update && <LinkButton href={`/rentals/${r.id}/edit`}>Edit</LinkButton>}
    {["confirmed", "out", "returned"].includes(s) && can.handover && <Button variant="secondary" onClick={() => setOpen("money")}>Take money</Button>}
    <LinkButton href={`/rentals/${r.id}/agreement`} target="_blank" variant="ghost">{s === "draft" ? "Print quote" : "Print agreement"}</LinkButton>
    {["draft", "confirmed", "out"].includes(s) && can.cancel && <Button variant="ghost" className="!text-red-700" onClick={() => setOpen("cancel")}>Cancel rental</Button>}

    {open === "handover" && <HandOver r={r} can={can} methods={methods} sym={sym} pending={pending} onClose={close} onSubmit={(v) => run(handOverRental(v), "Handed over")} />}
    {open === "money" && <TakeMoney r={r} can={can} methods={methods} sym={sym} pending={pending} onClose={close} onSubmit={(v) => run(collectRentalMoney(v), "Money recorded")} />}
    {open === "extend" && <Extend r={r} sym={sym} pending={pending} onClose={close} onSubmit={(endAt, lineIds) => run(extendRental({ id: r.id, endAt, lineIds }), (d) => `Extended (${Number(d.delta) >= 0 ? "+" : ""}${fmt(d.delta, sym)})`)} />}
    {open === "takeback" && <TakeBack r={r} can={can} sym={sym} pending={pending} onClose={close} onSubmit={(items, addons) => run(takeBackRental({ id: r.id, items, addons }), (d) => (d.allBack ? "All back — bill & settle next" : "Taken back"))} />}
    {open === "swap" && <Swap r={r} pending={pending} onClose={close} onSubmit={(v) => run(swapRentalUnit(v), (d) => `Swapped to ${d.serial}`)} />}
    {open === "additem" && <AddItem r={r} sym={sym} pending={pending} onClose={close} onSubmit={(v) => run(addRentalItem(v), r.status === "out" ? "Item added and handed over" : "Item added")} />}
    {open === "interim" && <Interim r={r} methods={methods} sym={sym} pending={pending} onClose={close} onSubmit={(v) => run(interimRentalBill(v), (d) => `Bill ${d.docNo ?? ""} for ${fmt(d.total, sym)}`)} />}
    {open === "settle" && <Settle r={r} can={can} methods={methods} sym={sym} pending={pending} onClose={close} onSubmit={(v) => run(settleRental(v), (d) => (d.closed ? `Settled — bill ${d.docNo ?? ""}` : `Bill ${d.docNo ?? ""} done; deposit still held`))} />}
    {open === "cancel" && <Cancel r={r} sym={sym} pending={pending} onClose={close} onSubmit={(v) => run(cancelRental(v), "Rental cancelled")} />}
  </>);
}

function MoneyRow({ label, amount, method, onAmount, onMethod, methods, hint }: { label: string; amount: string; method: number; onAmount: (v: string) => void; onMethod: (v: number) => void; methods: Method[]; hint?: ReactNode }) {
  return (
    <Field label={label} hint={typeof hint === "string" ? hint : undefined}>
      <div className="grid grid-cols-[1fr_150px] gap-2">
        <Input inputMode="decimal" value={amount} onChange={(e) => onAmount(e.target.value)} placeholder="0" />
        <Select value={method} onChange={(e) => onMethod(Number(e.target.value))} aria-label={`${label} method`}>{methods.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}</Select>
      </div>
    </Field>
  );
}
const money = (amount: string, method: number) => (D(amount).gt(0) ? { paymentMethodId: method, accountId: null, amount: Number(D(amount).toFixed(2)), referenceNo: null } : null);
const Footer = ({ onClose, pending, label, disabled, variant = "money" }: { onClose: () => void; pending: boolean; label: string; disabled?: boolean; variant?: "money" | "danger" | "primary" }) => (
  <div className="mt-3 flex justify-end gap-2"><Button type="button" variant="secondary" onClick={onClose}>Back</Button><Button type="submit" variant={variant} disabled={pending || disabled}>{pending ? "Saving…" : label}</Button></div>
);

function HandOver({ r, can, methods, sym, pending, onClose, onSubmit }: { r: ActionRental; can: ActionPerms; methods: Method[]; sym: string; pending: boolean; onClose: () => void; onSubmit: (v: { id: number; deposit: ReturnType<typeof money>; advance: ReturnType<typeof money>; note: string | null }) => void }) {
  const owed = Decimal.max(D(r.depositRequired).minus(r.money.held), 0);
  const [dep, setDep] = useState(owed.gt(0) ? owed.toFixed(2) : ""); const [depM, setDepM] = useState(methods[0]?.id ?? 0);
  const [adv, setAdv] = useState(""); const [advM, setAdvM] = useState(methods[0]?.id ?? 0);
  const [note, setNote] = useState("");
  // the customer's signature (optional unless Settings › Rental asks for it) is saved first, then the hand over runs
  const pad = useRef<PadHandle>(null); const [signing, setSigning] = useState(false);
  const submit = async () => {
    const sig = await pad.current?.toFile("handover");
    if (sig) {
      setSigning(true); const up = await saveSignature("rental", r.id, sig); setSigning(false);
      if (!up.ok) { toast(up.error.message, "error"); return; }
    }
    onSubmit({ id: r.id, deposit: can.depositCollect ? money(dep, depM) : null, advance: money(adv, advM), note: note || null });
  };
  return (
    <Modal title={`Hand over ${r.rentNo}`} onClose={onClose} width="w-[620px]">
      <form onSubmit={(e) => { e.preventDefault(); void submit(); }} className="flex flex-col gap-3">
        <p className="text-[13px] text-ink-soft">Every booked item goes out now. Units are marked rented. Print the agreement for the customer to sign. Add hand-over photos under ID proof &amp; photos (kind “Before”).</p>
        {r.idProofMissing && <Alert>The customer&apos;s ID proof is required before hand over — add it under ID proof &amp; photos first.</Alert>}
        {can.depositCollect && <MoneyRow label={`Deposit (asked ${fmt(r.depositRequired, sym)}, held ${fmt(r.money.held, sym)})`} amount={dep} method={depM} onAmount={setDep} onMethod={setDepM} methods={methods} />}
        <MoneyRow label="Advance (goes to the customer's wallet, used at settle)" amount={adv} method={advM} onAmount={setAdv} onMethod={setAdvM} methods={methods} />
        <Field label="Handover note"><Textarea rows={2} value={note} onChange={(e) => setNote(e.target.value)} placeholder="Condition, accessories given…" /></Field>
        <div className="flex flex-col gap-1"><span className="text-[13.5px] font-medium text-ink-soft">Customer signature</span><SignaturePad ref={pad} height={140} /></div>
        <Footer onClose={onClose} pending={pending || signing} label="Hand over" />
      </form>
    </Modal>
  );
}

function TakeMoney({ r, can, methods, sym, pending, onClose, onSubmit }: { r: ActionRental; can: ActionPerms; methods: Method[]; sym: string; pending: boolean; onClose: () => void; onSubmit: (v: { id: number; kind: "deposit" | "advance"; money: NonNullable<ReturnType<typeof money>> }) => void }) {
  const [kind, setKind] = useState<"deposit" | "advance">(can.depositCollect ? "deposit" : "advance");
  const [amt, setAmt] = useState(""); const [m, setM] = useState(methods[0]?.id ?? 0);
  return (
    <Modal title={`Take money — ${r.rentNo}`} onClose={onClose}>
      <form onSubmit={(e) => { e.preventDefault(); const x = money(amt, m); if (x) onSubmit({ id: r.id, kind, money: x }); }} className="flex flex-col gap-3">
        <Field label="What is it"><Select value={kind} onChange={(e) => setKind(e.target.value as "deposit" | "advance")}>{can.depositCollect && <option value="deposit">Deposit — held, refundable (held now {fmt(r.money.held, sym)})</option>}<option value="advance">Advance — towards the bill</option></Select></Field>
        <MoneyRow label="Amount" amount={amt} method={m} onAmount={setAmt} onMethod={setM} methods={methods} />
        <Footer onClose={onClose} pending={pending} label="Record" disabled={!D(amt).gt(0)} />
      </form>
    </Modal>
  );
}

function Extend({ r, sym, pending, onClose, onSubmit }: { r: ActionRental; sym: string; pending: boolean; onClose: () => void; onSubmit: (endAt: string, lineIds: number[]) => void }) {
  const tz = useTimeZone();
  const [end, setEnd] = useState(toLocalInput(new Date(new Date(r.endAt).getTime() + 86400000)));
  const [ticked, setTicked] = useState<Set<number>>(new Set(r.liveLines.map((l) => l.id)));
  const [pv, setPv] = useState<{ before: string; after: string; delta: string; problem: string | null } | null>(null);
  const iso = fromLocalInput(end);
  const all = ticked.size === r.liveLines.length;
  const lineIds = all ? [] : [...ticked];
  const key = lineIds.join(",");
  useEffect(() => {
    if (!iso || !ticked.size) return;
    const t = setTimeout(async () => { const res = await previewExtend({ id: r.id, endAt: iso, lineIds: key ? key.split(",").map(Number) : [] }); setPv(res.ok ? res.data : { before: "0", after: "0", delta: "0", problem: res.error.message }); }, 250);
    return () => clearTimeout(t);
  }, [iso, r.id, key, ticked.size]);
  return (
    <Modal title={`Extend ${r.rentNo}`} onClose={onClose}>
      <form onSubmit={(e) => { e.preventDefault(); if (iso && ticked.size) onSubmit(iso, lineIds); }} className="flex flex-col gap-3">
        <p className="text-[13px] text-ink-soft">Now due back {fmtDateTime(r.endAt, tz)}. Tick the items that stay longer.</p>
        {r.liveLines.length > 1 && <ul className="flex flex-col gap-1 rounded-md border border-line px-3 py-2 text-[13px]">{r.liveLines.map((l) => (
          <li key={l.id}><label className="flex items-center gap-2"><input type="checkbox" checked={ticked.has(l.id)} onChange={(e) => setTicked((x) => { const n = new Set(x); if (e.target.checked) n.add(l.id); else n.delete(l.id); return n; })} />
            <span className="flex-1">{l.name}{l.serial ? <span className="font-mono text-[11.5px] text-ink-soft"> · {l.serial}</span> : null}</span><span className="text-[12px] text-ink-soft">due {fmtDateTime(l.endAt, tz)}</span></label></li>
        ))}</ul>}
        <Field label="New end" required><Input type="datetime-local" value={end} onChange={(e) => setEnd(e.target.value)} required /></Field>
        {!ticked.size ? <Alert>Tick at least one item.</Alert> : pv?.problem ? <Alert>{pv.problem}</Alert> : pv && <div className="rounded-md bg-zebra px-3 py-2 text-[13px]">Rental total {fmt(pv.before, sym)} → <b>{fmt(pv.after, sym)}</b> <span className="text-accent">(+{fmt(pv.delta, sym)})</span></div>}
        <Footer onClose={onClose} pending={pending} label="Extend" disabled={!pv || !!pv.problem || !ticked.size} />
      </form>
    </Modal>
  );
}

type BackItem = { bookingId: number; returnedAt: string; condition: "good" | "damaged" | "lost"; damageCharge: number; waiveLateFee: boolean; waiveReason: string | null; qty: number | null; badQty: number | null; note: string | null };
type BackAddon = { id: number; qtyReturned: number; condition: "good" | "damaged" | "missing"; charge: number };
function TakeBack({ r, can, sym, pending, onClose, onSubmit }: { r: ActionRental; can: ActionPerms; sym: string; pending: boolean; onClose: () => void; onSubmit: (items: BackItem[], addons: BackAddon[]) => void }) {
  const tz = useTimeZone();
  const [rows, setRows] = useState(r.outBookings.map((b) => ({ ...b, tick: true, back: toLocalInput(new Date()), condition: "good" as BackItem["condition"], damage: "", waive: false, why: "", bad: "", note: "", qtyBack: "" })));
  const [ads, setAds] = useState(r.addons.map((a) => ({ ...a, back: String(Number(a.qty)), condition: "good" as BackAddon["condition"], charge: "" })));
  // a bulk line can come back in part (qty back now); the rest stays out on the rental
  const partial = (x: (typeof rows)[number]) => x.bulk && x.qtyBack !== "" && D(x.qtyBack).lt(D(x.qty));
  const allBack = rows.every((x) => x.tick && !partial(x));
  const [pv, setPv] = useState<{ charges: string; items: Array<{ bookingId: number; lateLabel: string; lateFee: string; lateHours: number }>; problem: string | null } | null>(null);
  const items = rows.filter((x) => x.tick).map((x) => ({ bookingId: x.id, returnedAt: fromLocalInput(x.back) || new Date().toISOString(), condition: x.condition, damageCharge: Number(D(x.damage).toFixed(2)), waiveLateFee: x.waive, waiveReason: x.why || null, qty: x.bulk && x.qtyBack !== "" ? Number(D(x.qtyBack).toFixed(4)) : null, badQty: x.bulk && x.condition !== "good" && x.bad !== "" ? Number(D(x.bad).toFixed(4)) : null, note: x.note || null }));
  const addonsOut: BackAddon[] = allBack ? ads.map((a) => ({ id: a.id, qtyReturned: Number(D(a.back).toFixed(4)), condition: a.condition, charge: Number(D(a.charge).toFixed(2)) })) : [];
  const body = JSON.stringify(items);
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
      <form onSubmit={(e) => { e.preventDefault(); if (items.length) onSubmit(items, addonsOut); }} className="flex flex-col gap-3">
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
                    <span className={x.waive ? "line-through" : "font-semibold text-accent-2"}>{fmt(late.lateFee, sym)}</span> <span className="text-ink-soft">({late.lateLabel} late)</span>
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
        <p className="text-[12px] text-ink-soft">Back early: {r.earlyReturn === "requote" ? "the item is re-priced to the actual time" : "the full booked period stays charged"}. A lost unit — or the damaged / lost part of a bulk item — is written off from the fleet stock (adjustment “Rental loss” / “Rental damage”). Add return photos under ID proof &amp; photos (kind “After”).</p>
        <Footer onClose={onClose} pending={pending} label="Take back" disabled={!items.length} />
      </form>
    </Modal>
  );
}

function Settle({ r, can, methods, sym, pending, onClose, onSubmit }: { r: ActionRental; can: ActionPerms; methods: Method[]; sym: string; pending: boolean; onClose: () => void; onSubmit: (v: { id: number; useDeposit: boolean; payments: Array<{ paymentMethodId: number; accountId: null; amount: number; referenceNo: null; tendered: null }>; refund: { paymentMethodId: number; accountId: null } | null }) => void }) {
  const final = r.money.billStatus === "final";
  const total = D(r.money.total), held = D(r.money.held);
  const fromWallet = final ? new Decimal(0) : Decimal.min(D(r.money.advanceLeft), total);
  const dueBefore = final ? D(r.money.due) : Decimal.max(total.minus(fromWallet), 0);
  const [useDep, setUseDep] = useState(can.depositApply && held.gt(0));
  const depositUse = useDep ? Decimal.min(held, dueBefore) : new Decimal(0);
  const rest = dueBefore.minus(depositUse);
  const [amt, setAmt] = useState(rest.gt(0) ? rest.toFixed(2) : ""); const [m, setM] = useState(methods[0]?.id ?? 0);
  // the amount follows what is left to pay when the deposit switch changes it (state adjusted during render, no effect)
  const restKey = rest.toFixed(2);
  const [restSeen, setRestSeen] = useState(restKey);
  if (restSeen !== restKey) { setRestSeen(restKey); setAmt(rest.gt(0) ? restKey : ""); }
  const left = held.minus(depositUse);
  const [refund, setRefund] = useState(can.depositRefund && left.gt(0)); const [rm, setRm] = useState(methods[0]?.id ?? 0);
  return (
    <Modal title={`Bill & settle ${r.rentNo}`} onClose={onClose}>
      <form onSubmit={(e) => { e.preventDefault(); onSubmit({ id: r.id, useDeposit: useDep, payments: D(amt).gt(0) ? [{ paymentMethodId: m, accountId: null, amount: Number(D(amt).toFixed(2)), referenceNo: null, tendered: null }] : [], refund: refund && left.gt(0) ? { paymentMethodId: rm, accountId: null } : null }); }} className="flex flex-col gap-3">
        <dl className="grid grid-cols-[1fr_auto] gap-y-1 rounded-md bg-zebra px-3 py-2 text-[13px]">
          <dt>Bill total</dt><dd className="text-right tabular-nums font-semibold">{fmt(total, sym)}</dd>
          {final ? <><dt className="text-ink-soft">Still due on the bill</dt><dd className="text-right tabular-nums">{fmt(dueBefore, sym)}</dd></>
            : <><dt className="text-ink-soft">Advance applied (wallet)</dt><dd className="text-right tabular-nums">−{fmt(fromWallet, sym)}</dd></>}
          <dt className="text-ink-soft">Deposit held</dt><dd className="text-right tabular-nums">{fmt(held, sym)}</dd>
        </dl>
        {held.gt(0) && can.depositApply && <Checkbox label={`Use the deposit for the balance (${fmt(depositUse, sym)})`} checked={useDep} onChange={(e) => setUseDep(e.target.checked)} />}
        <MoneyRow label={`Collect now (balance ${fmt(rest, sym)})`} amount={amt} method={m} onAmount={setAmt} onMethod={setM} methods={methods} />
        {left.gt(0) && can.depositRefund && <div className="flex flex-col gap-2"><Checkbox label={`Refund the rest of the deposit (${fmt(left, sym)})`} checked={refund} onChange={(e) => setRefund(e.target.checked)} />
          {refund && <Field label="Refund by"><Select value={rm} onChange={(e) => setRm(Number(e.target.value))}>{methods.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}</Select></Field>}</div>}
        <p className="text-[12px] text-ink-soft">{final ? "The bill is already final." : "The bill is finalised now (it gets its bill number)."} Anything not collected stays due on the customer&apos;s account.</p>
        <Footer onClose={onClose} pending={pending} label={final ? "Settle" : "Bill & settle"} />
      </form>
    </Modal>
  );
}

function Cancel({ r, sym, pending, onClose, onSubmit }: { r: ActionRental; sym: string; pending: boolean; onClose: () => void; onSubmit: (v: { id: number; reason: string; fee: number }) => void }) {
  const [reason, setReason] = useState(""); const [fee, setFee] = useState(r.status === "draft" ? "" : r.cancellationFee ? String(r.cancellationFee) : "");
  return (
    <Modal title={`Cancel ${r.rentNo}`} onClose={onClose}>
      <form onSubmit={(e) => { e.preventDefault(); onSubmit({ id: r.id, reason, fee: Number(D(fee).toFixed(2)) }); }} className="flex flex-col gap-3">
        {r.outBookings.length > 0 && <Alert>Items are still with the customer — take them back first.</Alert>}
        <Field label="Why" required><Input value={reason} onChange={(e) => setReason(e.target.value)} required autoFocus /></Field>
        {r.status !== "draft" && <Field label={`Cancellation fee (${sym}) — billed now; 0 for none`}><Input inputMode="decimal" value={fee} onChange={(e) => setFee(e.target.value)} placeholder="0" /></Field>}
        <Footer onClose={onClose} pending={pending} label="Cancel rental" variant="danger" disabled={!reason.trim()} />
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
  useEffect(() => {
    let live = true;
    swapCandidates({ id: r.id, bookingId }).then((res) => { if (live) setUnits(res.ok ? res.data : []); });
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

function Interim({ r, methods, sym, pending, onClose, onSubmit }: { r: ActionRental; methods: Method[]; sym: string; pending: boolean; onClose: () => void; onSubmit: (v: { id: number; upTo: string | null; useAdvance: boolean; payments: Array<{ paymentMethodId: number; accountId: null; amount: number; referenceNo: null; tendered: null }> }) => void }) {
  const tz = useTimeZone();
  const [upTo, setUpTo] = useState(toLocalInput(new Date()));
  const [useAdv, setUseAdv] = useState(true);
  const [amt, setAmt] = useState(""); const [m, setM] = useState(methods[0]?.id ?? 0);
  return (
    <Modal title={`Bill so far — ${r.rentNo}`} onClose={onClose}>
      <form onSubmit={(e) => { e.preventDefault(); onSubmit({ id: r.id, upTo: fromLocalInput(upTo) || null, useAdvance: useAdv, payments: D(amt).gt(0) ? [{ paymentMethodId: m, accountId: null, amount: Number(D(amt).toFixed(2)), referenceNo: null, tendered: null }] : [] }); }} className="flex flex-col gap-3">
        <p className="text-[13px] text-ink-soft">A final bill for the rent from {fmtDateTime(r.billedUntil ?? r.startAt, tz)} to the time below. The rental carries on; the last bill at return has only the rest.</p>
        <Field label="Bill up to"><Input type="datetime-local" value={upTo} onChange={(e) => setUpTo(e.target.value)} /></Field>
        {D(r.money.advanceLeft).gt(0) && <Checkbox label={`Use the advance (${fmt(r.money.advanceLeft, sym)} unused)`} checked={useAdv} onChange={(e) => setUseAdv(e.target.checked)} />}
        <MoneyRow label="Collect now (optional)" amount={amt} method={m} onAmount={setAmt} onMethod={setM} methods={methods} />
        <Footer onClose={onClose} pending={pending} label="Make the bill" />
      </form>
    </Modal>
  );
}
