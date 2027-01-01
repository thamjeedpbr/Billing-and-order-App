"use client";
import Link from "next/link";
import { useEffect, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import type { RepairJobView } from "@/lib/services/repair";
import { chipsFor, isOpenStatus, REPAIR_OPEN, type RepairSettings } from "@/lib/services/repair-settings";
import { addDeviceToBatchAction, batchCandidatesAction, batchStatusAction, deliverBatchAction, linkJobToBatchAction, removeFromBatchAction, takeAdvanceAction } from "@/app/(app)/repairs/actions";
import { Alert, Button, Card, Choice, Field, Input, Select } from "@/components/ui";
import { Modal } from "@/components/ui/Modal";
import { toast } from "@/components/ui/toast";
import { fmt } from "@/components/documents/money";
import { CollectPaymentModal, type PaymentAccountOption, type PaymentMethodOption } from "@/components/payments/CollectPaymentModal";
import { duesAfterAdvance, redeemLimitOver } from "@/lib/loyalty-config";
import { SuggestTags } from "./SuggestFields";
import { ItemFields, ItemTypePicker } from "./ItemFields";
import { useCatalog } from "./BrandModelFields";
import { issuePrice, JobChargesBox, NO_PICKS, useJobCharges } from "./JobCharges";
import type { BrandCatalog } from "@/lib/services/repair";
import { WarrantyStepModal, warrantyPayload, type DeliverExtrasValue, type WarrantyValue } from "./JobWarranty";

type Perms = { changeStatus: boolean; deliver: boolean; update: boolean; create: boolean; credit: boolean; backdate?: boolean; /** repair.edit_price: amounts of the charges can be changed */ editPrice?: boolean };

/**
 * The batch on the job page (devices handed in together): each job's total, paid and pending, the shared advance,
 * and the batch actions — Apply a status to all, Add a device, Link an open job, Remove this job, Deliver whole batch.
 * A job in no batch shows only Add a device / Link a job (which make it a batch).
 */
export function BatchPanel({ v, perms, sym, labels, settings, catalog, methods, accounts, warranty }: {
  v: RepairJobView; perms: Perms; sym: string; labels: Record<string, string>; settings: RepairSettings; catalog: BrandCatalog; methods: PaymentMethodOption[]; accounts: PaymentAccountOption[]; warranty: { days: number; terms: string[] };
}) {
  const { job } = v; const b = v.batchMoney;
  const router = useRouter(); const [pending, start] = useTransition();
  const [modal, setModal] = useState<null | "status" | "add" | "link" | "remove" | "deliver" | "pay">(null);
  // Deliver whole batch: the warranty first (the same for every job delivered), then the money; one receipt covers the batch
  const [bw, setBw] = useState<{ w: WarrantyValue; x: DeliverExtrasValue } | null>(null);
  const delivered = (r: { delivered: Array<{ jobNo: string }> }, x: DeliverExtrasValue | undefined) => {
    toast(`Delivered ${r.delivered.map((d) => d.jobNo).join(", ")}`);
    if (x?.print === "receipt") window.open(`/repairs/${job.id}/receipt?batch=1`, "_blank", "noopener");
    setModal(null); setBw(null); router.refresh();
  };
  const open = isOpenStatus(job.status);
  // money taken now is the batch's shared advance; a delivered job's own due is taken on its bill
  const openDue = b ? Math.max(b.jobs.filter((j) => !j.final).reduce((a, j) => a + Number(j.pending), 0) - Number(b.advanceLeft), 0) : 0;
  // Use points on the ready jobs' bills: each bill has its own limit, so the most is worked out per bill, as the server does
  const rules = v.loyalty?.redeem;
  const points = b && rules ? { balance: v.loyalty!.balance, rules, billTotal: b.readyDue, most: redeemLimitOver(rules, v.loyalty!.balance, duesAfterAdvance(b.jobs.filter((j) => j.ready).map((j) => j.pending), b.advanceLeft)).toString() } : null;
  if (job.isInternal) return null;
  if (!b && !(open && (perms.create || perms.update))) return null;
  return (
    <Card className="flex flex-col gap-2 text-[14px]">
      <div className="flex items-center gap-2">
        <h2 className="text-[15px] font-semibold">{b ? `Batch ${b.batchNo}` : "Batch"}</h2>
        <span className="flex-1" />
        {b && <span className="text-[12.5px] text-ink-soft">{b.jobs.length} items</span>}
      </div>
      {b ? (<>
        <table className="dt text-[13px] [&_:is(th,td)]:!px-1.5">
          <thead><tr><th>Job</th><th className="num">Total</th><th className="num">Paid</th><th className="num">Pending</th></tr></thead>
          <tbody>
            {b.jobs.map((j) => (
              <tr key={j.id} className={j.id === job.id ? "bg-sel" : ""}>
                <td>{j.id === job.id ? <b>{j.jobNo}</b> : <Link href={`/repairs/${j.id}`} className="font-semibold text-accent hover:underline">{j.jobNo}</Link>}<div className="text-[11.5px] text-ink-soft">{j.device} · {labels[j.status] ?? j.status}</div></td>
                <td className="num">{fmt(j.total, sym)}</td>
                <td className="num">{Number(j.paid) ? fmt(j.paid, sym) : "—"}</td>
                <td className={`num ${Number(j.pending) > 0.005 ? "font-semibold" : "text-ink-soft"}`}>{Number(j.pending) > 0.005 ? fmt(j.pending, sym) : "—"}</td>
              </tr>
            ))}
          </tbody>
        </table>
        <div className="flex justify-between"><span className="text-ink-soft">Batch total</span><span className="tabular-nums">{fmt(b.total, sym)}</span></div>
        {Number(b.paid) > 0 && <div className="flex justify-between"><span className="text-ink-soft">Paid on bills</span><span className="tabular-nums">{fmt(b.paid, sym)}</span></div>}
        {Number(b.advanceLeft) > 0 && <div className="flex justify-between"><span className="text-ink-soft">Advance held (shared)</span><span className="tabular-nums">{fmt(b.advanceLeft, sym)}</span></div>}
        <div className="flex items-baseline justify-between border-t border-line-soft pt-1.5"><span className="font-semibold">Pending</span><span className="text-[17px] font-semibold tabular-nums">{fmt(b.pending, sym)}</span></div>
        <div className="flex flex-wrap gap-1.5">
          {open && perms.changeStatus && <Button variant="secondary" onClick={() => setModal("status")}>Apply to all…</Button>}
          {open && perms.create && <Button variant="secondary" onClick={() => setModal("pay")}>Take money</Button>}
          {perms.deliver && b.readyCount > 0 && <Button variant="money" onClick={() => setModal("deliver")}>Deliver whole batch ({b.readyCount})</Button>}
          {open && perms.create && <Button variant="ghost" onClick={() => setModal("add")}>+ Item</Button>}
          {open && perms.update && <Button variant="ghost" onClick={() => setModal("link")}>Link a job</Button>}
          {open && perms.update && <Button variant="ghost" className="!text-red-700" disabled={pending} onClick={() => setModal("remove")}>Remove this job</Button>}
        </div>
      </>) : (
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="text-[12.5px] text-ink-soft">More items from this customer?</span>
          {perms.create && <Button variant="ghost" onClick={() => setModal("add")}>+ Item</Button>}
          {perms.update && <Button variant="ghost" onClick={() => setModal("link")}>Link a job</Button>}
        </div>
      )}
      {modal === "pay" && b && <CollectPaymentModal title={`Money for batch ${b.batchNo}`} subtitle={openDue > 0.005 ? `${fmt(openDue, sym)} to pay on ${b.jobs.filter((j) => !j.final).length} open jobs` : v.customer?.name} total={openDue.toFixed(2)} openAmount={openDue > 0.005 ? undefined : "Advance"}
        sym={sym} methods={methods} accounts={accounts} canCredit={false} allowPartial allowAdvance busy={pending} confirmLabel="Take money" onClose={() => setModal(null)}
        onConfirm={(pays) => start(async () => {
          const r = await takeAdvanceAction({ jobId: job.id, payments: pays.filter((p) => Number(p.amount) > 0 && p.paymentMethodId).map((p) => ({ paymentMethodId: p.paymentMethodId, accountId: p.accountId, amount: Number(p.amount), referenceNo: p.referenceNo || null, tendered: null })) });
          if (!r.ok) { toast(r.error.message, "error"); return; }
          toast("Money taken for the batch"); setModal(null); router.refresh();
        })} />}
      {modal === "status" && <StatusAllModal v={v} labels={labels} canBackdate={!!perms.backdate} onClose={() => setModal(null)} />}
      {modal === "add" && <AddDeviceModal v={v} settings={settings} catalog={catalog} sym={sym} canEditPrice={!!perms.editPrice} onClose={() => setModal(null)} />}
      {modal === "link" && <LinkModal v={v} onClose={() => setModal(null)} />}
      {modal === "remove" && <RemoveModal v={v} sym={sym} onClose={() => setModal(null)} />}
      {modal === "deliver" && b && !bw && <WarrantyStepModal title={`Deliver batch ${b.batchNo} — warranty`} terms={warranty.terms} defaultDays={warranty.days} canBackdate={false} hasBill={false} printOnly
        confirmLabel={Number(b.readyDue) <= 0.005 ? "Deliver all ready" : "Next: payment"} busy={pending} onClose={() => setModal(null)}
        onNext={(w, x) => { if (Number(b.readyDue) > 0.005) { setBw({ w, x }); return; } start(async () => { const r = await deliverBatchAction({ jobId: job.id, payments: [], ...warrantyPayload(w) }); if (!r.ok) { toast(r.error.message, "error"); return; } delivered(r.data, x); }); }} />}
      {modal === "deliver" && b && bw && (
        Number(b.readyDue) <= 0.005 ? (
          <Modal title={`Deliver batch ${b.batchNo}`} onClose={() => setModal(null)}>
            <div className="flex flex-col gap-3 text-[14px]">
              <p>{b.readyCount} ready job{b.readyCount > 1 ? "s" : ""} — paid from the shared advance. Nothing to collect.</p>
              <div className="flex justify-end gap-2"><Button variant="secondary" onClick={() => setModal(null)}>Back</Button>
                <Button variant="money" disabled={pending} onClick={() => start(async () => { const r = await deliverBatchAction({ jobId: job.id, payments: [], ...warrantyPayload(bw.w) }); if (!r.ok) { toast(r.error.message, "error"); return; } delivered(r.data, bw.x); })}>{pending ? "Saving…" : "Deliver all ready"}</Button></div>
            </div>
          </Modal>
        ) : (
          <CollectPaymentModal title={`Deliver batch ${b.batchNo}`} subtitle={`${b.readyCount} ready job${b.readyCount > 1 ? "s" : ""}${Number(b.advanceLeft) > 0 ? ` − advance ${fmt(b.advanceLeft, sym)}` : ""}`}
            total={Number(b.readyDue).toFixed(2)} sym={sym} methods={methods} accounts={accounts} customer={v.customer ? { id: v.customer.id, name: v.customer.name, mobile: v.customer.mobile, isDefault: false } : null}
            canCredit={perms.credit} points={points} busy={pending} confirmLabel={bw.x.print === "receipt" ? "Deliver & print" : "Deliver & bill all"} onClose={() => { setModal(null); setBw(null); }}
            onConfirm={(pays, meta) => start(async () => {
              const r = await deliverBatchAction({ jobId: job.id, points: meta.points, payments: pays.filter((p) => Number(p.amount) > 0 && p.paymentMethodId).map((p) => ({ paymentMethodId: p.paymentMethodId, accountId: p.accountId, amount: Number(p.amount), referenceNo: p.referenceNo || null, tendered: null })), ...warrantyPayload(bw.w) });
              if (!r.ok) { toast(r.error.message, "error"); return; }
              delivered(r.data, bw.x);
            })} />
        )
      )}
    </Card>
  );
}

function StatusAllModal({ v, labels, canBackdate, onClose }: { v: RepairJobView; labels: Record<string, string>; canBackdate: boolean; onClose: () => void }) {
  const router = useRouter(); const [pending, start] = useTransition();
  const [to, setTo] = useState<string>(v.job.status === "ready" ? "in_progress" : "ready");
  const [note, setNote] = useState(""); const [at, setAt] = useState(""); const [resolved, setResolved] = useState(true);
  const [res, setRes] = useState<{ moved: Array<{ jobNo: string }>; skipped: Array<{ jobNo: string; reason: string }> } | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const apply = () => start(async () => {
    setErr(null);
    const r = await batchStatusAction({ jobId: v.job.id, to: to as (typeof REPAIR_OPEN)[number], note: note.trim() || null, at: to === "ready" && at ? at : null, ...(to === "ready" ? { resolved } : {}) });
    if (!r.ok) { setErr(r.error.message); return; }
    setRes(r.data); router.refresh();
  });
  return (
    <Modal title={`Apply to all in batch ${v.job.batchNo}`} onClose={onClose}>
      <form className="flex flex-col gap-3 text-[14px]" onSubmit={(e) => { e.preventDefault(); if (!res) apply(); else onClose(); }}>
        {!res ? (<>
          <Field label="Move every item to"><Select value={to} onChange={(e) => setTo(e.target.value)}>{REPAIR_OPEN.filter((s) => s !== "waiting_approval").map((s) => <option key={s} value={s}>{labels[s] ?? s}</option>)}</Select></Field>
          {to === "ready" && <div className="grid grid-cols-2 gap-1.5"><Choice on={resolved} onClick={() => setResolved(true)}>Issue fixed</Choice><Choice on={!resolved} onClick={() => setResolved(false)}>Not fixed</Choice></div>}
          <Field label="Note (optional)"><Input value={note} onChange={(e) => setNote(e.target.value)} /></Field>
          {to === "ready" && canBackdate && <Field label="Ready earlier?" hint="Leave empty for now"><Input type="datetime-local" value={at} onChange={(e) => setAt(e.target.value)} /></Field>}
          <p className="text-[12.5px] text-ink-soft">Items that can&apos;t make this move (closed, already there) are left as they are and listed.</p>
          {err && <Alert>{err}</Alert>}
          <div className="flex justify-end gap-2"><Button type="button" variant="secondary" onClick={onClose}>Back</Button><Button type="submit" disabled={pending} autoFocus>{pending ? "Saving…" : "Apply to all"}</Button></div>
        </>) : (<>
          <p>{res.moved.length ? `Moved: ${res.moved.map((m) => m.jobNo).join(", ")}` : "No item moved."}</p>
          {res.skipped.length > 0 && <div><div className="font-semibold">Skipped</div><ul className="list-disc pl-5 text-[13.5px]">{res.skipped.map((s) => <li key={s.jobNo}>{s.jobNo} — {s.reason}</li>)}</ul></div>}
          <div className="flex justify-end"><Button type="submit" autoFocus>Done</Button></div>
        </>)}
      </form>
    </Modal>
  );
}

function AddDeviceModal({ v, settings, catalog: initialCatalog, sym, canEditPrice, onClose }: { v: RepairJobView; settings: RepairSettings; catalog: BrandCatalog; sym: string; canEditPrice: boolean; onClose: () => void }) {
  const router = useRouter(); const [pending, start] = useTransition();
  const [d, setD] = useState({ deviceType: v.job.deviceType, imei: "", imei2: "", brand: "", model: "", colour: "", refNo: "", notes: "", itemDetails: {} as Record<string, string>, problems: [] as string[], description: "", estimate: "", charges: NO_PICKS });
  const charges = useJobCharges(v.job.contactId, v.job.locationId, [d]);
  const L = chipsFor(settings, d.deviceType); const catalog = useCatalog(initialCatalog);
  const [err, setErr] = useState<string | null>(null);
  const save = () => start(async () => {
    setErr(charges.bad(d) ? "Type an amount for each ticked charge, or untick it" : null);
    if (charges.bad(d)) return;
    const r = await addDeviceToBatchAction({ jobId: v.job.id, device: { ...d, charges: charges.send(d), estimate: d.estimate || null, waUpdates: v.job.waUpdates } });
    if (!r.ok) { setErr(r.error.message); return; }
    toast(`Job ${r.data.jobNo} added to batch ${r.data.batchNo}`);
    onClose(); router.refresh();
  });
  return (
    <Modal title={v.job.batchNo ? `Add an item to batch ${v.job.batchNo}` : `Add an item with ${v.job.jobNo}`} onClose={onClose} width="w-[620px]">
      <div className="flex flex-col gap-3">
        <p className="text-[12.5px] text-ink-soft">Same customer, shop, technician and promised time. Open the new job afterwards for photos, lock and the rest.</p>
        <ItemTypePicker types={settings.itemTypes.filter((t) => t.on || t.key === d.deviceType)} value={d.deviceType} onChange={(deviceType) => setD({ ...d, deviceType, itemDetails: {}, problems: [] })} />
        <ItemFields type={L.type} v={d} set={(p) => setD((x) => ({ ...x, ...p }))} catalog={catalog} refLabel={settings.refLabel} autoFocus />
        <SuggestTags label="What's wrong" options={L.problems} value={d.problems} onChange={(p) => setD({ ...d, problems: p })} side={issuePrice(charges, d, sym)} />
        <JobChargesBox d={d} api={charges} set={(c) => setD((x) => ({ ...x, charges: c }))} sym={sym} canEdit={canEditPrice} />
        <div className="grid grid-cols-[1fr_160px] gap-3">
          <Field label="Description"><Input value={d.description} onChange={(e) => setD({ ...d, description: e.target.value })} /></Field>
          <Field label="Estimate"><Input type="number" min="0" step="any" placeholder={String(charges.sum(d))} value={d.estimate} onChange={(e) => setD({ ...d, estimate: e.target.value })} /></Field>
        </div>
        <Field label="Comment (staff only)"><Input value={d.notes} onChange={(e) => setD({ ...d, notes: e.target.value })} maxLength={2000} placeholder="Not shown to the customer" /></Field>
        {err && <Alert>{err}</Alert>}
        <div className="flex justify-end gap-2"><Button variant="secondary" onClick={onClose}>Back</Button><Button disabled={pending || charges.loading} onClick={save}>{pending ? "Saving…" : "Add item"}</Button></div>
      </div>
    </Modal>
  );
}

function LinkModal({ v, onClose }: { v: RepairJobView; onClose: () => void }) {
  const router = useRouter(); const [pending, start] = useTransition();
  const [list, setList] = useState<Array<{ id: number; jobNo: string; device: string }> | null>(null);
  const [pick, setPick] = useState<number | null>(null);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    void batchCandidatesAction({ jobId: v.job.id }).then((r) => { if (!live) return; setList(r.ok ? r.data : []); if (!r.ok) setErr(r.error.message); });
    return () => { live = false; };
  }, [v.job.id]);
  const save = () => start(async () => {
    if (!pick) return;
    const r = await linkJobToBatchAction({ jobId: v.job.id, otherJobId: pick });
    if (!r.ok) { setErr(r.error.message); return; }
    toast(`Joined batch ${r.data.batchNo}`); onClose(); router.refresh();
  });
  return (
    <Modal title="Link an open job of this customer" onClose={onClose}>
      <div className="flex flex-col gap-3 text-[14px]">
        {list == null ? <p className="text-ink-soft">Looking…</p> : !list.length ? <p className="text-ink-soft">No other open job of {v.customer?.name ?? "this customer"} outside a batch.</p> : (
          <div className="flex flex-col gap-1.5">{list.map((j) => <Choice key={j.id} on={pick === j.id} onClick={() => setPick(j.id)} className="!justify-start">{j.jobNo} · {j.device}</Choice>)}</div>
        )}
        <p className="text-[12.5px] text-ink-soft">Its advance joins the batch&apos;s shared advance.</p>
        {err && <Alert>{err}</Alert>}
        <div className="flex justify-end gap-2"><Button variant="secondary" onClick={onClose}>Back</Button><Button disabled={pending || !pick} onClick={save}>Link</Button></div>
      </div>
    </Modal>
  );
}

