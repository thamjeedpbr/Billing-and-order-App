import { notFound } from "next/navigation";
import { headers } from "next/headers";
import QRCode from "qrcode";
import { requirePermission } from "@/lib/auth/session";
import { batchJobIds, getJob } from "@/lib/services/repair";
import { publicShop } from "@/lib/services/public-docs";
import { repairSettings } from "@/lib/services/repair-settings";
import { fmt } from "@/components/documents/money";
import { fmtDate, fmtDateTime } from "@/lib/format";
import { ReceiptAutoPrint } from "@/app/(print)/print/sales/[id]/print";
import { deviceName } from "@/components/repairs/status";
import { getDb } from "@/lib/db/client";
import { listAttachments } from "@/lib/services/attachments";
import { latestSignatures } from "@/lib/signatures";
import { businessCountry } from "@/lib/countries";
import { showPhone } from "@/lib/phone-core";

/**
 * Job card (modules/repair.md §2 Print): one card per batch — every device of the batch the user may see — with the
 * tracking QR (made by our own qrcode library) and the job card terms. A4 by default, `?format=80` for the thermal
 * printer. Never prints the lock, costs or staff notes.
 */
export const metadata = { title: "Job card" };

export default async function JobCard({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ format?: string }> }) {
  const { id } = await params; const { format } = await searchParams;
  const session = await requirePermission("repair.print");
  const first = await getJob(session, Number(id));
  if (!first) notFound();
  const ids = await batchJobIds(session, first.job);
  const jobs = (await Promise.all(ids.map((x) => (x === first.job.id ? first : getJob(session, x))))).filter((x): x is NonNullable<typeof x> => !!x);
  const b = session.business!; const sym = b.currencySymbol;
  const shop = await publicShop(b.id, { locationId: first.job.locationId });
  const settings = repairSettings(b.settings);
  const h = await headers();
  const origin = `${h.get("x-forwarded-proto") ?? "https"}://${h.get("x-forwarded-host") ?? h.get("host") ?? ""}`;
  const thermal = format === "80";
  const qr = first.job.isInternal ? null : await QRCode.toString(`${origin}/t/${first.job.publicToken}`, { type: "svg", margin: 1, errorCorrectionLevel: "M" });
  const advance = jobs.reduce((a, j) => a + Number(j.money.advanceTaken), 0);
  const billed = jobs.reduce((a, j) => a + Number(j.money.total), 0);
  const discount = jobs.reduce((a, j) => a + Number(j.money.discount) + Number(j.money.lineDiscount), 0);
  const estimate = jobs.reduce((a, j) => a + Number(j.job.estimate ?? 0), 0);
  const c = first.customer;
  // the customer's on-screen signatures (intake, and delivery once handed back)
  const sig = first.job.isInternal ? {} : latestSignatures(await listAttachments(await getDb(), b.id, "repair_job", first.job.id));
  return (
    <div className="mx-auto bg-white p-5 text-[13px] leading-snug text-black" style={{ width: thermal ? "72mm" : "190mm", padding: thermal ? "3mm" : undefined }}>
      <style>{`@media print { @page { size: ${thermal ? "80mm auto" : "A4"}; margin: ${thermal ? "3mm" : "10mm"}; } body { background: #fff; } .no-print { display: none } } .jc td { padding: 2px 4px; vertical-align: top } .jc { width: 100%; border-collapse: collapse }`}</style>
      <div className={thermal ? "text-center" : "flex items-start justify-between gap-4"}>
        <div>
          <div className="text-[18px] font-bold">{shop?.name ?? b.name}</div>
          {shop?.address && <div>{shop.address}</div>}
          {shop?.mobile && <div>Phone {showPhone(shop.mobile, businessCountry(session.business))}</div>}
        </div>
        <div className={thermal ? "mt-2" : "text-right"}>
          <div className="text-[16px] font-bold">JOB CARD</div>
          <div className="text-[15px] font-bold">{first.job.batchNo && jobs.length > 1 ? `Batch ${first.job.batchNo}` : first.job.jobNo}</div>
          <div>{fmtDateTime(first.job.createdAt)}</div>
        </div>
      </div>
      <hr className="my-2 border-black" />
      <table className="jc"><tbody>
        <tr><td className="w-28 font-semibold">Customer</td><td>{c?.name}{c?.mobile && !first.job.isInternal ? ` · ${showPhone(c.mobile, businessCountry(session.business))}` : ""}</td></tr>
        {first.job.promisedAt && <tr><td className="font-semibold">Promised</td><td>{fmtDateTime(first.job.promisedAt)}</td></tr>}
        {first.technicianName && <tr><td className="font-semibold">Technician</td><td>{first.technicianName}</td></tr>}
      </tbody></table>
      {jobs.map((j) => (
        <div key={j.job.id} className="mt-2 border border-black p-2" style={{ breakInside: "avoid" }}>
          <div className="flex justify-between font-bold"><span>{j.job.jobNo}</span><span>{deviceName(j.job)}</span></div>
          <table className="jc"><tbody>
            {j.job.imei && <tr><td className="w-28">IMEI</td><td className="font-mono">{j.job.imei}{j.job.imei2 ? ` / ${j.job.imei2}` : ""}</td></tr>}
            <tr><td>Problem</td><td>{j.job.problems.join(", ") || "—"}{j.job.description ? ` — ${j.job.description}` : ""}</td></tr>
            {j.job.accessoriesIn.length > 0 && <tr><td>Handed in with</td><td>{j.job.accessoriesIn.join(", ")}</td></tr>}
            {j.job.missingItems?.length > 0 && <tr><td>Not handed in</td><td><b>{j.job.missingItems.join(", ")}</b></td></tr>}
            {j.job.pickup?.pickup?.address && <tr><td>Pickup from</td><td>{j.job.pickup.pickup.address}</td></tr>}
            {j.job.pickup?.drop?.address && <tr><td>Drop at</td><td>{j.job.pickup.drop.address}</td></tr>}
            {j.job.priority && j.job.priority !== "normal" && <tr><td>Priority</td><td><b>{j.job.priority === "express" ? "Express" : "Urgent"}</b></td></tr>}
            {Object.keys(j.job.condition ?? {}).length > 0 && <tr><td>Condition</td><td>{Object.entries(j.job.condition).filter(([, a]) => a != null).map(([q, a]) => `${q}: ${a ? "yes" : "no"}`).join(" · ")}</td></tr>}
            {j.job.risks.length > 0 && <tr><td>Customer accepts</td><td>{j.job.risks.join(", ")}</td></tr>}
            {j.job.hasLock && <tr><td>Lock</td><td>Given ({j.job.lockType}) — kept by the shop</td></tr>}
            {j.job.estimate != null && <tr><td>Estimate</td><td>{fmt(j.job.estimate, sym)}</td></tr>}
            {j.job.isWarranty && <tr><td>Warranty</td><td>Repair warranty re-entry</td></tr>}
            {j.job.intakeWarranty && <tr><td>Under warranty</td><td>Yes{j.job.intakeWarrantyUntil ? ` — till ${j.job.intakeWarrantyUntil}` : ""}{j.job.intakeWarrantyNote ? ` · ${j.job.intakeWarrantyNote}` : ""}</td></tr>}
            {Number(j.money.total) > 0 && (Number(j.money.discount) > 0.005 || Number(j.money.lineDiscount) > 0.005) && <tr><td>Bill</td><td>{fmt(j.money.gross, sym)} − discount {fmt(Number(j.money.discount) + Number(j.money.lineDiscount), sym)} = <b>{fmt(j.money.total, sym)}</b></td></tr>}
          </tbody></table>
        </div>
      ))}
      <table className="jc mt-2"><tbody>
        {estimate > 0 && <tr><td className="font-semibold">Total estimate</td><td className="text-right">{fmt(estimate, sym)}</td></tr>}
        {discount > 0.005 && <tr><td className="font-semibold">Discount</td><td className="text-right">− {fmt(discount, sym)}</td></tr>}
        {billed > 0 && <tr><td className="font-semibold">Bill so far</td><td className="text-right">{fmt(billed, sym)}</td></tr>}
        {advance > 0 && <tr><td className="font-semibold">Advance paid</td><td className="text-right">{fmt(advance, sym)}</td></tr>}
      </tbody></table>
      {/* once delivered: the warranty (the delivery receipt carries the full card) and the after-repair terms */}
      {jobs.some((j) => j.job.status === "delivered") && !first.job.isInternal && (
        <div className="mt-2 border-2 border-black p-2" style={{ breakInside: "avoid" }}>
          <div className="font-bold">WARRANTY</div>
          {jobs.filter((j) => j.job.status === "delivered").map((j) => (
            <div key={j.job.id}>{jobs.length > 1 ? `${j.job.jobNo}: ` : ""}{j.job.warrantyUntil ? `Repair warranty till ${fmtDate(j.job.warrantyUntil)}` : "No repair warranty"}{j.job.warrantyNote ? ` — ${j.job.warrantyNote}` : ""}
              {j.lines.filter((l) => l.warrantyUntil).map((l) => <div key={l.lineId} className="pl-3 text-[12px]">{l.name}: till {fmtDate(l.warrantyUntil)}</div>)}
            </div>
          ))}
          {settings.afterTerms && <p className="mt-1 whitespace-pre-line text-[11.5px]">{settings.afterTerms}</p>}
        </div>
      )}
      <div className={thermal ? "mt-2 text-center" : "mt-3 flex items-end justify-between gap-4"}>
        <div className="text-[11.5px]">
          {settings.cardTerms && <p className="whitespace-pre-line"><b>Terms: </b>{settings.cardTerms}</p>}
          {sig.intake?.url ? <div className="mt-2"><img src={sig.intake.url} alt="Customer signature" style={{ height: thermal ? "14mm" : "18mm" }} /><div>Customer signature (at intake)</div></div>
            : !thermal && <p className="mt-6">Customer signature: ______________________</p>}
          {sig.delivery?.url && <div className="mt-2"><img src={sig.delivery.url} alt="Customer signature at delivery" style={{ height: thermal ? "14mm" : "18mm" }} /><div>Signed at delivery{first.job.deliveredAt ? ` — ${fmtDateTime(first.job.deliveredAt)}` : ""}</div></div>}
        </div>
        {qr && <div className={thermal ? "mx-auto mt-2 w-28" : "w-28 shrink-0 text-center"}>
          {/* the SVG comes from the qrcode library on our server */}
          <div dangerouslySetInnerHTML={{ __html: qr }} />
          <div className="text-[10px]">Scan to track</div>
        </div>}
      </div>
      {/* A4: a tear-off slip for the customer — job no(s), device, promised time and advance — to bring at collection */}
      {!thermal && !first.job.isInternal && (
        <div className="mt-5" style={{ breakInside: "avoid" }}>
          <div className="flex items-center gap-2 text-[10px] text-gray-500"><span>✂</span><span className="flex-1 border-t border-dashed border-gray-500" /><span>Customer copy — cut here</span></div>
          <div className="mt-2 flex items-start justify-between gap-4 rounded border border-black p-2">
            <div className="min-w-0">
              <div className="font-bold">{shop?.name ?? b.name}{shop?.mobile ? ` · ${showPhone(shop.mobile, businessCountry(session.business))}` : ""}</div>
              <div className="mt-1 text-[14px] font-bold">{first.job.batchNo && jobs.length > 1 ? `Batch ${first.job.batchNo}` : first.job.jobNo}</div>
              <div>{jobs.map((j) => `${j.job.jobNo} — ${deviceName(j.job)}`).join(" · ")}</div>
              <div>Received {fmtDateTime(first.job.createdAt)}{first.job.promisedAt ? ` · Promised ${fmtDateTime(first.job.promisedAt)}` : ""}</div>
              <div>{c?.name}</div>
              {(estimate > 0 || advance > 0) && <div>{estimate > 0 ? `Estimate ${fmt(estimate, sym)}` : ""}{estimate > 0 && advance > 0 ? " · " : ""}{advance > 0 ? `Advance paid ${fmt(advance, sym)}` : ""}</div>}
              <div className="mt-1 text-[10.5px]">Bring this slip when you collect the device.</div>
            </div>
            {qr && <div className="w-20 shrink-0 text-center"><div dangerouslySetInnerHTML={{ __html: qr }} /><div className="text-[9px]">Track</div></div>}
          </div>
        </div>
      )}
      <div className="no-print mt-3 flex justify-center gap-2 text-[12px]">
        <a className="rounded border px-3 py-1" href={`?format=${thermal ? "a4" : "80"}`}>{thermal ? "A4" : "80 mm"}</a>
      </div>
      <ReceiptAutoPrint kind={thermal ? "receipt" : "document"} />
    </div>
  );
}
