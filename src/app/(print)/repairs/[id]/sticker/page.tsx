import { notFound } from "next/navigation";
import QRCode from "qrcode";
import { requirePermission } from "@/lib/auth/session";
import { repairSettings, STICKER_SIZES } from "@/lib/services/repair-settings";
import { repairStickerLabels } from "@/lib/services/label-uses";
import { labelPrinterOption, labelPrinters } from "@/lib/services/labels";
import { LabelSheet } from "@/components/products/LabelSheet";
import { UseLabelTools } from "@/components/print/UseLabelTools";
import { ReceiptAutoPrint } from "@/components/print/auto-print";
import { deviceName } from "@/components/repairs/status";
import { businessCountry } from "@/lib/countries";
import { showPhone } from "@/lib/phone-core";
import { displayTimeZone } from "@/lib/format";
import { linkOrigin } from "@/lib/link-origin";
import { layoutParam } from "@/lib/repair-layout";

/**
 * Device sticker (modules/repair.md §2 Print; products.md §Labels › Other labels): stuck on the phone or its bag — job
 * no in large type with a QR of it (scan it into the repairs search, F3), customer and the mobile's last digits,
 * device, problem, received / promised date. `?qty=` labels per device of the batch (`?one=1` = just this job). Prints on
 * the shop's own sticker layout when the branch has one (§12, `?t=L12` = layout 12), else on
 * the label template chosen in Settings › Labels (sheet or roll) and can go straight to a TSPL / ZPL label printer;
 * a shop with no templates (or "Built-in layout", `?t=builtin`) gets the fixed layout, sized by Settings › Repair or
 * `?size=50x25`. Never the lock or prices.
 */
export const metadata = { title: "Device sticker" };

export default async function JobSticker({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ size?: string; one?: string; t?: string; qty?: string }> }) {
  const { id } = await params; const sp = await searchParams;
  const session = await requirePermission("repair.print");
  const t = typeof sp.t === "string" ? sp.t.slice(0, 20) : null;
  const one = !!sp.one;
  const r = await repairStickerLabels(session, Number(id), one, t, Number(sp.qty) || 1, await linkOrigin());
  if (!r) notFound();
  const jobs = r.data.jobs;
  const { layout, layouts, qty } = r.data;
  const keep = { one: one ? "1" : null, t, qty: qty > 1 ? String(qty) : null };
  const more = `${one ? "&one=1" : ""}${qty > 1 ? `&qty=${qty}` : ""}`;
  if (r.template) {
    const printers = (await labelPrinters(session)).map(labelPrinterOption);
    const b = session.business!;
    return (<>
      <LabelSheet items={r.items} t={r.template} ctx={{ shop: b.name, sym: b.currencySymbol }} />
      <UseLabelTools use="repairSticker" id={Number(id)} qty={qty} one={one} t={t} templates={[...layouts.map((x) => ({ id: layoutParam(x.id), name: x.name, media: "roll" })), ...r.templates.map((x) => ({ id: x.id, name: x.name, media: x.media }))]} current={layout ? layoutParam(layout.id) : r.template.id}
        keep={keep} printers={printers} els={r.items.flatMap((i) => i.els)} warnings={r.warnings} copies autoPrint={!(r.template.media === "roll" && printers.length > 0)} />
    </>);
  }
  // the fixed layout from before label templates
  const settings = repairSettings(session.business!.settings);
  const size = (STICKER_SIZES as readonly string[]).includes(sp.size ?? "") ? sp.size! : settings.stickerSize;
  const [w, h] = size.split("x").map(Number) as [number, number];
  const qrs = await Promise.all(jobs.map((j) => QRCode.toString(j.job.jobNo, { type: "svg", margin: 0, errorCorrectionLevel: "M" })));
  const qr = Math.min(h - 4, w * 0.4);
  const small = h <= 25;
  const day = (v: Date | string) => new Date(v).toLocaleDateString("en-IN", { day: "2-digit", month: "short", timeZone: displayTimeZone() });
  return (
    <div className="bg-white text-black">
      <style>{`@media print { @page { size: ${w}mm ${h}mm; margin: 0; } body { background: #fff; } .no-print { display: none } }
        .stk { width: ${w}mm; height: ${h}mm; padding: 1.5mm; box-sizing: border-box; display: flex; gap: 1.5mm; overflow: hidden; page-break-after: always; break-after: page; font-family: "Quikpair Currency", Arial, sans-serif; }
        .stk svg { width: ${qr}mm; height: ${qr}mm; }`}</style>
      {jobs.flatMap((j, i) => Array.from({ length: qty }, (_, c) => (
        <div key={`${j.job.id}-${c}`} className="stk">
          <div className="shrink-0" dangerouslySetInnerHTML={{ __html: qrs[i]! }} />
          <div className="min-w-0 flex-1 leading-[1.15]" style={{ fontSize: small ? "7.5pt" : "8.5pt" }}>
            <div className="font-bold" style={{ fontSize: small ? "10pt" : "12pt" }}>{j.job.jobNo}</div>
            <div className="truncate">{j.customer?.name}{j.customer?.mobile && !j.job.isInternal ? ` · ${showPhone(j.customer.mobile, businessCountry(session.business))}` : ""}</div>
            <div className="truncate font-semibold">{deviceName(j.job)}</div>
            {!small && <div className="truncate">{j.job.problems.join(", ") || j.job.description || ""}</div>}
            <div className="truncate">{day(j.job.createdAt)}{j.job.promisedAt ? ` → ${day(j.job.promisedAt)}` : ""}{j.job.isWarranty ? " · W" : ""}</div>
          </div>
        </div>
      )))}
      <div className="no-print mt-3 flex flex-wrap justify-center gap-2 p-2 text-[12px]">
        {STICKER_SIZES.map((z) => <a key={z} className={`rounded border px-3 py-1 ${z === size ? "border-black font-semibold" : ""}`} href={`?size=${z}${more}${t ? `&t=${encodeURIComponent(t)}` : ""}`}>{z.replace("x", " × ")} mm</a>)}
        {r.templates.map((x) => <a key={x.id} className="rounded border px-3 py-1" href={`?t=${x.id}${more}`}>{x.name}</a>)}
        {layouts.map((x) => <a key={`L${x.id}`} className="rounded border px-3 py-1" href={`?t=${layoutParam(x.id)}${more}`}>{x.name}</a>)}
      </div>
      <ReceiptAutoPrint kind="receipt" />
    </div>
  );
}
