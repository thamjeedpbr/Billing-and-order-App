import { fixablePayments } from "@/lib/services/payment-correct";
import { FixPaymentButton } from "@/components/payments/FixPayment";
import { payChoices } from "@/lib/payments/branch-accounts";
import Link from "next/link";
import { Fragment } from "react";
import { notFound } from "next/navigation";
import { requirePermission, can } from "@/lib/auth/session";
import { editDaysOf, inEditWindow } from "@/lib/sale-rules";
import { purchaseEditable } from "@/lib/services/edit-window";
import { getPurchase, purchaseReturns } from "@/lib/services/purchases";
import { paymentSheetOptions } from "@/lib/services/purchase-options";
import { Badge, Card, Keyed, KeyLine, LinkButton, RecordHeader } from "@/components/ui";
import { PurchasePaymentForm, DeletePaymentButton } from "@/components/purchases/PaymentForm";
import { PurchaseStatusActions } from "@/components/purchases/StatusActions";
import { fmt } from "@/components/documents/money";
import { billMoney } from "@/lib/return-value";
import { fmtDateTime, fmtDate, qty as fq } from "@/lib/format";
import { CancelReturnButton } from "@/components/returns/CancelReturnButton";
import { getDb } from "@/lib/db/client";
import { listPurchaseBills } from "@/lib/services/attachments";
import { SendOrderButton } from "@/components/purchases/SendOrder";
import { SupplierBills } from "@/components/purchases/SupplierBills";
import { dealMoney, purchaseDeals } from "@/lib/services/investment-deals";
import { PayWithInvestorsButton, SettleDealButton, UndoInvestmentButton } from "@/components/investments/PayWithInvestors";

const STATUS_TONE: Record<string, "neutral" | "green" | "amber" | "red" | "blue"> = { ordered: "blue", partially_received: "amber", received: "green", cancelled: "red" };
/** The stock and payment states in the shop's words, as on the Purchases list. */
const STATUS_WORD: Record<string, string> = { ordered: "Not here yet", partially_received: "Part received", received: "Received", cancelled: "Cancelled" };
const PAY_WORD: Record<string, string> = { paid: "Paid", partial: "Part paid", due: "Not paid" };

/** What happened to a debit note's value: money the supplier paid back, set against this purchase, or left as our credit with them. */
function returnSummary(r: { grandTotal: string; paidTotal: string; meta: unknown }, sym: string) {
  const applied = Number((r.meta as { creditApplied?: string } | null)?.creditApplied ?? 0);
  const refunded = Math.max(Number(r.paidTotal) - applied, 0);
  const open = Math.max(Number(r.grandTotal) - applied - refunded, 0);
  const parts: string[] = [];
  if (refunded > 0.005) parts.push(`${fmt(refunded, sym)} refunded`);
  if (applied > 0.005) parts.push(`${fmt(applied, sym)} off this purchase`);
  if (open > 0.005) parts.push(`${fmt(open, sym)} kept as supplier credit`);
  return parts.length ? ` · ${parts.join(" · ")}` : "";
}

