"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { BottomSheet } from "@/components/ui/phone";
import { toast } from "@/components/ui/toast";
import { fmt } from "@/components/documents/money";
import { useBillChoice } from "@/components/sales-orders/BillChoice";
import { getOrderKitchenLinesAction } from "@/lib/services/kitchen-actions";
import { markOrderReady, orderBillOptions, startPreparing } from "@/lib/services/order-actions";
import { cancelOrder, confirmOrder, deliverOrder, giveUnpaid, invoiceFromOrder, markDelivered } from "@/lib/services/sales-orders";
import type { ActionResult } from "@/lib/validation/common";
import { useOrderRules } from "./OrderRules";

export type StepOrder = { id: number; docNo: string | null; token: string | null; customer: string | null; total: string; paidOnline: boolean };
type KitchenLine = Awaited<ReturnType<typeof getOrderKitchenLinesAction>>["lines"][number];
type BillOptions = Extract<Awaited<ReturnType<typeof orderBillOptions>>, { ok: true }>["data"];
type Sheet = { k: "reject"; o: StepOrder } | { k: "weigh"; o: StepOrder; lines: KitchenLine[] } | { k: "bill"; o: StepOrder; opts: BillOptions } | { k: "owe"; o: StepOrder };

const nameOf = (o: StepOrder) => (o.token ? `Token #${o.token}` : o.docNo ?? `Order #${o.id}`);
export const BTN = "flex h-[46px] min-w-0 flex-1 items-center justify-center gap-1.5 whitespace-nowrap rounded-xl border px-2.5 text-[15.5px] font-semibold disabled:opacity-60";
export const PLAIN = "border-line bg-white text-ink active:bg-zebra";
export const MAIN = "border-accent bg-accent text-white active:bg-accent-2";
export const STOP = "border-line bg-white text-stop active:bg-stop-soft";

/**
 * The steps of an order, New → Given, with the sheets some of them need: a reason to reject, the real weight, how the
 * customer paid. Shared by the board's cards, the order page on a phone and the ringing alert.
 */
