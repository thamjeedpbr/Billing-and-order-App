"use client";
import { RemovePartModal } from "./PartReturns";
import { useEffect, useState, useTransition } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import type { RepairJobView } from "@/lib/services/repair";
import { isOpenStatus, messageEventFor, type RepairMessageEvent } from "@/lib/services/repair-settings";
import {
  addLineAction, approveEstimateAction, assignTechnicianAction, cancelJobAction, deleteJobAction, deliverAction, reopenAction, removeLineAction,
  revealLockAction, rotateTokenAction, searchPartsAction, jobChargesAction, setLineAction, takeAdvanceAction, setJobDiscountAction, payWithPointsAction,
} from "@/app/(app)/repairs/actions";
import type { JobCharges } from "@/lib/services/repair-prices";
import { Alert, Button, Card, Choice, Field, Input, Select, Textarea } from "@/components/ui";
import { Modal } from "@/components/ui/Modal";
import { toast } from "@/components/ui/toast";
import { fmt } from "@/components/documents/money";
import { fmtPts } from "@/lib/loyalty-config";
import { CollectPaymentModal, type PaymentAccountOption, type PaymentMethodOption } from "@/components/payments/CollectPaymentModal";
import { FixPaymentButton } from "@/components/payments/FixPayment";
import type { FixablePayment } from "@/lib/services/payment-correct";
import { AccountPick } from "@/components/payments/AccountPick";
import { UsePointsModal, pointsMost, type PointsOffer } from "@/components/loyalty/UsePoints";
import { MessageModal, type MessageCtx } from "./JobMessages";
import { EditBillModal } from "./EditBill";
import { SalePaySheet } from "@/components/sales/SaleActions";
import { TransferDialog, type Branch } from "./RepairTransfer";
import { SignatureModal } from "@/components/shared/Signature";
import { displayTimeZone } from "@/lib/format";
import { warrantyDaysText, warrantyStateText } from "@/lib/services/repair-settings";
import { claimedText, PaymentHistory, RefundModal, StatusModal, WarrantyStepModal, shopToday, warrantyPayload, type DeliverExtrasValue, type WarrantyValue } from "./JobWarranty";
import { usePublicOrigin } from "@/components/phone/CountryContext";
import { CameraScan } from "@/components/shared/CameraScan";
import { QuickProductModal } from "@/components/products/QuickProductModal";
import { addScannedProductAction } from "@/lib/services/barcode-lookup";

type Perms = Record<"changeStatus" | "assign" | "addParts" | "removeParts" | "editPrice" | "viewCost" | "viewLock" | "approve" | "deliver" | "cancel" | "reopen" | "print" | "share" | "advance" | "credit" | "update" | "delete" | "discount" | "backdate" | "editWarranty" | "refund" | "photo", boolean> & { addProduct?: boolean; /** money on a delivered job's bill */ collect?: boolean; /** Edit bill on this delivered job (services/repair.ts billEditState) */ editBill?: boolean };
/** Settings › Repair bits the job screen needs: the default warranty and the saved warranty terms. */
export type WarrantyCfg = { days: number; terms: string[] };
type DiscType = "fixed" | "percentage" | null;
/** "10%" / "₹50 each" / "" — how a discount reads on a line */
const discLabel = (t: DiscType, v: string | number, sym: string, each = false) => (!t || !(Number(v) > 0) ? "" : t === "percentage" ? `${Number(v)}% off` : `${fmt(v, sym)} off${each ? " each" : ""}`);
export type RepairPerms = Perms;
type Res = { ok: true } | { ok: false; error: { message: string } };
const NEXT_LABEL: Record<string, string> = { diagnosing: "Diagnosing", waiting_approval: "Wait for approval", waiting_parts: "Waiting for parts", in_progress: "Start work", ready: "Ready", received: "Back to received" };
const ORDER = ["received", "diagnosing", "waiting_approval", "waiting_parts", "in_progress", "ready"];

function useRun() {
  const router = useRouter(); const [pending, start] = useTransition();
  const run = (fn: () => Promise<Res & { data?: unknown }>, ok?: string, after?: (data: unknown) => void) => start(async () => {
    const r = await fn();
    if (!r.ok) { toast(r.error.message, "error"); return; }
    if (ok) toast(ok);
    after?.((r as { data?: unknown }).data);
    router.refresh();
  });
  return { run, pending };
}

