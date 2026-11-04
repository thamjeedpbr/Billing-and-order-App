import Link from "next/link";
import { Fragment } from "react";
import { notFound, redirect } from "next/navigation";
import { and, eq } from "drizzle-orm";
import { getDb } from "@/lib/db/client";
import * as s from "@/lib/db/schema";
import { requirePermission, can } from "@/lib/auth/session";
import { getSale } from "@/lib/services/sales";
import { purchaseFormOptions } from "@/lib/services/purchase-options";
import { Badge, Card, LinkButton, RecordHeader } from "@/components/ui";
import { SalePayForm, CancelSaleButton, PrintButton } from "@/components/sales/SaleActions";
import { defaultPrintFormat } from "@/lib/print-sale";
import { ShareInvoiceButton } from "@/components/sales/ShareInvoice";
import { CancelReturnButton } from "@/components/returns/CancelReturnButton";
import { MergeInvoicesButton } from "@/components/sales/MergeInvoices";
import { OtherPcBill } from "@/components/sales/OtherPcBill";
import { billOwner } from "@/lib/services/reviews";
import { finalEditable } from "@/lib/sale-rules";
import { fmt } from "@/components/documents/money";
import { fmtDateTime, fmtDate } from "@/lib/format";

/** What happened to a credit note's value: money handed back, set against this invoice, or left as the customer's credit. */
function returnSummary(r: { grandTotal: string; paidTotal: string; meta: Record<string, unknown> }) {
  const applied = Number((r.meta as { creditApplied?: string })?.creditApplied ?? 0);
  const refunded = Math.max(Number(r.paidTotal) - applied, 0);
  const open = Math.max(Number(r.grandTotal) - applied - refunded, 0);
  const parts: string[] = [];
  if (refunded > 0.005) parts.push(`${refunded.toFixed(2)} refunded`);
  if (applied > 0.005) parts.push(`${applied.toFixed(2)} set against this bill`);
  if (open > 0.005) parts.push(`${open.toFixed(2)} kept as customer credit`);
  return parts.join(" · ") || "credit note";
}