export function useOrderSteps(onDone?: (o: StepOrder, step: string) => void) {
  const rules = useOrderRules(); const router = useRouter(); const billChoice = useBillChoice(rules.sym);
  const [busy, setBusy] = useState<number | null>(null);
  const [sheet, setSheet] = useState<Sheet | null>(null);

  /** Runs one step; true when it worked. */
  const run = async (o: StepOrder, step: string, fn: () => Promise<ActionResult<unknown>>, done: string): Promise<boolean> => {
    setBusy(o.id);
    const r = await fn().catch(() => null);
    setBusy(null);
    if (!r) { toast("Couldn't reach the server. Check the internet and try again.", "error"); return false; }
    router.refresh();
    if (!r.ok) { toast(r.error.message, "error"); return false; }
    toast(done); setSheet(null); onDone?.(o, step);
    return true;
  };

  const accept = (o: StepOrder, readyMinutes: number | null = null) => run(o, "accept", () => confirmOrder({ id: o.id, readyMinutes }), `${o.docNo ?? nameOf(o)} accepted`);
  const start = (o: StepOrder) => run(o, "start", () => startPreparing({ id: o.id }), `${nameOf(o)}: preparing`);
  /** deliverOrder also bills an order already paid in full; those who only hand over have markDelivered. */
  const give = (o: StepOrder) => run(o, "give", () => (rules.can.accept ? deliverOrder({ orderId: o.id }) : markDelivered({ id: o.id })), `${nameOf(o)} given to the customer`);
  const markReady = (o: StepOrder, weights: Record<string, string> = {}) => run(o, "ready", () => markOrderReady({ id: o.id, weights }), `${nameOf(o)} is ready`);
  /** Items sold by weight ask for the real one first; anything else is ready in one tap. */
  const ready = async (o: StepOrder, kitchen: boolean) => {
    if (!kitchen) return markReady(o);
    setBusy(o.id);
    const r = await getOrderKitchenLinesAction(o.id).catch(() => null);
    setBusy(null);
    const lines = r?.ok ? r.lines.filter((l) => l.qtyEditable && !l.locked && (l.status === "sent" || l.status === "preparing")) : [];
    return lines.length ? setSheet({ k: "weigh", o, lines }) : markReady(o);
  };
  const billWith = async (o: StepOrder, methodId: number | null, due: string) => {
    const pick = await billChoice.choose(o.id);
    if (!pick) return;
    await run(o, "bill", () => invoiceFromOrder({ orderId: o.id, appendTo: pick.appendTo, payments: methodId ? [{ paymentMethodId: methodId, accountId: null, amount: Number(due), referenceNo: null, tendered: null }] : [] }), `${nameOf(o)} billed`);
  };
  const bill = async (o: StepOrder) => {
    setBusy(o.id);
    const r = await orderBillOptions({ id: o.id }).catch(() => null);
    setBusy(null);
    if (!r?.ok) return void toast(r?.error.message ?? "Couldn't reach the server. Try again.", "error");
    if (Number(r.data.due) <= 0.005) return billWith(o, null, "0");
    setSheet({ k: "bill", o, opts: r.data });
  };
  /** asks first: it makes a bill and takes the order off the board */
  const owe = (o: StepOrder) => setSheet({ k: "owe", o });
  /** may this order be handed over unpaid? */
  const canOwe = (walkIn: boolean | null | undefined) => rules.can.payLater && (rules.walkInUnpaid || walkIn === false);
  const reject = (o: StepOrder) => setSheet({ k: "reject", o });

  const close = () => setSheet(null);
  const sheets = (<>
    {sheet?.k === "reject" && <RejectSheet o={sheet.o} reasons={rules.reasons} sym={rules.sym} canRefund={rules.can.refund} busy={busy !== null} onClose={close}
      onReject={(reason) => void run(sheet.o, "reject", () => cancelOrder({ id: sheet.o.id, reason }), `${sheet.o.docNo ?? nameOf(sheet.o)} rejected`)} />}
    {sheet?.k === "weigh" && <WeighSheet o={sheet.o} lines={sheet.lines} sym={rules.sym} busy={busy !== null} onClose={close} onReady={(w) => void markReady(sheet.o, w)} />}
    {sheet?.k === "owe" && (
      <BottomSheet title="Give, pay later" onClose={close}>
        <p className="mb-3 text-[15px]">{nameOf(sheet.o)} · {sheet.o.customer || "Walk-in"}. It is handed over now and <b>{fmt(sheet.o.total, rules.sym)}</b> stays due until you receive it on the bill.</p>
        <button type="button" disabled={busy !== null} onClick={() => void run(sheet.o, "give", () => giveUnpaid({ orderId: sheet.o.id }), `${nameOf(sheet.o)} given, payment pending`)} className={`${BTN} ${MAIN} !h-[52px] w-full`}>{busy !== null ? "Saving…" : "Give, not paid"}</button>
      </BottomSheet>
    )}
    {sheet?.k === "bill" && (
      <BottomSheet title={`Bill ${fmt(sheet.o.total, rules.sym)}`} onClose={close}>
        <p className="mb-3 text-[15px]">{nameOf(sheet.o)} · {sheet.o.customer || "Walk-in"}. How did they pay <b>{fmt(sheet.opts.due, rules.sym)}</b>?</p>
        <div className="grid grid-cols-2 gap-2">
          {sheet.opts.methods.map((m) => <button key={m.id} type="button" disabled={busy !== null} onClick={() => void billWith(sheet.o, m.id, sheet.opts.due)} className={`${BTN} ${PLAIN} !h-[52px]`}><span className="truncate">{m.name}</span></button>)}
        </div>
        {sheet.opts.walkIn
          ? <p className="mt-3 text-[13.5px] text-ink-soft">A walk-in customer pays in full.</p>
          : <button type="button" disabled={busy !== null} onClick={() => void billWith(sheet.o, null, "0")} className={`${BTN} ${PLAIN} mt-2 !h-[52px] w-full`}>Pay later</button>}
      </BottomSheet>
    )}
    {billChoice.dialog}
  </>);
  return { rules, busy, sheetOpen: sheet !== null, accept, reject, start, ready, bill, give, owe, canOwe, sheets };
}

