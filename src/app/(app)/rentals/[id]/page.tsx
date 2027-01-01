import { payChoices } from "@/lib/payments/branch-accounts";
import Link from "next/link";
import { notFound } from "next/navigation";
import { can, ForbiddenError, requireSession } from "@/lib/auth/session";
import { getRental, rentalAddonList, rentalOptions } from "@/lib/services/rental-queries";
import { getDb } from "@/lib/db/client";
import { listAttachments, listAttachmentsMany } from "@/lib/services/attachments";
import { UnitPhotos } from "@/components/rentals/UnitPhotos";
import { Attachments } from "@/components/shared/Attachments";
import { SignaturesCard } from "@/components/shared/Signature";
import { RentalAddonsCard } from "@/components/rentals/RentalAddonsCard";
import { RentalShare } from "@/components/rentals/RentalShare";
import { Badge, Card, RecordHeader } from "@/components/ui";
import { RentalActions } from "@/components/rentals/RentalActions";
import { STATUS_LABEL, STATUS_TONE } from "@/components/rentals/util";
import { fmt } from "@/components/documents/money";
import { fmtDateTime } from "@/lib/format";
import { businessCountry } from "@/lib/countries";
import { showPhone } from "@/lib/phone-core";
import { contactIdOf, LEDGER_LABEL, ledgerTotals, owedTx, rentalCommissionTx, rentalLedgerTx } from "@/lib/services/rental-desk";
import { agentOptions } from "@/lib/services/commissions";
import { rentalBillEditState } from "@/lib/services/rental-bill-edit";
import { billOwner } from "@/lib/services/reviews";
import { breakdownText, durationText } from "@/lib/services/rental-pricing";
import { FeedbackSlot } from "@/components/feedback/FeedbackSlot";
import { VideoSlot } from "@/components/video/VideoSlot";
import { ContactIdCard } from "@/components/rentals/ContactIdCard";

const EVENT_LABEL: Record<string, string> = { adjusted: "Discount / insurance changed", swapped: "Unit swapped", addon_added: "Add-on added", addon_removed: "Add-on removed", addon_returned: "Add-on back", item_added: "Item added", interim_billed: "Interim bill", quote_accepted: "Quote accepted by the customer", created: "Created", updated: "Changed", confirmed: "Confirmed — items booked", handed_over: "Handed over", deposit_taken: "Deposit taken", advance_taken: "Advance taken", extended: "Extended", returned: "Taken back", settled: "Billed & settled", bill_edited: "Bill changed", closed: "Closed", cancelled: "Cancelled", link_changed: "Quote link changed", whatsapp: "WhatsApp" };
const PRICING_NOTE: Record<string, string> = { forced: "charged on one tier (set by staff)", manual: "breakdown typed by staff", same_tier: "extended on the same tier" };
const BOOKING_TONE: Record<string, "neutral" | "green" | "amber" | "red" | "blue"> = { held: "blue", out: "amber", returned: "green", cancelled: "red", swapped: "neutral" };