/** The action bar: next moves for this status, Deliver, Cancel, Came back, Print. */
/** `signDelivery`: Settings › Repair asks for the customer's signature at delivery and it is not there yet — Deliver asks for it first. */
export function JobActions({ v, perms, sym, methods, accounts, inspectionCharge, msg, problems, warranty, branches = [], signDelivery = false }: { v: RepairJobView; perms: Perms; sym: string; methods: PaymentMethodOption[]; accounts: PaymentAccountOption[]; inspectionCharge: number; msg: MessageCtx; problems: string[]; /** where the job can be sent (repair.transfer); empty = not offered */ branches?: Branch[]; warranty: WarrantyCfg; signDelivery?: boolean }) {
  const [signed, setSigned] = useState(false);
  const { job } = v; const { run, pending } = useRun(); const router = useRouter();
  const L = msg.labels;
  // opened from the list's row: ?do=deliver / ?do=whatsapp starts with that dialog
  const todo = useSearchParams().get("do");
  // a status move opens a short dialog (note, photos, at Ready: when and fixed or not); Enter confirms
  const [moving, setMoving] = useState<string | null>(null);
  const [modal, setModal] = useState<null | "deliver" | "cancel" | "reopen" | "transfer" | "delete" | "editBill">(todo === "deliver" && isOpenStatus(job.status) && perms.deliver ? "deliver" : todo === "edit-bill" && perms.editBill ? "editBill" : null);
  // after Ready / Deliver / Close the matching WhatsApp message is offered straight away
  const [say, setSay] = useState<RepairMessageEvent | null>(todo === "whatsapp" && perms.share && !job.isInternal ? messageEventFor(job.status) : null);
  /** the status just given, until the page has it (the message names the new one) */
  const [said, setSaid] = useState<string | null>(null);
  const offer = (ev: RepairMessageEvent) => { if (perms.share && !job.isInternal && !msg.auto?.includes(ev)) setSay(ev); };
  const open = isOpenStatus(job.status);
  const idx = ORDER.indexOf(job.status);
  // forward moves first (skips allowed), then one step back
  const forward = v.next.filter((s) => ORDER.indexOf(s) > idx && s !== "waiting_approval");
  const back = v.next.filter((s) => ORDER.indexOf(s) < idx && s !== "waiting_approval").slice(-1);
  const canDelete = perms.delete && job.status === "received" && v.lines.length === 0 && Number(v.money.advanceTaken) === 0;
  return (<>
    {open && perms.changeStatus && forward.map((s) => (
      <Button key={s} variant={s === "ready" ? "primary" : "secondary"} disabled={pending} onClick={() => setMoving(s)}>{s === "ready" ? L.ready : NEXT_LABEL[s] ?? L[s]}</Button>
    ))}
    {open && perms.changeStatus && back.map((s) => (
      <Button key={s} variant="ghost" disabled={pending} onClick={() => setMoving(s)}>← {L[s]}</Button>
    ))}
    {open && job.status === "waiting_approval" && perms.share && !job.isInternal && <Button variant="secondary" onClick={() => setSay("waiting_approval")}>Ask the customer</Button>}
    {open && perms.approve && job.status === "waiting_approval" && <Button variant="primary" disabled={pending} onClick={() => run(() => approveEstimateAction({ jobId: job.id }), "Customer approved")}>Customer approved</Button>}
    {open && perms.deliver && job.status !== "waiting_approval" && <Button variant="money" disabled={pending} onClick={() => setModal("deliver")}>{job.isInternal ? "Done — back to stock" : "Deliver"}</Button>}
    <span className="flex-1" />
    {open && perms.update && <Button variant="secondary" onClick={() => router.push(`/repairs/${job.id}/edit`)}>Edit</Button>}
    {perms.editBill && <Button variant="secondary" onClick={() => setModal("editBill")}>Edit bill</Button>}
    {perms.print && <Button variant="secondary" onClick={() => window.open(`/repairs/${job.id}/card`, "_blank", "noopener")}>Job card</Button>}
    {perms.print && <Button variant="secondary" onClick={() => window.open(`/repairs/${job.id}/sticker`, "_blank", "noopener")}>Sticker</Button>}
    {!open && perms.reopen && !job.isInternal && <Button variant="secondary" disabled={pending} onClick={() => setModal("reopen")}>Came back</Button>}
    {open && !job.isInternal && branches.length > 0 && <Button variant="secondary" disabled={pending} title="Transfer to another branch" onClick={() => setModal("transfer")}>Transfer</Button>}
    {open && perms.cancel && <Button variant="ghost" className="!text-red-700" onClick={() => setModal("cancel")}>Cancel job</Button>}
    {canDelete && <Button variant="ghost" className="!text-red-700" onClick={() => setModal("delete")}>Delete</Button>}
    {modal === "deliver" && signDelivery && !signed && <SignatureModal entity="repair_job" entityId={job.id} moment="delivery" title={`Customer signs — ${job.jobNo}`} note="The customer signs to take the device back." onClose={() => setModal(null)} onSaved={() => setSigned(true)} />}
    {modal === "deliver" && (!signDelivery || signed) && <DeliverModal v={v} perms={perms} sym={sym} methods={methods} accounts={accounts} warranty={warranty} onClose={() => setModal(null)} onDone={() => offer("delivered")} />}
    {modal === "editBill" && <EditBillModal v={v} perms={perms} sym={sym} methods={methods} accounts={accounts} onClose={() => setModal(null)} />}
    {modal === "cancel" && <CancelModal v={v} sym={sym} methods={methods} accounts={accounts} inspectionCharge={inspectionCharge} onClose={() => setModal(null)} onDone={() => offer("cancelled")} />}
    {modal === "reopen" && <ReopenModal v={v} problems={problems} canAssign={perms.assign} onClose={() => setModal(null)} />}
    {modal === "transfer" && <TransferDialog jobs={[job]} branches={branches} onClose={() => setModal(null)} onDone={(r) => { if (!r.mine) router.push("/repairs"); return !r.mine; }} />}
    {modal === "delete" && <DeleteModal v={v} onClose={() => setModal(null)} />}
    {moving && <StatusModal v={v} to={moving} label={(moving === "ready" ? L.ready : L[moving]) ?? moving} canBackdate={perms.backdate} canPhoto={perms.photo}
      canSay={perms.share && !job.isInternal} canPrint={perms.print} onClose={() => setMoving(null)} onDone={(then) => { if (then === "whatsapp") { setSaid(moving); setSay(moving === "diagnosing" ? "general" : messageEventFor(moving)); } else if (moving === "ready") offer("ready"); }} />}
    {say && <MessageModal v={said ? { ...v, job: { ...job, status: said as typeof job.status } } : v} ctx={msg} initial={say} onClose={() => { setSay(null); setSaid(null); }} />}
  </>);
}

/** The customer's points for a payment window of this job; null = not offered here. */
const pointsOffer = (v: RepairJobView, billTotal: string | number): PointsOffer | null =>
  v.loyalty?.redeem ? { balance: v.loyalty.balance, rules: v.loyalty.redeem, used: v.loyalty.redeem.used, billTotal } : null;

function DeliverModal({ v, perms, sym, methods, accounts, warranty, onClose, onDone }: { v: RepairJobView; perms: Perms; sym: string; methods: PaymentMethodOption[]; accounts: PaymentAccountOption[]; warranty: WarrantyCfg; onClose: () => void; onDone: () => void }) {
  const { job, money } = v; const router = useRouter(); const [pending, start] = useTransition(); const [err, setErr] = useState<string | null>(null);
  // with repair.discount the job discount can be set first; the bill total (and so the amount to collect) follows
  const [reviewed, setReviewed] = useState(!(perms.discount && !job.isInternal && v.lines.length > 0));
  const [total, setTotal] = useState(Number(money.total));
  const due = reviewed && total !== Number(money.total) ? Math.max(total - Number(money.advanceLeft), 0) : Number(money.due);
  // then the warranty (chips / date / note), fixed or not, handed back earlier, what to print
  const [w, setW] = useState<{ w: WarrantyValue; x: DeliverExtrasValue } | null>(job.isInternal ? { w: { days: 0, until: "", note: "" }, x: { resolved: true, at: "", print: "none" } } : null);
  if (!reviewed) return <JobDiscountModal v={v} sym={sym} title={`Deliver ${job.jobNo} — discount`} confirmLabel="Next: payment" onClose={onClose} onSaved={(t) => { setTotal(t); setReviewed(true); router.refresh(); }} />;
  const done = (r: Awaited<ReturnType<typeof deliverAction>>, print: DeliverExtrasValue["print"] = w?.x.print ?? "bill") => {
    if (!r.ok) { setErr(r.error.message); toast(r.error.message, "error"); return; }
    toast(r.data.bill ? `Delivered — bill ${r.data.bill.docNo}` : "Delivered");
    if (print === "receipt" && !job.isInternal) window.open(`/repairs/${job.id}/receipt`, "_blank", "noopener");
    else if (print === "bill" && r.data.bill) window.open(`/print/doc/sale/${r.data.bill.id}`, "_blank", "noopener");
    onClose(); onDone(); router.refresh();
  };
  const extra = () => (job.isInternal || !w ? {} : { ...warrantyPayload(w.w), resolved: w.x.resolved, deliveredAt: w.x.at || null });
  if (!w) return <WarrantyStepModal title={`Deliver ${job.jobNo} — warranty`} terms={warranty.terms} defaultDays={warranty.days} canBackdate={perms.backdate} hasBill={v.lines.length > 0}
    confirmLabel={due <= 0.005 ? "Deliver" : "Next: payment"} busy={pending} error={err} onClose={onClose}
    onNext={(ww, xx) => { if (due > 0.005) { setW({ w: ww, x: xx }); return; } setErr(null); start(async () => done(await deliverAction({ jobId: job.id, payments: [], ...warrantyPayload(ww), resolved: xx.resolved, deliveredAt: xx.at || null }), xx.print)); }} />;
  if (job.isInternal || due <= 0.005) {
    return (
      <Modal title={job.isInternal ? "Refurbish done" : "Deliver"} onClose={onClose}>
        <div className="flex flex-col gap-3 text-[14px]">
          {job.isInternal ? <p>Parts on this job leave stock and their cost plus the labour lines are added to the phone&apos;s cost. Nothing is billed.</p>
            : <p>Bill {fmt(total, sym)}{Number(money.advanceLeft) > 0 ? ` — paid from the advance (${fmt(money.advanceLeft, sym)})` : ""}. Nothing to collect.</p>}
          {err && <Alert>{err}</Alert>}
          <div className="flex justify-end gap-2"><Button variant="secondary" onClick={onClose}>Back</Button><Button variant="money" disabled={pending} onClick={() => start(async () => done(await deliverAction({ jobId: job.id, payments: [], ...extra() })))}>{pending ? "Saving…" : job.isInternal ? "Done" : "Deliver"}</Button></div>
        </div>
      </Modal>
    );
  }
  return (
    <CollectPaymentModal title={`Deliver ${job.jobNo}`} subtitle={`Bill ${fmt(total, sym)}${Number(money.advanceLeft) > 0 ? ` − advance ${fmt(money.advanceLeft, sym)}` : ""}`}
      total={due.toFixed(2)} sym={sym} methods={methods} accounts={accounts} customer={v.customer ? { id: v.customer.id, name: v.customer.name, mobile: v.customer.mobile, isDefault: false } : null}
      canCredit={perms.credit} points={pointsOffer(v, total)} busy={pending} error={err} confirmLabel={w?.x.print === "receipt" ? "Deliver & print" : "Deliver & bill"} onClose={onClose}
      onConfirm={(pays, meta) => start(async () => done(await deliverAction({ jobId: job.id, points: meta.points, payments: pays.filter((p) => Number(p.amount) > 0).map((p) => ({ paymentMethodId: p.paymentMethodId, accountId: p.accountId, amount: Number(p.amount), referenceNo: p.referenceNo || null, tendered: p.tendered ? Number(p.tendered) : null })), ...extra() })))} />
  );
}

