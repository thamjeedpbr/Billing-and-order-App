"use client";
import { useActionState, useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { saleReturnFormAction } from "@/lib/services/sales";
import { Alert, Button, Checkbox, Field, Input, LinkButton, Select, Textarea } from "@/components/ui";
import { EditorLayout, SideSection } from "@/components/ui/EditorLayout";
import { toast } from "@/components/ui/toast";
import { useConfirm } from "@/components/ui/useConfirm";
import { fmt } from "@/components/documents/money";
import { ReturnUnits } from "@/components/inventory/ReturnUnits";
import { formDataOf, submitLater } from "@/lib/keep-form";
import { returnValue } from "@/lib/return-value";

type Opt = { id: number; name: string };
type Method = Opt & { kind?: string | null; defaultAccountId?: number | null };
export type RetLine = { lineId: number; lineNo: number; name: string; sku: string; unit: string; lot: string | null; sold: string; returned: string; unitPriceInc: string; /** serials sold on the line and not back yet */ units?: string[] };
export function SaleReturnForm({ saleId, docNo, customer, bill, lines: init, methods, accounts, sym, canRefund, paid = null, points = false }: { saleId: number; docNo: string; customer: string; lines: RetLine[]; methods: Method[]; accounts: Opt[]; sym: string; canRefund: boolean;
  /** the bill's items total and bill-level discount: a return gives up its share of that discount (as the server posts it) */
  bill: { subtotal: string; discountAmount: string };
  /** Money the customer actually paid on the bill (not credit notes set against it); null = not known, refund allowed. */
  paid?: number | null;
  /** part of the bill was paid with loyalty points: the same share of a return goes back as points */
  points?: boolean }) {
  const [state, formAction, pending] = useActionState(saleReturnFormAction.bind(null, saleId), null);
  const { ask, confirmDialog } = useConfirm();
  const router = useRouter();
  useEffect(() => { if (state?.ok) { toast(`Credit note ${state.data.docNo ?? ""} posted`); router.push(`/sales/${saleId}`); } }, [state, router, saleId]);
  const err = state && !state.ok ? state.error : null;
  useEffect(() => { if (err && err.code !== "VALIDATION") toast(err.message, "error"); }, [err]);
  const [lines, setLines] = useState(init.map((l) => ({ ...l, qty: "", resalable: true, note: "", serials: [] as string[] })));
  const [refundPick, setRefund] = useState(false);
  // "Credit" is not money — it can't be handed back. The account follows the method (cash → cash drawer) unless changed.
  const moneyMethods = methods.filter((m) => m.kind !== "credit");
  const [methodId, setMethodId] = useState<string>(String(moneyMethods[0]?.id ?? ""));
  const [accountId, setAccountId] = useState<string>(String(moneyMethods[0]?.defaultAccountId ?? ""));
  const pickMethod = (id: string) => { setMethodId(id); setAccountId(String(methods.find((m) => String(m.id) === id)?.defaultAccountId ?? "")); };
  const methodName = methods.find((m) => String(m.id) === methodId)?.name ?? "";
  const accountName = accounts.find((a) => String(a.id) === accountId)?.name ?? "";
  const returning = lines.filter((l) => Number(l.qty) > 0);
  // Money leaving the drawer deserves a last look: what comes back, how it is refunded (or credited).
  // The values are taken when Post is pressed and sent after the answer, so nothing on the form is cleared.
  const confirmPost = (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const fd = formDataOf(e);
    const items = returning.map((l) => `${Number(l.qty)} ${l.unit} ${l.name}${l.resalable ? "" : " (damaged)"}`).join("\n");
    const disc = discShare > 0.005 ? `Items ${fmt(rv.gross, sym)} less ${fmt(discShare, sym)} share of the bill discount.\n` : "";
    const money = disc + (refund ? `Refund ${fmt(total, sym)} in ${methodName}${accountName ? ` from ${accountName}` : ""} to ${customer || "the customer"}.` : `${fmt(total, sym)} is credited against the invoice / the customer's account — no money handed back.`);
    void ask({ title: "Post this return?", message: `${items}\n\n${money}`, confirmLabel: refund ? "Post and refund" : "Post credit note", danger: refund })
      .then((ok) => { if (ok) submitLater(formAction, fd); });
  };
  const set = (i: number, p: Partial<(typeof lines)[number]>) => setLines((ls) => ls.map((l, j) => (j === i ? { ...l, ...p } : l)));
  // what the credit note will be worth: the items less their share of the bill discount, rounded as the server does
  const rv = returnValue(bill, lines);
  const total = rv.value.toNumber(), discShare = rv.billShare.toNumber();
  // a line can't take back more than is left on it; the server checks too, this just says so before Post
  const over = lines.filter((l) => Number(l.qty) > Number(l.sold) - Number(l.returned) + 1e-9);
  // nothing was paid → there is no money to hand back; the credit note reduces what they owe instead
  const refundable = canRefund && (paid == null || paid > 0.005);
  // ticked and still possible (derived, so it switches off by itself when nothing can be refunded)
  const refund = refundable && refundPick;
  const refundCap = paid == null ? null : paid;
  const refundTooBig = refund && refundCap != null && total > refundCap + 0.005;
  return (<>
    <form onSubmit={confirmPost} data-hotkey-form className="contents">
      <EditorLayout backHref={`/sales/${saleId}`} title={`Return — ${docNo}`} subtitle={customer} hints={[["Ctrl+S", "Post"], ["Esc", "Cancel"]]}
        side={<>
          <SideSection title="Credit note"><Field label="Date" required><Input type="date" name="docDate" defaultValue={new Date().toISOString().slice(0, 10)} required /></Field><Field label="Reason / notes"><Textarea name="notes" rows={3} /></Field></SideSection>
          <SideSection title="Refund">
            <Checkbox name="refundNow" label="Refund money now" checked={refund} onChange={(e) => setRefund(e.target.checked)} disabled={!refundable} />
            {canRefund && !refundable && <p className="text-[12px] text-ink-soft">Nothing was paid on this bill, so there is no money to refund.</p>}
            {points && <p className="text-[12px] text-ink-soft">Part of this bill was paid with points. The same share of the return goes back as points, the rest as money.</p>}
            {refundTooBig && <p className="text-[12px] font-medium text-stop">Only {fmt(refundCap ?? 0, sym)} was paid on this bill — the refund can&apos;t be more than that.</p>}
            {refund ? <><Field label="Refund via" required><Select name="paymentMethodId" required value={methodId} onChange={(e) => pickMethod(e.target.value)}>{moneyMethods.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}</Select></Field><Field label="From account" hint="Where the money leaves from"><Select name="accountId" value={accountId} onChange={(e) => setAccountId(e.target.value)}><option value="">—</option>{accounts.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}</Select></Field></> : <p className="text-[12px] text-ink-soft">Otherwise the credit note reduces what the customer owes (or stays as credit on account).</p>}
          </SideSection>
        </>}
        footer={<div className="flex flex-col gap-2">{discShare > 0.005 && <div className="flex flex-col gap-0.5 text-[12.5px] text-ink-soft"><div className="flex justify-between"><span>Items</span><span className="tabular-nums">{fmt(rv.gross, sym)}</span></div><div className="flex justify-between"><span>Share of the bill discount</span><span className="tabular-nums text-accent">−{fmt(discShare, sym)}</span></div></div>}<div className="flex items-end justify-between"><span className="text-[12.5px] font-semibold text-ink-soft">Return value</span><span className="text-[24px] font-semibold leading-none tabular-nums text-brand-2">{fmt(total, sym)}</span></div>
          <div className="grid grid-cols-5 gap-2"><LinkButton href={`/sales/${saleId}`} variant="secondary" hotkey="Esc" data-hotkey="cancel" className="col-span-2">Cancel</LinkButton><Button type="submit" disabled={pending || total <= 0 || over.length > 0 || refundTooBig} hotkey="Ctrl+S" className="col-span-3">{pending ? "Posting…" : "Post return"}</Button></div></div>}>
        {err && <div className="mb-3"><Alert>{err.message}</Alert></div>}
        {over.length > 0 && <div className="mb-3"><Alert>{over.map((l) => `Line ${l.lineNo}: only ${Number(l.sold) - Number(l.returned)} ${l.unit} can be returned`.trim()).join(" · ")}</Alert></div>}
        <div className="overflow-auto rounded-md border border-line bg-white shadow-[var(--shadow)]">
          <table className="dt">
            <thead><tr><th className="w-8 num">#</th><th>Item</th><th>Batch</th><th className="num">Sold</th><th className="num">Already returned</th><th className="w-28 num">Return qty</th><th className="num">Price (inc)</th><th className="num">Value</th><th className="w-36">Back to stock?</th><th className="w-40">Note</th></tr></thead>
            <tbody>{lines.map((l, i) => { const max = Number(l.sold) - Number(l.returned); return (
              <tr key={l.lineId} data-selected={Number(l.qty) > 0}>
                <td className="num text-ink-soft">{l.lineNo}<input type="hidden" name={`lines[${i}].lineId`} value={l.lineId} /></td>
                <td><div className="font-medium">{l.name}</div><div className="font-mono text-[11px] text-ink-soft">{l.sku} · {l.unit}</div><ReturnUnits name={`lines[${i}].serials`} units={l.units ?? []} value={l.serials} qty={Number(l.qty) || 0} onChange={(v) => set(i, { serials: v, qty: v.length ? String(v.length) : l.qty })} /></td>
                <td className="font-mono text-[12px]">{l.lot ?? "—"}</td><td className="num">{Number(l.sold)}</td><td className="num text-ink-soft">{Number(l.returned) || "—"}</td>
                <td><Input name={`lines[${i}].quantity`} value={l.qty} onChange={(e) => set(i, { qty: e.target.value })} className={`h-[28px] !px-1.5 text-right font-semibold tabular-nums ${Number(l.qty) > max ? "!border-stop" : ""}`} inputMode="decimal" placeholder={`≤ ${max}`} disabled={max <= 0} aria-invalid={Number(l.qty) > max || undefined} aria-label={`Return quantity, line ${l.lineNo}`} /></td>
                <td className="num">{fmt(l.unitPriceInc, sym)}</td><td className="num font-semibold">{fmt(Number(l.qty || 0) * Number(l.unitPriceInc), sym)}</td>
                <td><Select name={`lines[${i}].resalable`} value={l.resalable ? "yes" : "no"} onChange={(e) => set(i, { resalable: e.target.value === "yes" })} className="!h-[28px] !px-1"><option value="yes">Yes, resalable</option><option value="no">No — damaged</option></Select></td>
                <td><Input name={`lines[${i}].note`} value={l.note} onChange={(e) => set(i, { note: e.target.value })} className="!h-[28px]" /></td>
              </tr>); })}</tbody>
          </table>
        </div>
      </EditorLayout>
    </form>
    {confirmDialog}
  </>);
}
