"use client";
import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Alert, Button, Checkbox, Choice, Field, Input, LinkButton, Select, Textarea } from "@/components/ui";
import { Modal } from "@/components/ui/Modal";
import { ConfirmDialog } from "@/components/ui/ConfirmDialog";
import { toast } from "@/components/ui/toast";
import { fmt } from "@/components/documents/money";
import type { UsedDeviceSettings } from "@/lib/services/used-devices-config";
import { addRefurbishCost, cancelBuy, editBuyPrice, paySeller, returnToSeller, sendToRepair, setListed, updateDetails } from "@/app/(app)/used-devices/actions";
import { ConditionChecklist, IncludedChips, type Answers } from "./ConditionChecklist";

type Dev = {
  serialId: number; status: string; listed: boolean; imei2: string | null; model: string | null; storage: string | null; ram: string | null; colour: string | null;
  batteryHealth: number | null; included: string[]; condition: Record<string, boolean | null>; grade: string | null; remarks: string | null;
  askingPrice: string | null; minPrice: string | null; marginScheme: boolean; buyPrice: string | null; refurbishCost: string | null; paidTotal: string; grandTotal: string;
  purchaseCancelled: boolean; title: string; imei: string; needsIdProof: boolean;
};
type Perms = { edit: boolean; refurbish: boolean; returnToSeller: boolean; cancel: boolean; editPrice: boolean; repair: boolean; sell: boolean; paySeller: boolean };
type Res = { ok: true } | { ok: false; error: { message: string; fieldErrors?: Record<string, string[]> } };
type Open = null | "refurbish" | "repair" | "edit" | "price" | "return" | "cancel" | "pay";