/** The job discount (amount or %): saved on the job, it becomes the bill's discount. Also the first step of Deliver. */
export function JobDiscountModal({ v, sym, title, confirmLabel = "Save", onClose, onSaved }: { v: RepairJobView; sym: string; title?: string; confirmLabel?: string; onClose: () => void; onSaved: (total: number) => void }) {
  const { job, money } = v; const [pending, start] = useTransition(); const [err, setErr] = useState<string | null>(null);
  const [type, setType] = useState<"fixed" | "percentage">(job.discountType === "percentage" ? "percentage" : "fixed");
  const [value, setValue] = useState(Number(job.discountValue) > 0 ? String(Number(job.discountValue)) : "");
  const items = Number(money.total) + Number(money.discount); // after line discounts, before the job discount
  const off = type === "percentage" ? (items * Number(value || 0)) / 100 : Number(value || 0);
  const save = () => start(async () => {
    setErr(null);
    const unchanged = (job.discountType ?? null) === (Number(value) > 0 ? type : null) && Number(job.discountValue) === Number(value || 0);
    if (unchanged) { onSaved(Number(money.total)); return; }
    const r = await setJobDiscountAction({ jobId: job.id, discountType: Number(value) > 0 ? type : null, discountValue: value || 0 });
    if (!r.ok) { setErr(r.error.message); return; }
    toast(Number(value) > 0 ? "Discount saved" : "Discount removed");
    onSaved(Number(r.data.total));
  });
  return (
    <Modal title={title ?? `Discount — ${job.jobNo}`} onClose={onClose}>
      <div className="flex flex-col gap-3 text-[14px]">
        <div className="flex justify-between"><span className="text-ink-soft">Parts &amp; labour</span><span className="tabular-nums">{fmt(items, sym)}</span></div>
        <div className="grid grid-cols-[1fr_140px] gap-2">
          <Input type="number" min="0" step="any" value={value} onChange={(e) => setValue(e.target.value)} placeholder="0" autoFocus aria-label="Discount" />
          <div className="grid grid-cols-2 gap-1"><Choice on={type === "fixed"} onClick={() => setType("fixed")}>{sym}</Choice><Choice on={type === "percentage"} onClick={() => setType("percentage")}>%</Choice></div>
        </div>
        <div className="flex items-baseline justify-between border-t border-line-soft pt-2"><span className="font-semibold">Bill after discount</span><span className="text-[18px] font-semibold tabular-nums">{fmt(Math.max(items - off, 0), sym)}</span></div>
        {err && <Alert>{err}</Alert>}
        <div className="flex justify-end gap-2"><Button variant="secondary" onClick={onClose}>Back</Button><Button disabled={pending || off > items + 0.001} onClick={save}>{pending ? "Saving…" : confirmLabel}</Button></div>
      </div>
    </Modal>
  );
}

function CancelModal({ v, sym, methods, accounts, inspectionCharge, onClose, onDone }: { v: RepairJobView; sym: string; methods: PaymentMethodOption[]; accounts: PaymentAccountOption[]; inspectionCharge: number; onClose: () => void; onDone: () => void }) {
  const { job, money } = v; const router = useRouter(); const [pending, start] = useTransition();
  const [as, setAs] = useState<"cancelled" | "returned_unrepaired">("returned_unrepaired");
  const [reason, setReason] = useState("");
  const [resolved, setResolved] = useState(false);
  const [charge, setCharge] = useState(job.isInternal ? "" : inspectionCharge ? String(inspectionCharge) : "");
  const cash = methods.filter((m) => m.kind !== "credit" && m.code !== "credit");
  const [methodId, setMethodId] = useState(String(cash[0]?.id ?? "")); const [accountId, setAccountId] = useState<number | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const collect = Math.max(Number(charge || 0) - Number(money.advanceLeft), 0);
  const save = () => start(async () => {
    const r = await cancelJobAction({ jobId: job.id, as, reason, resolved, inspectionCharge: charge || null, payments: collect > 0 && methodId ? [{ paymentMethodId: Number(methodId), accountId, amount: collect, referenceNo: null, tendered: null }] : [] });
    if (!r.ok) { setErr(r.error.message); return; }
    toast(r.data.bill ? `Closed — inspection billed ${r.data.bill.docNo}` : "Job closed");
    onClose(); onDone(); router.refresh();
  });
  return (
    <Modal title={`Close ${job.jobNo}`} onClose={onClose}>
      <div className="flex flex-col gap-3">
        <div className="grid grid-cols-2 gap-2"><Choice on={as === "returned_unrepaired"} onClick={() => setAs("returned_unrepaired")}>Return unrepaired</Choice><Choice on={as === "cancelled"} onClick={() => setAs("cancelled")}>Cancel</Choice></div>
        <Field label="Why" required><Textarea rows={2} value={reason} onChange={(e) => setReason(e.target.value)} autoFocus /></Field>
        <div className="grid grid-cols-2 gap-1.5"><Choice on={resolved} onClick={() => setResolved(true)}>Issue resolved</Choice><Choice on={!resolved} onClick={() => setResolved(false)}>Not resolved — follow up</Choice></div>
        {!job.isInternal && <Field label="Inspection charge" hint="Leave empty for no charge — nothing is billed"><Input type="number" min="0" step="any" value={charge} onChange={(e) => setCharge(e.target.value)} /></Field>}
        {collect > 0 && <Field label={`Collect ${fmt(collect, sym)}${Number(money.advanceLeft) > 0 ? ` (after the advance ${fmt(money.advanceLeft, sym)})` : ""}`}>
          <div className="flex flex-wrap gap-1.5">{cash.map((m) => <Choice key={m.id} on={String(m.id) === methodId} onClick={() => setMethodId(String(m.id))}>{m.name}</Choice>)}</div>
        </Field>}
        {collect > 0 && <AccountPick methods={cash} accounts={accounts} methodId={Number(methodId) || null} value={accountId} onChange={setAccountId} />}
        {Number(money.advanceLeft) > 0 && <p className="text-[12.5px] text-ink-soft">Advance left stays in the customer&apos;s wallet — refund it from the customer&apos;s page if they want it back.</p>}
        {Number(money.total) > 0 && <p className="text-[12.5px] text-ink-soft">The parts and labour on this job ({fmt(money.total, sym)}) are dropped.</p>}
        {err && <Alert>{err}</Alert>}
        <div className="flex justify-end gap-2"><Button variant="secondary" onClick={onClose}>Back</Button><Button variant="danger" disabled={pending || reason.trim().length < 2} onClick={save}>{pending ? "Saving…" : as === "cancelled" ? "Cancel job" : "Return unrepaired"}</Button></div>
      </div>
    </Modal>
  );
}