export default async function RentalView({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const { id } = await params;
  const sp = await searchParams;
  const initial = typeof sp.do === "string" ? sp.do : null;
  const session = await requireSession();
  if (!can(session, "rental.view_all") && !can(session, "rental.view_own")) throw new ForbiddenError("rental.view_own");
  const [r, options, defs] = await Promise.all([getRental(session, Number(id)), rentalOptions(session), rentalAddonList(session, { activeOnly: true })]);
  if (!r) notFound();
  const o = { ...options, ...payChoices(options.methods, options.accounts, r.locationId) };
  const db = await getDb();
  const [files, contactFiles] = await Promise.all([listAttachments(db, session.business!.id, "rental", r.id), listAttachments(db, session.business!.id, "contact", r.contactId)]);
  const unitFiles = await listAttachmentsMany(db, session.business!.id, "rental_booking", r.bookings.map((b) => Number(b.id)));
  const canUnitPhotos = can(session, "rental.update") || can(session, "rental.handover") || can(session, "rental.take_back");
  const idProofMissing = r.settings.idProofRequired && !files.some((f) => f.kind === "id_proof") && !contactFiles.some((f) => f.kind === "id_proof");
  const live = r.bookings.filter((b) => b.status === "held" || b.status === "out");
  const liveLineIds = new Set(live.map((b) => b.line_id));
  const items = [...new Map(r.lines.map((l) => [l.product_id, { productId: l.product_id, name: l.name }])).values()];
  const sym = o.sym;
  const out = r.bookings.filter((b) => b.status === "out");
  const back = r.bookings.filter((b) => b.status === "returned").length;
  const total = Number(r.money.total);
  const bid = session.business!.id;
  const [ledger, owed, commission, idv, agents] = await Promise.all([rentalLedgerTx(db, bid, r), owedTx(db, bid, r), rentalCommissionTx(db, session, r), contactIdOf(db, bid, r.contactId), agentOptions(session)]);
  const totals = ledgerTotals(ledger);
  // a bill made on another PC (docs/18 §7g) is changed only there
  const billed = r.money.bill?.status === "final" ? r.money.bill : null;
  const [editable, billAt] = await Promise.all([rentalBillEditState(session, r), billed ? billOwner(db.$client, bid, billed.id) : null]);
  const billEdit = editable.can && billAt ? { can: false, why: `Made on another PC (${billAt}), so it is changed there.` } : editable;
  const money = (v: string) => fmt(v, sym);
  const unpinned = r.lines.filter((l) => l.tracking === "unit" && !l.serial_id).length;
  const deletable = r.status === "draft" && !r.saleDocumentId && ledger.length === 0;
  // cancelled with no charge: the bill was dropped, so nothing is to pay
  const noBill = r.money.bill?.status === "cancelled" || (r.status === "cancelled" && !r.money.bill);
  const canId = can(session, "contact.customer.update") || can(session, "rental.update") || can(session, "rental.confirm") || can(session, "rental.handover");
  const COMMISSION_STATE = { earned: "earned", no_rule: "no rule for this person", waiting: "on the final bill", none: "nothing earned" } as const;
  return (
    <div>
      <RecordHeader backHref="/rentals" title={r.rentNo}
        meta={<><Link href={`/contacts/${r.contact?.id}`} className="text-brand hover:underline">{r.contact?.name}</Link> · {showPhone(r.contact?.mobile, businessCountry(session.business))}{r.contact?.mobile && <> <a href={`tel:${r.contact.mobile}`} className="text-brand hover:underline">Call</a></>} · <span className={r.overdue ? "font-semibold text-red-700" : ""}>{fmtDateTime(r.startAt)} → {fmtDateTime(r.endAt)}</span> · {r.location?.name}</>}
        pills={<><Badge tone={STATUS_TONE[r.status] ?? "neutral"}>{STATUS_LABEL[r.status] ?? r.status}</Badge>{r.quoteAcceptedAt && r.status === "draft" && <Badge tone="green">accepted by {r.quoteAcceptedName}</Badge>}{idProofMissing && ["draft", "confirmed"].includes(r.status) && <Badge tone="amber">ID proof needed</Badge>}{r.settings.idVerifiedRequired && !idv.verifiedAt && ["draft"].includes(r.status) && <Badge tone="amber">ID not verified</Badge>}{Number(owed.total) > 0.005 && <Badge tone="amber">we owe {money(owed.total)}</Badge>}{r.overdue && <Badge tone="red">overdue</Badge>}{r.status === "out" && back > 0 && <Badge tone="amber">{back} of {out.length + back} back</Badge>}{["returned", "closed"].includes(r.status) && <FeedbackSlot session={session} source="rental" sourceId={r.id} mobile={r.contact?.mobile} customer={r.contact?.name} />}</>}
        actions={<RentalActions sym={sym} methods={o.methods} accounts={o.accounts} initial={initial}
          r={{ id: r.id, rentNo: r.rentNo, status: r.status, endAt: r.endAt.toISOString(), depositRequired: r.depositRequired, cancellationFee: r.settings.cancellationFee,
            money: { total: r.money.total, held: r.money.held, advanceLeft: r.money.advanceLeft, due: r.money.due, billStatus: r.money.bill?.status ?? null },
            outBookings: out.map((b) => ({ id: b.id, name: b.name, serial: b.serial, qty: b.qty, endAt: b.end_at, bulk: !b.serial })),
            locationId: r.locationId, startAt: r.startAt.toISOString(), earlyReturn: r.settings.earlyReturn, billedUntil: r.billedUntil?.toISOString() ?? null, idProofMissing,
            interimDue: r.canBillSoFar,
            liveLines: r.lines.filter((l) => liveLineIds.has(l.id)).map((l) => ({ id: l.id, name: l.name, serial: l.serial, endAt: l.end_at })),
            swappable: live.filter((b) => b.serial).map((b) => ({ id: b.id, name: b.name, serial: b.serial, status: b.status })),
            addons: r.addons.filter((a) => !a.returnCondition).map((a) => ({ id: a.id, name: a.name, qty: a.qty })),
            discountType: (r.discountType as "fixed" | "percentage" | null) ?? null, discountValue: r.discountValue,
            lines: r.lines.map((l) => ({ id: l.id, name: l.name, serial: l.serial, insurance: l.insurance, hasInsurance: l.has_insurance })),
            owed: { advance: owed.advance, deposit: owed.deposit, total: owed.total }, started: !!r.handedOverAt, unpinned,
            agents, agentId: r.commissionAgentId ?? null, insuranceTerms: r.insuranceTerms ?? null, insuranceDefault: r.settings.insuranceTerms, deletable,
            bill: billEdit.can && billed ? { docNo: billed.docNo, total: billed.total, paid: billed.paid, discountType: (r.discountType as "fixed" | "percentage" | null) ?? null, discountValue: r.discountValue,
              customer: r.contact ? { id: r.contact.id, name: r.contact.name, mobile: r.contact.mobile } : null,
              lines: r.lines.map((l) => ({ id: l.id, name: l.name, serial: l.serial, rent: l.rent, billedRent: l.billed_rent, lateFee: l.late_fee, damage: l.damage })),
              addons: r.addons.filter((a) => (a.returnCondition && a.returnCondition !== "good") || Number(a.charge) > 0).map((a) => ({ id: a.id, name: a.name, charge: a.charge })) } : null }}
          can={{ discount: can(session, "rental.discount") || can(session, "rental.edit_price"), swap: can(session, "rental.swap"), update: can(session, "rental.update"), confirm: can(session, "rental.confirm"), handover: can(session, "rental.handover"), extend: can(session, "rental.extend"), takeBack: can(session, "rental.take_back"), bill: can(session, "rental.bill"), cancel: can(session, "rental.cancel"), depositCollect: can(session, "rental.deposit_collect"), depositApply: can(session, "rental.deposit_apply"), depositRefund: can(session, "rental.deposit_refund"), chargeDamage: can(session, "rental.charge_damage"), waiveLateFee: can(session, "rental.waive_late_fee"), refund: can(session, "rental.refund"), remove: can(session, "rental.delete"), editPrice: can(session, "rental.edit_price"), credit: can(session, "sale.credit_sale"), payRefund: can(session, "payment.refund") }} />} />
      <div className="grid gap-3 lg:grid-cols-[1fr_340px]">
        <div className="flex flex-col gap-3">
          <div className="overflow-auto rounded-md border border-line bg-white shadow-[var(--shadow)]">
            <table className="dt">
              <thead><tr><th>Item</th><th className="num">Qty</th><th>Unit</th><th>Period</th><th className="num fig">Rent</th><th className="num">Insurance</th><th className="num">Late / damage</th><th className="num">Deposit</th></tr></thead>
              <tbody>{r.lines.map((l) => (
                <tr key={l.id}>
                  <td><Link href={`/products/${l.product_id}`} className="font-medium text-brand hover:underline">{l.name}</Link>{l.price_override && <div className="text-[11px] text-ink-soft">price changed: {l.override_reason}</div>}
                    {l.pricing_mode !== "auto" && <div className="text-[11px] text-ink-soft">{PRICING_NOTE[l.pricing_mode] ?? l.pricing_mode}</div>}</td>
                  <td className="num">{Number(l.qty)}</td>
                  <td className="font-mono text-[12px]">{l.serial ?? (l.tracking === "unit" ? "picked at Confirm" : "—")}</td>
                  <td className="text-[12.5px]">{l.label} <span className="text-ink-soft">· {durationText(l.start_at, l.end_at)}</span>
                    {(new Date(l.start_at).getTime() !== r.startAt.getTime() || new Date(l.end_at).getTime() !== r.endAt.getTime()) && <div className="text-[11px] text-ink-soft">{fmtDateTime(l.start_at)} → {fmtDateTime(l.end_at)}</div>}
                    {(l.breakdown ?? []).length > 0 && <div className="text-[11px] text-ink-soft">{breakdownText(l.breakdown, money)}</div>}
                    {l.tax_name && <div className="text-[11px] text-ink-soft">{l.tax_name}{l.tax_rate ? ` ${Number(l.tax_rate)}%` : ""} · {l.tax_inclusive ? "included in the rent" : "added on top"}</div>}</td>
                  <td className="num">{fmt(l.rent, sym)}</td>
                  <td className="num text-ink-soft">{Number(l.insurance_amount) ? fmt(l.insurance_amount, sym) : "—"}</td>
                  <td className="num">{Number(l.late_fee) + Number(l.damage) ? fmt(Number(l.late_fee) + Number(l.damage), sym) : "—"}</td>
                  <td className="num text-ink-soft">{fmt(l.deposit, sym)}</td>
                </tr>))}</tbody>
            </table>
          </div>
          {r.bookings.length > 0 && <Card><h2>Bookings</h2>
            <table className="dt"><thead><tr><th>Item</th><th>Unit / qty</th><th>Due back</th><th>Status</th><th>Out</th><th>Back</th><th className="num">Late fee</th><th>Photos</th></tr></thead>
              <tbody>{r.bookings.map((b) => (
                <tr key={b.id}>
                  <td>{b.name}</td><td className="font-mono text-[12px]">{b.serial ?? Number(b.qty)}</td>
                  <td className={`tabular-nums text-[12.5px] ${b.status === "out" && new Date(b.end_at) < new Date() ? "font-semibold text-red-700" : ""}`}>{fmtDateTime(b.end_at)}</td>
                  <td><Badge tone={BOOKING_TONE[b.status] ?? "neutral"}>{b.status}</Badge>{b.return_condition && b.return_condition !== "good" && <Badge tone="red">{b.return_condition}</Badge>}</td>
                  <td className="tabular-nums text-[12px]">{b.handed_over_at ? fmtDateTime(b.handed_over_at) : "—"}</td>
                  <td className="tabular-nums text-[12px]">{b.returned_at ? fmtDateTime(b.returned_at) : "—"}</td>
                  <td className="num">{Number(b.late_fee) ? fmt(b.late_fee, sym) : "—"}</td>
                  <td><UnitPhotos bookingId={Number(b.id)} label={`${b.name}${b.serial ? ` · ${b.serial}` : ""}`} initial={unitFiles.get(Number(b.id)) ?? []} canEdit={canUnitPhotos && b.status !== "cancelled"} /></td>
                </tr>))}</tbody></table>
          </Card>}
          <VideoSlot session={session} entity="rental" entityId={r.id} subject={`${r.rentNo} · ${r.contact?.name ?? ""}`} defaultStage={r.status === "out" ? "return" : "handover"} />
          <Card><Attachments entity="rental" entityId={r.id} initial={files.filter((f) => f.kind !== "signature")} kinds={["id_proof", "photo", "before", "after"]} title="ID proof & photos"
            canEdit={can(session, "rental.create") || can(session, "rental.update") || can(session, "rental.handover") || can(session, "rental.take_back")} />
            {contactFiles.some((f) => f.kind === "id_proof") && <p className="mt-1 text-[12px] text-ink-soft">The customer also has ID proof on their <Link href={`/contacts/${r.contactId}`} className="text-brand hover:underline">contact</Link>.</p>}
            <p className="mt-1 text-[12px] text-ink-soft">“Before” = condition at hand over, “After” = condition when it came back.</p></Card>
          {r.status !== "draft" && <SignaturesCard entity="rental" entityId={r.id} items={files} moments={["handover"]} canSign={can(session, "rental.handover")} />}
          {r.notes && <Card><h2>Notes</h2><p className="whitespace-pre-wrap text-[13px]">{r.notes}</p></Card>}
          <Card><h2>Timeline</h2>
            <ul className="divide-y divide-line-soft text-[12.5px]">{r.events.map((e) => (
              <li key={e.id} className="flex gap-3 py-1.5"><span className="w-36 shrink-0 tabular-nums text-ink-soft">{fmtDateTime(e.at)}</span><span className="flex-1"><b>{EVENT_LABEL[e.event] ?? e.event}</b>{e.note ? ` — ${e.note}` : ""}{e.user ? <span className="text-ink-soft"> · {e.user}</span> : e.event === "interim_billed" ? <span className="text-ink-soft"> · automatic</span> : null}</span>{e.amount && <span className="tabular-nums">{fmt(e.amount, sym)}</span>}</li>
            ))}</ul>
          </Card>
        </div>
        <div className="flex flex-col gap-3">
          <div className="rounded-md border border-line bg-white shadow-[var(--shadow)]">
            <div className="flex h-9 items-center justify-between border-b border-line-soft px-3"><span className="text-[11px] font-semibold uppercase tracking-wider text-ink-soft">Money</span>{r.money.bill && <Link href={`/sales/${r.money.bill.id}`} className="text-[12px] text-brand hover:underline">{r.money.bill.status === "final" ? `Bill ${r.money.bill.docNo}` : r.money.bill.status === "cancelled" ? "Bill cancelled" : "Draft bill"}</Link>}</div>
            <dl className="grid grid-cols-[1fr_auto] gap-y-1 px-3 py-2 text-[13px]">
              {Number(r.money.discount) > 0 && <><dt className="text-ink-soft">Discount</dt><dd className="text-right tabular-nums text-accent">−{fmt(r.money.discount, sym)}</dd></>}
              {r.delivery?.required && <><dt className="text-ink-soft">Delivery & pickup</dt><dd className="text-right tabular-nums">{fmt(Number(r.delivery.charge ?? 0) + Number(r.delivery.pickupCharge ?? 0), sym)}</dd></>}
              {Number(r.money.tax) > 0 && <><dt className="text-ink-soft">Tax</dt><dd className="text-right tabular-nums">{fmt(r.money.tax, sym)}</dd></>}
              {Number(r.money.addons) > 0 && <><dt className="text-ink-soft">Add-ons</dt><dd className="text-right tabular-nums">{fmt(r.money.addons, sym)}</dd></>}
              {Number(r.money.interimBilled) > 0 && <><dt className="text-ink-soft">On interim bills</dt><dd className="text-right tabular-nums">{fmt(r.money.interimBilled, sym)}{Number(r.money.interimDue) > 0 ? ` (${fmt(r.money.interimDue, sym)} due)` : ""}</dd></>}
              <dt className="font-semibold">{Number(r.money.interimBilled) > 0 ? "Last bill" : "Rental total"}</dt><dd className="text-right font-semibold tabular-nums">{fmt(total, sym)}</dd>
              <dt className="text-ink-soft">Advance taken</dt><dd className="text-right tabular-nums">{fmt(r.money.advanceTaken, sym)}{Number(r.money.advanceLeft) > 0 && Number(r.money.advanceLeft) !== Number(r.money.advanceTaken) ? ` (${fmt(r.money.advanceLeft, sym)} unused)` : ""}</dd>
              <dt className="text-ink-soft">Deposit asked</dt><dd className="text-right tabular-nums">{fmt(r.depositRequired, sym)}</dd>
              <dt className="text-ink-soft">Deposit held</dt><dd className="text-right tabular-nums">{fmt(r.money.held, sym)}</dd>
            </dl>
            <div className="flex items-end justify-between border-t border-line bg-zebra px-3 py-2">
              <span className="text-[12.5px] font-semibold text-ink-soft">{noBill ? "Nothing to pay" : r.money.due != null ? (Number(r.money.due) > 0 ? "Due on the bill" : "Bill paid") : "To pay (after advance)"}</span>
              <span className="text-[22px] font-semibold leading-none tabular-nums text-accent-2">{fmt(noBill ? 0 : r.money.due != null ? r.money.due : Math.max(total - Number(r.money.advanceLeft), 0), sym)}</span>
            </div>
          </div>
          {billEdit.why && <p className="px-1 text-[12px] text-ink-soft">{billEdit.why}</p>}
          {Number(owed.total) > 0.005 && <div className="rounded-md border border-amber-300 bg-amber-50 px-3 py-2 text-[12.5px]"><b>We owe the customer {money(owed.total)}</b>
            <div className="text-ink-soft">{[Number(owed.advance) > 0 ? `unused advance ${money(owed.advance)}` : "", Number(owed.deposit) > 0 ? `deposit ${money(owed.deposit)}` : ""].filter(Boolean).join(" · ")}. Use Refund to pay it back in cash or keep it in their wallet.</div></div>}
          <Card><h2>Payments</h2>
            {ledger.length === 0 ? <p className="text-[12px] text-ink-soft">No money taken yet.</p> : <>
              <ul className="divide-y divide-line-soft text-[12px]">{ledger.map((l) => (
                <li key={l.key} className="flex gap-2 py-1"><span className="flex-1"><b>{LEDGER_LABEL[l.kind]}</b>{l.billNo ? ` · ${l.billNo}` : ""}
                  <span className="block text-[11px] text-ink-soft">{fmtDateTime(l.at)}{l.method ? ` · ${l.method}` : ""}{l.who ? ` · ${l.who}` : ""}{l.ref ? ` · ref ${l.ref}` : ""}{l.note ? ` · ${l.note}` : ""}</span></span>
                  <span className={`tabular-nums ${!l.moves ? "text-ink-soft" : Number(l.amount) < 0 ? "text-red-700" : ""}`}>{Number(l.amount) < 0 ? "−" : l.moves ? "" : "("}{money(String(Math.abs(Number(l.amount))))}{!l.moves && Number(l.amount) >= 0 ? ")" : ""}</span></li>))}</ul>
              <div className="mt-1 flex justify-between border-t border-line-soft pt-1 text-[12px]"><span className="text-ink-soft">In {money(totals.in)} · out {money(totals.out)}</span><b className="tabular-nums">{money(totals.net)}</b></div>
              <p className="text-[11px] text-ink-soft">Amounts in brackets only move money already taken.</p></>}
          </Card>
          <Card><ContactIdCard contactId={r.contactId} value={idv} canEdit={canId} required={r.settings.idVerifiedRequired} /></Card>
          <RentalAddonsCard rentalId={r.id} lines={r.addons} defs={defs} items={items} editable={["draft", "confirmed", "out"].includes(r.status) && can(session, "rental.update")} canTypePrice={can(session, "rental.edit_price")} sym={sym} />
          {(r.interim.length > 0 || r.nextMonthlyBill) && <Card><h2>Interim bills</h2><ul className="divide-y divide-line-soft text-[12.5px]">{r.interim.map((b) => (
            <li key={b.id} className="flex justify-between gap-2 py-1"><Link href={`/sales/${b.document_id}`} className="text-brand hover:underline">{b.doc_no ?? "Bill"}</Link><span className="text-ink-soft">to {fmtDateTime(b.period_end)}</span><span className="tabular-nums">{fmt(b.total, sym)}</span></li>))}</ul>
            {r.nextMonthlyBill && <p className="mt-1 text-[12px] text-ink-soft">Next monthly bill by itself on {fmtDateTime(r.nextMonthlyBill)} (Settings › Rental).</p>}</Card>}
          {r.status !== "cancelled" && <Card><h2>{r.status === "draft" ? "Share the quote" : "Message the customer"}</h2>
            <RentalShare token={r.publicToken} mobile={r.contact?.mobile ?? null} altMobile={r.contact?.altMobile ?? null} status={r.status} overdue={r.overdue}
              data={{ rentNo: r.rentNo, customer: r.contact?.name ?? "", shop: session.business!.name, startAt: r.startAt.toISOString(), endAt: r.endAt.toISOString(), total: fmt(r.money.fullTotal, sym), deposit: Number(r.depositRequired) > 0 ? fmt(r.depositRequired, sym) : undefined, items: r.lines.map((l) => l.name).join(", "), timeZone: session.business!.timeZone }} />
          </Card>}
          <Card><h2>Details</h2><dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-[12.5px]">
            <dt className="text-ink-soft">Fleet</dt><dd>{r.location?.name}</dd>
            {r.delivery?.required && <><dt className="text-ink-soft">Deliver to</dt><dd className="whitespace-pre-wrap">{r.delivery.address || "—"}</dd></>}
            {r.delivery?.required && r.delivery.at && <><dt className="text-ink-soft">Delivery at</dt><dd>{fmtDateTime(r.delivery.at)}</dd></>}
            {r.delivery?.required && r.delivery.pickupAt && <><dt className="text-ink-soft">Pickup at</dt><dd>{fmtDateTime(r.delivery.pickupAt)}</dd></>}
            {commission && <><dt className="text-ink-soft">Commission</dt><dd>{commission.earner}{commission.picked ? "" : " (who made it)"} · <span className={commission.state === "earned" ? "text-accent" : "text-ink-soft"}>{commission.state === "earned" ? `${money(commission.earned)} earned` : COMMISSION_STATE[commission.state]}</span></dd></>}
            {r.insuranceTerms && <><dt className="text-ink-soft">Insurance terms</dt><dd className="whitespace-pre-wrap">{r.insuranceTerms}</dd></>}
            <dt className="text-ink-soft">Created</dt><dd>{fmtDateTime(r.createdAt)}</dd>
            {r.confirmedAt && <><dt className="text-ink-soft">Confirmed</dt><dd>{fmtDateTime(r.confirmedAt)}</dd></>}
            {r.handedOverAt && <><dt className="text-ink-soft">Handed over</dt><dd>{fmtDateTime(r.handedOverAt)}</dd></>}
            {r.returnedAt && <><dt className="text-ink-soft">All back</dt><dd>{fmtDateTime(r.returnedAt)}</dd></>}
            {r.cancelReason && <><dt className="text-ink-soft">Cancelled</dt><dd>{r.cancelReason}</dd></>}
          </dl></Card>
        </div>
      </div>
    </div>
  );
}