const OTHER = "Other reason";
function RejectSheet({ o, reasons, sym, canRefund, busy, onClose, onReject }: { o: StepOrder; reasons: string[]; sym: string; canRefund: boolean; busy: boolean; onClose: () => void; onReject: (reason: string) => void }) {
  const [why, setWhy] = useState(reasons[0] ?? OTHER);
  const [note, setNote] = useState("");
  const other = why === OTHER, text = note.trim();
  const reason = (other ? text : text ? `${why}: ${text}` : why).slice(0, 200);
  const blocked = o.paidOnline && !canRefund;
  return (
    <BottomSheet title={`Reject ${o.customer ? `${o.customer}'s` : "this"} order?`} onClose={onClose}
      footer={<div className="flex gap-2"><button type="button" onClick={onClose} className={`${BTN} ${PLAIN}`}>Go back</button>
        <button type="button" disabled={busy || !reason || blocked} onClick={() => onReject(reason)} className={`${BTN} ${STOP} flex-[2]`}>{busy ? "Rejecting…" : o.paidOnline ? `Reject and refund ${fmt(o.total, sym)}` : "Reject"}</button></div>}>
      <p className="mb-1 text-[14px] text-ink-soft">{o.docNo ? `${o.docNo} · ` : ""}{fmt(o.total, sym)}</p>
      <div role="radiogroup" aria-label="Reason">
        {[...reasons, OTHER].map((r) => (
          <label key={r} className="flex min-h-12 items-center gap-3 border-b border-line-soft text-[15.5px]"><span className="min-w-0 flex-1">{r}</span>
            <input type="radio" name="reject-reason" checked={why === r} onChange={() => setWhy(r)} className="h-[22px] w-[22px] accent-[var(--accent)]" /></label>
        ))}
      </div>
      <input value={note} onChange={(e) => setNote(e.target.value)} maxLength={110} placeholder={other ? "Write the reason" : "Add a note (optional)"} aria-label={other ? "Reason" : "Note"}
        className="mt-3 h-12 w-full rounded-xl border border-line px-3 text-[16px] focus:border-accent focus:outline-none" />
      {o.paidOnline && <p className="mt-3 rounded-xl bg-stop-soft px-3 py-2.5 text-[14px] text-stop">{blocked ? "Paid online. Rejecting refunds the customer, and you don't have the permission \"Refund online payments\"." : `Paid online: rejecting refunds ${fmt(o.total, sym)} to the customer.`}</p>}
    </BottomSheet>
  );
}

function WeighSheet({ o, lines, sym, busy, onClose, onReady }: { o: StepOrder; lines: KitchenLine[]; sym: string; busy: boolean; onClose: () => void; onReady: (w: Record<string, string>) => void }) {
  const [w, setW] = useState<Record<string, string>>(() => Object.fromEntries(lines.map((l) => [l.id, String(Number(l.quantity))])));
  const bad = lines.some((l) => !(Number(w[l.id]) > 0));
  // shown only: the server works out the bill again from the weights
  const change = lines.reduce((a, l) => a + (Number(w[l.id] || 0) - Number(l.quantity)) * Number(l.rate ?? 0), 0);
  return (
    <BottomSheet title={`${nameOf(o)} is ready?`} onClose={onClose}
      footer={<div className="flex gap-2"><button type="button" onClick={onClose} className={`${BTN} ${PLAIN} !h-[52px]`}>Go back</button>
        <button type="button" disabled={busy || bad} onClick={() => onReady(w)} className={`${BTN} ${MAIN} !h-[52px] flex-[2]`}>{busy ? "Saving…" : "Mark ready"}</button></div>}>
      <p className="mb-1 text-[14px] text-ink-soft">Enter the real weight. The bill uses it.</p>
      {lines.map((l) => (
        <label key={l.id} className="flex min-h-[70px] items-center gap-3 border-b border-line-soft">
          <span className="min-w-0 flex-1"><b className="block text-[16px] font-semibold">{l.name}</b><span className="text-[13.5px] text-ink-soft">Ordered {Number(l.ordered)} {l.unit}{l.rate ? ` × ${fmt(l.rate, sym)}` : ""}{l.note ? ` · ${l.note}` : ""}</span></span>
          <input type="number" inputMode="decimal" step="any" min="0" value={w[l.id] ?? ""} onChange={(e) => setW({ ...w, [l.id]: e.target.value })} onFocus={(e) => e.target.select()} aria-label={`Real weight of ${l.name}`}
            className="h-[46px] w-24 rounded-xl border-2 border-accent text-center text-[18px] font-bold tabular-nums focus:outline-none" />
          <span className="w-7 text-[13.5px] text-ink-soft">{l.unit}</span>
        </label>
      ))}
      {!bad && <p className="flex justify-between pt-3 text-[17px] font-bold tabular-nums"><span>{Math.abs(change) > 0.005 ? "New total, about" : "Total"}</span><span>{fmt(Number(o.total) + change, sym)}</span></p>}
    </BottomSheet>
  );
}
