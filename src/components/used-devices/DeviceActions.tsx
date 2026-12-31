"use client";
import { payChoices } from "@/lib/payments/branch-accounts";
import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Alert, Button, Checkbox, Choice, Field, Input, LinkButton, Select, Textarea } from "@/components/ui";
import { Modal } from "@/components/ui/Modal";
import { ConfirmDialog } from "@/components/ui/ConfirmDialog";
import { toast } from "@/components/ui/toast";
import { fmt } from "@/components/documents/money";
import { CORE_SPECS, ID_TYPES, deviceTypeOf, questionsFor, type UsedDeviceSettings } from "@/lib/services/used-devices-config";
import { addRefurbishCost, buyerReturn, cancelBuy, editBuyPrice, returnToSeller, sendToRepair, setListed, updateDetails } from "@/app/(app)/used-devices/actions";
import { PaySellerModal } from "./PaySellerModal";
import { AccountPick, type MethodLite } from "@/components/payments/AccountPick";
import type { PaymentAccountOption } from "@/components/payments/CollectPaymentModal";
import { ConditionChecklist, IncludedChips, type Answers } from "./ConditionChecklist";
import { uploadAttachmentAction } from "@/lib/attachment-actions";
import { PhotoPicker } from "./PhotoPicker";
import { shrinkImage } from "./shrink";

type Dev = {
  serialId: number; deviceType: string; specs: Record<string, string | number>; status: string; listed: boolean; imei2: string | null; model: string | null; storage: string | null; ram: string | null; colour: string | null;
  batteryHealth: number | null; included: string[]; condition: Record<string, boolean | null>; grade: string | null; remarks: string | null;
  askingPrice: string | null; minPrice: string | null; marginScheme: boolean; buyPrice: string | null; refurbishCost: string | null; paidTotal: string; grandTotal: string;
  purchaseCancelled: boolean; title: string; imei: string; needsIdProof: boolean;
  /** the seller's ID written on the buy — only for staff who may see the seller */
  sellerId?: { type: string | null; number: string | null; address: string | null } | null;
  /** the bill it was sold on, for "Buyer return" */
  sale: { docNo: string | null; price: string; walkIn: boolean; locationId: number | null } | null;
  /** where the phone is now, and the branch that bought it: whose payment accounts are offered */
  locationId: number | null; buyLocationId: number | null;
};
type Perms = { edit: boolean; refurbish: boolean; returnToSeller: boolean; cancel: boolean; editPrice: boolean; repair: boolean; sell: boolean; paySeller: boolean; buyerReturn: boolean; refundCash: boolean };
type Res = { ok: true; data?: unknown } | { ok: false; error: { message: string; fieldErrors?: Record<string, string[]> } };
type Open = null | "refurbish" | "repair" | "edit" | "price" | "return" | "cancel" | "pay" | "buyerReturn";

/**
 * Device page actions (modules/used-devices.md §3): sell, refurbish, list / unlist, edit, pay the seller, buyer return,
 * return to seller, cancel. Print and Send sit beside them (`extra`). `initial` opens a dialog on arrival (`?do=edit`
 * from the list's row menu).
 */
