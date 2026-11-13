import { notFound } from "next/navigation";
import { headers } from "next/headers";
import QRCode from "qrcode";
import { requirePermission } from "@/lib/auth/session";
import { batchJobIds, getJob } from "@/lib/services/repair";
import { publicShop } from "@/lib/services/public-docs";
import { repairSettings, warrantyStateText } from "@/lib/services/repair-settings";
import { fmt } from "@/components/documents/money";
import { fmtDate, fmtDateTime } from "@/lib/format";
import { ReceiptAutoPrint } from "@/app/(print)/print/sales/[id]/print";
import { deviceName } from "@/components/repairs/status";
import { businessCountry } from "@/lib/countries";
import { showPhone } from "@/lib/phone-core";

/**
 * Delivery receipt / warranty card (modules/repair.md §Warranty): what was done, the parts fitted (with serials, when
 * Settings › Repair says so), the money and every payment, and the WARRANTY box — from, till, what it covers, each
 * part's own warranty — with the after-repair terms and the tracking QR. A4 by default, `?format=80` for the thermal
 * printer; `?batch=1` = one receipt for every delivered job of the batch. Never the lock, costs or staff notes.
 */
export const metadata = { title: "Delivery receipt" };

export default async function RepairReceipt({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ format?: string; batch?: string }> }) {
  const { id } = await params; const { format, batch } = await searchParams;
  const session = await requirePermission("repair.print");
  const first = await getJob(session, Number(id));
  if (!first || first.job.isInternal) notFound();
  const ids = batch === "1" ? await batchJobIds(session, first.job) : [first.job.id];
  const all = (await Promise.all(ids.map((x) => (x === first.job.id ? first : getJob(session, x))))).filter((x): x is NonNullable<typeof x> => !!x);
  // a batch receipt covers its delivered jobs; a single job prints even before delivery (a reprint / preview)
  const jobs = batch === "1" ? all.filter((j) => j.job.status === "delivered") : all;
  if (!jobs.length) notFound();
  const b = session.business!; const sym = b.currencySymbol; const tz = b.timeZone; const country = businessCountry(b);
  const shop = await publicShop(b.id, { locationId: first.job.locationId });
  const rs = repairSettings(b.settings);
  const h = await headers();
  const origin = `${h.get("x-forwarded-proto") ?? "https"}://${h.get("x-forwarded-host") ?? h.get("host") ?? ""}`;
  const thermal = format === "80";
  const qr = await QRCode.toString(`${origin}/t/${first.job.publicToken}`, { type: "svg", margin: 1, errorCorrectionLevel: "M" });
  const today = new Intl.DateTimeFormat("en-CA", { timeZone: tz }).format(new Date());
  const sum = (f: (j: (typeof jobs)[number]) => string | number) => jobs.reduce((a, j) => a + Number(f(j)), 0);
  const gross = sum((j) => j.money.gross), discount = sum((j) => Number(j.money.discount) + Number(j.money.lineDiscount)), total = sum((j) => j.money.total);
  const paid = sum((j) => (j.bill?.status === "final" ? j.money.paid : j.money.advanceLeft)), due = sum((j) => j.money.due), refunded = sum((j) => j.money.refunded);
  // a payment shared by the batch (the shared advance) shows once
  const seen = new Set<string>();
  const payments = jobs.flatMap((j) => j.payments).filter((p) => { const k = `${p.kind}${p.id}`; if (seen.has(k)) return false; seen.add(k); return true; }).sort((a, z) => a.at.localeCompare(z.at));
  const c = first.customer;
  const KIND = { advance: "Advance", payment: "Paid", refund: "Refunded" } as const;
  return (
    <div className="mx-auto bg-white p-5 text-[13px] leading-snug text-black" style={{ width: thermal ? "72mm" : "190mm", padding: thermal ? "3mm" : undefined }}>
      <style>{`@media print { @page { size: ${thermal ? "80mm auto" : "A4"}; margin: ${thermal ? "3mm" : "10mm"}; } body { background: #fff; } .no-print { display: none } } .rc td { padding: 2px 4px; vertical-align: top } .rc { width: 100%; border-collapse: collapse } .rc th { text-align: left; border-bottom: 1px solid #000; padding: 2px 4px }`}</style>
      <div className={thermal ? "text-center" : "flex items-start justify-between gap-4"}>
        <div>
          <div className="text-[18px] font-bold">{shop?.name ?? b.name}</div>
          {shop?.address && <div>{shop.address}</div>}
          {shop?.mobile && <div>Phone {showPhone(shop.mobile, country)}</div>}
        </div>
        <div className={thermal ? "mt-2" : "text-right"}>
          <div className="text-[16px] font-bold">DELIVERY RECEIPT</div>
          <div className="text-[15px] font-bold">{jobs.length > 1 && first.job.batchNo ? `Batch ${first.job.batchNo}` : first.job.jobNo}</div>
          {first.job.deliveredAt && <div>Delivered {fmtDateTime(first.job.deliveredAt, tz)}</div>}
        </div>
      </div>
      <hr className="my-2 border-black" />
      <div><b>Customer: </b>{c?.name}{c?.mobile ? ` · ${showPhone(c.mobile, country)}` : ""}</div>
      {jobs.map((j) => {
        const work = j.lines.filter((l) => l.kind === "labour");
        const parts = j.lines.filter((l) => l.kind !== "labour");
        return (
          <div key={j.job.id} className="mt-2 border border-black p-2" style={{ breakInside: "avoid" }}>
            <div className="flex justify-between gap-2 font-bold"><span>{j.job.jobNo}</span><span>{deviceName(j.job)}</span></div>
            {j.job.imei && <div>IMEI <span className="font-mono">{j.job.imei}{j.job.imei2 ? ` / ${j.job.imei2}` : ""}</span></div>}
            <div>Problem: {j.job.problems.join(", ") || "—"}</div>
            <table className="rc mt-1">
              <thead><tr><th>{rs.receiptShowParts ? "Work done / parts" : "Work done"}</th><th className="w-12 text-right">Qty</th><th className="w-24 text-right">Amount</th></tr></thead>
              <tbody>
                {work.map((l) => <tr key={l.lineId}><td>{l.name}</td><td className="text-right">{Number(l.quantity)}</td><td className="text-right">{fmt(l.lineTotal, sym)}</td></tr>)}
                {rs.receiptShowParts ? parts.map((l) => (
                  <tr key={l.lineId}><td>{l.name}{l.serials.length ? <div className="font-mono text-[11px]">{l.serials.join(", ")}</div> : null}{l.warrantyUntil ? <div className="text-[11px]">Warranty till {fmtDate(l.warrantyUntil)}</div> : null}</td>
                    <td className="text-right">{Number(l.quantity)}</td><td className="text-right">{fmt(l.lineTotal, sym)}</td></tr>
                )) : parts.length > 0 && <tr><td>Parts</td><td /><td className="text-right">{fmt(parts.reduce((a, l) => a + Number(l.lineTotal), 0), sym)}</td></tr>}
                {!j.lines.length && <tr><td colSpan={3}>—</td></tr>}
              </tbody>
            </table>
          </div>
        );
      })}
      <table className="rc mt-2"><tbody>
        {discount > 0.005 && <tr><td>Before discount</td><td className="text-right">{fmt(gross, sym)}</td></tr>}
        {discount > 0.005 && <tr><td>Discount</td><td className="text-right">− {fmt(discount, sym)}</td></tr>}
        <tr><td className="font-bold">Total</td><td className="text-right font-bold">{fmt(total, sym)}</td></tr>
        <tr><td>Paid</td><td className="text-right">{fmt(paid, sym)}</td></tr>
        {refunded > 0.005 && <tr><td>Refunded</td><td className="text-right">− {fmt(refunded, sym)}</td></tr>}
        {due > 0.005 && <tr><td className="font-bold">Due</td><td className="text-right font-bold">{fmt(due, sym)}</td></tr>}
      </tbody></table>
      {payments.length > 0 && <table className="rc mt-1 text-[11.5px]"><tbody>
        {payments.map((p) => <tr key={`${p.kind}${p.id}`}><td>{fmtDateTime(p.at, tz)}</td><td>{KIND[p.kind]} · {p.method}</td><td className="text-right">{p.kind === "refund" ? "− " : ""}{fmt(p.amount, sym)}</td></tr>)}
      </tbody></table>}
      <div className="mt-2 border-2 border-black p-2" style={{ breakInside: "avoid" }}>
        <div className="text-[14px] font-bold">WARRANTY</div>
        {jobs.map((j) => (
          <div key={j.job.id} className="mt-1">
            {jobs.length > 1 && <b>{j.job.jobNo} · {deviceName(j.job)}: </b>}
            {j.job.warrantyUntil ? <>From {j.job.deliveredAt ? fmtDate(j.job.deliveredAt, tz) : "—"} till <b>{fmtDate(j.job.warrantyUntil)}</b>{j.job.status === "delivered" ? ` (${warrantyStateText(j.job.warrantyUntil, today)})` : ""}</> : j.job.status === "delivered" ? "No repair warranty" : "Starts when the device is handed back"}
            {j.job.warrantyNote && <div className="whitespace-pre-line">{j.job.warrantyNote}</div>}
            {j.lines.filter((l) => l.warrantyUntil).map((l) => <div key={l.lineId} className="pl-3 text-[12px]">{l.name}: till {fmtDate(l.warrantyUntil)}</div>)}
          </div>
        ))}
        {rs.afterTerms && <p className="mt-1 whitespace-pre-line text-[11.5px]">{rs.afterTerms}</p>}
      </div>
      <div className={thermal ? "mx-auto mt-2 w-28 text-center" : "mt-3 flex items-end justify-between gap-4"}>
        {!thermal && <div className="text-[11.5px]">Keep this receipt — show it with the device for a warranty claim.</div>}
        <div className={thermal ? "" : "w-28 shrink-0 text-center"}>
          {/* the SVG comes from the qrcode library on our server */}
          <div dangerouslySetInnerHTML={{ __html: qr }} />
          <div className="text-[10px]">Scan for your warranty card</div>
        </div>
      </div>
      <div className="no-print mt-3 flex justify-center gap-2 text-[12px]">
        <a className="rounded border px-3 py-1" href={`?format=${thermal ? "a4" : "80"}${batch === "1" ? "&batch=1" : ""}`}>{thermal ? "A4" : "80 mm"}</a>
        {first.job.batchNo && batch !== "1" && <a className="rounded border px-3 py-1" href={`?batch=1${thermal ? "&format=80" : ""}`}>Whole batch</a>}
      </div>
      <ReceiptAutoPrint kind={thermal ? "receipt" : "document"} />
    </div>
  );
}