/** Came back: a new job linked to this one — under warranty while the repair warranty runs (labour free, parts at cost by default). */
function ReopenModal({ v, problems, canAssign, onClose }: { v: RepairJobView; problems: string[]; canAssign: boolean; onClose: () => void }) {
  const { job } = v; const router = useRouter(); const [pending, start] = useTransition();
  const today = shopToday();
  const parts = v.lines.filter((l) => l.warrantyUntil && l.warrantyUntil >= today);
  const warranty = (!!job.warrantyUntil && job.warrantyUntil >= today) || parts.length > 0;
  const [picked, setPicked] = useState<string[]>(job.problems);
  const [desc, setDesc] = useState(""); const [promisedAt, setPromisedAt] = useState(""); const [tech, setTech] = useState(String(job.technicianId ?? ""));
  const [err, setErr] = useState<string | null>(null);
  const save = () => start(async () => {
    const r = await reopenAction({ jobId: job.id, problems: picked, description: desc || null, promisedAt: promisedAt || null, ...(canAssign ? { technicianId: tech || null } : {}) });
    if (!r.ok) { setErr(r.error.message); return; }
    toast(`Job ${r.data.jobNo} made${r.data.isWarranty ? " — under warranty" : ""}`);
    onClose(); router.push(`/repairs/${r.data.id}`);
  });
  return (
    <Modal title={`${job.jobNo} came back`} onClose={onClose} width="w-[560px]">
      <div className="flex flex-col gap-3 text-[14px]">
        <Alert tone={warranty ? "success" : "info"}>{job.warrantyUntil ? `${warrantyStateText(job.warrantyUntil, today)}. ` : "No repair warranty on this job. "}
          {parts.length > 0 && (!job.warrantyUntil || job.warrantyUntil < today) ? `Part still covered: ${parts.map((l) => `${l.name} till ${l.warrantyUntil}`).join(", ")}. ` : ""}
          {warranty ? "The new job is a warranty job." : "The new job is billed normally."}{v.claims.length > 0 && ` ${claimedText(v.claims)}.`}</Alert>
        <div className="flex flex-col gap-1.5">
          <span className="text-[13.5px] font-medium text-ink-soft">What&apos;s wrong now</span>
          <div className="flex flex-wrap gap-1.5">{[...new Set([...problems, ...job.problems])].map((p) => <Choice key={p} on={picked.includes(p)} onClick={() => setPicked(picked.includes(p) ? picked.filter((x) => x !== p) : [...picked, p])}>{p}</Choice>)}</div>
        </div>
        <Field label="What the customer says"><Textarea rows={2} value={desc} onChange={(e) => setDesc(e.target.value)} autoFocus /></Field>
        <div className="grid grid-cols-2 gap-3">
          <Field label="Promised"><Input type="datetime-local" value={promisedAt} onChange={(e) => setPromisedAt(e.target.value)} /></Field>
          {canAssign && <Field label="Technician"><Select value={tech} onChange={(e) => setTech(e.target.value)}><option value="">— nobody —</option>{v.technicians.map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}</Select></Field>}
        </div>
        {err && <Alert>{err}</Alert>}
        <div className="flex justify-end gap-2"><Button variant="secondary" onClick={onClose}>Back</Button><Button disabled={pending} onClick={save}>{pending ? "Saving…" : "Make the new job"}</Button></div>
      </div>
    </Modal>
  );
}

function DeleteModal({ v, onClose }: { v: RepairJobView; onClose: () => void }) {
  const router = useRouter(); const [pending, start] = useTransition();
  const [reason, setReason] = useState(""); const [err, setErr] = useState<string | null>(null);
  const save = () => start(async () => {
    const r = await deleteJobAction({ jobId: v.job.id, reason });
    if (!r.ok) { setErr(r.error.message); return; }
    toast(`Job ${v.job.jobNo} deleted`); onClose(); router.push("/repairs");
  });
  return (
    <Modal title={`Delete ${v.job.jobNo}?`} onClose={onClose}>
      <div className="flex flex-col gap-3">
        <p className="text-[14px]">Only for a job taken in by mistake. It disappears from every list (the audit log keeps it).</p>
        <Field label="Why" required><Input value={reason} onChange={(e) => setReason(e.target.value)} autoFocus /></Field>
        {err && <Alert>{err}</Alert>}
        <div className="flex justify-end gap-2"><Button variant="secondary" onClick={onClose}>Back</Button><Button variant="danger" disabled={pending || reason.trim().length < 2} onClick={save}>{pending ? "Deleting…" : "Delete job"}</Button></div>
      </div>
    </Modal>
  );
}

type Part = Awaited<ReturnType<typeof searchPartsAction>>[number];