function RemoveModal({ v, sym, onClose }: { v: RepairJobView; sym: string; onClose: () => void }) {
  const router = useRouter(); const [pending, start] = useTransition();
  const left = Number(v.money.advanceLeft);
  const [advance, setAdvance] = useState<"batch" | "job">("batch");
  const [err, setErr] = useState<string | null>(null);
  const save = () => start(async () => {
    const r = await removeFromBatchAction({ jobId: v.job.id, advance });
    if (!r.ok) { setErr(r.error.message); return; }
    toast(r.data.movedTo ? `Removed — advance ${fmt(r.data.advanceMoved, sym)} stays with ${r.data.movedTo}` : "Removed from the batch");
    onClose(); router.refresh();
  });
  return (
    <Modal title={`Take ${v.job.jobNo} out of batch ${v.job.batchNo}`} onClose={onClose}>
      <div className="flex flex-col gap-3 text-[14px]">
        <p>The job carries on by itself; it no longer shares the batch&apos;s advance.</p>
        {left > 0.005 && <div className="flex flex-col gap-1.5">
          <span className="text-[13.5px] font-medium text-ink-soft">This job holds an unused advance of {fmt(left, sym)}</span>
          <div className="grid grid-cols-2 gap-2"><Choice on={advance === "batch"} onClick={() => setAdvance("batch")}>Keep it with the batch</Choice><Choice on={advance === "job"} onClick={() => setAdvance("job")}>Take it with this job</Choice></div>
        </div>}
        {err && <Alert>{err}</Alert>}
        <div className="flex justify-end gap-2"><Button variant="secondary" onClick={onClose}>Back</Button><Button variant="danger" disabled={pending} onClick={save}>{pending ? "Saving…" : "Remove from batch"}</Button></div>
      </div>
    </Modal>
  );
}