/** Device page actions (modules/used-devices.md §3): sell, refurbish, list / unlist, edit, return to seller, cancel, print. */
export function DeviceActions({ device: d, settings, sym, methods, can }: { device: Dev; settings: UsedDeviceSettings; sym: string; methods: Array<{ id: number; name: string }>; can: Perms }) {
  const router = useRouter();
  const [open, setOpen] = useState<Open>(null);
  const [pending, start] = useTransition();
  const [errors, setErrors] = useState<Record<string, string[]>>({});
  const [msg, setMsg] = useState<string | null>(null);
  const close = () => { setOpen(null); setErrors({}); setMsg(null); };
  const run = (fn: () => Promise<Res>, done: string) => start(async () => {
    setErrors({}); setMsg(null);
    const r = await fn();
    if (!r.ok) { setErrors(r.error.fieldErrors ?? {}); setMsg(r.error.message); toast(r.error.message, "error"); return; }
    toast(done); close(); router.refresh();
  });
  const inStock = d.status === "in_stock";
  const unsold = inStock || d.status === "in_repair";

  // forms
  const [amount, setAmount] = useState(""); const [note, setNote] = useState("");
  const [paidNow, setPaidNow] = useState(false); const [paidTo, setPaidTo] = useState("");
  const [refund, setRefund] = useState(""); const [rest, setRest] = useState<"owed" | "write_off">("owed");
  const [payAmount, setPayAmount] = useState(""); const [payRef, setPayRef] = useState("");
  const [problems, setProblems] = useState(""); const [desc, setDesc] = useState("");
  const [price, setPrice] = useState(d.buyPrice ?? "");
  const [reason, setReason] = useState(""); const [methodId, setMethodId] = useState<number | null>(methods[0]?.id ?? null);
  const [f, setF] = useState({ imei2: d.imei2 ?? "", model: d.model ?? "", storage: d.storage ?? "", ram: d.ram ?? "", colour: d.colour ?? "", battery: d.batteryHealth?.toString() ?? "", remarks: d.remarks ?? "", asking: d.askingPrice ? String(Number(d.askingPrice)) : "", min: d.minPrice ? String(Number(d.minPrice)) : "", marginScheme: d.marginScheme });
  const [included, setIncluded] = useState<string[]>(d.included);
  const [answers, setAnswers] = useState<Answers>(d.condition);
  const [grade, setGrade] = useState<string | null>(d.grade);
  const paid = Number(d.paidTotal);
  const due = Math.max(Number(d.grandTotal) - paid, 0);
  const refundN = Math.min(Number(refund) || 0, paid);
  // WhatsApp: the phone's details and price, typed into the customer's chat (click-to-chat, no number)
  const share = `https://wa.me/?text=${encodeURIComponent([`*${d.title}*`, d.grade ? `Grade ${d.grade}` : null, d.batteryHealth != null ? `Battery ${d.batteryHealth}%` : null, d.included.length ? `With ${d.included.join(", ")}` : null, d.askingPrice ? `Price ${fmt(d.askingPrice, sym)}` : null].filter(Boolean).join("\n"))}`;

  return (
    <>
      {can.sell && inStock && d.listed && <LinkButton href="/pos" variant="primary" title="Open the POS and scan this IMEI">Sell on POS</LinkButton>}
      {can.refurbish && unsold && <Button variant="secondary" onClick={() => setOpen("refurbish")}>Add refurbish cost</Button>}
      {can.refurbish && can.repair && inStock && <Button variant="secondary" onClick={() => setOpen("repair")}>Send to repair</Button>}
      {can.edit && inStock && <Button variant="secondary" disabled={pending} title={!d.listed && d.needsIdProof ? "Save the seller's ID-proof photo first" : undefined} onClick={() => run(() => setListed({ serialId: d.serialId, listed: !d.listed }) as Promise<Res>, d.listed ? "Taken off sale" : "Listed for sale")}>{d.listed ? "Unlist" : "List for sale"}</Button>}
      {can.paySeller && !d.purchaseCancelled && due > 0.005 && <Button variant="secondary" onClick={() => { setPayAmount(due.toFixed(2)); setOpen("pay"); }}>Pay seller</Button>}
      {can.edit && <Button variant="secondary" onClick={() => setOpen("edit")}>Edit details</Button>}
      {can.editPrice && unsold && d.buyPrice != null && <Button variant="ghost" onClick={() => setOpen("price")}>Edit price paid</Button>}
      <LinkButton href={`/used-devices/print/tag/${d.serialId}`} target="_blank" variant="ghost">Price tag</LinkButton>
      <LinkButton href={`/used-devices/print/slip/${d.serialId}`} target="_blank" variant="ghost">Buy slip</LinkButton>
      {inStock && d.askingPrice && <LinkButton href={share} target="_blank" variant="ghost" title="Send the phone's details and price on WhatsApp">WhatsApp</LinkButton>}
      <span className="flex-1" />
      {can.returnToSeller && inStock && <Button variant="ghost" onClick={() => setOpen("return")}>Return to seller</Button>}
      {can.cancel && inStock && Number(d.refurbishCost ?? 0) === 0 && <Button variant="ghost" className="!text-stop" onClick={() => setOpen("cancel")}>Cancel buy</Button>}

      {open === "refurbish" && (
        <Modal title="Add refurbish cost" onClose={close} width="w-[440px]">
          <form className="flex flex-col gap-3" onSubmit={(e) => { e.preventDefault(); run(() => addRefurbishCost({ serialId: d.serialId, amount, note, paidNow, paymentMethodId: paidNow ? methodId : null, accountId: null, paidTo: paidNow ? paidTo || null : null }) as Promise<Res>, "Cost added to the phone"); }}>
            {msg && <Alert>{msg}</Alert>}
            <Field label="Amount" required error={errors.amount}><Input type="number" step="any" min={0} value={amount} onChange={(e) => setAmount(e.target.value)} autoFocus /></Field>
            <Field label="What was done" required error={errors.note}><Input value={note} onChange={(e) => setNote(e.target.value)} placeholder="New battery, screen guard…" /></Field>
            <Checkbox label="Paid now to an outside repairer" checked={paidNow} onChange={(e) => setPaidNow(e.target.checked)} />
            {paidNow && <div className="grid grid-cols-2 gap-2">
              <Field label="Paid with" error={errors.paymentMethodId}><Select value={methodId ?? ""} onChange={(e) => setMethodId(Number(e.target.value) || null)}>{methods.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}</Select></Field>
              <Field label="Paid to"><Input value={paidTo} onChange={(e) => setPaidTo(e.target.value)} placeholder="Repair shop / technician" /></Field>
            </div>}
            <p className="text-[12.5px] text-ink-soft">{paidNow
              ? "The amount goes onto the phone's cost, and the cash out is saved as a Refurbish expense that profit & loss does not count twice."
              : "This raises the phone's cost (stock value and profit). No money is recorded — tick “Paid now” if you paid someone for it."}</p>
            <div className="flex justify-end gap-2"><Button type="button" variant="secondary" onClick={close}>Cancel</Button><Button type="submit" disabled={pending}>{pending ? "Saving…" : "Add cost"}</Button></div>
          </form>
        </Modal>
      )}

      {open === "repair" && (
        <Modal title="Send to repair" onClose={close} width="w-[460px]">
          <form className="flex flex-col gap-3" onSubmit={(e) => { e.preventDefault(); run(() => sendToRepair({ serialId: d.serialId, problems: problems.split(",").map((x) => x.trim()).filter(Boolean), description: desc || null }) as Promise<Res>, "Repair job opened"); }}>
            {msg && <Alert>{msg}</Alert>}
            <Field label="Problems" hint="Separate with commas"><Input value={problems} onChange={(e) => setProblems(e.target.value)} autoFocus placeholder="Battery, back glass" /></Field>
            <Field label="Notes for the technician"><Textarea rows={3} value={desc} onChange={(e) => setDesc(e.target.value)} /></Field>
            <p className="text-[12.5px] text-ink-soft">An internal job for the shop&apos;s own phone. It is taken off sale; when the job is delivered its cost is added to the phone.</p>
            <div className="flex justify-end gap-2"><Button type="button" variant="secondary" onClick={close}>Cancel</Button><Button type="submit" disabled={pending}>{pending ? "Saving…" : "Open job"}</Button></div>
          </form>
        </Modal>
      )}

      {open === "price" && (
        <Modal title="Edit price paid" onClose={close} width="w-[400px]">
          <form className="flex flex-col gap-3" onSubmit={(e) => { e.preventDefault(); run(() => editBuyPrice({ serialId: d.serialId, price }) as Promise<Res>, "Price paid changed"); }}>
            {msg && <Alert>{msg}</Alert>}
            <Field label="Price paid to the seller" required error={errors.price}><Input type="number" step="any" min={0} value={price} onChange={(e) => setPrice(e.target.value)} autoFocus /></Field>
            <p className="text-[12.5px] text-ink-soft">Changes the buy and the phone&apos;s cost by the difference. Paid so far: {fmt(d.paidTotal, sym)}.</p>
            <div className="flex justify-end gap-2"><Button type="button" variant="secondary" onClick={close}>Cancel</Button><Button type="submit" disabled={pending}>{pending ? "Saving…" : "Save"}</Button></div>
          </form>
        </Modal>
      )}

      {open === "return" && (
        <Modal title="Return to seller" onClose={close} width="w-[460px]">
          <form className="flex flex-col gap-3" onSubmit={(e) => { e.preventDefault(); run(() => returnToSeller({ serialId: d.serialId, reason: reason || null, refundAmount: refund || 0, rest, paymentMethodId: refundN > 0 ? methodId : null, accountId: null }) as Promise<Res>, "Returned to the seller"); }}>
            {msg && <Alert>{msg}</Alert>}
            <Field label="Reason"><Input value={reason} onChange={(e) => setReason(e.target.value)} autoFocus placeholder="Seller wants it back / reported stolen" /></Field>
            <p className="text-[12.5px] text-ink-soft">Paid to the seller so far: <b className="text-ink">{fmt(paid, sym)}</b>{due > 0.005 ? <> · still owed to them {fmt(due, sym)} (cleared by this return)</> : null}</p>
            {paid > 0.005 && <>
              <div className="grid grid-cols-2 gap-2">
                <Field label="Money back now" hint={`Up to ${fmt(paid, sym)}`} error={errors.refundAmount}><Input type="number" step="any" min={0} max={paid} value={refund} onChange={(e) => setRefund(e.target.value)} placeholder="0" /></Field>
                {refundN > 0 && <Field label="Received as" error={errors.paymentMethodId}><Select value={methodId ?? ""} onChange={(e) => setMethodId(Number(e.target.value) || null)}>{methods.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}</Select></Field>}
              </div>
              {paid - refundN > 0.005 && <div className="flex flex-col gap-1">
                <span className="text-[13px] text-ink-soft">The other {fmt(paid - refundN, sym)}</span>
                <div className="grid grid-cols-2 gap-2">
                  <Choice on={rest === "owed"} onClick={() => setRest("owed")}>Seller still owes it</Choice>
                  <Choice on={rest === "write_off"} onClick={() => setRest("write_off")}>Let it go (loss)</Choice>
                </div>
              </div>}
            </>}
            <div className="flex justify-end gap-2"><Button type="button" variant="secondary" onClick={close}>Cancel</Button><Button type="submit" variant="danger" disabled={pending}>{pending ? "Saving…" : "Return phone"}</Button></div>
          </form>
        </Modal>
      )}

      {open === "pay" && (
        <Modal title="Pay the seller" onClose={close} width="w-[420px]">
          <form className="flex flex-col gap-3" onSubmit={(e) => { e.preventDefault(); run(() => paySeller({ serialId: d.serialId, amount: payAmount, paymentMethodId: methodId ?? "", accountId: null, referenceNo: payRef || null }) as Promise<Res>, "Seller paid"); }}>
            {msg && <Alert>{msg}</Alert>}
            <p className="text-[12.5px] text-ink-soft">Still due: <b className="text-ink">{fmt(due, sym)}</b> of {fmt(d.grandTotal, sym)}</p>
            <Field label="Amount" required error={errors.amount}><Input type="number" step="any" min={0} max={due} value={payAmount} onChange={(e) => setPayAmount(e.target.value)} autoFocus /></Field>
            <div className="grid grid-cols-2 gap-2">
              <Field label="Paid with" error={errors.paymentMethodId}><Select value={methodId ?? ""} onChange={(e) => setMethodId(Number(e.target.value) || null)}>{methods.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}</Select></Field>
              <Field label="Reference"><Input value={payRef} onChange={(e) => setPayRef(e.target.value)} placeholder="UPI ref / cheque no." /></Field>
            </div>
            <div className="flex justify-end gap-2"><Button type="button" variant="secondary" onClick={close}>Cancel</Button><Button type="submit" disabled={pending}>{pending ? "Saving…" : "Pay"}</Button></div>
          </form>
        </Modal>
      )}

      {open === "edit" && (
        <Modal title="Edit details" onClose={close} width="w-[860px]">
          <form className="flex flex-col gap-3" onSubmit={(e) => {
            e.preventDefault();
            run(() => updateDetails({ serialId: d.serialId, imei2: f.imei2 || null, model: f.model, storage: f.storage, ram: f.ram, colour: f.colour, batteryHealth: f.battery, included, condition: answers, grade, remarks: f.remarks, askingPrice: f.asking, minPrice: f.min, marginScheme: f.marginScheme }) as Promise<Res>, "Saved");
          }}>
            {msg && <Alert>{msg}</Alert>}
            <div className="grid gap-3 md:grid-cols-4">
              <Field label="Model"><Input value={f.model} onChange={(e) => setF({ ...f, model: e.target.value })} /></Field>
              <Field label="Storage"><Input value={f.storage} onChange={(e) => setF({ ...f, storage: e.target.value })} /></Field>
              <Field label="RAM"><Input value={f.ram} onChange={(e) => setF({ ...f, ram: e.target.value })} /></Field>
              <Field label="Colour"><Input value={f.colour} onChange={(e) => setF({ ...f, colour: e.target.value })} /></Field>
              <Field label="Battery %" error={errors.batteryHealth}><Input type="number" min={0} max={100} value={f.battery} onChange={(e) => setF({ ...f, battery: e.target.value })} /></Field>
              <Field label="IMEI 2" error={errors.imei2}><Input value={f.imei2} onChange={(e) => setF({ ...f, imei2: e.target.value })} className="font-mono" /></Field>
              <Field label="Asking price" error={errors.askingPrice}><Input type="number" step="any" min={0} value={f.asking} onChange={(e) => setF({ ...f, asking: e.target.value })} /></Field>
              <Field label="Minimum price" error={errors.minPrice}><Input type="number" step="any" min={0} value={f.min} onChange={(e) => setF({ ...f, min: e.target.value })} /></Field>
            </div>
            <IncludedChips value={included} onChange={setIncluded} />
            <Checkbox label="Margin scheme" checked={f.marginScheme} disabled={d.status === "sold"} onChange={(e) => setF({ ...f, marginScheme: e.target.checked })} />
            <ConditionChecklist questions={settings.questions} grades={settings.grades} answers={answers} onAnswers={setAnswers} grade={grade} onGrade={setGrade} />
            <Field label="Remarks"><Textarea rows={2} value={f.remarks} onChange={(e) => setF({ ...f, remarks: e.target.value })} /></Field>
            <div className="flex justify-end gap-2"><Button type="button" variant="secondary" onClick={close}>Cancel</Button><Button type="submit" disabled={pending}>{pending ? "Saving…" : "Save"}</Button></div>
          </form>
        </Modal>
      )}

      <ConfirmDialog open={open === "cancel"} title="Cancel buy" confirmLabel="Cancel buy" pending={pending} onCancel={close}
        message={"Cancel this buy as if it never happened? The phone leaves stock and a payment made to the seller for this buy is voided (the money came back). Use Return to seller if the phone was refurbished or kept for a while."}
        onConfirm={() => run(() => cancelBuy({ serialId: d.serialId, reason: null }) as Promise<Res>, "Buy cancelled")} />
    </>
  );
}
