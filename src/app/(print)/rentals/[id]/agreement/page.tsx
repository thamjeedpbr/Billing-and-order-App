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

/** A4 rental quote (draft) / rental agreement (confirmed onwards): terms, items with serials, start / end, deposit. */
export default async function RentalAgreement({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ auto?: string }> }) {
  const { id } = await params;
  const { auto } = await searchParams;
  const session = await requireSession();
  if (!can(session, "rental.view_all") && !can(session, "rental.view_own")) throw new ForbiddenError("rental.view_own");
  const r = await getRental(session, Number(id));
  if (!r) notFound();
  const b = session.business!; const sym = b.currencySymbol;
  const quote = r.status === "draft";
  const signed = quote ? undefined : latestSignatures(await listAttachments(await getDb(), b.id, "rental", r.id)).handover;
  const subtotal = r.lines.reduce((a, l) => a + Number(l.rent) + Number(l.insurance_amount), 0);
  return (
    <div className="mx-auto bg-white p-8 text-[12.5px] leading-snug text-black shadow print:shadow-none" style={{ width: "210mm", minHeight: "297mm" }}>
      <style>{`@media print { @page { size: A4; margin: 12mm; } body { background: #fff; } .no-print { display: none } } table.t { width: 100%; border-collapse: collapse } table.t th, table.t td { border-bottom: 1px solid #ddd; padding: 4px 6px; text-align: left; vertical-align: top } table.t .r { text-align: right }`}</style>
      <PrintButton auto={auto !== "0"} />
      <div className="flex items-start justify-between border-b border-black pb-3">
        <div><div className="text-[18px] font-bold">{b.name}</div>{r.location?.name && <div>{r.location.name}</div>}</div>
        <div className="text-right"><div className="text-[16px] font-bold uppercase">{quote ? "Rental quote" : "Rental agreement"}</div><div className="font-mono">{r.rentNo}</div><div>{fmtDateTime(new Date())}</div></div>
      </div>
      <div className="mt-3 grid grid-cols-2 gap-4">
        <div><div className="text-[11px] uppercase text-gray-500">Customer</div><div className="font-semibold">{r.contact?.name}</div><div>{showPhone(r.contact?.mobile, businessCountry(session.business))}</div>{r.delivery?.required && r.delivery.address && <div className="whitespace-pre-wrap">Deliver to: {r.delivery.address}</div>}</div>
        <div><div className="text-[11px] uppercase text-gray-500">Rental period</div><div><b>From</b> {fmtDateTime(r.startAt)}</div><div><b>Return by</b> {fmtDateTime(r.endAt)}</div></div>
      </div>
      <table className="t mt-4">
        <thead><tr><th>#</th><th>Item</th><th>Serial no.</th><th>Qty</th><th>Period</th><th className="r">Rent</th><th className="r">Insurance</th><th className="r">Deposit</th></tr></thead>
        <tbody>{r.lines.map((l, i) => (
          <tr key={l.id}><td>{i + 1}</td><td>{l.name}</td><td className="font-mono">{l.serial ?? "—"}</td><td>{Number(l.qty)}</td><td>{l.label}</td><td className="r">{fmt(l.rent, sym)}</td><td className="r">{Number(l.insurance_amount) ? fmt(l.insurance_amount, sym) : "—"}</td><td className="r">{fmt(l.deposit, sym)}</td></tr>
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
        <tr className="font-bold"><td className="border-t border-black pt-1">Rental total</td><td className="border-t border-black pt-1 text-right">{fmt(r.money.fullTotal, sym)}</td></tr>
        {Number(r.money.interimBilled) > 0 && <tr><td>Billed so far (interim)</td><td className="text-right">{fmt(r.money.interimBilled, sym)}</td></tr>}
        {Number(r.money.advanceTaken) > 0 && <tr><td>Advance paid</td><td className="text-right">{fmt(r.money.advanceTaken, sym)}</td></tr>}
        <tr><td>Security deposit{Number(r.money.held) > 0 ? " (received)" : ""}</td><td className="text-right">{fmt(Number(r.money.held) > 0 ? r.money.held : r.depositRequired, sym)}</td></tr>
      </tbody></table>
      <div className="mt-5"><div className="text-[11px] uppercase text-gray-500">Terms</div><p className="whitespace-pre-wrap">{r.settings.terms}</p>
        {r.settings.insuranceTerms && r.lines.some((l) => l.insurance) && <p className="mt-1 whitespace-pre-wrap"><b>Insurance:</b> {r.settings.insuranceTerms}</p>}
        {r.quoteAcceptedAt && <p className="mt-1">Quote accepted online by {r.quoteAcceptedName} on {fmtDateTime(r.quoteAcceptedAt)}.</p>}
        <p className="mt-1">Late returns are charged at the rental rates for the extra time (after {r.settings.graceMinutes} minutes&apos; grace). The deposit is refundable on return, less any charges.</p></div>
      {!quote && <div className="mt-16 grid grid-cols-2 gap-10"><div className="text-center">{signed?.url && <img src={signed.url} alt="Customer signature" className="mx-auto" style={{ height: "18mm" }} />}<div className="border-t border-black pt-1">Customer signature{signed ? " (signed on screen at hand over)" : ""}</div></div><div className="border-t border-black pt-1 text-center">For {b.name}</div></div>}
    </div>
  );
}
