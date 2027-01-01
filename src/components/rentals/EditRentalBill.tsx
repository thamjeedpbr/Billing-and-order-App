"use client";
import { useEffect, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { editRentalBillAction, previewRentalBillEditAction } from "@/app/(app)/rentals/actions";
import { Alert, Button, Checkbox, Field, Input, Select } from "@/components/ui";
import { Modal } from "@/components/ui/Modal";
import { toast } from "@/components/ui/toast";
import { fmt } from "@/components/documents/money";
import { OverPaid } from "@/components/payments/OverPaid";
import { CollectPaymentModal, type PaymentAccountOption, type PaymentMethodOption } from "@/components/payments/CollectPaymentModal";

type DiscType = "fixed" | "percentage";
export type RentalBill = {
  docNo: string | null; total: string; paid: string; discountType: DiscType | null; discountValue: string;
  customer: { id: number; name: string; mobile: string | null } | null;
  lines: Array<{ id: number; name: string; serial: string | null; rent: string; /** already on interim bills */ billedRent: string; lateFee: string; damage: string }>;
  /** add-ons that came back damaged or missing */
  addons: Array<{ id: number; name: string; charge: string }>;
};
type Perms = { editPrice: boolean; waiveLateFee: boolean; chargeDamage: boolean; discount: boolean; credit: boolean; depositRefund: boolean; payRefund: boolean };
type Preview = NonNullable<Extract<Awaited<ReturnType<typeof previewRentalBillEditAction>>, { ok: true }>["data"]>;
const plain = (v: string | null | undefined) => (Number(v) > 0 ? String(Number(v)) : "");

/** Edit bill (modules/rental.md §Edit bill): correct a billed rental's rent, late fees, damage and discount. The server works out the new total as you type. */
export function EditRentalBill({ id, rentNo, bill, can, methods, accounts, sym, onClose }: { id: number; rentNo: string; bill: RentalBill; can: Perms; methods: PaymentMethodOption[]; accounts: PaymentAccountOption[]; sym: string; onClose: () => void }) {
  const router = useRouter(); const [pending, start] = useTransition();
  const [rows, setRows] = useState(() => bill.lines.map((l) => ({ ...l, rent: String(Number(l.rent)), lateFee: plain(l.lateFee), damage: plain(l.damage) })));
  const [addons, setAddons] = useState(() => bill.addons.map((a) => ({ ...a, charge: plain(a.charge) })));
  const [disc, setDisc] = useState<{ type: DiscType; value: string }>({ type: bill.discountType ?? "fixed", value: plain(bill.discountValue) });
  const [useDeposit, setUseDeposit] = useState(true); const [useAdvance, setUseAdvance] = useState(true);
  const [note, setNote] = useState("");
  const [preview, setPreview] = useState<Preview | null>(null); const [err, setErr] = useState<string | null>(null); const [checked, setChecked] = useState("");
  const [step, setStep] = useState<"edit" | "collect" | "over">("edit");
  const set = (lineId: number, p: Partial<(typeof rows)[number]>) => setRows((x) => x.map((r) => (r.id === lineId ? { ...r, ...p } : r)));

  const payload = {
    id, useDeposit, useAdvance,
    lines: rows.map((r) => ({ lineId: r.id, rent: r.rent || 0, lateFee: r.lateFee || 0, damage: r.damage || 0 })),
    addons: addons.map((a) => ({ id: a.id, charge: a.charge || 0 })),
    discount: can.discount ? { type: disc.type, value: disc.value || 0 } : null,
  };
  const key = JSON.stringify(payload);
  const checking = checked !== key;
  useEffect(() => {
    let stale = false; // typed on meanwhile
    const t = setTimeout(async () => {
      const r = await previewRentalBillEditAction(JSON.parse(key));
      if (stale) return;
      setChecked(key);
      if (r.ok) { setPreview(r.data); setErr(null); } else { setPreview(null); setErr(r.error.message); }
    }, 350);
    return () => { stale = true; clearTimeout(t); };
  }, [key]);

  const save = (more: { payments?: unknown[]; giveBack?: { paymentMethodId: number; accountId: number | null } | null } = {}) => start(async () => {
    setErr(null);
    const r = await editRentalBillAction({ ...payload, note, ...more } as Parameters<typeof editRentalBillAction>[0]);
    if (!r.ok) { setErr(r.error.message); return; }
    const d = r.data;
    const bits = [Number(d.refunded) > 0 && `${fmt(d.refunded, sym)} given back`, Number(d.depositHeld) > 0 && `${fmt(d.depositHeld, sym)} back to the deposit`, Number(d.kept) > 0 && `${fmt(d.kept, sym)} kept as the customer's advance`, Number(d.due) > 0 && `${fmt(d.due, sym)} due`].filter(Boolean);
    toast(`Bill ${d.docNo} changed to ${fmt(d.total, sym)}${bits.length ? ` — ${bits.join(", ")}` : ""}`);
    onClose(); router.refresh();
  });
  const next = () => { if (!preview) return; if (Number(preview.due) > 0.005) setStep("collect"); else if (Number(preview.over) > 0.005) setStep("over"); else save(); };

  if (step === "collect" && preview) return (
    <CollectPaymentModal title={`Bill ${bill.docNo ?? ""} — collect the rest`} subtitle={[`New total ${fmt(preview.total, sym)}`, `paid ${fmt(preview.paid, sym)}`, Number(preview.fromAdvance) > 0 && `advance ${fmt(preview.fromAdvance, sym)}`, Number(preview.fromDeposit) > 0 && `deposit ${fmt(preview.fromDeposit, sym)}`].filter(Boolean).join(", ")} total={preview.due} sym={sym} methods={methods} accounts={accounts}
      customer={bill.customer ? { ...bill.customer, isDefault: false } : null} canCredit={can.credit} busy={pending} error={err} confirmLabel="Save bill" onClose={() => setStep("edit")}
      onConfirm={(pays) => save({ payments: pays.filter((p) => Number(p.amount) > 0).map((p) => ({ paymentMethodId: p.paymentMethodId, accountId: p.accountId, amount: Number(p.amount), referenceNo: p.referenceNo || null, tendered: p.tendered ? Number(p.tendered) : null })) })} />
  );
  if (step === "over" && preview) {
    const dep = Number(preview.overDeposit) > 0.005, adv = Number(preview.overAdvance) > 0.005;
    return <OverPaid over={preview.over} total={preview.total} keep={dep ? (adv ? "Keep it for now" : "Keep as deposit") : "Keep as advance"}
      detail={dep ? `${fmt(preview.overDeposit, sym)} came from the deposit and is held again if you keep it${adv ? `; ${fmt(preview.overAdvance, sym)} becomes the customer's advance` : ""}.` : null}
      canRefund={(!dep || can.depositRefund) && (!adv || can.payRefund)} sym={sym} methods={methods} accounts={accounts} pending={pending} err={err} onBack={() => setStep("edit")} onSave={(giveBack) => save({ giveBack })} />;
  }

  const cell = (value: string, on: (v: string) => void, label: string, allowed: boolean) =>
    <Input type="number" min="0" step="any" value={value} onChange={(e) => on(e.target.value)} disabled={!allowed} placeholder="0" className="!h-[30px] min-w-20 text-right" aria-label={label} />;
  return (
    <Modal title={`Edit bill ${bill.docNo ?? ""} — ${rentNo}`} onClose={onClose} width="w-[820px]">
      <div className="flex flex-col gap-3 text-[13.5px]">
        <div className="overflow-x-auto rounded-md border border-line">
          <table className="dt">
            <thead><tr><th>Item</th><th className="!text-right">Rent</th><th className="!text-right">Late fee</th><th className="!text-right">Damage / loss</th></tr></thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.id}>
                  <td>{r.name}{r.serial && <span className="ml-1 font-mono text-[11.5px] text-ink-soft">{r.serial}</span>}{Number(r.billedRent) > 0 && <div className="text-[11.5px] text-ink-soft">{fmt(r.billedRent, sym)} of the rent is on interim bills</div>}</td>
                  <td>{cell(r.rent, (v) => set(r.id, { rent: v }), `Rent of ${r.name}`, can.editPrice)}</td>
                  <td>{cell(r.lateFee, (v) => set(r.id, { lateFee: v }), `Late fee of ${r.name}`, can.waiveLateFee)}</td>
                  <td>{cell(r.damage, (v) => set(r.id, { damage: v }), `Damage charge of ${r.name}`, can.chargeDamage)}</td>
                </tr>))}
              {addons.map((a) => (
                <tr key={`a${a.id}`}><td>{a.name} <span className="text-[11.5px] text-ink-soft">add-on</span></td><td /><td />
                  <td>{cell(a.charge, (v) => setAddons((x) => x.map((y) => (y.id === a.id ? { ...y, charge: v } : y))), `Damage charge of ${a.name}`, can.chargeDamage)}</td></tr>))}
            </tbody>
          </table>
        </div>
        <div className="grid grid-cols-2 gap-3 max-sm:grid-cols-1">
          <Field label="Discount on the rental"><div className="flex gap-1">
            <Input type="number" min="0" step="any" value={disc.value} onChange={(e) => setDisc({ ...disc, value: e.target.value })} disabled={!can.discount} placeholder="0" className="text-right" aria-label="Discount" />
            <Select value={disc.type} onChange={(e) => setDisc({ ...disc, type: e.target.value as DiscType })} disabled={!can.discount} className="!w-20 shrink-0" aria-label="Discount type"><option value="fixed">{sym}</option><option value="percentage">%</option></Select>
          </div></Field>
          <Field label="Why" required><Input value={note} maxLength={300} onChange={(e) => setNote(e.target.value)} placeholder="Shown on the rental's timeline" /></Field>
        </div>
        <div className="flex flex-col gap-1 border-t border-line-soft pt-2">
          <div className="flex justify-between text-ink-soft"><span>Bill now</span><span className="tabular-nums">{fmt(bill.total, sym)}</span></div>
          <div className="flex justify-between text-ink-soft"><span>Paid</span><span className="tabular-nums">{fmt(bill.paid, sym)}</span></div>
          <div className="flex items-baseline justify-between"><span className="font-semibold">New total</span><span className={`text-[20px] font-semibold tabular-nums ${checking ? "opacity-50" : ""}`}>{preview ? fmt(preview.total, sym) : "—"}</span></div>
          {preview && Number(preview.short) > 0.005 && Number(preview.advance) > 0.005 && <Checkbox label={`Use the customer's advance (${fmt(preview.advance, sym)} available)`} checked={useAdvance} onChange={(e) => setUseAdvance(e.target.checked)} />}
          {preview && Number(preview.short) > 0.005 && Number(preview.deposit) > 0.005 && <Checkbox label={`Use the deposit held (${fmt(preview.deposit, sym)})`} checked={useDeposit} onChange={(e) => setUseDeposit(e.target.checked)} />}
          {preview && Number(preview.due) > 0.005 && <div className="flex justify-between text-accent-2"><span>To collect</span><span className="tabular-nums">{fmt(preview.due, sym)}</span></div>}
          {preview && Number(preview.over) > 0.005 && <div className="flex justify-between text-accent-2"><span>Paid too much</span><span className="tabular-nums">{fmt(preview.over, sym)}</span></div>}
        </div>
        {err && <Alert>{err}</Alert>}
        <div className="flex justify-end gap-2"><Button variant="secondary" onClick={onClose}>Back</Button><Button disabled={pending || checking || !preview?.changed || !note.trim()} onClick={next}>{pending ? "Saving…" : "Save bill"}</Button></div>
      </div>
    </Modal>
  );
}