/** Parts & labour: the lines of the draft job bill. */
export function JobLines({ v, perms, sym }: { v: RepairJobView; perms: Perms; sym: string }) {
  const { job } = v; const { run, pending } = useRun();
  const open = isOpenStatus(job.status);
  const [adding, setAdding] = useState<null | "part" | "labour" | "outside">(null);
  const [edit, setEdit] = useState<{ lineId: number; quantity: string; unitPrice: string; discountType: "fixed" | "percentage"; discountValue: string; cost: string; warrantyDays: string } | null>(null);
  const [removing, setRemoving] = useState<RepairJobView["lines"][number] | null>(null);
  const remove = (lineId: number) => {
    // a stock part asks whether it is still good
    const line = v.lines.find((l) => l.lineId === lineId);
    if (line?.kind === "part") { setRemoving(line); return; }
    const reason = job.status === "ready" ? window.prompt("The job is ready — why is this line removed?") : null;
    if (job.status === "ready" && !reason) return;
    run(() => removeLineAction({ jobId: job.id, lineId, reason }), "Line removed");
  };
  return (
    <Card>
      <div className="mb-2 flex items-center gap-2 max-sm:flex-wrap">
        <h2 className="text-[15px] font-semibold max-sm:w-full">Parts &amp; labour</h2>
        <span className="flex-1 max-sm:hidden" />
        {open && perms.addParts && <><Button variant="secondary" onClick={() => setAdding("part")}>+ Part</Button><Button variant="secondary" onClick={() => setAdding("outside")} title="A part bought from another shop for this job — no stock">+ Outside part</Button><Button variant="secondary" onClick={() => setAdding("labour")}>+ Labour</Button></>}
      </div>
      {v.lines.length === 0 ? <p className="text-[13.5px] text-ink-soft">No parts or labour yet.{open && perms.addParts ? " Add what is used — stock leaves when the job is delivered." : ""}</p> : (
        <table className="dt">
          <thead><tr><th>Item</th><th className="w-20 num">Qty</th><th className="w-28 num">Price</th>{perms.viewCost && <th className="w-24 num">Cost</th>}<th className="w-28 num">Amount</th>{open && (perms.addParts || perms.removeParts) && <th className="w-28" />}</tr></thead>
          <tbody>
            {v.lines.map((l) => edit?.lineId === l.lineId ? (
              <tr key={l.lineId}>
                <td>{l.name}{l.kind !== "labour" && <div className="mt-1 flex items-center gap-1 text-[12px] text-ink-soft">Warranty <Input value={edit.warrantyDays} onChange={(e) => setEdit({ ...edit, warrantyDays: e.target.value })} className="!h-[26px] !w-16 text-right" placeholder="—" aria-label="Part warranty days" /> days</div>}</td>
                <td><Input value={edit.quantity} onChange={(e) => setEdit({ ...edit, quantity: e.target.value })} className="!h-[28px] text-right" disabled={l.serials.length > 0} /></td>
                <td>
                  <Input value={edit.unitPrice} onChange={(e) => setEdit({ ...edit, unitPrice: e.target.value })} className="!h-[28px] text-right" disabled={!perms.editPrice && l.kind === "part"} aria-label="Price" />
                  {perms.discount && <div className="mt-1 flex gap-1">
                    <Input value={edit.discountValue} onChange={(e) => setEdit({ ...edit, discountValue: e.target.value })} className="!h-[28px] text-right" placeholder="Disc." aria-label="Line discount" />
                    <Select value={edit.discountType} onChange={(e) => setEdit({ ...edit, discountType: e.target.value as "fixed" | "percentage" })} className="!h-[28px] !w-16" aria-label="Discount type"><option value="fixed">{sym}</option><option value="percentage">%</option></Select>
                  </div>}
                </td>
                {perms.viewCost && <td>{l.kind === "outside" && <Input value={edit.cost} onChange={(e) => setEdit({ ...edit, cost: e.target.value })} className="!h-[28px] text-right" aria-label="Cost each" />}</td>}
                <td />
                <td className="whitespace-nowrap"><Button variant="ghost" className="!h-7" disabled={pending} onClick={() => run(() => setLineAction({ jobId: job.id, lineId: l.lineId, quantity: edit.quantity, unitPrice: edit.unitPrice,
                  ...(perms.discount ? { discountType: Number(edit.discountValue) > 0 ? edit.discountType : null, discountValue: edit.discountValue || 0 } : {}),
                  ...(perms.viewCost && l.kind === "outside" && edit.cost !== "" ? { cost: edit.cost } : {}),
                  ...(l.kind !== "labour" ? { warrantyDays: edit.warrantyDays === "" ? null : edit.warrantyDays } : {}) }), "Saved", () => setEdit(null))}>Save</Button><Button variant="ghost" className="!h-7" onClick={() => setEdit(null)}>✕</Button></td>
              </tr>
            ) : (
              <tr key={l.lineId}>
                <td>{l.name} <span className="text-[11.5px] text-ink-soft">{l.kind === "labour" ? "labour" : l.kind === "outside" ? "outside part" : ""}</span>{l.serials.length ? <div className="font-mono text-[11.5px] text-ink-soft">{l.serials.join(", ")}</div> : null}
                  {l.supplier && <div className="text-[11.5px] text-ink-soft">Bought from {l.supplier}</div>}
                  {l.kind !== "labour" && (l.warrantyUntil || l.warrantyDays) ? <div className="text-[11.5px] text-ink-soft">Warranty {l.warrantyUntil ? `till ${l.warrantyUntil}` : warrantyDaysText(l.warrantyDays)}</div> : null}</td>
                <td className="num">{Number(l.quantity)}</td>
                <td className="num">{fmt(l.unitPrice, sym)}{l.discountType && Number(l.discountValue) > 0 ? <div className="text-[11.5px] text-ink-soft"><s>{fmt(l.priceBefore, sym)}</s> {discLabel(l.discountType, l.discountValue, sym, true)}</div> : null}</td>
                {perms.viewCost && <td className="num text-ink-soft">{l.unitCost != null ? fmt(Number(l.unitCost) * Number(l.quantity), sym) : ""}</td>}
                <td className="num font-semibold">{fmt(l.lineTotal, sym)}</td>
                {open && (perms.addParts || perms.removeParts) && <td className="whitespace-nowrap text-right">
                  {perms.addParts && <Button variant="ghost" className="!h-7" onClick={() => setEdit({ lineId: l.lineId, quantity: String(Number(l.quantity)), unitPrice: String(Number(l.priceBefore)),
                    discountType: l.discountType === "percentage" ? "percentage" : "fixed", discountValue: Number(l.discountValue) > 0 ? String(Number(l.discountValue)) : "", cost: l.unitCost != null ? String(Number(l.unitCost)) : "", warrantyDays: l.warrantyDays != null ? String(l.warrantyDays) : "" })}>Edit</Button>}
                  {perms.removeParts && <Button variant="ghost" className="!h-7 !text-red-700" disabled={pending} onClick={() => remove(l.lineId)}>Remove</Button>}
                </td>}
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {adding && <AddLineModal v={v} kind={adding} perms={perms} sym={sym} onClose={() => setAdding(null)} />}
      {removing && <RemovePartModal jobId={job.id} line={removing} needReason={job.status === "ready"} onClose={() => setRemoving(null)} />}
    </Card>
  );
}

/** A line as addLineAction takes it, without the job. */
export type NewLine = { notCovered?: boolean; kind: "part" | "labour" | "outside"; variationId: number | null; chargeTypeId: number | null; description: string | null; quantity: string; unitPrice: string | null; serial: string | null; cost: string | null;
  warrantyDays?: string; discountType?: "fixed" | "percentage"; discountValue?: string };
/** `onAdd` (Edit bill): hands the line over instead of saving it on the job. */
export function AddLineModal({ v, kind, perms, sym, onClose, onAdd }: { v: RepairJobView; kind: "part" | "labour" | "outside"; perms: Perms; sym: string; onClose: () => void; onAdd?: (line: NewLine, name: string, price: string) => void }) {
  const { job } = v; const router = useRouter(); const [pending, start] = useTransition();
  const [q, setQ] = useState(""); const [hits, setHits] = useState<Part[]>([]); const [pick, setPick] = useState<Part | null>(null);
  const [qty, setQty] = useState("1"); const [price, setPrice] = useState(job.isWarranty && kind === "labour" ? "0" : ""); const [serial, setSerial] = useState(""); const [desc, setDesc] = useState("");
  const [freeText, setFreeText] = useState(kind !== "part");
  const [notCovered, setNotCovered] = useState(false);
  // an outside part is priced by hand, so the warranty rule never touches it
  const canExclude = job.isWarranty && kind !== "outside";
  const [cost, setCost] = useState("");
  const [wDays, setWDays] = useState("");
  const [disc, setDisc] = useState<{ type: "fixed" | "percentage"; value: string }>({ type: "fixed", value: "" });
  const [err, setErr] = useState<string | null>(null);
  // + Labour: what this customer pays for the charges of this model (Repairs › Repair prices)
  const [listed, setListed] = useState<JobCharges | null>(null); const [charge, setCharge] = useState<JobCharges["charges"][number] | null>(null);
  useEffect(() => {
    if (kind !== "labour" || job.isInternal || !job.brand || !job.model) return;
    let on = true;
    jobChargesAction({ contactId: job.contactId, locationId: job.locationId, brand: job.brand, model: job.model, deviceType: job.deviceType }).then((r) => on && setListed(r), () => undefined);
    return () => { on = false; };
  }, [kind, job.isInternal, job.contactId, job.locationId, job.brand, job.model, job.deviceType]);
  // Scan to add (modules/products.md): a part's maker barcode no item has → made a product now, picked; details later
  const [scanned, setScanned] = useState<{ productId: number; code: string } | null>(null);
  const [newCode, setNewCode] = useState<string | null>(null);
  const [details, setDetails] = useState(false);
  const [looking, setLooking] = useState(false);
  const isBarcode = (c: string) => /^\d{8,14}$/.test(c.trim());
  const canScanAdd = kind === "part" && !!perms.addProduct;
  const pickByCode = async (code: string, fresh: { productId: number; code: string } | null) => {
    const r = await searchPartsAction(code, job.locationId, job.isInternal ? null : job.contactId);
    const h = r[0];
    if (!h) { toast(`Couldn't find ${code} — search it again`, "error"); return; }
    setPick(h); setScanned(fresh); setPrice((job.isWarranty && !notCovered) || !(Number(h.price) > 0) ? "" : String(Number(h.price)));
  };
  const addFromBarcode = async (raw: string) => {
    const code = raw.trim(); if (looking) return;
    setLooking(true);
    try {
      const r = await addScannedProductAction({ code });
      if (!r.ok) { toast(r.error.message, "error"); return; }
      if (r.data.status === "manual") { setNewCode(code); return; }
      await pickByCode(code, r.data.status === "added" ? { productId: r.data.productId, code } : null);
      if (r.data.status === "added") toast("Added as a new product — type its price");
    } finally { setLooking(false); }
  };
  // a scan (scanner Enter or camera): the part with that barcode, else Scan to add
  const onScan = async (raw: string) => {
    const code = raw.trim(); if (!code) return;
    const r = await searchPartsAction(code, job.locationId, job.isInternal ? null : job.contactId);
    const exact = r.length === 1 ? r[0] : undefined;
    if (exact) { setPick(exact); setPrice(job.isWarranty && !notCovered ? "" : String(Number(exact.price))); return; }
    if (canScanAdd && isBarcode(code) && !r.length) { await addFromBarcode(code); return; }
    setQ(code);
  };
  useEffect(() => {
    if (freeText) return;
    const t = setTimeout(() => void searchPartsAction(q, job.locationId, job.isInternal ? null : job.contactId).then((r) => setHits(kind === "labour" ? r.filter((x) => !x.manageStock) : r)), 200);
    return () => clearTimeout(t);
  }, [q, freeText, job.locationId, job.contactId, job.isInternal, kind]);
  const save = () => {
    setErr(null);
    const line: NewLine = { kind, variationId: freeText ? null : pick?.variationId ?? null, chargeTypeId: freeText ? charge?.chargeTypeId ?? null : null, description: desc || null, quantity: qty, unitPrice: charge && freeText && price === charge.amount ? null : price || null, serial: serial || null,
      cost: kind === "outside" ? cost || null : null, ...(canExclude && notCovered ? { notCovered: true } : {}), ...(kind !== "labour" && wDays !== "" ? { warrantyDays: wDays } : {}), ...(perms.discount && Number(disc.value) > 0 ? { discountType: disc.type, discountValue: disc.value } : {}) };
    if (onAdd) { onAdd(line, freeText ? desc : pick!.name, price || pick?.price || "0"); return; }
    start(async () => {
      const r = await addLineAction({ jobId: job.id, ...line });
      if (!r.ok) { setErr(r.error.message); return; }
      if (r.data.warning) toast(r.data.warning, "error"); else toast("Added");
      if (r.data.waitingApproval) toast("The bill is above the estimate — the job now waits for the customer's approval", "error");
      onClose(); router.refresh();
    });
  };
  return (
    <Modal title={kind === "part" ? "Add a part" : kind === "outside" ? "Add an outside part" : "Add labour"} onClose={onClose} width="w-[560px]" top={!!onAdd}>
      <div className="flex flex-col gap-3">
        {kind === "labour" && <div className="grid grid-cols-2 gap-2"><Choice on={freeText} onClick={() => { setFreeText(true); setPick(null); }}>Type the work</Choice><Choice on={!freeText} onClick={() => { setFreeText(false); setCharge(null); }}>Pick a service</Choice></div>}
        {freeText && !!listed?.charges.length && <div className="flex flex-col gap-1.5">
          <span className="text-[12.5px] text-ink-soft">{listed.group ?? "Normal"} prices for {job.brand} {job.model}{job.isWarranty ? " (the warranty rule applies)" : ""}</span>
          <div className="flex flex-wrap gap-1.5">{listed.charges.map((c) => <Choice key={c.chargeTypeId} on={charge?.chargeTypeId === c.chargeTypeId} onClick={() => { if (charge?.chargeTypeId === c.chargeTypeId) { setCharge(null); setDesc(""); setPrice(""); } else { setCharge(c); setDesc(c.name); setPrice(c.amount); } }}>{c.name} {fmt(c.amount, sym)}</Choice>)}</div>
        </div>}
        {!freeText && !pick && <>
          <div className="flex gap-2">
            <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder={kind === "part" ? "Search the part — name, SKU or scan a barcode" : "Search a service product"} autoFocus className="flex-1"
              onKeyDown={(e) => { if (e.key === "Enter" && kind === "part" && q.trim()) { e.preventDefault(); void onScan(q); } }} />
            {kind === "part" && <CameraScan label="" title="Scan the part's barcode with the camera" onScan={(c) => void onScan(c)} className="!h-[36px]" />}
          </div>
          {looking && <p className="text-[13px] text-ink-soft">Looking up {q.trim() || "the barcode"}…</p>}
          <div className="max-h-64 overflow-auto rounded-md border border-line">
            {hits.map((h) => (
              <button key={h.variationId} type="button" onClick={() => { setPick(h); setPrice(job.isWarranty && !notCovered ? "" : String(Number(h.price))); }} className="flex w-full items-center gap-2 border-b border-line-soft px-3 py-2 text-left text-[14px] last:border-0 hover:bg-sel">
                <span className="min-w-0 flex-1"><b className="font-medium">{h.name}</b> <span className="text-[12px] text-ink-soft">{h.sku}</span></span>
                {h.manageStock && <span className={`text-[12.5px] ${Number(h.stock) > 0 ? "text-ink-soft" : "text-stop"}`}>{Number(h.stock)} in stock</span>}
                <span className="w-24 text-right tabular-nums">{fmt(h.price, sym)}</span>
              </button>
            ))}
            {!hits.length && <p className="px-3 py-2 text-[13px] text-ink-soft">Nothing found.</p>}
            {!hits.length && canScanAdd && isBarcode(q) && <button type="button" disabled={looking} onClick={() => void addFromBarcode(q)} className="w-full border-t border-line-soft px-3 py-2 text-left text-[14px] font-medium text-brand hover:bg-sel">+ Add new product with barcode {q.trim()} <span className="text-[12px] font-normal text-ink-soft">looks it up · details later</span></button>}
          </div>
        </>}
        {pick && <div className="flex items-center gap-2 rounded-md bg-zebra px-3 py-2 text-[14px]"><b className="min-w-0 flex-1">{pick.name}</b>{perms.viewCost && pick.cost != null && <span className="text-[12.5px] text-ink-soft">cost {fmt(pick.cost, sym)}</span>}{scanned && <Button variant="ghost" className="!h-7 !text-brand" onClick={() => setDetails(true)} title="New product from its barcode — add its price, cost, tax… (optional)">+ Add details</Button>}<Button variant="ghost" className="!h-7" onClick={() => { setPick(null); setScanned(null); }}>Change</Button></div>}
        {kind === "outside" && <p className="text-[12.5px] text-ink-soft">A part bought from another shop for this job. It is billed like labour — no stock moves — and its cost counts in the repair profit.</p>}
        {freeText && <Field label={kind === "outside" ? "Part name" : "Work done"} required><Input value={desc} onChange={(e) => setDesc(e.target.value)} placeholder={kind === "outside" ? "Speaker module (bought from market)" : "Display fitting charge"} autoFocus /></Field>}
        {pick?.serialised && kind === "part" && <Field label="IMEI / serial of the part" required><Input value={serial} onChange={(e) => setSerial(e.target.value)} className="font-mono" /></Field>}
        {canExclude && (pick || freeText) && <label className="flex items-center gap-2 text-[13.5px]">
          <input type="checkbox" checked={notCovered} onChange={(e) => {
            const on = e.target.checked; setNotCovered(on);
            // the normal price fills in; unticked goes back to the warranty price
            if (pick) setPrice(on && Number(pick.price) > 0 ? String(Number(pick.price)) : "");
            else if (charge) setPrice(charge.amount);
            else setPrice(on ? "" : "0");
          }} />
          Not covered by warranty <span className="text-ink-soft">— charge the normal price</span>
        </label>}
        {(pick || freeText) && <div className="grid grid-cols-2 gap-3">
          <Field label="Qty"><Input type="number" min="0" step="any" value={qty} onChange={(e) => setQty(e.target.value)} disabled={!!pick?.serialised} /></Field>
          <Field label={kind === "outside" ? "Selling price" : "Price"} hint={job.isWarranty && !notCovered && !freeText && !price ? "Warranty job — warranty price (Settings › Repair)" : !freeText && !perms.editPrice ? "Product price" : undefined}><Input type="number" min="0" step="any" value={price} onChange={(e) => setPrice(e.target.value)} disabled={(!freeText || !!charge) && !perms.editPrice} /></Field>
          {kind !== "labour" && <Field label="Part warranty (days)" hint={kind === "part" ? "Empty = the product's warranty" : "Empty = none"}><Input type="number" min="0" step="1" value={wDays} onChange={(e) => setWDays(e.target.value)} placeholder="—" /></Field>}
          {kind === "outside" && <Field label="Cost (what the shop paid, each)" required hint={perms.viewCost ? undefined : "Hidden from staff after saving"}><Input type="number" min="0" step="any" value={cost} onChange={(e) => setCost(e.target.value)} /></Field>}
          {perms.discount && <Field label="Discount">
            <div className="grid grid-cols-[1fr_90px] gap-1"><Input type="number" min="0" step="any" value={disc.value} onChange={(e) => setDisc({ ...disc, value: e.target.value })} placeholder="0" />
              <div className="grid grid-cols-2 gap-1"><Choice on={disc.type === "fixed"} onClick={() => setDisc({ ...disc, type: "fixed" })}>{sym}</Choice><Choice on={disc.type === "percentage"} onClick={() => setDisc({ ...disc, type: "percentage" })}>%</Choice></div></div>
          </Field>}
        </div>}
        {err && <Alert>{err}</Alert>}
        <div className="flex justify-end gap-2"><Button variant="secondary" onClick={onClose}>Back</Button><Button disabled={pending || (!pick && !freeText) || (kind === "outside" && (!desc.trim() || price === "" || cost === ""))} onClick={save}>{pending ? "Adding…" : "Add"}</Button></div>
      </div>
      {newCode && <QuickProductModal code={newCode} kind="sale" onClose={() => setNewCode(null)} onSaved={(r) => { const c = newCode; setNewCode(null); void pickByCode(c, null).then(() => { if (Number(r.price) > 0 && !job.isWarranty) setPrice(r.price); }); }} />}
      {details && scanned && <QuickProductModal productId={scanned.productId} kind="sale" prefill={{ price }} onClose={() => setDetails(false)}
        onSaved={(r) => { setDetails(false); toast("Product updated"); void pickByCode(scanned.code, scanned).then(() => { if (!job.isWarranty && Number(r.price) > 0) setPrice(r.price); }); }} />}
    </Modal>
  );
}

/** Estimate · bill · advance · due, and Take advance. */
export function MoneyPanel({ v, perms, sym, methods, accounts, fixes = {} }: { v: RepairJobView; perms: Perms; sym: string; methods: PaymentMethodOption[]; accounts: PaymentAccountOption[]; /** payments of the bill this person may correct, by payment id */ fixes?: Record<number, FixablePayment> }) {
  const { job, money } = v; const { run, pending } = useRun();
  const [taking, setTaking] = useState(false);
  const [paying, setPaying] = useState(false);
  const [discounting, setDiscounting] = useState(false);
  const [refunding, setRefunding] = useState(false);
  const [usingPoints, setUsingPoints] = useState(false);
  const router = useRouter();
  const refunded = Number(money.refunded);
  const final = v.bill?.status === "final";
  const open = isOpenStatus(job.status);
  const offer = final && !job.isInternal && perms.collect && Number(money.due) > 0.005 ? pointsOffer(v, money.total) : null;
  const anyDisc = Number(money.lineDiscount) > 0.005 || Number(money.discount) > 0.005;
  return (
    <Card className="flex flex-col gap-1.5 text-[14px]">
      <h2 className="mb-1 flex items-center gap-2 text-[15px] font-semibold">Money{refunded > 0.005 && <span className="rounded-md bg-stop-soft px-2 py-0.5 text-[12px] text-stop">{refunded >= Number(money.received) - 0.005 ? "Refunded" : "Part refunded"}</span>}</h2>
      <Row k="Estimate" v={money.estimate != null ? fmt(money.estimate, sym) : "—"} />
      {anyDisc && <Row k="Before discount" v={fmt(money.gross, sym)} />}
      {Number(money.lineDiscount) > 0.005 && <Row k="Line discounts" v={`− ${fmt(money.lineDiscount, sym)}`} />}
      {Number(money.discount) > 0.005 && <Row k={`Job discount${job.discountType === "percentage" ? ` (${Number(job.discountValue)}%)` : ""}`} v={`− ${fmt(money.discount, sym)}`} />}
      {!v.lines.length && Number(job.discountValue) > 0 && <Row k="Job discount" v={discLabel(job.discountType as DiscType, job.discountValue, sym)} />}
      <Row k="Bill total" v={fmt(money.total, sym)} />
      {final ? <Row k="Paid" v={fmt(money.paid, sym)} /> : <Row k="Advance" v={`${fmt(money.advanceLeft, sym)}${money.advanceTaken !== money.advanceLeft ? ` of ${fmt(money.advanceTaken, sym)}` : ""}`} />}
      {refunded > 0.005 && <Row k="Refunded" v={`− ${fmt(money.refunded, sym)}`} />}
      <div className="mt-1 flex items-baseline justify-between border-t border-line-soft pt-2"><span className="font-semibold">Due</span><span className={`text-[20px] font-semibold tabular-nums ${Number(money.due) > 0.005 ? "text-accent" : ""}`}>{fmt(money.due, sym)}</span></div>
      {v.loyalty?.spent && <Row k="Points used" v={`${fmtPts(v.loyalty.spent.points)} (${fmt(v.loyalty.spent.held, sym)})`} />}
      {v.loyalty?.earned != null && <Row k="Points earned" v={fmtPts(v.loyalty.earned)} />}
      {v.loyalty?.expected != null && v.lines.length > 0 && <Row k={v.loyalty.when === "paid" ? "Points when fully paid" : "Points on delivery"} v={`+${fmtPts(v.loyalty.expected)}`} />}
      {job.approvedAt && <p className="text-[12px] text-ink-soft">Customer approved on {new Date(job.approvedAt).toLocaleDateString("en-IN", { timeZone: displayTimeZone() })}{job.approvedBy ? "" : " (on the tracking link)"}</p>}
      {open && !job.isInternal && perms.advance && <Button variant="secondary" disabled={pending} onClick={() => setTaking(true)} className="mt-1">Take advance</Button>}
      {open && !job.isInternal && perms.discount && <Button variant="ghost" onClick={() => setDiscounting(true)}>{Number(job.discountValue) > 0 ? "Change discount" : "Discount"}</Button>}
      {final && !job.isInternal && perms.collect && v.bill && Number(money.due) > 0.005 && <Button variant="money" onClick={() => setPaying(true)} className="mt-1">Take payment</Button>}
      {offer && pointsMost(offer, money.due).gt(0) && <Button variant="secondary" onClick={() => setUsingPoints(true)}>Use points</Button>}
      {usingPoints && offer && <UsePointsModal title={`Use points — ${v.bill?.docNo ?? job.jobNo}`} offer={offer} due={money.due} sym={sym} onClose={() => setUsingPoints(false)} onSave={async (points) => {
        const r = await payWithPointsAction({ jobId: job.id, points });
        if (!r.ok) return r.error.message;
        toast(`${fmtPts(r.data.points)} points used — ${fmt(r.data.value, sym)} paid`); setUsingPoints(false); router.refresh();
        return null;
      }} />}
      {paying && v.bill && <SalePaySheet id={v.bill.id} docNo={v.bill.docNo} due={Number(money.due)} methods={methods} accounts={accounts} sym={sym} customer={v.customer ? { id: v.customer.id, name: v.customer.name, mobile: v.customer.mobile } : null} onClose={() => setPaying(false)} onDone={() => { setPaying(false); router.refresh(); }} />}
      {!job.isInternal && perms.refund && Number(money.refundable) > 0.005 && <Button variant="ghost" className="!text-red-700" onClick={() => setRefunding(true)}>Refund…</Button>}
      <PaymentHistory v={v} sym={sym} action={(id) => fixes[id] ? <FixPaymentButton fix={fixes[id]} type="sale" methods={methods} accounts={accounts} sym={sym} /> : null} />
      {refunding && <RefundModal v={v} sym={sym} methods={methods} accounts={accounts} onClose={() => setRefunding(false)} />}
      {discounting && <JobDiscountModal v={v} sym={sym} onClose={() => setDiscounting(false)} onSaved={() => { setDiscounting(false); router.refresh(); }} />}
      {taking && <CollectPaymentModal title={`Advance — ${job.jobNo}`} subtitle={v.customer?.name} total="0.00" openAmount="Advance" sym={sym} methods={methods} accounts={accounts} canCredit={false} allowPartial allowAdvance busy={pending} confirmLabel="Take advance"
        onClose={() => setTaking(false)}
        onConfirm={(pays) => run(() => takeAdvanceAction({ jobId: job.id, payments: pays.filter((p) => Number(p.amount) > 0).map((p) => ({ paymentMethodId: p.paymentMethodId, accountId: p.accountId, amount: Number(p.amount), referenceNo: p.referenceNo || null, tendered: null })) }), "Advance taken", () => setTaking(false))} />}
    </Card>
  );
}
function Row({ k, v }: { k: string; v: string }) { return <div className="flex justify-between"><span className="text-ink-soft">{k}</span><span className="tabular-nums">{v}</span></div>; }

/** Technician, lock, tracking link and WhatsApp. */
export function JobExtras({ v, perms, msg }: { v: RepairJobView; perms: Perms; msg: MessageCtx }) {
  const { job } = v; const { run, pending } = useRun(); const origin = usePublicOrigin();
  const [lock, setLock] = useState<string | null>(null);
  const [say, setSay] = useState(false);
  const open = isOpenStatus(job.status);
  // built when clicked: the page's own address (the server can't know which host the customer should use)
  const linkNow = () => `${origin}/t/${job.publicToken}`;
  return (
    <Card className="flex flex-col gap-2 text-[14px]">
      <Field label="Technician">
        <Select value={job.technicianId ?? ""} disabled={!open || !perms.assign || pending} onChange={(e) => run(() => assignTechnicianAction({ jobId: job.id, technicianId: e.target.value || null }), "Technician set")}>
          <option value="">— nobody —</option>
          {v.technicians.map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}
        </Select>
      </Field>
      {job.hasLock && perms.viewLock && (
        <div className="flex items-center gap-2">
          <span className="text-ink-soft">Lock ({job.lockType})</span>
          <span className="flex-1 text-right font-mono font-semibold">{lock ?? "••••"}</span>
          {lock == null ? <Button variant="ghost" className="!h-7" disabled={pending} onClick={() => run(() => revealLockAction({ jobId: job.id }), undefined, (d) => setLock((d as { secret: string | null }).secret ?? "—"))}>Show</Button>
            : <Button variant="ghost" className="!h-7" onClick={() => setLock(null)}>Hide</Button>}
        </div>
      )}
      {job.hasLock && !perms.viewLock && <p className="text-[12.5px] text-ink-soft">Device has a {job.lockType} lock.</p>}
      {perms.share && !job.isInternal && (
        <div className="flex flex-col gap-1.5 border-t border-line-soft pt-2">
          <span className="text-[13px] text-ink-soft">Tracking link for the customer</span>
          <div className="flex gap-1.5">
            <Button variant="secondary" className="flex-1" onClick={() => setSay(true)}>WhatsApp</Button>
            <Button variant="secondary" onClick={async () => { await navigator.clipboard.writeText(linkNow()); toast("Link copied"); }}>Copy</Button>
            <Button variant="ghost" onClick={() => window.open(linkNow(), "_blank", "noopener")}>Open</Button>
          </div>
          <button type="button" disabled={pending} className="self-start text-[12px] text-ink-soft hover:underline" onClick={() => { if (window.confirm("Make a new link? The old one stops working.")) run(() => rotateTokenAction({ jobId: job.id }), "New link made"); }}>Make a new link</button>
          {say && <MessageModal v={v} ctx={msg} initial={messageEventFor(job.status)} onClose={() => setSay(false)} />}
        </div>
      )}
    </Card>
  );
}