export default async function PurchaseView({ params, searchParams }: { params: Promise<{ id: string }>; searchParams?: Promise<Record<string, string | string[] | undefined>> }) {
  const { id } = await params;
  const justReceived = (await searchParams)?.received === "1";
  const session = await requirePermission("purchase.view_all");
  const [p, pay, returns] = await Promise.all([getPurchase(session, Number(id)), paymentSheetOptions(session), purchaseReturns(session, Number(id))]);
  if (!p) notFound();
  const o = { ...pay, ...payChoices(pay.methods, pay.accounts, p.locationId) };
  const fixes = await fixablePayments(await getDb(), session, p.id, "purchase"); // Fix payment, per payment
  // the supplier's bill (photos / PDF): seen with purchase.view_attachments, added and removed with purchase.attach_bill
  const canAttach = can(session, "purchase.attach_bill"), canSeeBills = canAttach || can(session, "purchase.view_attachments");
  const bills = canSeeBills ? await listPurchaseBills(await getDb(), session.business!.id, p.id) : [];
  // modules/investments.md Phase 2 — investors' money in this purchase
  // §Permissions: the module must be on (can() checks it), and each part has its own key
  const canInvest = can(session, "investments.invest") && (can(session, "purchase.add_payment") && can(session, "payment.pay_supplier"));
  const canUndo = can(session, "investments.undo"), seeProfit = can(session, "investments.profit.view");
  const canSettle = can(session, "investments.settle") && seeProfit;
  const seeDeals = can(session, "investments.deals.view") || canInvest || canUndo || canSettle, seeInvestors = can(session, "investments.view");
  const deals = seeDeals ? await purchaseDeals(await getDb(), session, p.id) : [];
  const liveDeal = deals.find((d) => d.status !== "cancelled");
  const dealM = liveDeal ? await dealMoney(await getDb(), session, liveDeal.id) : null;
  const sold = dealM ? Number(dealM.unitsSold) > 0 : false;
  // paidTotal already counts debit notes set against this purchase (refreshPaid): split them out so "Paid" is only money
  // and the return is not taken off twice
  const { credited, returnedElsewhere, moneyPaid, due } = billMoney(p, returns.map((r) => r.d));
  const sym = o.sym;
  // received lines that never reached stock: the product didn't track stock at the time
  const missed = p.lines.filter((r) => r.notInStock), offNow = missed.filter((r) => !r.manageStock), onNow = missed.filter((r) => r.manageStock);
  const anyIn = p.lines.some((r) => Number(r.l.quantityReceived ?? 0) > 0 && !r.notInStock);
  const open = p.status === "ordered" || p.status === "partially_received";
  const canReceive = open && can(session, "purchase.receive"), canEdit = can(session, "purchase.update") && (p.status === "ordered" || (can(session, "purchase.revert_receipt") && can(session, "purchase.receive") && await purchaseEditable(await getDb(), session, p)));
  const canReturn = (p.status === "received" || p.status === "partially_received") && can(session, "purchase.return.create");
  const canLabels = (p.status === "received" || p.status === "partially_received") && can(session, "product.print_labels");
  // columns no line uses stay off the grid
  const hasDisc = p.lines.some((r) => Number(r.l.lineDiscountValue)), hasTax = p.lines.some((r) => r.taxCategory), hasBatch = p.lines.some((r) => r.l.lotNumber), hasExpiry = p.lines.some((r) => r.l.expiryDate);
  const payTone = p.paymentStatus === "paid" ? "green" : p.paymentStatus === "partial" ? "amber" : "red";
  const receipts = (p.meta.receipts as Array<{ at: string; lines: Array<{ lineId: number; quantity: number; lotNumber: string | null }> }> | undefined) ?? [];
  return (
    <div>
      <RecordHeader backHref="/purchases" title={p.docNo ?? `Purchase #${p.id}`} meta={<>{p.supplier ? <Link href={`/contacts/${p.contactId}`} className="text-brand hover:underline">{p.supplier.displayName}</Link> : "No supplier"} · {p.location?.name} · {fmtDate(p.docDate)}{p.referenceNo && ` · ref ${p.referenceNo}`}</>}
        pills={<><Badge tone={STATUS_TONE[p.status] ?? "neutral"}>{STATUS_WORD[p.status] ?? p.status.replace("_", " ")}</Badge>{p.status !== "cancelled" && <Badge tone={payTone}>{PAY_WORD[p.paymentStatus] ?? p.paymentStatus}</Badge>}</>}
        actions={<>
          {canReceive && <Keyed k="R" label="receive goods"><LinkButton href={`/purchases/${p.id}/receive`} variant="money" hotkey="F2" data-hotkey="new">Receive goods</LinkButton></Keyed>}
          {canEdit && <Keyed k="E" label="edit"><LinkButton href={`/purchases/${p.id}/edit`}>Edit</LinkButton></Keyed>}
          {canReturn && <Keyed k="B" label="send back to the supplier"><LinkButton href={`/purchases/${p.id}/return`}>Return to supplier</LinkButton></Keyed>}
          <Keyed k="P" label="print"><LinkButton variant="ghost" href={`/print/doc/purchase/${p.id}`} target="_blank">{p.status === "ordered" ? "Print PO" : "Print"}</LinkButton></Keyed>
          {open && p.supplier && <SendOrderButton docNo={p.docNo} supplier={p.supplier.displayName} shop={session.business!.name} mobile={p.supplier.mobile} altMobile={p.supplier.alternateNumber}
            items={p.lines.map((r) => ({ name: `${r.productName}${r.variationName && r.variationName !== "DEFAULT" ? ` - ${r.variationName}` : ""}`, qty: `${fq(r.l.quantity)} ${r.unit ?? ""}`.trim() }))} />}
          {canLabels && <Keyed k="L" label="print labels"><LinkButton variant="ghost" href={`/products/labels?doc=${p.id}`} title="Barcode labels for what was received, with this purchase's batches">Print labels</LinkButton></Keyed>}
          {can(session, "purchase.update_status") && (p.status === "ordered" || inEditWindow(p.finalisedAt ?? p.docDate, editDaysOf(session))) && <PurchaseStatusActions id={p.id} status={p.status} canCancel={can(session, "purchase.delete") && (p.status === "ordered" || can(session, "purchase.revert_receipt"))} sym={sym} />}
        </>} />
      <KeyLine keys={[canReceive && ["R", "receive"], canEdit && ["E", "edit"], p.status !== "cancelled" && due > 0.005 && (can(session, "purchase.add_payment") && can(session, "payment.pay_supplier")) && ["F8", "pay"], canReturn && ["B", "send back"], ["P", "print"], canLabels && ["L", "labels"], ["Esc", "back to the list"]]} />
      {missed.length > 0 && (p.status === "received" || p.status === "partially_received") && (
        <div className="mb-3 rounded-md border border-amber-300 bg-amber-50 px-3 py-2 text-[13px]">
          <b>Not added to stock:</b> {missed.map((r, i) => <Fragment key={r.l.id}>{i ? ", " : ""}<Link href={`/products/${r.l.productId}`} className="font-medium text-brand hover:underline">{r.productName}</Link> ({fq(r.l.quantityReceived ?? 0)})</Fragment>)}.
          {offNow.length > 0 && <> Track stock is off{onNow.length ? <> for {offNow.map((r) => r.productName).join(", ")}</> : null}. If you count this stock, turn it on in the product and these units come in.</>}
          {onNow.length > 0 && <> {onNow.map((r) => r.productName).join(", ")} came in before Track stock was turned on. Count it and correct it with Adjust stock.</>}
        </div>
      )}
      {justReceived && anyIn && (p.status === "received" || p.status === "partially_received") && can(session, "product.print_labels") && (
        <div className="mb-3 flex flex-wrap items-center gap-2 rounded-md border border-line bg-sel px-3 py-2 text-[13px]">
          <span>Stock is in. Print barcode labels for what came in? One label per piece received, with this purchase&apos;s batch and expiry.</span>
          <LinkButton href={`/products/labels?doc=${p.id}`} variant="primary">Print labels</LinkButton>
        </div>
      )}
      <div className="grid gap-3 lg:grid-cols-[1fr_340px]">
        <div className="flex flex-col gap-3">
          <div className="overflow-auto rounded-md border border-line bg-white shadow-[var(--shadow)]">
            <table className="dt">
              <thead><tr><th className="w-8 num">#</th><th>Item</th><th className="num">Ordered</th><th className="num">Received</th><th className="num">Unit cost</th>{hasDisc && <th className="num">Discount</th>}{hasTax && <th>Tax</th>}<th className="num">Line total</th>{hasBatch && <th>Batch</th>}{hasExpiry && <th>Expiry</th>}</tr></thead>
              <tbody>{p.lines.map((r) => (
                <tr key={r.l.id}>
                  <td className="num text-ink-soft">{r.l.lineNo}</td>
                  <td>{r.sku?.startsWith("CUSTOM-") ? <span className="font-medium">{r.l.description || r.productName}</span> : <><Link href={`/products/${r.l.productId}`} className="font-medium text-brand hover:underline">{r.l.description || r.productName}</Link>{!r.l.description && r.variationName !== "DEFAULT" && <span className="text-ink-soft"> - {r.variationName}</span>}</>}<div className="font-mono text-[11px] text-ink-soft">{r.sku?.startsWith("CUSTOM-") ? "custom · no stock" : r.sku}</div></td>
                  <td className="num">{Number(r.l.quantityOrdered ?? r.l.quantity)} {r.unit}</td>
                  <td className={`num ${r.l.quantityReceived && Number(r.l.quantityReceived) < Number(r.l.quantityOrdered ?? r.l.quantity) ? "text-accent-2" : ""}`}>{r.l.quantityReceived ? Number(r.l.quantityReceived) : "—"}{Number(r.l.quantityReturned) > 0 && <div className="text-[10.5px] text-ink-soft">−{Number(r.l.quantityReturned)} returned</div>}</td>
                  <td className="num">{fmt(r.l.unitPriceExc, sym)}</td>
                  {hasDisc && <td className="num text-ink-soft">{Number(r.l.lineDiscountValue) ? `${Number(r.l.lineDiscountValue)}${r.l.lineDiscountType === "percentage" ? "%" : ""}` : "—"}</td>}
                  {hasTax && <td className="text-ink-soft">{r.taxCategory ?? "—"}</td>}
                  <td className="num font-semibold">{fmt(r.l.lineTotal, sym)}</td>
                  {hasBatch && <td className="font-mono text-[12px]">{r.l.lotNumber ?? "—"}</td>}{hasExpiry && <td className="tabular-nums">{r.l.expiryDate ? fmtDate(r.l.expiryDate) : "—"}</td>}
                </tr>))}</tbody>
            </table>
          </div>
          {receipts.length > 0 && <Card><h2>Receipts</h2><ul className="text-[12.5px]">{receipts.map((r, i) => <li key={i} className="flex gap-3 py-1"><span className="tabular-nums text-ink-soft">{fmtDateTime(r.at)}</span><span>{r.lines.length} line(s): {r.lines.map((l) => `${l.quantity}${l.lotNumber ? ` (${l.lotNumber})` : ""}`).join(", ")}</span></li>)}</ul></Card>}
          {returns.length > 0 && <Card><h2>Returns</h2><ul className="text-[12.5px]">{returns.map((r) => <li key={r.d.id} className="flex gap-3 py-1"><span className="font-mono font-semibold">{r.d.docNo}</span><span className="tabular-nums text-ink-soft">{fmtDate(r.d.docDate)}</span><span className="flex-1">{Number(r.lines)} line(s){r.d.referenceNo ? ` · CN ${r.d.referenceNo}` : ""}{returnSummary(r.d, sym)}</span><span className="font-semibold tabular-nums">{fmt(r.d.grandTotal, sym)}</span><a href={`/print/doc/purchase_return/${r.d.id}`} target="_blank" rel="noreferrer" className="text-brand hover:underline">Print</a>{can(session, "purchase.return.delete") && <CancelReturnButton id={r.d.id} docNo={r.d.docNo} kind="purchase_return" />}</li>)}</ul></Card>}
          {p.notes && <Card><h2>Notes</h2><p className="text-[13px] whitespace-pre-wrap">{p.notes}</p></Card>}
        </div>
        <div className="flex flex-col gap-3">
          <div className="rounded-md border border-line bg-white shadow-[var(--shadow)]">
            <div className="flex h-9 items-center justify-between border-b border-line-soft px-3"><span className="text-[13.5px] font-semibold text-ink">Money</span>{p.status !== "cancelled" && <Badge tone={payTone}>{PAY_WORD[p.paymentStatus] ?? p.paymentStatus}</Badge>}</div>
            <dl className="grid grid-cols-[1fr_auto] gap-y-1 px-3 py-2 text-[13px]">
              <dt className="text-ink-soft">Subtotal</dt><dd className="text-right tabular-nums">{fmt(p.subtotal, sym)}</dd>
              {Number(p.discountAmount) > 0 && <><dt className="text-ink-soft">Discount</dt><dd className="text-right tabular-nums text-accent">−{fmt(p.discountAmount, sym)}</dd></>}
              <dt className="text-ink-soft">Tax (included)</dt><dd className="text-right tabular-nums">{fmt(p.taxAmount, sym)}</dd>
              {p.taxBreakup.map((c) => <Fragment key={c.component + c.rate}><dt className="pl-3 text-[11.5px] text-ink-soft">{c.component} {c.rate}%</dt><dd className="text-right text-[11.5px] tabular-nums text-ink-soft">{fmt(c.amount, sym)}</dd></Fragment>)}
              {Number(p.shippingCharges) > 0 && <><dt className="text-ink-soft">Shipping</dt><dd className="text-right tabular-nums">{fmt(p.shippingCharges, sym)}</dd></>}
              {p.otherCharges.map((c, i) => <Fragment key={i}><dt className="text-ink-soft">{c.label}</dt><dd className="text-right tabular-nums">{fmt(c.amount, sym)}</dd></Fragment>)}
              <dt className="border-t border-line-soft pt-1 font-semibold">Purchase total</dt><dd className="border-t border-line-soft pt-1 text-right font-semibold tabular-nums">{fmt(p.grandTotal, sym)}</dd>
              {credited > 0.005 && <><dt className="text-ink-soft">Return credited</dt><dd className="text-right tabular-nums text-accent">−{fmt(credited, sym)}</dd></>}
              {returnedElsewhere > 0.005 && <><dt className="pl-3 text-[11.5px] text-ink-soft">Returned, refunded or kept as credit</dt><dd className="text-right text-[11.5px] tabular-nums text-ink-soft">{fmt(returnedElsewhere, sym)}</dd></>}
              <dt className="text-ink-soft">Paid</dt><dd className="text-right tabular-nums">{fmt(moneyPaid, sym)}</dd>
            </dl>
            <div className="flex items-end justify-between border-t border-line bg-zebra px-3 py-2"><span className="text-[12.5px] font-semibold text-ink-soft">{p.status === "cancelled" ? "Cancelled · nothing to pay" : due > 0.005 ? "Still to pay the supplier" : "Fully paid · nothing due"}</span><span className={`text-[22px] font-semibold leading-none tabular-nums ${p.status !== "cancelled" && due > 0.005 ? "text-accent-2" : "text-ink-soft"}`}>{fmt(p.status === "cancelled" ? 0 : Math.max(due, 0), sym)}</span></div>
            {p.status !== "cancelled" && (can(session, "purchase.add_payment") && can(session, "payment.pay_supplier")) && <div className="p-3"><div className="flex flex-wrap gap-2"><PurchasePaymentForm id={p.id} docNo={p.docNo} supplier={p.supplier?.displayName} supplierId={p.contactId} due={due} methods={o.methods} accounts={o.accounts} sym={sym} />
              {canInvest && !liveDeal && <PayWithInvestorsButton purchaseId={p.id} docNo={p.docNo} total={Number(p.grandTotal)} due={due} methods={o.methods} accounts={o.accounts} sym={sym} />}</div></div>}
          </div>
          {liveDeal && (
            <Card>
              <div className="flex flex-wrap items-center justify-between gap-x-2"><h2 className="!m-0 whitespace-nowrap">Paid by investors</h2>{liveDeal.status === "open" && canUndo && !sold && <UndoInvestmentButton id={liveDeal.id} dealNo={liveDeal.dealNo} />}{liveDeal.status === "settled" && <Badge tone="green">settled</Badge>}</div>
              <div className="font-mono text-[12px] text-ink-soft">{liveDeal.dealNo} · {fmt(liveDeal.total, sym)} of {fmt(liveDeal.purchaseTotal, sym)}</div>
              <table className="dt mt-2">
                <thead><tr><th>Investor</th><th className="num">Amount</th>{seeProfit && <th className="num">{liveDeal.status === "settled" ? "Profit paid" : "Profit"}</th>}</tr></thead>
                <tbody>{liveDeal.stakes.map((x) => (
                  <tr key={x.investorId}><td>{seeInvestors ? <Link href={`/investments/investors/${x.investorId}`} className="text-brand hover:underline">{x.name}</Link> : x.name}<div className="text-[11px] text-ink-soft">{x.stakePct}% stake · {x.sharePct}% of profit</div></td><td className="num">{fmt(x.amount, sym)}</td>
                    {seeProfit && <td className="num font-semibold text-accent-2">{fmt(dealM?.stakes.find((y) => y.investorId === x.investorId)?.profit ?? "0", sym)}</td>}</tr>))}</tbody>
              </table>
              {dealM && (
                <dl className="mt-2 grid grid-cols-[1fr_auto] gap-y-0.5 text-[12.5px]">
                  <dt className="text-ink-soft">Sold</dt><dd className="text-right tabular-nums">{Number(dealM.unitsSold)} of {Number(dealM.unitsIn)}{Number(dealM.unitsLeft) > 0 && liveDeal.status === "open" ? ` · ${Number(dealM.unitsLeft)} left` : ""}</dd>
                  {seeProfit && <><dt className="text-ink-soft">Sales (before tax)</dt><dd className="text-right tabular-nums">{fmt(dealM.sales, sym)}</dd>
                  <dt className="text-ink-soft">Cost of what sold</dt><dd className="text-right tabular-nums">{fmt(dealM.cost, sym)}</dd></>}
                  {seeProfit && <><dt className="font-semibold">Profit</dt><dd className={`text-right font-semibold tabular-nums ${Number(dealM.profit) < 0 ? "text-red-700" : ""}`}>{fmt(dealM.profit, sym)}</dd>
                  <dt className="text-ink-soft">The shop&apos;s share</dt><dd className="text-right tabular-nums">{fmt(dealM.owner, sym)}</dd></>}
                </dl>
              )}
              {liveDeal.status === "open" && canSettle && dealM && <div className="mt-2 flex items-center justify-between gap-2">
                <span className="text-[11.5px] text-ink-soft">{dealM.allSold ? "All of it is sold — ready to settle." : "Settles when the stock is sold, or now."}</span>
                <SettleDealButton id={liveDeal.id} dealNo={liveDeal.dealNo} allSold={dealM.allSold} toInvestors={dealM.stakes.reduce((a, x) => a + Number(x.profit), 0).toFixed(2)} sym={sym}
                  stakes={liveDeal.stakes.map((x) => ({ investorId: x.investorId, name: x.name, amount: x.amount, profit: dealM.stakes.find((y) => y.investorId === x.investorId)?.profit ?? "0" }))}
                  methods={o.methods} accounts={o.accounts} canPay={can(session, "payment.refund")} />
              </div>}
              {liveDeal.status === "open" && <p className="mt-2 text-[11.5px] text-ink-soft">Each batch of this purchase is shared in these stakes. When it sells, each investor gets their stake of the profit at their %; the rest is the shop&apos;s. Investors don&apos;t share a loss.</p>}
            </Card>
          )}
          {canSeeBills && <SupplierBills purchaseId={p.id} initial={bills} canEdit={canAttach && p.status !== "cancelled"} />}
          {p.payments.length > 0 && <Card><h2>Payments</h2><ul className="divide-y divide-line-soft text-[12.5px]">{p.payments.map((x) => <li key={x.p.id} className="flex items-center gap-2 py-1.5"><span className="tabular-nums text-ink-soft">{fmtDate(x.p.paidAt)}</span><span className="flex-1">{x.method}{x.account ? ` · ${x.account}` : ""}{x.p.referenceNo ? ` · ${x.p.referenceNo}` : ""}{liveDeal?.paymentId === x.p.id && <Badge tone="blue">investors</Badge>}</span><span className="font-semibold tabular-nums">{fmt(x.amount, sym)}</span>{fixes.has(x.p.id) && <FixPaymentButton fix={fixes.get(x.p.id)!} type="purchase" methods={o.methods} accounts={o.accounts} sym={sym} />}{can(session, "purchase.delete_payment") && inEditWindow(x.p.createdAt, editDaysOf(session)) && liveDeal?.paymentId !== x.p.id && <DeletePaymentButton paymentId={x.p.id} />}</li>)}</ul></Card>}
          <Card><h2>Details</h2><dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-[12.5px]"><dt className="text-ink-soft">Supplier</dt><dd><Link href={`/contacts/${p.contactId}`} className="text-brand hover:underline">{p.supplier?.displayName}</Link></dd><dt className="text-ink-soft">Expected</dt><dd>{p.expectedAt ? fmtDate(p.expectedAt) : "—"}</dd><dt className="text-ink-soft">Created by</dt><dd>{p.createdByName}</dd><dt className="text-ink-soft">Created</dt><dd>{fmtDateTime(p.createdAt)}</dd></dl></Card>
        </div>
      </div>
    </div>
  );
}