export function DeviceActions({ device: d, settings, sym, methods: allMethods, accounts: allAccounts = [], can, initial = null, extra }: { device: Dev; settings: UsedDeviceSettings; sym: string; methods: MethodLite[]; accounts?: PaymentAccountOption[]; can: Perms; initial?: "edit" | "pay" | null; extra?: React.ReactNode }) {
  const router = useRouter();
  const [open, setOpen] = useState<Open>(() => (initial === "edit" && can.edit ? "edit" : initial === "pay" && can.paySeller ? "pay" : null));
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
  const [sellerFee, setSellerFee] = useState(""); const [retCond, setRetCond] = useState<"" | "good" | "damaged" | "not_as_described">("");
  const [problems, setProblems] = useState(""); const [desc, setDesc] = useState("");
  const [price, setPrice] = useState(d.buyPrice ?? "");
  const [reason, setReason] = useState(""); const [pickedMethod, setMethodId] = useState<number | null>(null); const [accountId, setAccountId] = useState<number | null>(null);
  // the money belongs to the branch of the bill it is about: its own payment accounts
  const { methods, accounts } = payChoices(allMethods, allAccounts, open === "buyerReturn" ? d.sale?.locationId : open === "return" || open === "pay" ? d.buyLocationId : d.locationId);
  const methodId = methods.some((m) => m.id === pickedMethod) ? pickedMethod : methods[0]?.id ?? null;
  const [sid, setSid] = useState(() => (d.sellerId ? { type: d.sellerId.type ?? "", number: d.sellerId.number ?? "", address: d.sellerId.address ?? "" } : null));
  const dt = deviceTypeOf(settings, d.deviceType);
  const hasSpec = (k: string) => dt.key === "phone" || dt.specs.some((x) => x.key === k);
  const extraSpecs = dt.specs.filter((x) => !(CORE_SPECS as readonly string[]).includes(x.key));
  const [specVals, setSpecVals] = useState<Record<string, string>>(() => Object.fromEntries(Object.entries(d.specs ?? {}).map(([k, v]) => [k, String(v)])));
  const [f, setF] = useState({ imei2: d.imei2 ?? "", model: d.model ?? "", storage: d.storage ?? "", ram: d.ram ?? "", colour: d.colour ?? "", battery: d.batteryHealth?.toString() ?? "", remarks: d.remarks ?? "", asking: d.askingPrice ? String(Number(d.askingPrice)) : "", min: d.minPrice ? String(Number(d.minPrice)) : "", marginScheme: d.marginScheme });
  const [included, setIncluded] = useState<string[]>(d.included);
  const [answers, setAnswers] = useState<Answers>(d.condition);
  const [grade, setGrade] = useState<string | null>(d.grade);
  const paid = Number(d.paidTotal);
  const due = Math.max(Number(d.grandTotal) - paid, 0);
  const feeN = Math.min(Number(sellerFee) || 0, paid);
  const refundN = Math.min(Number(refund) || 0, paid - feeN);
  // WhatsApp: the phone's details and price, typed into the customer's chat (click-to-chat, no number)
  // buyer return (§3): fee kept, money to cash / wallet / account, relist or keep aside, condition + photos
  const [br, setBr] = useState({ fee: "", refundTo: "cash" as "cash" | "wallet" | "credit", relist: true, condition: "good" as "good" | "damaged" | "not_as_described", note: "" });
  const [retPhotos, setRetPhotos] = useState<File[]>([]);
  const salePrice = Number(d.sale?.price ?? 0);
  const backN = Math.max(salePrice - (Number(br.fee) || 0), 0);
  const doBuyerReturn = () => start(async () => {
    setErrors({}); setMsg(null);
    const r = await buyerReturn({ serialId: d.serialId, restockingFee: br.fee || 0, refundTo: br.refundTo, paymentMethodId: br.refundTo === "credit" ? null : methodId, accountId: br.refundTo === "credit" ? null : accountId, relist: br.relist, condition: br.condition, note: br.note || null }) as Res;
    if (!r.ok) { setErrors(r.error.fieldErrors ?? {}); setMsg(r.error.message); toast(r.error.message, "error"); return; }
    let failed = 0;
    for (const file of retPhotos) { const u = await uploadAttachmentAction({ entity: "used_device", entityId: d.serialId, kind: "return_photo", file: await shrinkImage(file) }); if (!u.ok) failed++; }
    const res = r.data as { docNo: string | null; warning: string | null } | undefined;
    toast(`Taken back${res?.docNo ? ` on ${res.docNo}` : ""}${failed ? ` — ${failed} photo${failed === 1 ? "" : "s"} not saved` : ""}`, failed ? "error" : undefined);
    if (res?.warning) toast(res.warning, "error");
    setRetPhotos([]); close(); router.refresh();
  });
  return (
    <>
      {can.sell && inStock && d.listed && <LinkButton href={`/pos?imei=${encodeURIComponent(d.imei)}`} variant="primary" title="Open the POS with this device in the cart">Sell<span className="max-sm:hidden">&nbsp;on POS</span></LinkButton>}
      {can.refurbish && unsold && <Button variant="secondary" onClick={() => setOpen("refurbish")}>Add refurbish cost</Button>}
      {can.refurbish && can.repair && inStock && <Button variant="secondary" onClick={() => setOpen("repair")}>Send to repair</Button>}
      {can.edit && inStock && <Button variant="secondary" disabled={pending} title={!d.listed && d.needsIdProof ? "Save the seller's ID-proof photo first" : undefined} onClick={() => run(() => setListed({ serialId: d.serialId, listed: !d.listed }) as Promise<Res>, d.listed ? "Taken off sale" : "Listed for sale")}>{d.listed ? "Unlist" : "List for sale"}</Button>}
      {can.paySeller && !d.purchaseCancelled && due > 0.005 && <Button variant="secondary" onClick={() => setOpen("pay")}>Pay seller {fmt(due, sym)}</Button>}
      {can.edit && <Button variant="secondary" onClick={() => setOpen("edit")}>Edit details</Button>}
      {can.editPrice && unsold && d.buyPrice != null && <Button variant="ghost" onClick={() => setOpen("price")}>Edit price paid</Button>}
      {extra}
      <span className="flex-1" />
      {can.buyerReturn && d.status === "sold" && d.sale && <Button variant="secondary" onClick={() => { setBr((x) => ({ ...x, refundTo: can.refundCash ? "cash" : d.sale!.walkIn ? "cash" : "credit" })); setOpen("buyerReturn"); }}>Buyer return</Button>}
      {can.returnToSeller && inStock && <Button variant="ghost" onClick={() => setOpen("return")}>Return to seller</Button>}
      {can.cancel && inStock && Number(d.refurbishCost ?? 0) === 0 && <Button variant="ghost" className="!text-stop" onClick={() => setOpen("cancel")}>Cancel buy</Button>}

      {open === "refurbish" && (
        <Modal title="Add refurbish cost" onClose={close} width="w-[440px]">
          <form className="flex flex-col gap-3" onSubmit={(e) => { e.preventDefault(); run(() => addRefurbishCost({ serialId: d.serialId, amount, note, paidNow, paymentMethodId: paidNow ? methodId : null, accountId: paidNow ? accountId : null, paidTo: paidNow ? paidTo || null : null }) as Promise<Res>, "Cost added to the device"); }}>
            {msg && <Alert>{msg}</Alert>}
            <Field label="Amount" required error={errors.amount}><Input type="number" step="any" min={0} value={amount} onChange={(e) => setAmount(e.target.value)} autoFocus /></Field>
            <Field label="What was done" required error={errors.note}><Input value={note} onChange={(e) => setNote(e.target.value)} placeholder="New battery, screen guard…" /></Field>
            <Checkbox label="Paid now to an outside repairer" checked={paidNow} onChange={(e) => setPaidNow(e.target.checked)} />
            {paidNow && <div className="grid grid-cols-2 gap-2">
              <Field label="Paid with" error={errors.paymentMethodId}><Select value={methodId ?? ""} onChange={(e) => setMethodId(Number(e.target.value) || null)}>{methods.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}</Select></Field>
              <AccountPick methods={methods} accounts={accounts} methodId={methodId} value={accountId} onChange={setAccountId} label="From account" />
              <Field label="Paid to"><Input value={paidTo} onChange={(e) => setPaidTo(e.target.value)} placeholder="Repair shop / technician" /></Field>
            </div>}
            <p className="text-[12.5px] text-ink-soft">{paidNow
              ? "The amount goes onto the device's cost, and the cash out is saved as a Refurbish expense that profit & loss does not count twice."
              : "This raises the device's cost (stock value and profit). No money is recorded — tick “Paid now” if you paid someone for it."}</p>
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
            <p className="text-[12.5px] text-ink-soft">An internal job for the shop&apos;s own device. It is taken off sale; when the job is delivered its cost is added to the device.</p>
            <div className="flex justify-end gap-2"><Button type="button" variant="secondary" onClick={close}>Cancel</Button><Button type="submit" disabled={pending}>{pending ? "Saving…" : "Open job"}</Button></div>
          </form>
        </Modal>
      )}

      {open === "price" && (
        <Modal title="Edit price paid" onClose={close} width="w-[400px]">
          <form className="flex flex-col gap-3" onSubmit={(e) => { e.preventDefault(); run(() => editBuyPrice({ serialId: d.serialId, price }) as Promise<Res>, "Price paid changed"); }}>
            {msg && <Alert>{msg}</Alert>}
            <Field label="Price paid to the seller" required error={errors.price}><Input type="number" step="any" min={0} value={price} onChange={(e) => setPrice(e.target.value)} autoFocus /></Field>
            <p className="text-[12.5px] text-ink-soft">Changes the buy and the device&apos;s cost by the difference. Paid so far: {fmt(d.paidTotal, sym)}.</p>
            <div className="flex justify-end gap-2"><Button type="button" variant="secondary" onClick={close}>Cancel</Button><Button type="submit" disabled={pending}>{pending ? "Saving…" : "Save"}</Button></div>
          </form>
        </Modal>
      )}

      {open === "return" && (
        <Modal title="Return to seller" onClose={close} width="w-[460px]">
          <form className="flex flex-col gap-3" onSubmit={(e) => { e.preventDefault(); run(() => returnToSeller({ serialId: d.serialId, reason: reason || null, refundAmount: refund || 0, rest, paymentMethodId: refundN > 0 ? methodId : null, accountId: refundN > 0 ? accountId : null, restockingFee: sellerFee || 0, condition: retCond || null }) as Promise<Res>, "Returned to the seller"); }}>
            {msg && <Alert>{msg}</Alert>}
            <Field label="Reason"><Input value={reason} onChange={(e) => setReason(e.target.value)} autoFocus placeholder="Seller wants it back / reported stolen" /></Field>
            <p className="text-[12.5px] text-ink-soft">Paid to the seller so far: <b className="text-ink">{fmt(paid, sym)}</b>{due > 0.005 ? <> · still owed to them {fmt(due, sym)} (cleared by this return)</> : null}</p>
            <div className="flex flex-col gap-1">
              <span className="text-[13px] text-ink-soft">Condition going back</span>
              <div className="grid grid-cols-3 gap-2">
                <Choice on={retCond === "good"} onClick={() => setRetCond(retCond === "good" ? "" : "good")}>Good</Choice>
                <Choice on={retCond === "damaged"} onClick={() => setRetCond(retCond === "damaged" ? "" : "damaged")}>Damaged</Choice>
                <Choice on={retCond === "not_as_described"} onClick={() => setRetCond(retCond === "not_as_described" ? "" : "not_as_described")}>Not as described</Choice>
              </div>
            </div>
            {paid > 0.005 && <>
              <div className="grid grid-cols-2 gap-2">
                <Field label="Fee the seller keeps" hint="Taken off what they give back" error={errors.restockingFee}><Input type="number" step="any" min={0} max={paid} value={sellerFee} onChange={(e) => setSellerFee(e.target.value)} placeholder="0" /></Field>
                <div />
                <Field label="Money back now" hint={`Up to ${fmt(paid - feeN, sym)}`} error={errors.refundAmount}><Input type="number" step="any" min={0} max={paid - feeN} value={refund} onChange={(e) => setRefund(e.target.value)} placeholder="0" /></Field>
                {refundN > 0 && <Field label="Received as" error={errors.paymentMethodId}><Select value={methodId ?? ""} onChange={(e) => setMethodId(Number(e.target.value) || null)}>{methods.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}</Select></Field>}
                {refundN > 0 && <AccountPick methods={methods} accounts={accounts} methodId={methodId} value={accountId} onChange={setAccountId} />}
              </div>
              {paid - feeN - refundN > 0.005 && <div className="flex flex-col gap-1">
                <span className="text-[13px] text-ink-soft">The other {fmt(paid - feeN - refundN, sym)}</span>
                <div className="grid grid-cols-2 gap-2">
                  <Choice on={rest === "owed"} onClick={() => setRest("owed")}>Seller still owes it</Choice>
                  <Choice on={rest === "write_off"} onClick={() => setRest("write_off")}>Let it go (loss)</Choice>
                </div>
              </div>}
            </>}
            <div className="flex justify-end gap-2"><Button type="button" variant="secondary" onClick={close}>Cancel</Button><Button type="submit" variant="danger" disabled={pending}>{pending ? "Saving…" : "Return device"}</Button></div>
          </form>
        </Modal>
      )}

      {open === "pay" && <PaySellerModal serialId={d.serialId} due={due} total={d.grandTotal} sym={sym} methods={methods} accounts={accounts} onClose={close} />}

      {open === "edit" && (
        <Modal title="Edit details" onClose={close} width="w-[860px]">
          <form className="flex flex-col gap-3" onSubmit={(e) => {
            e.preventDefault();
            run(() => updateDetails({ serialId: d.serialId, specs: specVals, imei2: f.imei2 || null, model: f.model, storage: f.storage, ram: f.ram, colour: f.colour, batteryHealth: f.battery, included, condition: answers, grade, remarks: f.remarks, askingPrice: f.asking, minPrice: f.min, marginScheme: f.marginScheme, sellerId: sid ? { type: sid.type || null, number: sid.number || null, address: sid.address || null } : undefined }) as Promise<Res>, "Saved");
          }}>
            {msg && <Alert>{msg}</Alert>}
            <div className="grid gap-3 md:grid-cols-4">
              <Field label="Model"><Input value={f.model} onChange={(e) => setF({ ...f, model: e.target.value })} /></Field>
              {hasSpec("storage") && <Field label="Storage"><Input value={f.storage} onChange={(e) => setF({ ...f, storage: e.target.value })} /></Field>}
              {hasSpec("ram") && <Field label="RAM"><Input value={f.ram} onChange={(e) => setF({ ...f, ram: e.target.value })} /></Field>}
              {hasSpec("colour") && <Field label="Colour"><Input value={f.colour} onChange={(e) => setF({ ...f, colour: e.target.value })} /></Field>}
              {hasSpec("battery") && <Field label="Battery %" error={errors.batteryHealth}><Input type="number" min={0} max={100} value={f.battery} onChange={(e) => setF({ ...f, battery: e.target.value })} /></Field>}
              {extraSpecs.map((x) => <Field key={x.key} label={x.unit ? `${x.label} (${x.unit})` : x.label} error={errors[`specs.${x.key}`]}><Input type={x.kind === "number" ? "number" : "text"} step="any" min={x.kind === "number" ? 0 : undefined} value={specVals[x.key] ?? ""} onChange={(e) => setSpecVals({ ...specVals, [x.key]: e.target.value })} /></Field>)}
              {(dt.extraIdLabel || d.imei2) && <Field label={dt.extraIdLabel ?? "Second number"} error={errors.imei2}><Input value={f.imei2} onChange={(e) => setF({ ...f, imei2: e.target.value })} className="font-mono" /></Field>}
              <Field label="Asking price" error={errors.askingPrice}><Input type="number" step="any" min={0} value={f.asking} onChange={(e) => setF({ ...f, asking: e.target.value })} /></Field>
              <Field label="Minimum price" error={errors.minPrice}><Input type="number" step="any" min={0} value={f.min} onChange={(e) => setF({ ...f, min: e.target.value })} /></Field>
            </div>
            <IncludedChips items={dt.included} value={included} onChange={setIncluded} />
            <Checkbox label="Margin scheme" checked={f.marginScheme} disabled={d.status === "sold"} onChange={(e) => setF({ ...f, marginScheme: e.target.checked })} />
            <ConditionChecklist questions={questionsFor(settings, dt)} grades={settings.grades} answers={answers} onAnswers={setAnswers} grade={grade} onGrade={setGrade} />
            <Field label="Remarks"><Textarea rows={2} value={f.remarks} onChange={(e) => setF({ ...f, remarks: e.target.value })} /></Field>
            {sid && <fieldset className="grid gap-3 border-t border-line-soft pt-3 md:grid-cols-4">
              <legend className="sr-only">Seller&apos;s ID</legend>
              <Field label="Seller's ID proof"><Select value={sid.type} onChange={(e) => setSid({ ...sid, type: e.target.value })}><option value="">None</option>{[...new Set([...ID_TYPES, ...(sid.type ? [sid.type] : [])])].map((t) => <option key={t}>{t}</option>)}</Select></Field>
              <Field label="ID number" error={errors["sellerId.number"]}><Input value={sid.number} onChange={(e) => setSid({ ...sid, number: e.target.value })} autoComplete="off" /></Field>
              <div className="md:col-span-2"><Field label="Seller's address"><Input value={sid.address} onChange={(e) => setSid({ ...sid, address: e.target.value })} /></Field></div>
            </fieldset>}
            <div className="flex justify-end gap-2"><Button type="button" variant="secondary" onClick={close}>Cancel</Button><Button type="submit" disabled={pending}>{pending ? "Saving…" : "Save"}</Button></div>
          </form>
        </Modal>
      )}

      {open === "buyerReturn" && d.sale && (
        <Modal title="Buyer return" onClose={close} width="w-[500px]">
          <form className="flex flex-col gap-3" onSubmit={(e) => { e.preventDefault(); doBuyerReturn(); }}>
            {msg && <Alert>{msg}</Alert>}
            <p className="text-[12.5px] text-ink-soft">Sold on <b className="text-ink">{d.sale.docNo ?? "the bill"}</b> for {fmt(salePrice, sym)}. A credit note is made on that bill and the device goes back into stock.</p>
            <div className="grid grid-cols-2 gap-2">
              <Field label="Restocking fee" hint="Kept by the shop" error={errors.restockingFee}><Input type="number" step="any" min={0} max={salePrice} value={br.fee} onChange={(e) => setBr({ ...br, fee: e.target.value })} placeholder="0" autoFocus /></Field>
              <div className="flex flex-col justify-end pb-1 text-[13px]">Back to the buyer: <b className="text-[15px]">{fmt(backN, sym)}</b></div>
            </div>
            <div className="flex flex-col gap-1">
              <span className="text-[13px] text-ink-soft">The money</span>
              <div className="grid grid-cols-3 gap-2">
                <Choice on={br.refundTo === "cash"} onClick={() => setBr({ ...br, refundTo: "cash" })} disabled={!can.refundCash}>Hand back now</Choice>
                <Choice on={br.refundTo === "wallet"} onClick={() => setBr({ ...br, refundTo: "wallet" })} disabled={d.sale.walkIn}>To wallet</Choice>
                <Choice on={br.refundTo === "credit"} onClick={() => setBr({ ...br, refundTo: "credit" })}>On account</Choice>
              </div>
              {errors.refundTo && <span className="text-[12px] text-stop">{errors.refundTo[0]}</span>}
              <span className="text-[12px] text-ink-soft">{br.refundTo === "cash" ? "Paid out now from the till." : br.refundTo === "wallet" ? "Kept as the customer's advance, spent on a later bill." : "Clears what they still owe on the bill; any rest stays as credit on their account."}</span>
            </div>
            {br.refundTo !== "credit" && <Field label={br.refundTo === "cash" ? "Paid out with" : "Book it on"} error={errors.paymentMethodId}><Select value={methodId ?? ""} onChange={(e) => setMethodId(Number(e.target.value) || null)}>{methods.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}</Select></Field>}
            {br.refundTo !== "credit" && <AccountPick methods={methods} accounts={accounts} methodId={methodId} value={accountId} onChange={setAccountId} label={br.refundTo === "cash" ? "From account" : "Account"} />}
            <div className="flex flex-col gap-1">
              <span className="text-[13px] text-ink-soft">Condition</span>
              <div className="grid grid-cols-3 gap-2">
                <Choice on={br.condition === "good"} onClick={() => setBr({ ...br, condition: "good" })}>Good</Choice>
                <Choice on={br.condition === "damaged"} onClick={() => setBr({ ...br, condition: "damaged", relist: false })}>Damaged</Choice>
                <Choice on={br.condition === "not_as_described"} onClick={() => setBr({ ...br, condition: "not_as_described" })}>Not as described</Choice>
              </div>
            </div>
            <div className="grid grid-cols-2 gap-2">
              <Choice on={br.relist} onClick={() => setBr({ ...br, relist: true })}>List for sale again</Choice>
              <Choice on={!br.relist} onClick={() => setBr({ ...br, relist: false })}>Keep aside</Choice>
            </div>
            <Field label="Note"><Textarea rows={2} value={br.note} onChange={(e) => setBr({ ...br, note: e.target.value })} placeholder="Why it came back, what is wrong" /></Field>
            <PhotoPicker label="Photos" files={retPhotos} onChange={setRetPhotos} multiple />
            <div className="flex justify-end gap-2"><Button type="button" variant="secondary" onClick={close}>Cancel</Button><Button type="submit" disabled={pending}>{pending ? "Saving…" : "Take back"}</Button></div>
          </form>
        </Modal>
      )}

      <ConfirmDialog open={open === "cancel"} title="Cancel buy" confirmLabel="Cancel buy" pending={pending} onCancel={close}
        message={"Cancel this buy as if it never happened? The device leaves stock and a payment made to the seller for this buy is voided (the money came back). Use Return to seller if the device was refurbished or kept for a while."}
        onConfirm={() => run(() => cancelBuy({ serialId: d.serialId, reason: null }) as Promise<Res>, "Buy cancelled")} />
    </>
  );
}
