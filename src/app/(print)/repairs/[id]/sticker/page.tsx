import { notFound } from "next/navigation";
import QRCode from "qrcode";
import { requirePermission } from "@/lib/auth/session";
import { batchJobIds, getJob } from "@/lib/services/repair";
import { repairSettings, STICKER_SIZES } from "@/lib/services/repair-settings";
import { ReceiptAutoPrint } from "@/app/(print)/print/sales/[id]/print";
import { deviceName } from "@/components/repairs/status";
import { businessCountry } from "@/lib/countries";
import { showPhone } from "@/lib/phone-core";
import { displayTimeZone } from "@/lib/format";

/**
 * Device sticker (modules/repair.md §2 Print): a small label for the label printer, stuck on the phone or its bag —
 * job no in large type, a QR of the job number (scan it into the repairs search, F3), customer, device, problem and
 * date. One label per device of the batch. Size from Settings › Repair, or `?size=50x25`. Never the lock or prices.
 */
export const metadata = { title: "Device sticker" };

export default async function JobSticker({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ size?: string; one?: string }> }) {
  const { id } = await params; const sp = await searchParams;
  const session = await requirePermission("repair.print");
  const first = await getJob(session, Number(id));
  if (!first) notFound();
  const settings = repairSettings(session.business!.settings);
  const size = (STICKER_SIZES as readonly string[]).includes(sp.size ?? "") ? sp.size! : settings.stickerSize;
  const [w, h] = size.split("x").map(Number) as [number, number];
  const ids = sp.one ? [first.job.id] : await batchJobIds(session, first.job);
  const jobs = (await Promise.all(ids.map((x) => (x === first.job.id ? first : getJob(session, x))))).filter((x): x is NonNullable<typeof x> => !!x);
  const qrs = await Promise.all(jobs.map((j) => QRCode.toString(j.job.jobNo, { type: "svg", margin: 0, errorCorrectionLevel: "M" })));
  const qr = Math.min(h - 4, w * 0.4);
  const small = h <= 25;
  const day = (v: Date | string) => new Date(v).toLocaleDateString("en-IN", { day: "2-digit", month: "short", timeZone: displayTimeZone() });
  return (
    <div className="bg-white text-black">
      <style>{`@media print { @page { size: ${w}mm ${h}mm; margin: 0; } body { background: #fff; } .no-print { display: none } }
        .stk { width: ${w}mm; height: ${h}mm; padding: 1.5mm; box-sizing: border-box; display: flex; gap: 1.5mm; overflow: hidden; page-break-after: always; break-after: page; font-family: Arial, sans-serif; }
        .stk svg { width: ${qr}mm; height: ${qr}mm; }`}</style>
      {jobs.map((j, i) => (
        <div key={j.job.id} className="stk">
          <div className="shrink-0" dangerouslySetInnerHTML={{ __html: qrs[i]! }} />
          <div className="min-w-0 flex-1 leading-[1.15]" style={{ fontSize: small ? "7.5pt" : "8.5pt" }}>
            <div className="font-bold" style={{ fontSize: small ? "10pt" : "12pt" }}>{j.job.jobNo}</div>
            <div className="truncate">{j.customer?.name}{j.customer?.mobile && !j.job.isInternal ? ` · ${showPhone(j.customer.mobile, businessCountry(session.business))}` : ""}</div>
            <div className="truncate font-semibold">{deviceName(j.job)}</div>
            {!small && <div className="truncate">{j.job.problems.join(", ") || j.job.description || ""}</div>}
            <div className="truncate">{day(j.job.createdAt)}{j.job.promisedAt ? ` → ${day(j.job.promisedAt)}` : ""}{j.job.isWarranty ? " · W" : ""}</div>
          </div>
        </div>
      ))}
      <div className="no-print mt-3 flex flex-wrap justify-center gap-2 p-2 text-[12px]">
        {STICKER_SIZES.map((z) => <a key={z} className={`rounded border px-3 py-1 ${z === size ? "border-black font-semibold" : ""}`} href={`?size=${z}${sp.one ? "&one=1" : ""}`}>{z.replace("x", " × ")} mm</a>)}
      </div>
      <ReceiptAutoPrint kind="receipt" />
    </div>
  );
}
