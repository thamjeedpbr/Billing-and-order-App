"use client";
import { keepFields } from "@/lib/keep-form";
import { useActionState, useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { purchaseReturnFormAction } from "@/lib/services/purchases";
import { Alert, Button, Checkbox, Field, Input, LinkButton, Select, Textarea } from "@/components/ui";
import { EditorLayout, SideSection } from "@/components/ui/EditorLayout";
import { toast } from "@/components/ui/toast";
import { fmt } from "@/components/documents/money";
import { ReturnUnits } from "@/components/inventory/ReturnUnits";
import { returnValue } from "@/lib/return-value";

type Opt = { id: number; name: string };
export type ReturnLine = { lineId: number; lineNo: number; name: string; sku: string; unit: string; lot: string | null; received: string; returned: string; unitPriceInc: string; /** serials received on the line, still in stock */ units?: string[] };
export function PurchaseReturnForm({ purchaseId, docNo, supplier, bill, lines: init, methods, accounts, sym }: { purchaseId: number; docNo: string; supplier: string; lines: ReturnLine[]; methods: Opt[]; accounts: Opt[]; sym: string;
  /** the purchase's items total and bill-level discount: a return gives up its share of that discount (as the server posts it) */
  bill: { subtotal: string; discountAmount: string } }) {
  const [state, formAction, pending] = useActionState(purchaseReturnFormAction.bind(null, purchaseId), null);
  const router = useRouter();
  useEffect(() => { if (state?.ok) { toast(`Return ${state.data.docNo ?? ""} posted — stock removed`); router.push(`/purchases/${purchaseId}`); } }, [state, router, purchaseId]);
  const err = state && !state.ok ? state.error : null;
  useEffect(() => { if (err && err.code !== "VALIDATION") toast(err.message, "error"); }, [err]);
  const [lines, setLines] = useState(init.map((l) => ({ ...l, qty: "", note: "", serials: [] as string[] })));
  const [refund, setRefund] = useState(false);
  const set = (i: number, p: Partial<(typeof lines)[number]>) => setLines((ls) => ls.map((l, j) => (j === i ? { ...l, ...p } : l)));
  // what the debit note will be worth: the items less their share of the purchase discount, rounded as the server does
  const rv = returnValue(bill, lines);
  const total = rv.value.toNumber(), discShare = rv.billShare.toNumber();
  return (
    <form onSubmit={keepFields(formAction)} data-hotkey-form className="contents">
      <EditorLayout backHref={`/purchases/${purchaseId}`} title={`Return to supplier — ${docNo}`} subtitle={supplier} hints={[["Ctrl+S", "Post"], ["Esc", "Cancel"]]}
        side={<>
          <SideSection title="Debit note"><div className="grid grid-cols-2 gap-2"><Field label="Date" required><Input type="date" name="docDate" defaultValue={new Date().toISOString().slice(0, 10)} required /></Field><Field label="Supplier's credit note no."><Input name="referenceNo" /></Field></div><Field label="Reason / notes"><Textarea name="notes" rows={3} /></Field></SideSection>
          <SideSection title="Refund">
            <Checkbox name="refundNow" label="Supplier refunded the money now" checked={refund} onChange={(e) => setRefund(e.target.checked)} />
            {refund ? <><Field label="Received via" required><Select name="paymentMethodId" required>{methods.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}</Select></Field><Field label="Into account"><Select name="accountId"><option value="">—</option>{accounts.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}</Select></Field></> : <p className="text-[12px] text-ink-soft">Otherwise the debit note reduces what you owe this supplier.</p>}
          </SideSection>
        </>}
        footer={<div className="flex flex-col gap-2">{discShare > 0.005 && <div className="flex flex-col gap-0.5 text-[12.5px] text-ink-soft"><div className="flex justify-between"><span>Items</span><span className="tabular-nums">{fmt(rv.gross, sym)}</span></div><div className="flex justify-between"><span>Share of the purchase discount</span><span className="tabular-nums text-accent">−{fmt(discShare, sym)}</span></div></div>}<div className="flex items-end justify-between"><span className="text-[12.5px] font-semibold text-ink-soft">Return value (inc. tax)</span><span className="text-[24px] font-semibold leading-none tabular-nums text-brand-2">{fmt(total, sym)}</span></div>
          <div className="grid grid-cols-5 gap-2"><LinkButton href={`/purchases/${purchaseId}`} variant="secondary" hotkey="Esc" data-hotkey="cancel" className="col-span-2">Cancel</LinkButton><Button type="submit" disabled={pending || total <= 0} hotkey="Ctrl+S" className="col-span-3">{pending ? "Posting…" : "Post return"}</Button></div></div>}>
        {err && <div className="mb-3"><Alert>{err.message}</Alert></div>}
        <div className="overflow-auto rounded-md border border-line bg-white shadow-[var(--shadow)]">
          <table className="dt">
            <thead><tr><th className="w-8 num">#</th><th>Item</th><th>Batch</th><th className="num">Received</th><th className="num">Already returned</th><th className="w-28 num">Return qty</th><th className="num">Unit price (inc)</th><th className="num">Value</th><th className="w-48">Note</th></tr></thead>
            <tbody>{lines.map((l, i) => { const max = Number(l.received) - Number(l.returned); return (
              <tr key={l.lineId} data-selected={Number(l.qty) > 0}>
                <td className="num text-ink-soft">{l.lineNo}<input type="hidden" name={`lines[${i}].lineId`} value={l.lineId} /></td>
                <td><div className="font-medium">{l.name}</div><div className="font-mono text-[11px] text-ink-soft">{l.sku} · {l.unit}</div><ReturnUnits name={`lines[${i}].serials`} units={l.units ?? []} value={l.serials} qty={Number(l.qty) || 0} onChange={(v) => set(i, { serials: v, qty: v.length ? String(v.length) : l.qty })} /></td>
                <td className="font-mono text-[12px]">{l.lot ?? "—"}</td><td className="num">{Number(l.received)}</td><td className="num text-ink-soft">{Number(l.returned) || "—"}</td>
                <td><Input name={`lines[${i}].quantity`} value={l.qty} onChange={(e) => set(i, { qty: e.target.value })} className="h-[28px] !px-1.5 text-right font-semibold tabular-nums" inputMode="decimal" placeholder={`≤ ${max}`} disabled={max <= 0} /></td>
                <td className="num">{fmt(l.unitPriceInc, sym)}</td><td className="num font-semibold">{fmt(Number(l.qty || 0) * Number(l.unitPriceInc), sym)}</td>
                <td><Input name={`lines[${i}].note`} value={l.note} onChange={(e) => set(i, { note: e.target.value })} className="!h-[28px]" /></td>
              </tr>); })}</tbody>
          </table>
        </div>
      </EditorLayout>
    </form>
  );
}
