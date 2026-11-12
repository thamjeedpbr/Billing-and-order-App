"use client";
import { useEffect, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import type { RepairJobView } from "@/lib/services/repair";
import { isOpenStatus, messageEventFor, type RepairMessageEvent } from "@/lib/services/repair-settings";
import {
  addLineAction, approveEstimateAction, assignTechnicianAction, cancelJobAction, changeStatusAction, deleteJobAction, deliverAction, reopenAction, removeLineAction,
  revealLockAction, rotateTokenAction, searchPartsAction, setLineAction, takeAdvanceAction,
} from "@/app/(app)/repairs/actions";
import { Alert, Button, Card, Choice, Field, Input, Select, Textarea } from "@/components/ui";
import { Modal } from "@/components/ui/Modal";
import { toast } from "@/components/ui/toast";
import { fmt } from "@/components/documents/money";
import { CollectPaymentModal, type PaymentAccountOption, type PaymentMethodOption } from "@/components/payments/CollectPaymentModal";
import { MessageModal, type MessageCtx } from "./JobMessages";
import { SignatureModal } from "@/components/shared/Signature";
import { displayTimeZone } from "@/lib/format";

type Perms = Record<"changeStatus" | "assign" | "addParts" | "removeParts" | "editPrice" | "viewCost" | "viewLock" | "approve" | "deliver" | "cancel" | "reopen" | "print" | "share" | "advance" | "credit" | "update" | "delete", boolean>;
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
export function JobActions({ v, perms, sym, methods, accounts, inspectionCharge, msg, problems, signDelivery = false }: { v: RepairJobView; perms: Perms; sym: string; methods: PaymentMethodOption[]; accounts: PaymentAccountOption[]; inspectionCharge: number; msg: MessageCtx; problems: string[]; signDelivery?: boolean }) {
  const [signed, setSigned] = useState(false);
  const { job } = v; const { run, pending } = useRun(); const router = useRouter();
  const L = msg.labels;
  const [modal, setModal] = useState<null | "deliver" | "cancel" | "reopen" | "delete">(null);
  // after Ready / Deliver / Close the matching WhatsApp message is offered straight away
  const [say, setSay] = useState<RepairMessageEvent | null>(null);
  const offer = (ev: RepairMessageEvent) => { if (perms.share && !job.isInternal && !msg.auto?.includes(ev)) setSay(ev); };
  const open = isOpenStatus(job.status);
  const idx = ORDER.indexOf(job.status);
  // forward moves first (skips allowed), then one step back
  const forward = v.next.filter((s) => ORDER.indexOf(s) > idx && s !== "waiting_approval");
  const back = v.next.filter((s) => ORDER.indexOf(s) < idx && s !== "waiting_approval").slice(-1);
  const canDelete = perms.delete && job.status === "received" && v.lines.length === 0 && Number(v.money.advanceTaken) === 0;
  return (<>
    {open && perms.changeStatus && forward.map((s) => (
      <Button key={s} variant={s === "ready" ? "primary" : "secondary"} disabled={pending} onClick={() => run(() => changeStatusAction({ jobId: job.id, to: s }), `Now: ${L[s]}`, () => { if (s === "ready") offer("ready"); })}>{s === "ready" ? L.ready : NEXT_LABEL[s] ?? L[s]}</Button>
    ))}
    {open && perms.changeStatus && back.map((s) => (
      <Button key={s} variant="ghost" disabled={pending} onClick={() => run(() => changeStatusAction({ jobId: job.id, to: s }), `Back to ${L[s]}`)}>← {L[s]}</Button>
    ))}
    {open && job.status === "waiting_approval" && perms.share && !job.isInternal && <Button variant="secondary" onClick={() => setSay("waiting_approval")}>Ask the customer</Button>}
    {open && perms.approve && job.status === "waiting_approval" && <Button variant="primary" disabled={pending} onClick={() => run(() => approveEstimateAction({ jobId: job.id }), "Customer approved")}>Customer approved</Button>}
    {open && perms.deliver && job.status !== "waiting_approval" && <Button variant="money" disabled={pending} onClick={() => setModal("deliver")}>{job.isInternal ? "Done — back to stock" : "Deliver"}</Button>}
    <span className="flex-1" />
    {open && perms.update && <Button variant="secondary" onClick={() => router.push(`/repairs/${job.id}/edit`)}>Edit</Button>}
    {perms.print && <Button variant="secondary" onClick={() => window.open(`/repairs/${job.id}/card`, "_blank", "noopener")}>Job card</Button>}
    {perms.print && <Button variant="secondary" onClick={() => window.open(`/repairs/${job.id}/sticker`, "_blank", "noopener")}>Sticker</Button>}
    {job.status === "delivered" && perms.reopen && !job.isInternal && <Button variant="secondary" disabled={pending} onClick={() => setModal("reopen")}>Came back</Button>}
    {open && perms.cancel && <Button variant="ghost" className="!text-red-700" onClick={() => setModal("cancel")}>Cancel job</Button>}
    {canDelete && <Button variant="ghost" className="!text-red-700" onClick={() => setModal("delete")}>Delete</Button>}
    {modal === "deliver" && signDelivery && !signed && <SignatureModal entity="repair_job" entityId={job.id} moment="delivery" title={`Customer signs — ${job.jobNo}`} note="The customer signs to take the device back." onClose={() => setModal(null)} onSaved={() => setSigned(true)} />}
    {modal === "deliver" && (!signDelivery || signed) && <DeliverModal v={v} perms={perms} sym={sym} methods={methods} accounts={accounts} onClose={() => setModal(null)} onDone={() => offer("delivered")} />}
    {modal === "cancel" && <CancelModal v={v} sym={sym} methods={methods} inspectionCharge={inspectionCharge} onClose={() => setModal(null)} onDone={() => offer("cancelled")} />}
    {modal === "reopen" && <ReopenModal v={v} problems={problems} canAssign={perms.assign} onClose={() => setModal(null)} />}
    {modal === "delete" && <DeleteModal v={v} onClose={() => setModal(null)} />}
    {say && <MessageModal v={v} ctx={msg} initial={say} onClose={() => setSay(null)} />}
  </>);
}

function DeliverModal({ v, perms, sym, methods, accounts, onClose, onDone }: { v: RepairJobView; perms: Perms; sym: string; methods: PaymentMethodOption[]; accounts: PaymentAccountOption[]; onClose: () => void; onDone: () => void }) {
  const { job, money } = v; const router = useRouter(); const [pending, start] = useTransition(); const [err, setErr] = useState<string | null>(null);
  const due = Number(money.due);
  const done = (r: Awaited<ReturnType<typeof deliverAction>>) => {
    if (!r.ok) { setErr(r.error.message); toast(r.error.message, "error"); return; }
    toast(r.data.bill ? `Delivered — bill ${r.data.bill.docNo}` : "Delivered");
    if (r.data.bill) window.open(`/print/sales/${r.data.bill.id}`, "_blank", "noopener");
    onClose(); onDone(); router.refresh();
  };
  if (job.isInternal || due <= 0.005) {
    return (
      <Modal title={job.isInternal ? "Refurbish done" : "Deliver"} onClose={onClose}>
        <div className="flex flex-col gap-3 text-[14px]">
          {job.isInternal ? <p>Parts on this job leave stock and their cost plus the labour lines are added to the phone&apos;s cost. Nothing is billed.</p>
            : <p>Bill {fmt(money.total, sym)}{Number(money.advanceLeft) > 0 ? ` — paid from the advance (${fmt(money.advanceLeft, sym)})` : ""}. Nothing to collect.</p>}
          {err && <Alert>{err}</Alert>}
          <div className="flex justify-end gap-2"><Button variant="secondary" onClick={onClose}>Back</Button><Button variant="money" disabled={pending} onClick={() => start(async () => done(await deliverAction({ jobId: job.id, payments: [] })))}>{pending ? "Saving…" : job.isInternal ? "Done" : "Deliver"}</Button></div>
        </div>
      </Modal>
    );
  }
  return (
    <CollectPaymentModal title={`Deliver ${job.jobNo}`} subtitle={`Bill ${fmt(money.total, sym)}${Number(money.advanceLeft) > 0 ? ` − advance ${fmt(money.advanceLeft, sym)}` : ""}`}
      total={due.toFixed(2)} sym={sym} methods={methods} accounts={accounts} customer={v.customer ? { id: v.customer.id, name: v.customer.name, mobile: v.customer.mobile, isDefault: false } : null}
      canCredit={perms.credit} busy={pending} error={err} confirmLabel="Deliver & bill" onClose={onClose}
      onConfirm={(pays) => start(async () => done(await deliverAction({ jobId: job.id, payments: pays.filter((p) => Number(p.amount) > 0).map((p) => ({ paymentMethodId: p.paymentMethodId, accountId: p.accountId, amount: Number(p.amount), referenceNo: p.referenceNo || null, tendered: p.tendered ? Number(p.tendered) : null })) })))} />
  );
}

function CancelModal({ v, sym, methods, inspectionCharge, onClose, onDone }: { v: RepairJobView; sym: string; methods: PaymentMethodOption[]; inspectionCharge: number; onClose: () => void; onDone: () => void }) {
  const { job, money } = v; const router = useRouter(); const [pending, start] = useTransition();
  const [as, setAs] = useState<"cancelled" | "returned_unrepaired">("returned_unrepaired");
  const [reason, setReason] = useState("");
  const [charge, setCharge] = useState(job.isInternal ? "" : inspectionCharge ? String(inspectionCharge) : "");
  const cash = methods.filter((m) => m.kind !== "credit" && m.code !== "credit");
  const [methodId, setMethodId] = useState(String(cash[0]?.id ?? ""));
  const [err, setErr] = useState<string | null>(null);
  const collect = Math.max(Number(charge || 0) - Number(money.advanceLeft), 0);
  const save = () => start(async () => {
    const r = await cancelJobAction({ jobId: job.id, as, reason, inspectionCharge: charge || null, payments: collect > 0 && methodId ? [{ paymentMethodId: Number(methodId), accountId: null, amount: collect, referenceNo: null, tendered: null }] : [] });
    if (!r.ok) { setErr(r.error.message); return; }
    toast(r.data.bill ? `Closed — inspection billed ${r.data.bill.docNo}` : "Job closed");
    onClose(); onDone(); router.refresh();
  });
  return (
    <Modal title={`Close ${job.jobNo}`} onClose={onClose}>
      <div className="flex flex-col gap-3">
        <div className="grid grid-cols-2 gap-2"><Choice on={as === "returned_unrepaired"} onClick={() => setAs("returned_unrepaired")}>Return unrepaired</Choice><Choice on={as === "cancelled"} onClick={() => setAs("cancelled")}>Cancel</Choice></div>
        <Field label="Why" required><Textarea rows={2} value={reason} onChange={(e) => setReason(e.target.value)} autoFocus /></Field>
        {!job.isInternal && <Field label="Inspection charge" hint="Leave empty for no charge — nothing is billed"><Input type="number" min="0" step="any" value={charge} onChange={(e) => setCharge(e.target.value)} /></Field>}
        {collect > 0 && <Field label={`Collect ${fmt(collect, sym)}${Number(money.advanceLeft) > 0 ? ` (after the advance ${fmt(money.advanceLeft, sym)})` : ""}`}>
          <div className="flex flex-wrap gap-1.5">{cash.map((m) => <Choice key={m.id} on={String(m.id) === methodId} onClick={() => setMethodId(String(m.id))}>{m.name}</Choice>)}</div>
        </Field>}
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
  const today = new Date().toISOString().slice(0, 10);
  const warranty = !!job.warrantyUntil && job.warrantyUntil >= today;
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
        <Alert tone={warranty ? "success" : "info"}>{warranty ? `Repair warranty runs till ${job.warrantyUntil} — the new job is a warranty job.` : job.warrantyUntil ? `Repair warranty ended on ${job.warrantyUntil} — the new job is billed normally.` : "No repair warranty on this job — the new job is billed normally."}</Alert>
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
  const [adding, setAdding] = useState<null | "part" | "labour">(null);
  const [edit, setEdit] = useState<{ lineId: number; quantity: string; unitPrice: string } | null>(null);
  const remove = (lineId: number) => {
    const reason = job.status === "ready" ? window.prompt("The job is ready — why is this line removed?") : null;
    if (job.status === "ready" && !reason) return;
    run(() => removeLineAction({ jobId: job.id, lineId, reason }), "Line removed");
  };
  return (
    <Card>
      <div className="mb-2 flex items-center gap-2">
        <h2 className="text-[15px] font-semibold">Parts &amp; labour</h2>
        <span className="flex-1" />
        {open && perms.addParts && <><Button variant="secondary" onClick={() => setAdding("part")}>+ Part</Button><Button variant="secondary" onClick={() => setAdding("labour")}>+ Labour</Button></>}
      </div>
      {v.lines.length === 0 ? <p className="text-[13.5px] text-ink-soft">No parts or labour yet.{open && perms.addParts ? " Add what is used — stock leaves when the job is delivered." : ""}</p> : (
        <table className="dt">
          <thead><tr><th>Item</th><th className="w-20 num">Qty</th><th className="w-28 num">Price</th>{perms.viewCost && <th className="w-24 num">Cost</th>}<th className="w-28 num">Amount</th>{open && (perms.addParts || perms.removeParts) && <th className="w-28" />}</tr></thead>
          <tbody>
            {v.lines.map((l) => edit?.lineId === l.lineId ? (
              <tr key={l.lineId}>
                <td>{l.name}</td>
                <td><Input value={edit.quantity} onChange={(e) => setEdit({ ...edit, quantity: e.target.value })} className="!h-[28px] text-right" disabled={l.serials.length > 0} /></td>
                <td><Input value={edit.unitPrice} onChange={(e) => setEdit({ ...edit, unitPrice: e.target.value })} className="!h-[28px] text-right" disabled={!perms.editPrice && l.kind === "part"} /></td>
                {perms.viewCost && <td />}
                <td />
                <td className="whitespace-nowrap"><Button variant="ghost" className="!h-7" disabled={pending} onClick={() => run(() => setLineAction({ jobId: job.id, lineId: l.lineId, quantity: edit.quantity, unitPrice: edit.unitPrice }), "Saved", () => setEdit(null))}>Save</Button><Button variant="ghost" className="!h-7" onClick={() => setEdit(null)}>✕</Button></td>
              </tr>
            ) : (
              <tr key={l.lineId}>
                <td>{l.name} <span className="text-[11.5px] text-ink-soft">{l.kind === "labour" ? "labour" : ""}</span>{l.serials.length ? <div className="font-mono text-[11.5px] text-ink-soft">{l.serials.join(", ")}</div> : null}</td>
                <td className="num">{Number(l.quantity)}</td>
                <td className="num">{fmt(l.unitPrice, sym)}</td>
                {perms.viewCost && <td className="num text-ink-soft">{l.unitCost != null ? fmt(Number(l.unitCost) * Number(l.quantity), sym) : ""}</td>}
                <td className="num font-semibold">{fmt(l.lineTotal, sym)}</td>
                {open && (perms.addParts || perms.removeParts) && <td className="whitespace-nowrap text-right">
                  {perms.addParts && <Button variant="ghost" className="!h-7" onClick={() => setEdit({ lineId: l.lineId, quantity: String(Number(l.quantity)), unitPrice: String(Number(l.unitPrice)) })}>Edit</Button>}
                  {perms.removeParts && <Button variant="ghost" className="!h-7 !text-red-700" disabled={pending} onClick={() => remove(l.lineId)}>Remove</Button>}
                </td>}
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {adding && <AddLineModal v={v} kind={adding} perms={perms} sym={sym} onClose={() => setAdding(null)} />}
    </Card>
  );
}

function AddLineModal({ v, kind, perms, sym, onClose }: { v: RepairJobView; kind: "part" | "labour"; perms: Perms; sym: string; onClose: () => void }) {
  const { job } = v; const router = useRouter(); const [pending, start] = useTransition();
  const [q, setQ] = useState(""); const [hits, setHits] = useState<Part[]>([]); const [pick, setPick] = useState<Part | null>(null);
  const [qty, setQty] = useState("1"); const [price, setPrice] = useState(job.isWarranty && kind === "labour" ? "0" : ""); const [serial, setSerial] = useState(""); const [desc, setDesc] = useState("");
  const [freeText, setFreeText] = useState(kind === "labour");
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => {
    if (freeText) return;
    const t = setTimeout(() => void searchPartsAction(q, job.locationId).then((r) => setHits(kind === "labour" ? r.filter((x) => !x.manageStock) : r)), 200);
    return () => clearTimeout(t);
  }, [q, freeText, job.locationId, kind]);
  const save = () => start(async () => {
    setErr(null);
    const r = await addLineAction({ jobId: job.id, kind, variationId: freeText ? null : pick?.variationId ?? null, description: desc || null, quantity: qty, unitPrice: price || null, serial: serial || null });
    if (!r.ok) { setErr(r.error.message); return; }
    if (r.data.warning) toast(r.data.warning, "error"); else toast("Added");
    if (r.data.waitingApproval) toast("The bill is above the estimate — the job now waits for the customer's approval", "error");
    onClose(); router.refresh();
  });
  return (
    <Modal title={kind === "part" ? "Add a part" : "Add labour"} onClose={onClose} width="w-[560px]">
      <div className="flex flex-col gap-3">
        {kind === "labour" && <div className="grid grid-cols-2 gap-2"><Choice on={freeText} onClick={() => { setFreeText(true); setPick(null); }}>Type the work</Choice><Choice on={!freeText} onClick={() => setFreeText(false)}>Pick a service</Choice></div>}
        {!freeText && !pick && <>
          <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder={kind === "part" ? "Search the part — name, SKU or barcode" : "Search a service product"} autoFocus />
          <div className="max-h-64 overflow-auto rounded-md border border-line">
            {hits.map((h) => (
              <button key={h.variationId} type="button" onClick={() => { setPick(h); setPrice(job.isWarranty ? "" : String(Number(h.price))); }} className="flex w-full items-center gap-2 border-b border-line-soft px-3 py-2 text-left text-[14px] last:border-0 hover:bg-sel">
                <span className="min-w-0 flex-1"><b className="font-medium">{h.name}</b> <span className="text-[12px] text-ink-soft">{h.sku}</span></span>
                {h.manageStock && <span className={`text-[12.5px] ${Number(h.stock) > 0 ? "text-ink-soft" : "text-stop"}`}>{Number(h.stock)} in stock</span>}
                <span className="w-24 text-right tabular-nums">{fmt(h.price, sym)}</span>
              </button>
            ))}
            {!hits.length && <p className="px-3 py-2 text-[13px] text-ink-soft">Nothing found.</p>}
          </div>
        </>}
        {pick && <div className="flex items-center gap-2 rounded-md bg-zebra px-3 py-2 text-[14px]"><b className="min-w-0 flex-1">{pick.name}</b>{perms.viewCost && pick.cost != null && <span className="text-[12.5px] text-ink-soft">cost {fmt(pick.cost, sym)}</span>}<Button variant="ghost" className="!h-7" onClick={() => setPick(null)}>Change</Button></div>}
        {freeText && <Field label="Work done" required><Input value={desc} onChange={(e) => setDesc(e.target.value)} placeholder="Display fitting charge" autoFocus /></Field>}
        {pick?.serialised && kind === "part" && <Field label="IMEI / serial of the part" required><Input value={serial} onChange={(e) => setSerial(e.target.value)} className="font-mono" /></Field>}
        {(pick || freeText) && <div className="grid grid-cols-2 gap-3">
          <Field label="Qty"><Input type="number" min="0" step="any" value={qty} onChange={(e) => setQty(e.target.value)} disabled={!!pick?.serialised} /></Field>
          <Field label="Price" hint={job.isWarranty && !freeText && !price ? "Warranty job — warranty price (Settings › Repair)" : !freeText && !perms.editPrice ? "Product price" : undefined}><Input type="number" min="0" step="any" value={price} onChange={(e) => setPrice(e.target.value)} disabled={!freeText && !perms.editPrice} /></Field>
        </div>}
        {err && <Alert>{err}</Alert>}
        <div className="flex justify-end gap-2"><Button variant="secondary" onClick={onClose}>Back</Button><Button disabled={pending || (!pick && !freeText)} onClick={save}>{pending ? "Adding…" : "Add"}</Button></div>
      </div>
    </Modal>
  );
}

/** Estimate · bill · advance · due, and Take advance. */
export function MoneyPanel({ v, perms, sym, methods, accounts }: { v: RepairJobView; perms: Perms; sym: string; methods: PaymentMethodOption[]; accounts: PaymentAccountOption[] }) {
  const { job, money } = v; const { run, pending } = useRun();
  const [taking, setTaking] = useState(false);
  const final = v.bill?.status === "final";
  const open = isOpenStatus(job.status);
  return (
    <Card className="flex flex-col gap-1.5 text-[14px]">
      <h2 className="mb-1 text-[15px] font-semibold">Money</h2>
      <Row k="Estimate" v={money.estimate != null ? fmt(money.estimate, sym) : "—"} />
      <Row k="Bill total" v={fmt(money.total, sym)} />
      {final ? <Row k="Paid" v={fmt(money.paid, sym)} /> : <Row k="Advance" v={`${fmt(money.advanceLeft, sym)}${money.advanceTaken !== money.advanceLeft ? ` of ${fmt(money.advanceTaken, sym)}` : ""}`} />}
      <div className="mt-1 flex items-baseline justify-between border-t border-line-soft pt-2"><span className="font-semibold">Due</span><span className={`text-[20px] font-semibold tabular-nums ${Number(money.due) > 0.005 ? "text-accent" : ""}`}>{fmt(money.due, sym)}</span></div>
      {job.approvedAt && <p className="text-[12px] text-ink-soft">Customer approved on {new Date(job.approvedAt).toLocaleDateString("en-IN", { timeZone: displayTimeZone() })}{job.approvedBy ? "" : " (on the tracking link)"}</p>}
      {open && !job.isInternal && perms.advance && <Button variant="secondary" disabled={pending} onClick={() => setTaking(true)} className="mt-1">Take advance</Button>}
      {taking && <CollectPaymentModal title={`Advance — ${job.jobNo}`} subtitle={v.customer?.name} total="0.00" openAmount="Advance" sym={sym} methods={methods} accounts={accounts} canCredit={false} allowPartial allowAdvance busy={pending} confirmLabel="Take advance"
        onClose={() => setTaking(false)}
        onConfirm={(pays) => run(() => takeAdvanceAction({ jobId: job.id, payments: pays.filter((p) => Number(p.amount) > 0).map((p) => ({ paymentMethodId: p.paymentMethodId, accountId: p.accountId, amount: Number(p.amount), referenceNo: p.referenceNo || null, tendered: null })) }), "Advance taken", () => setTaking(false))} />}
    </Card>
  );
}
function Row({ k, v }: { k: string; v: string }) { return <div className="flex justify-between"><span className="text-ink-soft">{k}</span><span className="tabular-nums">{v}</span></div>; }

/** Technician, lock, tracking link and WhatsApp. */
export function JobExtras({ v, perms, msg }: { v: RepairJobView; perms: Perms; msg: MessageCtx }) {
  const { job } = v; const { run, pending } = useRun();
  const [lock, setLock] = useState<string | null>(null);
  const [say, setSay] = useState(false);
  const open = isOpenStatus(job.status);
  // built when clicked: the page's own address (the server can't know which host the customer should use)
  const linkNow = () => `${window.location.origin}/t/${job.publicToken}`;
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
