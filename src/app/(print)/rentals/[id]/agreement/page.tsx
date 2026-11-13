import { notFound } from "next/navigation";
import { can, ForbiddenError, requireSession } from "@/lib/auth/session";
import { getRental } from "@/lib/services/rental-queries";
import { fmt } from "@/components/documents/money";
import { fmtDateTime } from "@/lib/format";
import { PrintButton } from "@/components/rentals/PrintButton";
import { getDb } from "@/lib/db/client";
import { listAttachments } from "@/lib/services/attachments";
import { latestSignatures } from "@/lib/signatures";
import { businessCountry } from "@/lib/countries";
import { showPhone } from "@/lib/phone-core";
import { LEDGER_LABEL, owedTx, rentalLedgerTx } from "@/lib/services/rental-desk";
import { breakdownText, durationText } from "@/lib/services/rental-pricing";

/**
 * A4 rental quote (draft) / rental agreement (confirmed onwards): terms, items with serials and their price breakdown,
 * start / end, deposit, the payment history and a PAID / BALANCE DUE stamp. Settings › Rental › agreement layout picks
 * classic (roomy) or compact (one page, smaller type).
 */
export default async function RentalAgreement({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ auto?: string }> }) {
  const { id } = await params;
  const { auto } = await searchParams;
  const session = await requireSession();
  if (!can(session, "rental.view_all") && !can(session, "rental.view_own")) throw new ForbiddenError("rental.view_own");
  const r = await getRental(session, Number(id));
  if (!r) notFound();
  const b = session.business!; const sym = b.currencySymbol;
  const quote = r.status === "draft";
  const db = await getDb();
  const signed = quote ? undefined : latestSignatures(await listAttachments(db, b.id, "rental", r.id)).handover;
  const [ledger, owed] = await Promise.all([rentalLedgerTx(db, b.id, r), owedTx(db, b.id, r)]);
  const money = (v: string) => fmt(v, sym);
  const compact = r.settings.agreementStyle === "compact";
  const paid = ledger.filter((l) => l.moves && Number(l.amount) > 0 && l.kind !== "deposit").reduce((a, l) => a + Number(l.amount), 0) - ledger.filter((l) => l.moves && Number(l.amount) < 0 && l.kind !== "deposit_refund").reduce((a, l) => a - Number(l.amount), 0);
  const balance = Math.max(Number(r.money.fullTotal) - paid, 0);
  const stamp = quote || r.status === "cancelled" ? null : balance <= 0.005 ? "PAID" : "BALANCE DUE";
  const subtotal = r.lines.reduce((a, l) => a + Number(l.rent) + Number(l.insurance_amount), 0);
  // insurance terms: each insured item's own terms (snapshot), else the shop's
  const insured = r.lines.filter((l) => l.insurance);
  const own = [...new Map(insured.filter((l) => l.insurance_terms).map((l) => [l.insurance_terms!, l.name])).entries()].map(([terms, name]) => ({ name, terms }));
  const insTerms = r.insuranceTerms && insured.length ? [{ name: "", terms: r.insuranceTerms }] : [...own, ...(insured.some((l) => !l.insurance_terms) && r.settings.insuranceTerms ? [{ name: own.length ? "other items" : "", terms: r.settings.insuranceTerms }] : [])];
  return (
    <div className={`relative mx-auto bg-white text-black shadow print:shadow-none ${compact ? "p-5 text-[11px] leading-tight" : "p-8 text-[12.5px] leading-snug"}`} style={{ width: "210mm", minHeight: "297mm" }}>
      {stamp && <div className={`pointer-events-none absolute right-10 top-28 rotate-[-12deg] rounded border-4 px-3 py-1 text-[22px] font-black tracking-widest opacity-70 ${stamp === "PAID" ? "border-green-700 text-green-700" : "border-red-700 text-red-700"}`}>{stamp}{stamp === "BALANCE DUE" ? <div className="text-center text-[13px] tracking-normal">{fmt(balance, sym)}</div> : null}</div>}
      <style>{`@media print { @page { size: A4; margin: 12mm; } body { background: #fff; } .no-print { display: none } } table.t { width: 100%; border-collapse: collapse } table.t th, table.t td { border-bottom: 1px solid #ddd; padding: 4px 6px; text-align: left; vertical-align: top } table.t .r { text-align: right }`}</style>
      <PrintButton auto={auto !== "0"} />
      <div className="flex items-start justify-between border-b border-black pb-3">
        <div><div className="text-[18px] font-bold">{b.name}</div>{r.location?.name && <div>{r.location.name}</div>}</div>
        <div className="text-right"><div className="text-[16px] font-bold uppercase">{quote ? "Rental quote" : "Rental agreement"}</div><div className="font-mono">{r.rentNo}</div><div>{fmtDateTime(new Date())}</div></div>
      </div>
      <div className="mt-3 grid grid-cols-2 gap-4">
        <div><div className="text-[11px] uppercase text-gray-500">Customer</div><div className="font-semibold">{r.contact?.name}</div><div>{showPhone(r.contact?.mobile, businessCountry(session.business))}</div>{r.delivery?.required && r.delivery.address && <div className="whitespace-pre-wrap">Deliver to: {r.delivery.address}</div>}</div>
        <div><div className="text-[11px] uppercase text-gray-500">Rental period</div><div><b>From</b> {fmtDateTime(r.startAt)}</div><div><b>Return by</b> {fmtDateTime(r.endAt)}</div>
          {r.delivery?.required && r.delivery.at && <div><b>Delivery</b> {fmtDateTime(r.delivery.at)}</div>}
          {r.delivery?.required && r.delivery.pickupAt && <div><b>Pickup</b> {fmtDateTime(r.delivery.pickupAt)}</div>}</div>
      </div>
      <table className="t mt-4">
        <thead><tr><th>#</th><th>Item</th><th>Serial no.</th><th>Qty</th><th>Period</th><th className="r">Rent</th><th className="r">Insurance</th><th className="r">Deposit</th></tr></thead>
        <tbody>{r.lines.map((l, i) => (
          <tr key={l.id}><td>{i + 1}</td><td>{l.name}</td><td className="font-mono">{l.serial ?? "—"}</td><td>{Number(l.qty)}</td><td>{l.label} · {durationText(l.start_at, l.end_at)}{(new Date(l.start_at).getTime() !== r.startAt.getTime() || new Date(l.end_at).getTime() !== r.endAt.getTime()) && <div className="text-[10.5px] text-gray-600">{fmtDateTime(l.start_at)} → {fmtDateTime(l.end_at)}</div>}{(l.breakdown ?? []).length > 0 && <div className="text-[10.5px] text-gray-600">{breakdownText(l.breakdown, money)}</div>}{l.tax_name && <div className="text-[10.5px] text-gray-600">{l.tax_name}{l.tax_rate ? ` ${Number(l.tax_rate)}%` : ""} {l.tax_inclusive ? "included" : "extra"}</div>}</td><td className="r">{fmt(l.rent, sym)}</td><td className="r">{Number(l.insurance_amount) ? fmt(l.insurance_amount, sym) : "—"}</td><td className="r">{fmt(l.deposit, sym)}</td></tr>
        ))}
        {r.addons.map((a) => (
          <tr key={`a${a.id}`}><td /><td>Add-on: {a.name}</td><td>—</td><td>{Number(a.qty)}</td><td>{a.pricing === "tier" ? "per tier" : a.pricing}</td><td className="r">{Number(a.amount) ? fmt(a.amount, sym) : "free"}</td><td /><td /></tr>
        ))}</tbody>
      </table>
      <table className="ml-auto mt-3 w-72 text-[12.5px]"><tbody>
        <tr><td>Rent + insurance</td><td className="text-right">{fmt(subtotal, sym)}</td></tr>
        {Number(r.money.addons) > 0 && <tr><td>Add-ons</td><td className="text-right">{fmt(r.money.addons, sym)}</td></tr>}
        {Number(r.money.discount) > 0 && <tr><td>Discount</td><td className="text-right">−{fmt(r.money.discount, sym)}</td></tr>}
        {r.delivery?.required && <tr><td>Delivery & pickup</td><td className="text-right">{fmt(Number(r.delivery.charge ?? 0) + Number(r.delivery.pickupCharge ?? 0), sym)}</td></tr>}
        {Number(r.money.tax) > 0 && <tr><td>Tax{Number(r.money.fullTotal) > Number(r.money.preTax) - Number(r.money.discount) + 0.005 ? "" : " (included)"}</td><td className="text-right">{fmt(r.money.tax, sym)}</td></tr>}
        <tr className="font-bold"><td className="border-t border-black pt-1">Rental total</td><td className="border-t border-black pt-1 text-right">{fmt(r.money.fullTotal, sym)}</td></tr>
        {Number(r.money.interimBilled) > 0 && <tr><td>Billed so far (interim)</td><td className="text-right">{fmt(r.money.interimBilled, sym)}</td></tr>}
        {Number(r.money.advanceTaken) > 0 && <tr><td>Advance paid</td><td className="text-right">{fmt(r.money.advanceTaken, sym)}</td></tr>}
        <tr><td>Security deposit{Number(r.money.held) > 0 ? " (received)" : ""}</td><td className="text-right">{fmt(Number(r.money.held) > 0 ? r.money.held : r.depositRequired, sym)}</td></tr>
      </tbody></table>
      {ledger.length > 0 && <div className={compact ? "mt-2" : "mt-4"}><div className="text-[11px] uppercase text-gray-500">Payments</div>
        <table className="t"><thead><tr><th>Date</th><th>What</th><th>Method</th><th>Ref</th><th className="r">Amount</th></tr></thead>
          <tbody>{ledger.map((l) => <tr key={l.key}><td>{fmtDateTime(l.at)}</td><td>{LEDGER_LABEL[l.kind]}{l.billNo ? ` · ${l.billNo}` : ""}</td><td>{l.method ?? "—"}</td><td>{l.ref ?? "—"}</td><td className="r">{Number(l.amount) < 0 ? "−" : ""}{!l.moves ? "(" : ""}{fmt(Math.abs(Number(l.amount)), sym)}{!l.moves ? ")" : ""}</td></tr>)}</tbody></table>
        <div className="mt-1 flex justify-end gap-6"><span>Paid towards the rent: <b>{fmt(paid, sym)}</b></span><span>Balance: <b>{fmt(balance, sym)}</b></span>{Number(owed.total) > 0.005 && <span>To refund: <b>{money(owed.total)}</b></span>}</div></div>}
      <div className={compact ? "mt-3" : "mt-5"}><div className="text-[11px] uppercase text-gray-500">Terms</div><p className="whitespace-pre-wrap">{r.settings.terms}</p>
        {insTerms.map((x) => <p key={x.name} className="mt-1 whitespace-pre-wrap"><b>Insurance{x.name ? ` — ${x.name}` : ""}:</b> {x.terms}</p>)}
        {r.quoteAcceptedAt && <p className="mt-1">Quote accepted online by {r.quoteAcceptedName} on {fmtDateTime(r.quoteAcceptedAt)}.</p>}
        <p className="mt-1">Late returns are charged at the rental rates for the extra time (after {r.settings.graceMinutes} minutes&apos; grace). The deposit is refundable on return, less any charges.</p></div>
      {!quote && <div className={`${compact ? "mt-8" : "mt-16"} grid grid-cols-2 gap-10`}><div className="text-center">{signed?.url && <img src={signed.url} alt="Customer signature" className="mx-auto" style={{ height: "18mm" }} />}<div className="border-t border-black pt-1">Customer signature{signed ? " (signed on screen at hand over)" : ""}</div></div><div className="border-t border-black pt-1 text-center">For {b.name}</div></div>}
    </div>
  );
}