export default async function SaleView({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const session = await requirePermission("sale.view_own");
  const [sale, o] = await Promise.all([getSale(session, Number(id)), purchaseFormOptions(session)]);
  if (!sale) {
    const docId = Number(id);
    if (docId) {
      const db = await getDb();
      const doc = await db.query.documents.findFirst({
        where: and(eq(s.documents.id, docId), eq(s.documents.businessId, session.business!.id)),
        columns: { id: true, type: true },
      });
      if (doc?.type === "sales_order") {
        redirect(`/sales/orders/${doc.id}`);
      }
    }
    notFound();
  }
  const sym = o.sym; const returned = sale.returns.reduce((a, r) => a + Number(r.grandTotal), 0); const due = Number(sale.grandTotal) - Number(sale.paidTotal);
  const payTone = sale.paymentStatus === "paid" ? "green" : sale.paymentStatus === "partial" ? "amber" : "red";
  // made on another PC (docs/18 §7g): only that PC changes it — ask it, or take the bill over
  const owner = sale.status === "final" ? await billOwner((await getDb()).$client, session.business!.id, sale.id) : null;
  const merge = sale.meta as { mergedInto?: { id: number; docNo: string | null }; mergedFrom?: Array<{ id: number; docNo: string | null; docDate: string; grandTotal: string }> } | null;
  return (
    <div>
      <RecordHeader backHref="/sales" title={sale.docNo ?? `Draft #${sale.id}`} meta={<>{sale.customer?.displayName} · {sale.location?.name} · {fmtDateTime(sale.docDate)}</>}
        pills={<>{sale.status === "cancelled" ? <Badge tone="red">{merge?.mergedInto ? "cancelled — merged" : "cancelled"}</Badge> : sale.status === "draft" ? <Badge>draft</Badge> : <Badge tone={payTone}>{sale.paymentStatus}</Badge>}<Badge tone={sale.subType === "pos" ? "blue" : "neutral"}>{sale.subType === "pos" ? "🖥️ Counter sale" : "📄 Detailed bill"}</Badge></>}
        actions={<>
          {sale.status === "final" && <PrintButton id={sale.id} format={defaultPrintFormat(sale)} />}
          {sale.status === "final" && <ShareInvoiceButton inv={{ publicId: sale.publicId, docNo: sale.docNo, customer: sale.customer?.displayName ?? null, mobile: sale.customer?.mobile ?? null, total: sale.grandTotal, due }} sym={sym} businessName={session.business!.name} />}
          {sale.status === "final" && can(session, "sale.return.create") && <LinkButton href={`/sales/${sale.id}/return`}>Return items</LinkButton>}
          {sale.status === "final" && !owner && can(session, "sale.update") && finalEditable(sale, session.business!.transactionEditDays ?? 30) && <LinkButton href={`/sales/${sale.id}/edit`}>Edit invoice</LinkButton>}
          {owner && <OtherPcBill id={sale.id} owner={owner} canAsk={can(session, "sale.update")} canTakeOver={can(session, "sale.take_over")} />}
          {sale.status === "draft" && (
            <>
              <LinkButton href={`/sales/${sale.id}/edit`}>📄 Edit in detail</LinkButton>
              <LinkButton href={`/pos?draftId=${sale.id}`} variant="primary">🖥️ Edit in POS</LinkButton>
            </>
          )}
          {sale.status === "final" && can(session, "sale.merge") && !sale.customer?.isDefault && <MergeInvoicesButton id={sale.id} sym={sym} />}
          {sale.status !== "cancelled" && can(session, "sale.cancel") && <CancelSaleButton id={sale.id} sym={sym} owner={owner} />}
        </>} />
      {merge?.mergedInto && (
        <div className="mb-3 rounded-md border border-[#c9d9f8] bg-brand-soft px-3 py-2 text-[13px] text-accent-2">
          This invoice was merged into <Link href={`/sales/${merge.mergedInto.id}`} className="font-mono font-semibold text-brand hover:underline">{merge.mergedInto.docNo}</Link> — its items and payments are there.
        </div>
      )}
      <div className="grid gap-3 lg:grid-cols-[1fr_340px]">
        <div className="flex flex-col gap-3">
          <div className="overflow-auto rounded-md border border-line bg-white shadow-[var(--shadow)]">
            <table className="dt">
              <thead><tr><th className="w-8 num">#</th><th>Item</th><th className="num">Qty</th><th className="num">Price</th><th className="num">Disc.</th><th>Tax</th><th className="num">Line total</th><th>Batch</th></tr></thead>
              <tbody>{sale.lines.map((r) => (
                <tr key={r.l.id}><td className="num text-ink-soft">{r.l.lineNo}</td>
                  <td><Link href={`/products/${r.l.productId}`} className="font-medium text-brand hover:underline">{r.productName}</Link>{r.variationName !== "DEFAULT" && <span className="text-ink-soft"> - {r.variationName}</span>}<div className="font-mono text-[11px] text-ink-soft">{r.sku}{r.hsn ? ` · HSN ${r.hsn}` : ""}</div>{r.l.note && <div className="mt-0.5 whitespace-pre-wrap text-[12px] text-ink-soft">{r.l.note}</div>}</td>
                  <td className="num">{Number(r.l.quantity)} {r.unit}{Number(r.l.quantityReturned) > 0 && <div className="text-[10.5px] text-ink-soft">−{Number(r.l.quantityReturned)} returned</div>}</td>
                  <td className="num">{fmt(r.l.unitPriceBeforeDiscount, sym)}</td><td className="num text-ink-soft">{Number(r.l.lineDiscountValue) ? `${Number(r.l.lineDiscountValue)}${r.l.lineDiscountType === "percentage" ? "%" : ""}` : "—"}</td>
                  <td className="text-ink-soft">{Number(r.l.taxRate) ? `${Number(r.l.taxRate)}%` : "—"}</td><td className="num font-semibold">{fmt(r.l.lineTotal, sym)}</td><td className="font-mono text-[12px]">{r.l.lotNumber ?? "—"}</td></tr>))}</tbody>
            </table>
          </div>
          {sale.returns.length > 0 && <Card><h2>Returns</h2><ul className="text-[12.5px]">{sale.returns.map((r) => <li key={r.id} className="flex gap-3 py-1"><span className="font-mono font-semibold">{r.docNo}</span><span className="tabular-nums text-ink-soft">{fmtDate(r.docDate)}</span><span className="flex-1">{returnSummary(r)}</span><span className="font-semibold tabular-nums">{fmt(r.grandTotal, sym)}</span>{can(session, "sale.return.delete") && <CancelReturnButton id={r.id} docNo={r.docNo} kind="sale_return" />}</li>)}</ul></Card>}
          {sale.status !== "cancelled" && !!merge?.mergedFrom?.length && <Card><h2>Merged invoices</h2><ul className="text-[12.5px]">{merge.mergedFrom.map((m) => <li key={m.id} className="flex gap-3 py-1"><Link href={`/sales/${m.id}`} className="font-mono font-semibold text-brand hover:underline">{m.docNo}</Link><span className="tabular-nums text-ink-soft">{fmtDateTime(m.docDate)}</span><span className="flex-1" /><span className="font-semibold tabular-nums">{fmt(m.grandTotal, sym)}</span></li>)}</ul></Card>}
          {sale.notes && <Card><h2>Notes</h2><p className="whitespace-pre-wrap text-[13px]">{sale.notes}</p></Card>}
        </div>
        <div className="flex flex-col gap-3">
          <div className="rounded-md border border-line bg-white shadow-[var(--shadow)]">
            <div className="flex h-9 items-center justify-between border-b border-line-soft px-3"><span className="text-[11px] font-semibold uppercase tracking-wider text-ink-soft">Money</span>{sale.status === "final" && <Badge tone={payTone}>{sale.paymentStatus}</Badge>}</div>
            <dl className="grid grid-cols-[1fr_auto] gap-y-1 px-3 py-2 text-[13px]">
              <dt className="text-ink-soft">Subtotal</dt><dd className="text-right tabular-nums">{fmt(sale.subtotal, sym)}</dd>
              {Number(sale.discountAmount) > 0 && <><dt className="text-ink-soft">Discount</dt><dd className="text-right tabular-nums text-accent">−{fmt(sale.discountAmount, sym)}</dd></>}
              <dt className="text-ink-soft">Tax (included)</dt><dd className="text-right tabular-nums">{fmt(sale.taxAmount, sym)}</dd>
              {sale.taxBreakup.map((c) => <Fragment key={c.component + c.rate}><dt className="pl-3 text-[11.5px] text-ink-soft">{c.component} {c.rate}%</dt><dd className="text-right text-[11.5px] tabular-nums text-ink-soft">{fmt(c.amount, sym)}</dd></Fragment>)}
              {Math.abs(Number(sale.roundOff)) >= 0.005 && <><dt className="text-ink-soft">Round off</dt><dd className="text-right tabular-nums">{fmt(sale.roundOff, sym)}</dd></>}
              <dt className="border-t border-line-soft pt-1 font-semibold">Grand total</dt><dd className="border-t border-line-soft pt-1 text-right font-semibold tabular-nums">{fmt(sale.grandTotal, sym)}</dd>
              {returned > 0 && <><dt className="text-ink-soft">Returned</dt><dd className="text-right tabular-nums text-accent">−{fmt(returned, sym)}</dd></>}
              <dt className="text-ink-soft">Paid</dt><dd className="text-right tabular-nums">{fmt(sale.paidTotal, sym)}</dd>
            </dl>
            <div className="flex items-end justify-between border-t border-line bg-zebra px-3 py-2"><span className="text-[12.5px] font-semibold text-ink-soft">{due > 0.005 ? "Balance due" : "Settled"}</span><span className={`text-[22px] font-semibold leading-none tabular-nums ${due > 0.005 ? "text-accent-2" : "text-accent"}`}>{fmt(Math.max(due, 0), sym)}</span></div>
            {sale.status === "final" && can(session, "sale.add_payment") && (
              <div className="p-3">
                <SalePayForm
                  id={sale.id}
                  docNo={sale.docNo}
                  due={due}
                  methods={o.methods}
                  accounts={o.accounts}
                  customer={
                    sale.customer
                      ? {
                          id: sale.customer.id,
                          name: sale.customer.displayName,
                          mobile: sale.customer.mobile,
                          isDefault: sale.customer.isDefault,
                        }
                      : null
                  }
                  sym={sym}
                />
              </div>
            )}
          </div>
          {sale.payments.length > 0 && <Card><h2>Payments</h2><ul className="divide-y divide-line-soft text-[12.5px]">{sale.payments.map((x) => <li key={x.p.id} className="flex items-center gap-2 py-1.5"><span className="tabular-nums text-ink-soft">{fmtDateTime(x.p.paidAt)}</span><span className="flex-1">{x.method}{x.account ? ` · ${x.account}` : ""}{x.p.referenceNo ? ` · ${x.p.referenceNo}` : ""}</span><span className="font-semibold tabular-nums">{fmt(x.amount, sym)}</span></li>)}</ul></Card>}
          <Card><h2>Details</h2><dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-[12.5px]"><dt className="text-ink-soft">Channel / Type</dt><dd className="flex items-center gap-1.5 font-medium"><span>{sale.subType === "pos" ? "🖥️ Counter sale" : "📄 Detailed bill"}</span>{sale.source && sale.source !== sale.subType && <span className="text-[11px] text-ink-soft font-normal">(created via {sale.source === "pos" ? "the counter" : "the detailed bill screen"})</span>}</dd><dt className="text-ink-soft">Customer</dt><dd><Link href={`/contacts/${sale.contactId}`} className="text-brand hover:underline">{sale.customer?.displayName}</Link>{sale.customer?.mobile && sale.customer.mobile !== "0000000000" && ` · ${sale.customer.mobile}`}</dd><dt className="text-ink-soft">Billed by</dt><dd>{sale.createdByName}</dd><dt className="text-ink-soft">Created</dt><dd>{fmtDateTime(sale.createdAt)}</dd></dl></Card>
        </div>
      </div>
    </div>
  );
}
