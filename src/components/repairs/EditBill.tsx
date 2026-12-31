"use client";
import { useEffect, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import type { RepairJobView } from "@/lib/services/repair";
import { editBillAction, previewBillEditAction } from "@/app/(app)/repairs/actions";
import { Alert, Button, Choice, Field, Input, Select } from "@/components/ui";
import { Modal } from "@/components/ui/Modal";
import { toast } from "@/components/ui/toast";
import { fmt } from "@/components/documents/money";
import { AccountPick } from "@/components/payments/AccountPick";
import { CollectPaymentModal, type PaymentAccountOption, type PaymentMethodOption } from "@/components/payments/CollectPaymentModal";
import { AddLineModal, type NewLine, type RepairPerms } from "./JobView";

type DiscType = "fixed" | "percentage";
type Row = { lineId: number; name: string; kind: "part" | "labour" | "outside"; serials: string[]; quantity: string; unitPrice: string; discountType: DiscType; discountValue: string; cost: string; removed: boolean };
type Added = { key: number; name: string; price: string; line: NewLine };
type Preview = { changed: boolean; was: string; total: string; due: string; over: string; warnings: string[] };
const plain = (v: string | null | undefined) => (Number(v) > 0 ? String(Number(v)) : "");

/** Edit bill (modules/repair.md §After delivery): correct a delivered job's parts, labour, prices and discount. The server works out the new total as you type. */
export function EditBillModal({ v, perms, sym, methods, accounts, onClose }: { v: RepairJobView; perms: RepairPerms; sym: string; methods: PaymentMethodOption[]; accounts: PaymentAccountOption[]; onClose: () => void }) {
  const { job } = v; const router = useRouter(); const [pending, start] = useTransition();
  const [rows, setRows] = useState<Row[]>(() => v.lines.map((l) => ({ lineId: l.lineId, name: l.name, kind: l.kind, serials: l.serials, quantity: String(Number(l.quantity)), unitPrice: String(Number(l.priceBefore)),
    discountType: l.discountType === "percentage" ? "percentage" : "fixed", discountValue: plain(l.discountValue), cost: l.unitCost != null ? String(Number(l.unitCost)) : "", removed: false })));
  const [added, setAdded] = useState<Added[]>([]);
  const [disc, setDisc] = useState<{ type: DiscType; value: string }>({ type: job.discountType === "percentage" ? "percentage" : "fixed", value: plain(job.discountValue) });
  const [note, setNote] = useState("");
  const [adding, setAdding] = useState<null | "part" | "labour" | "outside">(null);
  const [step, setStep] = useState<"edit" | "collect" | "over">("edit");
  const [preview, setPreview] = useState<Preview | null>(null); const [err, setErr] = useState<string | null>(null);
  const [checked, setChecked] = useState(""); // the edit the shown total belongs to
  const set = (id: number, p: Partial<Row>) => setRows((rs) => rs.map((r) => (r.lineId === id ? { ...r, ...p } : r)));

  const payload = {
    jobId: job.id,
    lines: rows.filter((r) => !r.removed).map((r) => ({ lineId: r.lineId, quantity: r.quantity, unitPrice: r.unitPrice,
      ...(perms.discount ? { discountType: Number(r.discountValue) > 0 ? r.discountType : null, discountValue: r.discountValue || 0 } : {}),
      ...(perms.viewCost && r.kind === "outside" && r.cost !== "" ? { cost: r.cost } : {}) })),
    removed: rows.filter((r) => r.removed).map((r) => r.lineId),
    add: added.map((a) => a.line),
    ...(perms.discount ? { discountType: Number(disc.value) > 0 ? disc.type : null, discountValue: disc.value || 0 } : {}),
  };
  const key = JSON.stringify(payload);
  const checking = checked !== key;
  useEffect(() => {
    let stale = false; // typed on meanwhile
    const t = setTimeout(async () => {
      const r = await previewBillEditAction(JSON.parse(key));
      if (stale) return;
      setChecked(key);
      if (r.ok) { setPreview(r.data); setErr(null); } else { setPreview(null); setErr(r.error.message); }
    }, 350);
    return () => { stale = true; clearTimeout(t); };
  }, [key]);

  const save = (more: { payments?: unknown[]; giveBack?: { paymentMethodId: number; accountId: number | null } | null } = {}) => start(async () => {
    setErr(null);
    const r = await editBillAction({ ...payload, note: note || null, ...more } as Parameters<typeof editBillAction>[0]);
    if (!r.ok) { setErr(r.error.message); return; }
    toast(`Bill ${r.data.docNo} changed to ${fmt(r.data.total, sym)}${Number(r.data.refunded) > 0 ? ` — ${fmt(r.data.refunded, sym)} given back` : Number(r.data.kept) > 0 ? ` — ${fmt(r.data.kept, sym)} kept as the customer's advance` : Number(r.data.due) > 0 ? ` — ${fmt(r.data.due, sym)} due` : ""}`);
    onClose(); router.refresh();
  });
  const next = () => { if (!preview) return; if (Number(preview.due) > 0.005) setStep("collect"); else if (Number(preview.over) > 0.005) setStep("over"); else save(); };

  if (step === "collect" && preview) return (
    <CollectPaymentModal title={`Bill ${v.bill?.docNo ?? ""} — collect the rest`} subtitle={`New total ${fmt(preview.total, sym)}, paid ${fmt(v.money.paid, sym)}`} total={preview.due} sym={sym} methods={methods} accounts={accounts}
      customer={v.customer ? { id: v.customer.id, name: v.customer.name, mobile: v.customer.mobile, isDefault: false } : null} canCredit={perms.credit} busy={pending} error={err} confirmLabel="Save bill" onClose={() => setStep("edit")}
      onConfirm={(pays) => save({ payments: pays.filter((p) => Number(p.amount) > 0).map((p) => ({ paymentMethodId: p.paymentMethodId, accountId: p.accountId, amount: Number(p.amount), referenceNo: p.referenceNo || null, tendered: p.tendered ? Number(p.tendered) : null })) })} />
  );
  if (step === "over" && preview) return <OverPaid over={preview.over} total={preview.total} canRefund={perms.refund} sym={sym} methods={methods} accounts={accounts} pending={pending} err={err} onBack={() => setStep("edit")} onSave={(giveBack) => save({ giveBack })} />;

  const discount = (value: string, type: DiscType, on: (p: { value?: string; type?: DiscType }) => void, label: string, off = false) => (
    <div className="flex gap-1">
      <Input type="number" min="0" step="any" value={value} onChange={(e) => on({ value: e.target.value })} disabled={off || !perms.discount} className="!h-[30px] text-right" placeholder="0" aria-label={label} />
      <Select value={type} onChange={(e) => on({ type: e.target.value as DiscType })} disabled={off || !perms.discount} className="!h-[30px] !w-16 shrink-0" aria-label={`${label} type`}><option value="fixed">{sym}</option><option value="percentage">%</option></Select>
    </div>
  );
  return (
    <>
      <Modal title={`Edit bill ${v.bill?.docNo ?? ""} — ${job.jobNo}`} onClose={onClose} width="w-[820px]">
        <div className="flex flex-col gap-3 text-[14px]">
          <p className="text-[13px] text-ink-soft">The bill keeps its number and date, and the job stays delivered. Stock follows the parts you change.</p>
          <div className="overflow-x-auto">
            <table className="dt min-w-[640px]">
              <thead><tr><th>Item</th><th className="w-20 num">Qty</th><th className="w-28 num">Price</th><th className="w-40 num">Discount each</th><th className="w-24" /></tr></thead>
              <tbody>
                {rows.map((r) => {
                  const off = r.removed || !perms.addParts;
                  return (
                    <tr key={r.lineId} className={r.removed ? "opacity-50" : ""}>
                      <td><span className={r.removed ? "line-through" : ""}>{r.name}</span> <span className="text-[11.5px] text-ink-soft">{r.kind === "labour" ? "labour" : r.kind === "outside" ? "outside part" : ""}</span>
                        {r.serials.length > 0 && <div className="font-mono text-[11.5px] text-ink-soft">{r.serials.join(", ")}</div>}
                        {r.kind === "outside" && perms.viewCost && !r.removed && <label className="mt-1 flex items-center gap-1 text-[12px] text-ink-soft">Cost each <Input type="number" min="0" step="any" value={r.cost} onChange={(e) => set(r.lineId, { cost: e.target.value })} disabled={off} className="!h-[26px] !w-24 text-right" /></label>}</td>
                      <td><Input type="number" min="0" step="any" value={r.quantity} onChange={(e) => set(r.lineId, { quantity: e.target.value })} disabled={off || r.serials.length > 0} className="!h-[30px] text-right" aria-label={`Qty of ${r.name}`} /></td>
                      <td><Input type="number" min="0" step="any" value={r.unitPrice} onChange={(e) => set(r.lineId, { unitPrice: e.target.value })} disabled={off || (!perms.editPrice && r.kind === "part")} className="!h-[30px] text-right" aria-label={`Price of ${r.name}`} /></td>
                      <td>{discount(r.discountValue, r.discountType, (p) => set(r.lineId, { ...(p.value !== undefined ? { discountValue: p.value } : {}), ...(p.type ? { discountType: p.type } : {}) }), `Discount on ${r.name}`, off)}</td>
                      <td className="text-right">{perms.removeParts && <Button variant="ghost" className={`!h-7 ${r.removed ? "" : "!text-red-700"}`} onClick={() => set(r.lineId, { removed: !r.removed })}>{r.removed ? "Undo" : "Remove"}</Button>}</td>
                    </tr>
                  );
                })}
                {added.map((a) => (
                  <tr key={`n${a.key}`}>
                    <td>{a.name} <span className="text-[11.5px] font-medium text-brand">new</span></td>
                    <td className="num">{Number(a.line.quantity)}</td><td className="num">{fmt(a.price, sym)}</td>
                    <td className="num">{Number(a.line.discountValue) > 0 ? (a.line.discountType === "percentage" ? `${Number(a.line.discountValue)}%` : fmt(Number(a.line.discountValue), sym)) : "—"}</td>
                    <td className="text-right"><Button variant="ghost" className="!h-7 !text-red-700" onClick={() => setAdded(added.filter((x) => x.key !== a.key))}>Remove</Button></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {perms.addParts && <div className="flex flex-wrap gap-2"><Button variant="secondary" onClick={() => setAdding("part")}>+ Part</Button><Button variant="secondary" onClick={() => setAdding("outside")}>+ Outside part</Button><Button variant="secondary" onClick={() => setAdding("labour")}>+ Labour</Button></div>}
          <div className="grid grid-cols-2 gap-3 max-sm:grid-cols-1">
            <Field label="Job discount">{discount(disc.value, disc.type, (p) => setDisc({ value: p.value ?? disc.value, type: p.type ?? disc.type }), "Job discount")}</Field>
            <Field label="Why (optional)"><Input value={note} maxLength={300} onChange={(e) => setNote(e.target.value)} placeholder="Shown in the job's timeline" /></Field>
          </div>
          <div className="flex flex-col gap-1 border-t border-line-soft pt-2">
            <div className="flex justify-between text-ink-soft"><span>Bill now</span><span className="tabular-nums">{fmt(v.money.total, sym)}</span></div>
            <div className="flex justify-between text-ink-soft"><span>Paid</span><span className="tabular-nums">{fmt(v.money.paid, sym)}</span></div>
            <div className="flex items-baseline justify-between"><span className="font-semibold">New total</span><span className={`text-[20px] font-semibold tabular-nums ${checking ? "opacity-50" : ""}`}>{preview ? fmt(preview.total, sym) : "—"}</span></div>
            {preview && Number(preview.due) > 0.005 && <div className="flex justify-between text-accent-2"><span>To collect</span><span className="tabular-nums">{fmt(preview.due, sym)}</span></div>}
            {preview && Number(preview.over) > 0.005 && <div className="flex justify-between text-accent-2"><span>Paid too much</span><span className="tabular-nums">{fmt(preview.over, sym)}</span></div>}
          </div>
          {preview?.warnings.map((w) => <Alert key={w} tone="info">{w}</Alert>)}
          {err && <Alert>{err}</Alert>}
          <div className="flex justify-end gap-2"><Button variant="secondary" onClick={onClose}>Back</Button><Button disabled={pending || checking || !preview?.changed} onClick={next}>{pending ? "Saving…" : "Save bill"}</Button></div>
        </div>
      </Modal>
      {adding && <AddLineModal v={v} kind={adding} perms={perms} sym={sym} onClose={() => setAdding(null)} onAdd={(line, name, price) => { setAdded([...added, { key: Math.max(0, ...added.map((a) => a.key)) + 1, name, price, line }]); setAdding(null); }} />}
    </>
  );
}

/** The new total is below what was paid: keep the difference for the customer, or hand it back now. */
function OverPaid({ over, total, canRefund, sym, methods, accounts, pending, err, onBack, onSave }: { over: string; total: string; canRefund: boolean; sym: string; methods: PaymentMethodOption[]; accounts: PaymentAccountOption[]; pending: boolean; err: string | null; onBack: () => void; onSave: (giveBack: { paymentMethodId: number; accountId: number | null } | null) => void }) {
  const cash = methods.filter((m) => m.kind !== "credit" && m.code !== "credit");
  const [back, setBack] = useState(false);
  const [methodId, setMethodId] = useState(String(cash[0]?.id ?? "")); const [accountId, setAccountId] = useState<number | null>(null);
  return (
    <Modal title={`${fmt(over, sym)} was paid too much`} onClose={onBack}>
      <div className="flex flex-col gap-3 text-[14px]">
        <p>The new total is {fmt(total, sym)}. What happens to the extra {fmt(over, sym)}?</p>
        <div className="grid grid-cols-2 gap-2"><Choice on={!back} onClick={() => setBack(false)}>Keep as advance</Choice>{canRefund && <Choice on={back} onClick={() => setBack(true)}>Give back now</Choice>}</div>
        {back && <>
          <Field label="Paid back by"><div className="flex flex-wrap gap-1.5">{cash.map((m) => <Choice key={m.id} on={String(m.id) === methodId} onClick={() => { setMethodId(String(m.id)); setAccountId(null); }}>{m.name}</Choice>)}</div></Field>
          <AccountPick methods={cash} accounts={accounts} methodId={Number(methodId) || null} value={accountId} onChange={setAccountId} label="From account" />
        </>}
        {err && <Alert>{err}</Alert>}
        <div className="flex justify-end gap-2"><Button variant="secondary" onClick={onBack}>Back</Button><Button disabled={pending || (back && !methodId)} onClick={() => onSave(back ? { paymentMethodId: Number(methodId), accountId } : null)}>{pending ? "Saving…" : "Save bill"}</Button></div>
      </div>
    </Modal>
  );
}
