import { fixablePayments } from "@/lib/services/payment-correct";
import { FixPaymentButton } from "@/components/payments/FixPayment";
import { payChoices } from "@/lib/payments/branch-accounts";
import Link from "next/link";
import { Fragment } from "react";
import { notFound, redirect } from "next/navigation";
import { and, eq, sql } from "drizzle-orm";
import { getDb } from "@/lib/db/client";
import * as s from "@/lib/db/schema";
import { requirePermission, can } from "@/lib/auth/session";
import { getSale } from "@/lib/services/sales";
import { billJobId } from "@/lib/services/repair";
import { billRentalId } from "@/lib/services/rental-bill-edit";
import { paymentSheetOptions } from "@/lib/services/purchase-options";
import { Badge, Card, Keyed, KeyLine, LinkButton, RecordHeader } from "@/components/ui";
import { SalePayForm, CancelSaleButton, PrintButton, PrintIconButton, NetworkPrintButton } from "@/components/sales/SaleActions";
import { ActionsSheet } from "@/components/ui/ActionsSheet";
import { defaultPrintFormat } from "@/lib/print-sale";
import { ShareInvoiceButton } from "@/components/sales/ShareInvoice";
import { EinvoicePdfButton } from "@/components/sales/EinvoicePdf";
import { zatcaPdfReady } from "@/lib/zatca/labels";
import { CancelReturnButton } from "@/components/returns/CancelReturnButton";
import { MergeInvoicesButton } from "@/components/sales/MergeInvoices";
import { OtherPcBill } from "@/components/sales/OtherPcBill";
import { billOwner } from "@/lib/services/reviews";
import { editDaysOf, finalEditable, inEditWindow } from "@/lib/sale-rules";
import { fmt } from "@/components/documents/money";
import { fmtDateTime, fmtDate } from "@/lib/format";
import { businessCountry } from "@/lib/countries";
import { showPhone } from "@/lib/phone-core";
import { taxWords } from "@/lib/tax-system";
import { einvScope } from "@/lib/uae/scope";
import { einvoiceMetaOf, einvoiceOn, einvoiceSettings, ewbOn, supplyTypeOf } from "@/lib/services/einvoice";
import { EinvoiceCard } from "@/components/sales/EinvoiceCard";
import { AspButtons } from "@/components/sales/AspButtons";
import { FeedbackSlot } from "@/components/feedback/FeedbackSlot";
import { aspMetaOf, aspOn } from "@/lib/services/asp";
import { pintAeOf } from "@/lib/services/pint-ae";
import { lineBatchesUsed } from "@/lib/services/stock";
import { notesOfBill, noteSheet } from "@/lib/services/notes-post";
import { zatcaPhase2On } from "@/lib/services/zatca";
import { pcLabel } from "@/lib/zatca/labels";
import { BillNotes } from "@/components/sales/BillNotes";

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
  const [sale, pay] = await Promise.all([getSale(session, Number(id)), paymentSheetOptions(session)]);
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
  const o = { ...pay, ...payChoices(pay.methods, pay.accounts, sale.locationId) };
  const sym = o.sym; const returned = sale.returns.reduce((a, r) => a + Number(r.grandTotal), 0);
  // paidTotal counts credit notes set against the bill as well as money; show them apart so "Paid" is only money
  const credited = sale.returns.reduce((a, r) => a + Number((r.meta as { creditApplied?: string } | null)?.creditApplied ?? 0), 0);
  const moneyPaid = Math.max(Number(sale.paidTotal) - credited, 0); const due = Number(sale.grandTotal) - Number(sale.paidTotal);
  const payTone = sale.paymentStatus === "paid" ? "green" : sale.paymentStatus === "partial" ? "amber" : "red";
  // made on another PC (docs/18 §7g): only that PC changes it — ask it, or take the bill over
  const owner = sale.status === "final" ? await billOwner((await getDb()).$client, session.business!.id, sale.id) : null;
  const merge = sale.meta as { mergedInto?: { id: number; docNo: string | null }; mergedFrom?: Array<{ id: number; docNo: string | null; docDate: string; grandTotal: string }> } | null;
  // shop thermal printers at the bill's location (network / print agent; "browser" ones print from the page itself)
  const printers = sale.status === "final" && can(session, "sale.print")
    ? await (await getDb()).select({ id: s.printers.id, name: s.printers.name }).from(s.printers)
        .where(and(eq(s.printers.businessId, session.business!.id), eq(s.printers.isActive, true), sql`${s.printers.connection} not in ('browser', 'usb_local')`, sql`${s.printers.profile} not in ('tspl', 'zpl')`,
          sql`(${s.printers.locationId} is null or ${s.printers.locationId} = ${sale.locationId})`)).orderBy(s.printers.name)
    : [];
  // Saudi Arabia, ZATCA Phase 2: the bill was signed and sent — a signed bill is never edited or cancelled, only returned
  const zatca = taxWords(session.business!).zatca
    ? await (await getDb()).select({ id: s.zatcaDocuments.documentId, kind: s.zatcaDocuments.kind, status: s.zatcaDocuments.status, icv: s.zatcaDocuments.icv, uuid: s.zatcaDocuments.uuid, errors: s.zatcaDocuments.errors, warnings: s.zatcaDocuments.warnings, docNo: s.documents.docNo, node: s.zatcaUnits.node, nodeName: s.zatcaUnits.nodeName })
        .from(s.zatcaDocuments).innerJoin(s.documents, eq(s.documents.id, s.zatcaDocuments.documentId)).innerJoin(s.zatcaUnits, eq(s.zatcaUnits.id, s.zatcaDocuments.unitId))
        .where(and(eq(s.zatcaDocuments.businessId, session.business!.id), sql`(${s.zatcaDocuments.documentId} = ${sale.id} or ${s.documents.parentId} = ${sale.id})`)).orderBy(s.zatcaDocuments.icv)
    : [];
  // India: an e-invoice with an IRN is never edited or cancelled here — the IRN is cancelled on the portal first (24 h), or a credit note is made
  const einvMeta = einvoiceMetaOf(sale.meta);
  const aspLocked = (m: unknown) => ["sent", "delivered"].includes(aspMetaOf(m)?.status ?? "");
  const signed = zatca.some((z) => z.id === sale.id) || einvMeta?.status === "generated" || aspLocked(sale.meta);
  const einvSet = einvoiceSettings(session.business!.settings);
  const einvB2b = sale.status === "final" && !!sale.customer && !sale.customer.isDefault && !!supplyTypeOf(sale.customer.gstType, sale.customer.taxNumber?.trim().toUpperCase() ?? null, Number(sale.taxAmount) !== 0);
  const showEinv = sale.status === "final" && can(session, "sale.einvoice") && ((einvoiceOn(session.business) && einvB2b) || ewbOn(session.business));
  // UAE: a bill to a business (with or without a TRN, or abroad) is an e-invoice — PINT AE XML for the provider (lib/uae/scope.ts)
  const pintAe = taxWords(session.business!).uae && sale.status === "final" && einvScope(sale.customer).send;
  const aspReady = pintAe ? await aspOn(session.business) : false;
  // what a provider would refuse in a bill that hasn't gone yet (services/pint-ae.ts), as it stands now
  const pintAeFix = new Map<number, string[]>();
  if (pintAe) for (const x of [sale, ...sale.returns]) if (!aspLocked(x.meta)) pintAeFix.set(x.id, (await pintAeOf(session, x.id))?.problems ?? []);
  const fixes = owner ? new Map<number, never>() : await fixablePayments(await getDb(), session, sale.id, "sale"); // Fix payment, per payment
  const canPrint = can(session, "sale.print"), canShare = can(session, "sale.share");
  const share = sale.status === "final" ? { publicId: sale.publicId, docNo: sale.docNo, customer: sale.customer?.displayName ?? null, mobile: sale.customer?.mobile ?? null, altMobile: sale.customer?.alternateNumber ?? null, total: sale.grandTotal, due } : null;
  // a cancelled bill prints too, stamped CANCELLED (print/build/sale.ts); it is not shared or sent to a network printer
  const printable = !!share || sale.status === "cancelled";
  const canReturn = sale.status === "final" && can(session, "sale.return.create") && sale.subType !== "debit";
  // docs/36 Phase B: with ZATCA Phase 2, a signed bill's price is changed by a credit / debit note (no stock moves)
  const isDebit = sale.subType === "debit";
  const notesOn = sale.status === "final" && !isDebit && zatcaPhase2On(session.business);
  const canCredit = notesOn && can(session, "sale.return.create"), canDebit = notesOn && can(session, "sale.edit_price");
  const sheet = canCredit || canDebit ? await (await getDb()).transaction((tx) => noteSheet(tx as never, session.business!.id, sale.id)) : null;
  const debits = sale.status !== "draft" && !isDebit ? await notesOfBill((await getDb()) as never, session.business!.id, sale.id).then((r) => r.filter((n) => n.kind === "debit")) : [];
  const parentNo = isDebit && sale.parentId ? (await (await getDb()).select({ docNo: s.documents.docNo }).from(s.documents).where(and(eq(s.documents.id, sale.parentId), eq(s.documents.businessId, session.business!.id))))[0]?.docNo ?? null : null;
  // a repair job's bill is edited on its job (Edit bill), a rental's on the rental — never on the invoice form, which refuses both
  const ownScreen = sale.subType === "repair" || sale.subType === "rental";
  const editable = sale.status === "final" && !owner && !signed && can(session, "sale.update") && finalEditable(sale, editDaysOf(session));
  const repairJobId = editable && sale.subType === "repair" ? await billJobId(session, sale.id) : null;
  const rentalId = editable && sale.subType === "rental" ? await billRentalId(session, sale.id) : null;
  const editHref = !editable ? null : repairJobId ? `/repairs/${repairJobId}?do=edit-bill` : rentalId ? `/rentals/${rentalId}?do=edit-bill` : ownScreen ? null : `/sales/${sale.id}/edit`;
  const canEdit = !!editHref;
  // every action except print / share: the desktop toolbar, and the ⋯ sheet on phones
  const otherActions = (<>
    {canReturn && <Keyed k="R" label="return items"><LinkButton href={`/sales/${sale.id}/return`}>Return items</LinkButton></Keyed>}
    {sheet && <BillNotes saleId={sale.id} docNo={sale.docNo ?? ""} customer={sale.customer?.displayName ?? ""} lines={sheet} methods={o.methods} accounts={o.accounts} sym={sym} canRefund={can(session, "sale.return.refund_cash")} canCredit={canCredit} canDebit={canDebit} />}
    {editHref && <Keyed k="E" label="edit"><LinkButton href={editHref}>{ownScreen ? "Edit bill" : "Edit invoice"}</LinkButton></Keyed>}
    {owner && <OtherPcBill id={sale.id} owner={owner} canAsk={can(session, "sale.update")} canTakeOver={can(session, "sale.take_over")} />}
    {sale.status === "draft" && (
      <>
        {can(session, "sale.create") && <Keyed k="E" label="edit in detail"><LinkButton href={`/sales/${sale.id}/edit`}>Edit in detail</LinkButton></Keyed>}
        {can(session, "pos.access") && <LinkButton href={`/pos?draftId=${sale.id}`} variant="primary" {...(can(session, "sale.create") ? { "data-phone": "hide" } : {})}>Edit at the counter</LinkButton>}
      </>
    )}
    {sale.status === "final" && !isDebit && can(session, "sale.merge") && !sale.customer?.isDefault && <MergeInvoicesButton id={sale.id} sym={sym} />}
    {sale.status !== "cancelled" && !signed && can(session, "sale.cancel") && (sale.status !== "final" || inEditWindow(sale.finalisedAt ?? sale.docDate, editDaysOf(session))) && <CancelSaleButton id={sale.id} sym={sym} owner={owner} />}
  </>);
  const status = sale.status === "cancelled" ? <Badge tone="red">{merge?.mergedInto ? "cancelled — merged" : "cancelled"}</Badge> : sale.status === "draft" ? <Badge>draft</Badge> : <Badge tone={payTone}>{sale.paymentStatus}</Badge>;
  const phone = sale.customer?.mobile && sale.customer.mobile !== "0000000000" ? sale.customer.mobile : null;
  // columns no line uses stay off the grid
  const hasDisc = sale.lines.some((r) => Number(r.l.lineDiscountValue)), hasTax = sale.lines.some((r) => Number(r.l.taxRate)), hasLot = sale.lines.some((r) => r.l.lotNumber);
  // the batches each line took — shown when one was picked, a line drew from more than one, or a batch is an investors' deal's
  const used = (can(session, "sale.choose_batch") || can(session, "stock.view")) && sale.status === "final" ? await lineBatchesUsed(await getDb(), session.business!.id, sale.id) : new Map<number, Array<{ receivedAt: string; lot: string | null; source: string | null; dealNo: string | null; qty: string }>>();
  const showUsed = [...used.values()].some((b) => b.length > 1 || b.some((x) => x.dealNo)) || sale.lines.some((r) => r.l.layerId);
  const hasBatch = hasLot || (used.size > 0 && showUsed);
  return (
    <div className="max-sm:flex max-sm:min-h-full max-sm:flex-col">
      {/* Phones (docs/mockups/phone.html, screen 7): number, big amount, customer, status — actions under ⋯ */}
      <div className="-mx-3 -mt-3 mb-3 bg-brand px-2 pb-4 text-white sm:hidden">
        <div className="flex h-12 items-center gap-1">
          <Link href="/sales" data-hotkey="cancel" aria-label="Back" className="grid h-11 w-11 place-items-center rounded-lg active:bg-white/15">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" className="h-6 w-6"><path d="M15 18l-6-6 6-6" /></svg>
          </Link>
          <span className="min-w-0 flex-1 truncate text-[15px] font-medium text-white/85">{sale.docNo ?? `Draft #${sale.id}`}</span>
          <ActionsSheet title={sale.docNo ?? `Draft #${sale.id}`}>
            {printable && canPrint && <PrintButton id={sale.id} format={defaultPrintFormat(sale)} />}
            {otherActions}
          </ActionsSheet>
        </div>
        <div className="px-2">
          <div className="text-[32px] font-bold leading-tight tracking-tight tabular-nums">{fmt(sale.grandTotal, sym)}</div>
          <div className="truncate text-[14px] text-white/80">{sale.customer?.displayName}{phone ? ` · ${phone}` : ""}</div>
          <div className="mt-2 flex flex-wrap items-center gap-2 [&>span:first-child]:bg-white">{status}<span className="text-[13px] text-white/75">{fmtDateTime(sale.docDate)}{sale.createdByName ? ` · by ${sale.createdByName}` : ""}</span></div>
        </div>
      </div>
      <div className="max-sm:hidden">
      <RecordHeader backHref="/sales" title={sale.docNo ?? `Draft #${sale.id}`} meta={<>{sale.customer && !sale.customer.isDefault ? <Link href={`/contacts/${sale.contactId}`} className="text-brand hover:underline">{sale.customer.displayName}</Link> : sale.customer?.displayName ?? "Walk-in customer"} · {sale.location?.name} · {fmtDateTime(sale.docDate)}</>}
        pills={<>{status}<Badge tone={sale.subType === "pos" ? "blue" : "neutral"}>{sale.subType === "pos" ? "Counter sale" : "Bill"}</Badge>{sale.status === "final" && (sale.subType === "pos" || sale.subType === "invoice") && <FeedbackSlot session={session} source="sale" sourceId={sale.id} mobile={sale.customer?.mobile} customer={sale.customer?.displayName} walkIn={!sale.customer || sale.customer.isDefault} />}</>}
        actions={<>
          {printable && canPrint && <Keyed k="P" label="print"><PrintButton id={sale.id} format={defaultPrintFormat(sale)} /></Keyed>}
          {share && canPrint && sale.status === "final" && <LinkButton variant="ghost" href={`/print/doc/delivery/${sale.id}`} target="_blank" title="Items and quantities, no prices — for the driver and the customer to sign">Delivery note</LinkButton>}
          {share && canPrint && <NetworkPrintButton id={sale.id} printers={printers.map((p) => ({ id: Number(p.id), name: p.name }))} />}
          {share && canShare && <Keyed k="S" label="share on WhatsApp"><ShareInvoiceButton inv={share} sym={sym} businessName={session.business!.name} /></Keyed>}
          {otherActions}
        </>} />
        <KeyLine keys={[printable && canPrint && ["P", "print"], share && canShare && ["S", "share"], sale.status === "final" && can(session, "sale.add_payment") && due > 0.005 && ["F8", "receive payment"], canReturn && ["R", "return items"], (canEdit || (sale.status === "draft" && can(session, "sale.create"))) && ["E", "edit"], ["Esc", "back to the list"]]} />
      </div>
      {merge?.mergedInto && (
        <div className="mb-3 rounded-md border border-[#c9d9f8] bg-brand-soft px-3 py-2 text-[13px] text-accent-2">
          This invoice was merged into <Link href={`/sales/${merge.mergedInto.id}`} className="font-mono font-semibold text-brand hover:underline">{merge.mergedInto.docNo}</Link> — its items and payments are there.
        </div>
      )}
      <div className="grid gap-3 lg:grid-cols-[1fr_340px] max-sm:mb-3">
        <div className="flex flex-col gap-3">
          {/* phones: one row per item — name, qty × price, amount */}
          <ul className="-mx-3 divide-y divide-line-soft border-y border-line bg-white sm:hidden">
            {sale.lines.map((r) => (
              <li key={r.l.id} className="flex items-center gap-3 px-4 py-2.5">
                <div className="min-w-0 flex-1">
                  <div className="truncate text-[15px] font-semibold">{r.productName}{r.variationName !== "DEFAULT" && <span className="font-normal text-ink-soft"> - {r.variationName}</span>}</div>
                  <div className="text-[13px] text-ink-soft tabular-nums">{Number(r.l.quantity)} {r.unit} × {fmt(r.l.unitPriceBeforeDiscount, sym)}{Number(r.l.lineDiscountValue) ? ` · −${Number(r.l.lineDiscountValue)}${r.l.lineDiscountType === "percentage" ? "%" : ""}` : ""}{Number(r.l.quantityReturned) > 0 ? ` · −${Number(r.l.quantityReturned)} returned` : ""}</div>
                </div>
                <span className="shrink-0 text-[15px] font-semibold tabular-nums">{fmt(r.l.lineTotal, sym)}</span>
              </li>
            ))}
          </ul>
          <div className="overflow-auto rounded-md border border-line bg-white shadow-[var(--shadow)] max-sm:hidden">
            <table className="dt">
              <thead><tr><th className="w-8 num">#</th><th>Item</th><th className="num">Qty</th><th className="num">Price</th>{hasDisc && <th className="num">Discount</th>}{hasTax && <th>Tax</th>}<th className="num">Line total</th>{hasBatch && <th>Batch</th>}</tr></thead>
              <tbody>{sale.lines.map((r) => (
                <tr key={r.l.id}><td className="num text-ink-soft">{r.l.lineNo}</td>
                  <td><Link href={`/products/${r.l.productId}`} className="font-medium text-brand hover:underline">{r.productName}</Link>{r.variationName !== "DEFAULT" && <span className="text-ink-soft"> - {r.variationName}</span>}<div className="font-mono text-[11px] text-ink-soft">{r.sku}{r.hsn ? ` · HSN ${r.hsn}` : ""}</div>{r.l.note && <div className="mt-0.5 whitespace-pre-wrap text-[12px] text-ink-soft">{r.l.note}</div>}</td>
                  <td className="num">{Number(r.l.quantity)} {r.unit}{Number(r.l.quantityReturned) > 0 && <div className="text-[10.5px] text-ink-soft">−{Number(r.l.quantityReturned)} returned</div>}</td>
                  <td className="num">{fmt(r.l.unitPriceBeforeDiscount, sym)}</td>{hasDisc && <td className="num text-ink-soft">{Number(r.l.lineDiscountValue) ? `${Number(r.l.lineDiscountValue)}${r.l.lineDiscountType === "percentage" ? "%" : ""}` : "—"}</td>}
                  {hasTax && <td className="text-ink-soft">{Number(r.l.taxRate) ? `${Number(r.l.taxRate)}%` : "—"}</td>}<td className="num font-semibold">{fmt(r.l.lineTotal, sym)}</td>{hasBatch && <td className="text-[12px]">{showUsed && used.get(r.l.id)?.length
                    ? used.get(r.l.id)!.map((b, k) => <div key={k} className="whitespace-nowrap"><span className="font-mono">{b.lot ?? b.source ?? fmtDate(b.receivedAt)}</span>{b.lot && b.source && <span className="text-ink-soft"> · {b.source}</span>}{b.dealNo && <span className="ml-1 rounded bg-amber-50 px-1 text-amber-900">{b.dealNo}</span>} × {Number(b.qty)}</div>)
                    : <span className="font-mono">{r.l.lotNumber ?? "—"}</span>}</td>}</tr>))}</tbody>
            </table>
          </div>
          {isDebit && sale.parentId && <Card><h2>Debit note</h2><p className="text-[13px]">Charges more on <Link href={`/sales/${sale.parentId}`} className="font-mono font-semibold text-brand hover:underline">{parentNo ?? `#${sale.parentId}`}</Link>{sale.notes ? ` — ${sale.notes}` : ""}</p></Card>}
          {debits.length > 0 && <Card><h2>Debit notes</h2><ul className="text-[12.5px]">{debits.map((n) => <li key={n.id} className="flex gap-3 py-1"><Link href={`/sales/${n.id}`} className="font-mono font-semibold text-brand hover:underline">{n.doc_no}</Link><span className="tabular-nums text-ink-soft">{fmtDate(n.doc_date)}</span><span className="flex-1">charge more</span><span className="font-semibold tabular-nums">{fmt(n.grand_total, sym)}</span></li>)}</ul></Card>}
          {sale.returns.length > 0 && <Card><h2>Returns and credit notes</h2><ul className="text-[12.5px]">{sale.returns.map((r) => <li key={r.id} className="flex gap-3 py-1"><span className="font-mono font-semibold">{r.docNo}</span><span className="tabular-nums text-ink-soft">{fmtDate(r.docDate)}</span><span className="flex-1">{(r.meta as { priceOnly?: boolean } | null)?.priceOnly ? `price lower${r.notes ? ` (${r.notes})` : ""} · ` : ""}{returnSummary(r)}</span><span className="font-semibold tabular-nums">{fmt(r.grandTotal, sym)}</span>{canPrint && <a href={`/print/doc/sale_return/${r.id}`} target="_blank" rel="noreferrer" className="text-brand hover:underline">Print</a>}{can(session, "sale.return.delete") && !zatca.some((z) => z.id === r.id) && einvoiceMetaOf(r.meta)?.status !== "generated" && !aspLocked(r.meta) && <CancelReturnButton id={r.id} docNo={r.docNo} kind="sale_return" />}</li>)}</ul></Card>}
          {sale.status !== "cancelled" && !!merge?.mergedFrom?.length && <Card><h2>Merged invoices</h2><ul className="text-[12.5px]">{merge.mergedFrom.map((m) => <li key={m.id} className="flex gap-3 py-1"><Link href={`/sales/${m.id}`} className="font-mono font-semibold text-brand hover:underline">{m.docNo}</Link><span className="tabular-nums text-ink-soft">{fmtDateTime(m.docDate)}</span><span className="flex-1" /><span className="font-semibold tabular-nums">{fmt(m.grandTotal, sym)}</span></li>)}</ul></Card>}
          {sale.notes && <Card><h2>Notes</h2><p className="whitespace-pre-wrap text-[13px]">{sale.notes}</p></Card>}
        </div>
        <div className="flex flex-col gap-3">
          <div className="rounded-md border border-line bg-white shadow-[var(--shadow)]">
            <div className="flex h-9 items-center justify-between border-b border-line-soft px-3"><span className="text-[13.5px] font-semibold text-ink">Money</span>{sale.status === "final" && <Badge tone={payTone}>{sale.paymentStatus}</Badge>}</div>
            <dl className="grid grid-cols-[1fr_auto] gap-y-1 px-3 py-2 text-[13px]">
              <dt className="text-ink-soft">Subtotal</dt><dd className="text-right tabular-nums">{fmt(sale.subtotal, sym)}</dd>
              {Number(sale.discountAmount) > 0 && <><dt className="text-ink-soft">Discount</dt><dd className="text-right tabular-nums text-accent">−{fmt(sale.discountAmount, sym)}</dd></>}
              <dt className="text-ink-soft">Tax (included)</dt><dd className="text-right tabular-nums">{fmt(sale.taxAmount, sym)}</dd>
              {sale.taxBreakup.map((c) => <Fragment key={c.component + c.rate}><dt className="pl-3 text-[11.5px] text-ink-soft">{c.component} {c.rate}%</dt><dd className="text-right text-[11.5px] tabular-nums text-ink-soft">{fmt(c.amount, sym)}</dd></Fragment>)}
              {Math.abs(Number(sale.roundOff)) >= 0.005 && <><dt className="text-ink-soft">Round off</dt><dd className="text-right tabular-nums">{fmt(sale.roundOff, sym)}</dd></>}
              <dt className="border-t border-line-soft pt-1 font-semibold">Bill total</dt><dd className="border-t border-line-soft pt-1 text-right font-semibold tabular-nums">{fmt(sale.grandTotal, sym)}</dd>
              {credited > 0.005 && <><dt className="text-ink-soft">Return credited</dt><dd className="text-right tabular-nums text-accent">−{fmt(credited, sym)}</dd></>}
              {returned - credited > 0.005 && <><dt className="pl-3 text-[11.5px] text-ink-soft">Returned, refunded or kept as credit</dt><dd className="text-right text-[11.5px] tabular-nums text-ink-soft">{fmt(returned - credited, sym)}</dd></>}
              <dt className="text-ink-soft">Paid</dt><dd className="text-right tabular-nums">{fmt(moneyPaid, sym)}</dd>
            </dl>
            <div className="flex items-end justify-between border-t border-line bg-zebra px-3 py-2"><span className="text-[12.5px] font-semibold text-ink-soft">{sale.status === "cancelled" ? "Cancelled · nothing to pay" : sale.status === "draft" ? "Not billed yet" : due > 0.005 ? "Still to pay" : "Fully paid · nothing due"}</span><span className={`text-[22px] font-semibold leading-none tabular-nums ${sale.status !== "cancelled" && due > 0.005 ? "text-accent-2" : "text-ink-soft"}`}>{fmt(sale.status === "cancelled" ? 0 : Math.max(due, 0), sym)}</span></div>
            {sale.status === "final" && can(session, "sale.add_payment") && (
              <div className="p-3 max-sm:hidden">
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
          {sale.payments.length > 0 && <Card><h2>Payments</h2><ul className="divide-y divide-line-soft text-[12.5px]">{sale.payments.map((x) => <li key={x.p.id} className="flex items-center gap-2 py-1.5"><span className="tabular-nums text-ink-soft">{fmtDateTime(x.p.paidAt)}</span><span className="flex-1">{x.method}{x.account ? ` · ${x.account}` : ""}{x.p.referenceNo ? ` · ${x.p.referenceNo}` : ""}</span><span className="font-semibold tabular-nums">{fmt(x.amount, sym)}</span>{fixes.has(x.p.id) && <FixPaymentButton fix={fixes.get(x.p.id)!} type="sale" methods={o.methods} accounts={o.accounts} sym={sym} />}</li>)}</ul></Card>}
          {zatca.length > 0 && <Card><h2>ZATCA</h2><ul className="divide-y divide-line-soft text-[12.5px]">{zatca.map((z) => (
            <li key={z.id} className="flex flex-wrap items-center gap-2 py-1.5">
              <span className="font-mono font-semibold">{z.docNo}</span>
              <span className="text-ink-soft">{z.kind === "standard" ? "B2B · cleared" : "B2C · reported"} · #{z.icv}</span>
              {z.node && <span className="font-semibold text-brand">signed on {pcLabel(z.node, z.nodeName)}</span>}
              <Badge tone={z.status === "reported" || z.status === "cleared" ? "green" : z.status === "warning" ? "amber" : z.status === "pending" ? "neutral" : "red"}>{z.status}</Badge>
              <span className="ml-auto flex gap-3">
                {canPrint && <EinvoicePdfButton id={z.id} ready={zatcaPdfReady(z)} />}
                <a href={`/api/zatca/${z.id}`} className="text-brand hover:underline">XML</a>
              </span>
              {!!(z.errors?.length || z.warnings?.length) && <div className="w-full text-[11.5px] text-ink-soft">{[...(z.errors ?? []), ...(z.warnings ?? [])].join(" · ")}</div>}
            </li>))}
            {/* an advance this bill deducted (ZATCA prepayment, services/zatca.ts) */}
            {(((sale.meta as { zatcaPrepaid?: Array<{ id: string; taxable: string; tax: string }> } | null)?.zatcaPrepaid) ?? []).map((p) => (
              <li key={p.id} className="flex items-center gap-2 py-1.5"><span className="flex-1">Less advance <span className="font-mono font-semibold">{p.id}</span> <span className="text-ink-soft">(VAT {fmt(p.tax, sym)})</span></span><span className="font-semibold tabular-nums">−{fmt(Number(p.taxable) + Number(p.tax), sym)}</span></li>))}
            </ul></Card>}
          {showEinv && <EinvoiceCard einvoice={einvoiceOn(session.business) && einvB2b} ewb={ewbOn(session.business)} inLimit={Number(sale.grandTotal) >= einvSet.ewbLimit}
            defaults={{ mode: einvSet.ewbDefaultMode, transporterId: einvSet.ewbTransporterId, transporterName: einvSet.ewbTransporterName }}
            rows={[{ id: sale.id, docNo: sale.docNo, kind: "invoice" as const, meta: einvMeta }, ...sale.returns.map((r) => ({ id: r.id, docNo: r.docNo, kind: "credit" as const, meta: einvoiceMetaOf(r.meta) }))]} />}
          {pintAe && <Card><h2>UAE e-invoice</h2><ul className="divide-y divide-line-soft text-[12.5px]">
            {[{ id: sale.id, docNo: sale.docNo, meta: sale.meta }, ...sale.returns.map((r) => ({ id: r.id, docNo: r.docNo, meta: r.meta }))].map((x) => {
              const m = aspMetaOf(x.meta);
              return (
                <li key={x.id} className="flex flex-col gap-1 py-1.5">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-mono font-semibold">{x.docNo}</span><span className="text-ink-soft">{x.id === sale.id ? "Tax invoice" : "Credit note"} · PINT AE</span>
                    {m && <Badge tone={m.status === "delivered" ? "green" : m.status === "rejected" || m.status === "error" || m.status === "fix" ? "red" : "amber"}>{m.status === "queued" ? "waiting to send" : m.status === "fix" ? "needs fixing" : m.status === "sent" ? "with the ASP" : m.status}</Badge>}
                    <span className="ml-auto flex gap-2">
                      {aspReady && can(session, "sale.einvoice") && <AspButtons id={x.id} status={m?.status ?? null} hasAspId={!!m?.aspId} />}
                      <a href={`/api/pint-ae/${x.id}`} className="text-brand hover:underline">XML</a>
                    </span>
                  </div>
                  {!!pintAeFix.get(x.id)?.length && <div className="text-[12px]"><b>Fix before it can be sent:</b><ul className="list-disc pl-4">{pintAeFix.get(x.id)!.map((p) => <li key={p}>{p}</li>)}</ul></div>}
                  {!!m?.errors?.length && m.status !== "delivered" && m.status !== "fix" && <div className="text-[11.5px] text-ink-soft">{m.errors.join(" · ")}</div>}
                  {m?.aspId && <div className="text-[11.5px] text-ink-soft">ASP id {m.aspId}{m.aspStatus ? ` · ${m.aspStatus}` : ""}</div>}
                </li>
              );
            })}
          </ul><p className="mt-1 text-[11.5px] text-ink-soft">{aspReady ? "Sent to your Accredited Service Provider, who delivers it over Peppol and reports it to the FTA." : "Set up your ASP in Settings › UAE VAT & e-invoicing to send these automatically; until then hand the XML over."}</p></Card>}
          <Card><h2>Details</h2><dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-[12.5px]"><dt className="text-ink-soft">Channel / Type</dt><dd className="flex items-center gap-1.5 font-medium"><span>{sale.subType === "pos" ? "Counter sale" : "Bill"}</span>{sale.source && sale.source !== sale.subType && <span className="text-[11px] text-ink-soft font-normal">(created via {sale.source === "pos" ? "the counter" : "the detailed bill screen"})</span>}</dd><dt className="text-ink-soft">Customer</dt><dd><Link href={`/contacts/${sale.contactId}`} className="text-brand hover:underline">{sale.customer?.displayName}</Link>{sale.customer?.mobile && sale.customer.mobile !== "0000000000" && ` · ${showPhone(sale.customer.mobile, businessCountry(session.business))}`}</dd><dt className="text-ink-soft">Billed by</dt><dd>{sale.createdByName}</dd>{sale.agentName && <><dt className="text-ink-soft">Sales agent</dt><dd>{sale.agentName}</dd></>}<dt className="text-ink-soft">Created</dt><dd>{fmtDateTime(sale.createdAt)}</dd></dl></Card>
        </div>
      </div>
      {/* Phones: the bill's main moves under the thumb — print, share, receive what is due */}
      {share && (
        <div className="sticky bottom-0 z-10 -mx-3 -mb-3 mt-auto flex gap-2 border-t border-line bg-white p-3 sm:hidden">
          {canPrint && <PrintIconButton id={sale.id} format={defaultPrintFormat(sale)} />}
          {canShare && <ShareInvoiceButton inv={share} sym={sym} businessName={session.business!.name} className={`!h-12 ${due > 0.005 && can(session, "sale.add_payment") ? "shrink-0" : "flex-1"}`} />}
          {can(session, "sale.add_payment") && (
            <SalePayForm id={sale.id} docNo={sale.docNo} due={due} methods={o.methods} accounts={o.accounts} sym={sym} hotkey={false} className="!h-12 flex-1 !text-[15px]" label={`Receive ${fmt(due, sym)}`}
              customer={sale.customer ? { id: sale.customer.id, name: sale.customer.displayName, mobile: sale.customer.mobile, isDefault: sale.customer.isDefault } : null} />
          )}
        </div>
      )}
    </div>
  );
}
