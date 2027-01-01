"use client";
import { payChoices } from "@/lib/payments/branch-accounts";
import { useEffect, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { deleteJobAction, jobMovesAction, takeAdvanceAction } from "@/app/(app)/repairs/actions";
import { MoreMenu, type MenuItem } from "@/components/ui/RowMenu";
import { Alert, Badge, Button, Field, Input, Select } from "@/components/ui";
import { PhoneCard } from "@/components/ui/PhoneCard";
import { RowActions, type RowAction } from "@/components/ui/RowActions";
import { SalePaySheet } from "@/components/sales/SaleActions";
import { RepairStatusPill } from "./status";
import { Modal } from "@/components/ui/Modal";
import { toast } from "@/components/ui/toast";
import { CollectPaymentModal, type PaymentAccountOption, type PaymentMethodOption } from "@/components/payments/CollectPaymentModal";
import { StatusModal } from "./JobWarranty";
import { TransferDialog, TransferTick, useTransferBranches } from "./RepairTransfer";

type Row = { id: number; jobNo: string; locationId: number; status: string; customer: string; isInternal: boolean; open: boolean; deletable: boolean; contactId: number; mobile: string;
  /** what the customer still owes on the delivered job's bill */ bill: { id: number; no: string | null; due: number } | null };
export type RowMenuPerms = { advance: boolean; changeStatus: boolean; print: boolean; update: boolean; delete: boolean; backdate: boolean; photo: boolean; /** money on a delivered job's bill (sale.add_payment) */ collect: boolean; deliver: boolean; share: boolean };
type Props = { r: Row; perms: RowMenuPerms; labels: Record<string, string>; sym: string; methods: PaymentMethodOption[]; accounts: PaymentAccountOption[] };

/** A job's row actions, most used first, and the dialogs they open — each only with its permission. */
function useRepairActions({ r, perms, labels, sym, methods: allMethods, accounts: allAccounts }: Props) {
  const { methods, accounts } = payChoices(allMethods, allAccounts, r.locationId);
  const router = useRouter(); const [pending, start] = useTransition();
  const [modal, setModal] = useState<null | "advance" | "pay" | "status" | "transfer" | "delete">(null);
  const branches = useTransferBranches();
  const open = (path: string) => window.open(`/repairs/${r.id}/${path}`, "_blank", "noopener");
  const items: RowAction[] = [{ kind: "link", icon: "eye", title: "Open", short: "View", href: `/repairs/${r.id}` }];
  if (r.bill && r.bill.due > 0.005 && perms.collect) items.push({ kind: "button", icon: "coins", title: "Take payment", short: "Pay", tone: "green", onClick: () => setModal("pay") });
  else if (r.open && !r.isInternal && perms.advance) items.push({ kind: "button", icon: "coins", title: "Take advance", short: "Pay", tone: "green", onClick: () => setModal("advance") });
  if (r.open && perms.changeStatus) items.push({ kind: "button", icon: "adjust", title: "Change status", short: "Status", onClick: () => setModal("status") });
  if (perms.share && !r.isInternal && r.mobile) items.push({ kind: "link", icon: "whatsapp", title: "WhatsApp", href: `/repairs/${r.id}?do=whatsapp` });
  if (r.open && perms.update) items.push({ kind: "link", icon: "pencil", title: "Edit", href: `/repairs/${r.id}/edit` });
  if (r.open && perms.deliver && !r.isInternal && r.status !== "waiting_approval") items.push({ kind: "link", icon: "check", title: "Deliver", href: `/repairs/${r.id}?do=deliver` });
  if (perms.print) items.push({ kind: "button", icon: "print", title: "Job card", onClick: () => open("card") }, { kind: "button", icon: "tag", title: "Sticker", onClick: () => open("sticker") });
  if (!r.open && !r.isInternal && perms.print && r.status === "delivered") items.push({ kind: "button", icon: "receipt", title: "Delivery receipt", short: "Receipt", onClick: () => open("receipt") });
  if (r.open && !r.isInternal && branches.length > 0) items.push({ kind: "button", icon: "transfer", title: "Transfer to another branch", onClick: () => setModal("transfer") });
  if (r.deletable && perms.delete) items.push({ kind: "button", icon: "trash", title: "Delete", tone: "red", onClick: () => setModal("delete") });
  const modals = (<>
    {modal === "advance" && <CollectPaymentModal title={`Advance — ${r.jobNo}`} subtitle={r.customer} total="0.00" openAmount="Advance" sym={sym} methods={methods} accounts={accounts} canCredit={false} allowPartial allowAdvance busy={pending} confirmLabel="Take advance"
      onClose={() => setModal(null)}
      onConfirm={(pays) => start(async () => {
        const res = await takeAdvanceAction({ jobId: r.id, payments: pays.filter((p) => Number(p.amount) > 0).map((p) => ({ paymentMethodId: p.paymentMethodId, accountId: p.accountId, amount: Number(p.amount), referenceNo: p.referenceNo || null, tendered: null })) });
        if (!res.ok) { toast(res.error.message, "error"); return; }
        toast("Advance taken"); setModal(null); router.refresh();
      })} />}
    {modal === "pay" && r.bill && <SalePaySheet id={r.bill.id} docNo={r.bill.no} due={r.bill.due} methods={methods} accounts={accounts} sym={sym} customer={{ id: r.contactId, name: r.customer, mobile: r.mobile }} onClose={() => setModal(null)} onDone={() => { setModal(null); router.refresh(); }} />}
    {modal === "status" && <PickStatus r={r} labels={labels} perms={perms} onClose={() => setModal(null)} />}
    {modal === "transfer" && <TransferDialog jobs={[r]} branches={branches} onClose={() => setModal(null)} />}
    {modal === "delete" && <DeleteRow r={r} onClose={() => setModal(null)} />}
  </>);
  return { items, modals };
}

/** On the row itself; everything else is under "···". */
const ON_ROW = new Set(["Open", "Edit", "Change status", "Take payment", "Take advance", "WhatsApp"]);
/** The repairs list row's buttons: the everyday ones as icons (Quikpair's desktop list), the rest in the "···" menu. */
export function RepairRowMenu(p: Props) {
  const { items, modals } = useRepairActions(p);
  const title = (a: RowAction) => a.title;
  return <><span className="flex items-center justify-end gap-1"><RowActions items={items.filter((a) => ON_ROW.has(title(a)))} /><MoreMenu items={items.filter((a) => !ON_ROW.has(title(a))).flatMap((a): MenuItem[] => a.kind === "link" ? [{ label: a.title, icon: a.icon, href: a.href }] : a.kind === "button" ? [{ label: a.title, icon: a.icon, onClick: a.onClick, danger: a.tone === "red" }] : [])} /></span>{modals}</>;
}

/** Phones: a job as a card (docs/24 §4) with View · Pay · Status · WhatsApp · More on one line. */
export function RepairCard({ r, ...p }: Omit<Props, "r"> & { r: Row & { device: string; imei: string | null; batchNo: string | null; problems: string; date: string; promised: string | null; overdue: boolean; technician: string | null; /** when the shop has several */ branch: string | null; total: string | null; due: string | null; warranty: string | null; resolved: boolean | null; business: string | null; discount: string | null; rating: number | null; paid: { label: string; warn: boolean } | null } }) {
  const { items, modals } = useRepairActions({ r, ...p });
  return (<>
    <PhoneCard lead={<TransferTick id={r.id} jobNo={r.jobNo} className="-my-2 -ml-3 -mr-3 h-11 w-11 shrink-0" />} name={r.customer} no={<><span className="font-semibold text-accent">{r.jobNo}</span> · {r.date}</>} amount={r.total} due={r.due ? `Due ${r.due}` : undefined}
      lines={[r.business, r.device, r.imei ? <span key="i" className="font-mono text-[13px]">{r.imei}</span> : null, r.promised ? <span key="p" className={r.overdue ? "font-semibold text-stop" : ""}>Promised {r.promised}</span> : null, r.technician ? `With ${r.technician}` : null, r.branch, r.discount ? `Discount ${r.discount}` : null]}
      note={r.problems || undefined}
      pills={<><RepairStatusPill status={r.status} labels={p.labels} />{r.batchNo && <Badge>batch {r.batchNo}</Badge>}{r.warranty && <Badge tone="blue">{r.warranty}</Badge>}{r.isInternal && <Badge>Refurbish</Badge>}{r.paid && <Badge tone={r.paid.warn ? "red" : "blue"}>{r.paid.label}</Badge>}{r.resolved === true && <Badge tone="blue">✓ Resolved</Badge>}{r.resolved === false && <Badge tone="red">Not resolved</Badge>}{r.rating && <Badge>★ {r.rating}</Badge>}</>}
      acts={items} />
    {modals}
  </>);
}

/** Change status from the list: where the job may go (same map as the job page), then the usual status dialog. */
function PickStatus({ r, labels, perms, onClose }: { r: Row; labels: Record<string, string>; perms: RowMenuPerms; onClose: () => void }) {
  const router = useRouter(); const [next, setNext] = useState<string[] | null>(null); const [to, setTo] = useState(""); const [go, setGo] = useState(false); const [err, setErr] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    void jobMovesAction({ jobId: r.id }).then((res) => {
      if (!live) return;
      if (!res.ok) { setErr(res.error.message); return; }
      const n = res.data.next.filter((s) => s !== "waiting_approval"); setNext(n); setTo(n[0] ?? "");
    });
    return () => { live = false; };
  }, [r.id]);
  if (go && to) return <StatusModal v={{ job: { id: r.id, jobNo: r.jobNo } }} to={to} label={labels[to] ?? to} canBackdate={perms.backdate} canPhoto={perms.photo} canPrint={perms.print} canSay={perms.share && !r.isInternal} onClose={onClose}
    onDone={(then) => { if (then === "whatsapp") router.push(`/repairs/${r.id}?do=whatsapp`); }} />;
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
