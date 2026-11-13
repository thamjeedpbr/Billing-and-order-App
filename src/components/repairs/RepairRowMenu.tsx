"use client";
import { useEffect, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { deleteJobAction, jobMovesAction, takeAdvanceAction } from "@/app/(app)/repairs/actions";
import { MoreMenu, type MenuItem } from "@/components/ui/RowMenu";
import { Alert, Button, Field, Input, Select } from "@/components/ui";
import { Modal } from "@/components/ui/Modal";
import { toast } from "@/components/ui/toast";
import { CollectPaymentModal, type PaymentAccountOption, type PaymentMethodOption } from "@/components/payments/CollectPaymentModal";
import { StatusModal } from "./JobWarranty";

type Row = { id: number; jobNo: string; status: string; customer: string; isInternal: boolean; open: boolean; deletable: boolean };
export type RowMenuPerms = { advance: boolean; changeStatus: boolean; print: boolean; update: boolean; delete: boolean; backdate: boolean; photo: boolean };

/** The repairs list row menu: Open, Take advance, Change status, Job card, Edit, Delete — each only with its permission. */
export function RepairRowMenu({ r, perms, labels, sym, methods, accounts }: { r: Row; perms: RowMenuPerms; labels: Record<string, string>; sym: string; methods: PaymentMethodOption[]; accounts: PaymentAccountOption[] }) {
  const router = useRouter(); const [pending, start] = useTransition();
  const [modal, setModal] = useState<null | "advance" | "status" | "delete">(null);
  const items: MenuItem[] = [{ label: "Open", icon: "eye", href: `/repairs/${r.id}` }];
  if (r.open && !r.isInternal && perms.advance) items.push({ label: "Take advance", icon: "cash", onClick: () => setModal("advance") });
  if (r.open && perms.changeStatus) items.push({ label: "Change status", icon: "adjust", onClick: () => setModal("status") });
  if (perms.print) items.push({ label: "Job card", icon: "print", onClick: () => window.open(`/repairs/${r.id}/card`, "_blank", "noopener") });
  if (!r.open && !r.isInternal && perms.print && r.status === "delivered") items.push({ label: "Delivery receipt", icon: "receipt", onClick: () => window.open(`/repairs/${r.id}/receipt`, "_blank", "noopener") });
  if (r.open && perms.update) items.push({ label: "Edit", icon: "pencil", href: `/repairs/${r.id}/edit` });
  if (r.deletable && perms.delete) items.push({ label: "Delete", icon: "trash", danger: true, onClick: () => setModal("delete") });
  return (<>
    <MoreMenu items={items} />
    {modal === "advance" && <CollectPaymentModal title={`Advance — ${r.jobNo}`} subtitle={r.customer} total="0.00" openAmount="Advance" sym={sym} methods={methods} accounts={accounts} canCredit={false} allowPartial allowAdvance busy={pending} confirmLabel="Take advance"
      onClose={() => setModal(null)}
      onConfirm={(pays) => start(async () => {
        const res = await takeAdvanceAction({ jobId: r.id, payments: pays.filter((p) => Number(p.amount) > 0).map((p) => ({ paymentMethodId: p.paymentMethodId, accountId: p.accountId, amount: Number(p.amount), referenceNo: p.referenceNo || null, tendered: null })) });
        if (!res.ok) { toast(res.error.message, "error"); return; }
        toast("Advance taken"); setModal(null); router.refresh();
      })} />}
    {modal === "status" && <PickStatus r={r} labels={labels} perms={perms} onClose={() => setModal(null)} />}
    {modal === "delete" && <DeleteRow r={r} onClose={() => setModal(null)} />}
  </>);
}

/** Change status from the list: where the job may go (same map as the job page), then the usual status dialog. */
function PickStatus({ r, labels, perms, onClose }: { r: Row; labels: Record<string, string>; perms: RowMenuPerms; onClose: () => void }) {
  const [next, setNext] = useState<string[] | null>(null); const [to, setTo] = useState(""); const [go, setGo] = useState(false); const [err, setErr] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    void jobMovesAction({ jobId: r.id }).then((res) => {
      if (!live) return;
      if (!res.ok) { setErr(res.error.message); return; }
      const n = res.data.next.filter((s) => s !== "waiting_approval"); setNext(n); setTo(n[0] ?? "");
    });
    return () => { live = false; };
  }, [r.id]);
  if (go && to) return <StatusModal v={{ job: { id: r.id, jobNo: r.jobNo } }} to={to} label={labels[to] ?? to} canBackdate={perms.backdate} canPhoto={perms.photo} onClose={onClose} />;
  return (
    <Modal title={`Change status — ${r.jobNo}`} onClose={onClose}>
      <form className="flex flex-col gap-3 text-[14px]" onSubmit={(e) => { e.preventDefault(); if (to) setGo(true); }}>
        {err && <Alert>{err}</Alert>}
        {next === null && !err ? <p className="text-ink-soft">Loading…</p> : next && next.length === 0 ? <p className="text-ink-soft">This job can&apos;t move from here — open it.</p> : next && (
          <Field label={`Now: ${labels[r.status] ?? r.status} — move to`}><Select value={to} onChange={(e) => setTo(e.target.value)} autoFocus>{next.map((s) => <option key={s} value={s}>{labels[s] ?? s}</option>)}</Select></Field>
        )}
        <div className="flex justify-end gap-2"><Button type="button" variant="secondary" onClick={onClose}>Back</Button><Button type="submit" disabled={!to}>Next</Button></div>
      </form>
    </Modal>
  );
}

function DeleteRow({ r, onClose }: { r: Row; onClose: () => void }) {
  const router = useRouter(); const [pending, start] = useTransition();
  const [reason, setReason] = useState(""); const [err, setErr] = useState<string | null>(null);
  return (
    <Modal title={`Delete ${r.jobNo}?`} onClose={onClose}>
      <form className="flex flex-col gap-3" onSubmit={(e) => { e.preventDefault(); start(async () => { const res = await deleteJobAction({ jobId: r.id, reason }); if (!res.ok) { setErr(res.error.message); return; } toast(`Job ${r.jobNo} deleted`); onClose(); router.refresh(); }); }}>
        <p className="text-[14px]">Only for a job taken in by mistake. It disappears from every list (the audit log keeps it).</p>
        <Field label="Why" required><Input value={reason} onChange={(e) => setReason(e.target.value)} autoFocus /></Field>
        {err && <Alert>{err}</Alert>}
        <div className="flex justify-end gap-2"><Button type="button" variant="secondary" onClick={onClose}>Back</Button><Button type="submit" variant="danger" disabled={pending || reason.trim().length < 2}>{pending ? "Deleting…" : "Delete job"}</Button></div>
      </form>
    </Modal>
  );
}
