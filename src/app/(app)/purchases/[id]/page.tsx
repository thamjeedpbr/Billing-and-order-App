import Link from "next/link";
import { Fragment } from "react";
import { notFound } from "next/navigation";
import { requirePermission, can } from "@/lib/auth/session";
import { getPurchase, purchaseReturns } from "@/lib/services/purchases";
import { purchaseFormOptions } from "@/lib/services/purchase-options";
import { Badge, Card, LinkButton, RecordHeader } from "@/components/ui";
import { PurchasePaymentForm, DeletePaymentButton } from "@/components/purchases/PaymentForm";
import { PurchaseStatusActions } from "@/components/purchases/StatusActions";
import { fmt } from "@/components/documents/money";
import { fmtDateTime, fmtDate } from "@/lib/format";
import { CancelReturnButton } from "@/components/returns/CancelReturnButton";

const STATUS_TONE: Record<string, "neutral" | "green" | "amber" | "red" | "blue"> = { ordered: "blue", partially_received: "amber", received: "green", cancelled: "red" };

export default async function PurchaseView({ params, searchParams }: { params: Promise<{ id: string }>; searchParams?: Promise<Record<string, string | string[] | undefined>> }) {
  const { id } = await params;
  const justReceived = (await searchParams)?.received === "1";
  const session = await requirePermission("purchase.view_all");
  const [p, o, returns] = await Promise.all([getPurchase(session, Number(id)), purchaseFormOptions(session), purchaseReturns(session, Number(id))]);
  if (!p) notFound();
  const returned = returns.reduce((a, r) => a + Number(r.d.grandTotal), 0);
  const sym = o.sym; const due = Number(p.grandTotal) - Number(p.paidTotal) - returned;
  const open = p.status === "ordered" || p.status === "partially_received";
  const receipts = (p.meta.receipts as Array<{ at: string; lines: Array<{ lineId: number; quantity: number; lotNumber: string | null }> }> | undefined) ?? [];
  return (
    <div>
      <RecordHeader backHref="/purchases" title={p.docNo ?? `Purchase #${p.id}`} meta={<>{p.supplier?.displayName} · {p.location?.name} · {fmtDate(p.docDate)}{p.referenceNo && ` · ref ${p.referenceNo}`}</>}
        pills={<><Badge tone={STATUS_TONE[p.status] ?? "neutral"}>{p.status.replace("_", " ")}</Badge>{p.status !== "cancelled" && <Badge tone={p.paymentStatus === "paid" ? "green" : p.paymentStatus === "partial" ? "amber" : "red"}>{p.paymentStatus}</Badge>}</>}
        actions={<>
          {open && can(session, "purchase.receive") && <LinkButton href={`/purchases/${p.id}/receive`} variant="money" hotkey="F2" data-hotkey="new">Receive goods</LinkButton>}
          {p.status === "ordered" && can(session, "purchase.update") && <LinkButton href={`/purchases/${p.id}/edit`}>Edit</LinkButton>}
          {(p.status === "received" || p.status === "partially_received") && can(session, "purchase.return.create") && <LinkButton href={`/purchases/${p.id}/return`}>Return to supplier</LinkButton>}
          <LinkButton variant="ghost" href={`/print/purchases/${p.id}`} target="_blank">{p.status === "ordered" ? "Print PO" : "Print"}</LinkButton>
          {(p.status === "received" || p.status === "partially_received") && can(session, "product.print_labels") && <LinkButton variant="ghost" href={`/products/labels?doc=${p.id}`} title="Barcode labels for what was received, with this purchase's batches">Print labels</LinkButton>}
          {can(session, "purchase.update_status") && <PurchaseStatusActions id={p.id} status={p.status} canCancel={can(session, "purchase.delete")} />}
        </>} />
      {justReceived && (p.status === "received" || p.status === "partially_received") && can(session, "product.print_labels") && (
        <div className="mb-3 flex flex-wrap items-center gap-2 rounded-md border border-line bg-sel px-3 py-2 text-[13px]">
          <span>Stock is in. Print barcode labels for what came in? One label per piece received, with this purchase&apos;s batch and expiry.</span>
          <LinkButton href={`/products/labels?doc=${p.id}`} variant="primary">Print labels</LinkButton>
        </div>
      )}
      <div className="grid gap-3 lg:grid-cols-[1fr_340px]">
        <div className="flex flex-col gap-3">
          <div className="overflow-auto rounded-md border border-line bg-white shadow-[var(--shadow)]">
            <table className="dt">
              <thead><tr><th className="w-8 num">#</th><th>Item</th><th className="num">Ordered</th><th className="num">Received</th><th className="num">Unit cost</th><th className="num">Disc.</th><th>Tax</th><th className="num">Line total</th><th>Batch</th><th>Expiry</th></tr></thead>
              <tbody>{p.lines.map((r) => (
                <tr key={r.l.id}>
                  <td className="num text-ink-soft">{r.l.lineNo}</td>
                  <td>{r.sku?.startsWith("CUSTOM-") ? <span className="font-medium">{r.l.description || r.productName}</span> : <><Link href={`/products/${r.l.productId}`} className="font-medium text-brand hover:underline">{r.l.description || r.productName}</Link>{!r.l.description && r.variationName !== "DEFAULT" && <span className="text-ink-soft"> - {r.variationName}</span>}</>}<div className="font-mono text-[11px] text-ink-soft">{r.sku?.startsWith("CUSTOM-") ? "custom · no stock" : r.sku}</div></td>
                  <td className="num">{Number(r.l.quantityOrdered ?? r.l.quantity)} {r.unit}</td>
                  <td className={`num ${r.l.quantityReceived && Number(r.l.quantityReceived) < Number(r.l.quantityOrdered ?? r.l.quantity) ? "text-accent-2" : ""}`}>{r.l.quantityReceived ? Number(r.l.quantityReceived) : "—"}{Number(r.l.quantityReturned) > 0 && <div className="text-[10.5px] text-ink-soft">−{Number(r.l.quantityReturned)} returned</div>}</td>
                  <td className="num">{fmt(r.l.unitPriceExc, sym)}</td>
                  <td className="num text-ink-soft">{Number(r.l.lineDiscountValue) ? `${Number(r.l.lineDiscountValue)}${r.l.lineDiscountType === "percentage" ? "%" : ""}` : "—"}</td>
                  <td className="text-ink-soft">{r.taxCategory ?? "—"}</td>
                  <td className="num font-semibold">{fmt(r.l.lineTotal, sym)}</td>
                  <td className="font-mono text-[12px]">{r.l.lotNumber ?? "—"}</td><td className="tabular-nums">{r.l.expiryDate ? fmtDate(r.l.expiryDate) : "—"}</td>
                </tr>))}</tbody>
            </table>
          </div>
          {receipts.length > 0 && <Card><h2>Receipts</h2><ul className="text-[12.5px]">{receipts.map((r, i) => <li key={i} className="flex gap-3 py-1"><span className="tabular-nums text-ink-soft">{fmtDateTime(r.at)}</span><span>{r.lines.length} line(s): {r.lines.map((l) => `${l.quantity}${l.lotNumber ? ` (${l.lotNumber})` : ""}`).join(", ")}</span></li>)}</ul></Card>}
          {returns.length > 0 && <Card><h2>Returns</h2><ul className="text-[12.5px]">{returns.map((r) => <li key={r.d.id} className="flex gap-3 py-1"><span className="font-mono font-semibold">{r.d.docNo}</span><span className="tabular-nums text-ink-soft">{fmtDate(r.d.docDate)}</span><span className="flex-1">{Number(r.lines)} line(s){r.d.referenceNo ? ` · CN ${r.d.referenceNo}` : ""}{r.d.paymentStatus === "paid" ? " · refunded" : ""}</span><span className="font-semibold tabular-nums">{fmt(r.d.grandTotal, sym)}</span>{can(session, "purchase.return.delete") && <CancelReturnButton id={r.d.id} docNo={r.d.docNo} kind="purchase_return" />}</li>)}</ul></Card>}
          {p.notes && <Card><h2>Notes</h2><p className="text-[13px] whitespace-pre-wrap">{p.notes}</p></Card>}
        </div>
        <div className="flex flex-col gap-3">
          <div className="rounded-md border border-line bg-white shadow-[var(--shadow)]">
            <div className="flex h-9 items-center justify-between border-b border-line-soft px-3"><span className="text-[11px] font-semibold uppercase tracking-wider text-ink-soft">Money</span>{p.status !== "cancelled" && <Badge tone={p.paymentStatus === "paid" ? "green" : p.paymentStatus === "partial" ? "amber" : "red"}>{p.paymentStatus}</Badge>}</div>
            <dl className="grid grid-cols-[1fr_auto] gap-y-1 px-3 py-2 text-[13px]">
              <dt className="text-ink-soft">Subtotal</dt><dd className="text-right tabular-nums">{fmt(p.subtotal, sym)}</dd>
              {Number(p.discountAmount) > 0 && <><dt className="text-ink-soft">Discount</dt><dd className="text-right tabular-nums text-accent">−{fmt(p.discountAmount, sym)}</dd></>}
              <dt className="text-ink-soft">Tax (included)</dt><dd className="text-right tabular-nums">{fmt(p.taxAmount, sym)}</dd>
              {p.taxBreakup.map((c) => <Fragment key={c.component + c.rate}><dt className="pl-3 text-[11.5px] text-ink-soft">{c.component} {c.rate}%</dt><dd className="text-right text-[11.5px] tabular-nums text-ink-soft">{fmt(c.amount, sym)}</dd></Fragment>)}
              {Number(p.shippingCharges) > 0 && <><dt className="text-ink-soft">Shipping</dt><dd className="text-right tabular-nums">{fmt(p.shippingCharges, sym)}</dd></>}
              {p.otherCharges.map((c, i) => <Fragment key={i}><dt className="text-ink-soft">{c.label}</dt><dd className="text-right tabular-nums">{fmt(c.amount, sym)}</dd></Fragment>)}
              <dt className="border-t border-line-soft pt-1 font-semibold">Grand total</dt><dd className="border-t border-line-soft pt-1 text-right font-semibold tabular-nums">{fmt(p.grandTotal, sym)}</dd>
              {returned > 0 && <><dt className="text-ink-soft">Returned (debit notes)</dt><dd className="text-right tabular-nums text-accent">−{fmt(returned, sym)}</dd></>}
              <dt className="text-ink-soft">Paid</dt><dd className="text-right tabular-nums">{fmt(p.paidTotal, sym)}</dd>
            </dl>
            <div className="flex items-end justify-between border-t border-line bg-zebra px-3 py-2"><span className="text-[12.5px] font-semibold text-ink-soft">{p.status === "cancelled" ? "Cancelled · nothing to pay" : due > 0 ? "Balance due" : "Settled"}</span><span className={`text-[22px] font-semibold leading-none tabular-nums ${p.status !== "cancelled" && due > 0 ? "text-accent-2" : "text-ink-soft"}`}>{fmt(p.status === "cancelled" ? 0 : Math.max(due, 0), sym)}</span></div>
            {p.status !== "cancelled" && can(session, "purchase.add_payment") && <div className="p-3"><PurchasePaymentForm id={p.id} docNo={p.docNo} supplier={p.supplier?.displayName} supplierId={p.contactId} due={due} methods={o.methods} accounts={o.accounts} sym={sym} /></div>}
          </div>
          {p.payments.length > 0 && <Card><h2>Payments</h2><ul className="divide-y divide-line-soft text-[12.5px]">{p.payments.map((x) => <li key={x.p.id} className="flex items-center gap-2 py-1.5"><span className="tabular-nums text-ink-soft">{fmtDate(x.p.paidAt)}</span><span className="flex-1">{x.method}{x.account ? ` · ${x.account}` : ""}{x.p.referenceNo ? ` · ${x.p.referenceNo}` : ""}</span><span className="font-semibold tabular-nums">{fmt(x.amount, sym)}</span>{can(session, "purchase.delete_payment") && <DeletePaymentButton paymentId={x.p.id} />}</li>)}</ul></Card>}
          <Card><h2>Details</h2><dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-[12.5px]"><dt className="text-ink-soft">Supplier</dt><dd><Link href={`/contacts/${p.contactId}`} className="text-brand hover:underline">{p.supplier?.displayName}</Link></dd><dt className="text-ink-soft">Expected</dt><dd>{p.expectedAt ? fmtDate(p.expectedAt) : "—"}</dd><dt className="text-ink-soft">Created by</dt><dd>{p.createdByName}</dd><dt className="text-ink-soft">Created</dt><dd>{fmtDateTime(p.createdAt)}</dd></dl></Card>
        </div>
      </div>
    </div>
  );
}
