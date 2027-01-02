import { notFound } from "next/navigation";
import QRCode from "qrcode";
import { pageSession } from "@/lib/auth/page-session";
import { repairSettings, STICKER_SIZES } from "@/lib/services/repair-settings";
import { repairStickerLabels } from "@/lib/services/label-uses";
import { labelPrinterOption, labelPrinters } from "@/lib/services/labels";
import { LabelSheet } from "@/components/products/LabelSheet";
import { UseLabelTools } from "@/components/print/UseLabelTools";
import { ReceiptAutoPrint } from "@/components/print/auto-print";
import { deviceName } from "@/components/repairs/status";
import { displayTimeZone } from "@/lib/format";
import { linkOrigin } from "@/lib/link-origin";
import { layoutParam } from "@/lib/repair-layout";
import { fitScale } from "@/lib/text-width";
import { mobileTail, problemText } from "@/lib/label-kinds";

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
  const session = await pageSession("repair.print");
  const t = typeof sp.t === "string" ? sp.t.slice(0, 20) : null;
  const one = !!sp.one;
  const r = await repairStickerLabels(session, Number(id), one, t, Number(sp.qty) || 1, await linkOrigin(session.business!.id));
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
  // a long job no., name or model gets smaller letters, so it is not cut. The problem takes the lines that are left.
  const MM = 0.3528, room = w - 3 - 1.5 - qr, text = small ? 7.5 : 8.5;
  const fitPt = (s: string, bold: boolean, pt: number) => ({ fontSize: `${(pt * fitScale(s, bold, pt * MM, room, 0.7)).toFixed(2)}pt`, lineHeight: `${(pt * 1.15).toFixed(2)}pt` });
  const who = (j: (typeof jobs)[number]) => [j.customer?.name, j.job.isInternal ? "" : mobileTail(j.customer?.mobile)].filter(Boolean).join(" ");
  const problemLines = Math.max(1, Math.min(4, Math.floor((h - 3.2 - (small ? 10 : 12) * 1.15 * MM) / (text * 1.15 * MM)) - 3));
  const day = (v: Date | string) => new Date(v).toLocaleDateString("en-IN", { day: "2-digit", month: "short", timeZone: displayTimeZone() });
  return (
    <div className="stk-root bg-white text-black">
      <style>{`@media print { @page { size: ${w}mm ${h}mm; margin: 0; } html, body { background: #fff !important; margin: 0 !important; padding: 0 !important; } div:has(> .stk-root) { padding: 0 !important; min-height: 0 !important; background: #fff !important; } .no-print { display: none !important; } }
        .stk { width: ${w}mm; height: ${h - 0.2}mm; padding: 1.5mm; box-sizing: border-box; display: flex; gap: 1.5mm; overflow: hidden; break-after: page; font-family: "Quikpair Currency", Arial, sans-serif; }
        .stk.last { break-after: auto; }
        .stk svg { width: ${qr}mm; height: ${qr}mm; }`}</style>
      {jobs.flatMap((j, i) => Array.from({ length: qty }, (_, c) => (
        <div key={`${j.job.id}-${c}`} className={`stk ${i === jobs.length - 1 && c === qty - 1 ? "last" : ""}`}>
          <div className="shrink-0" dangerouslySetInnerHTML={{ __html: qrs[i]! }} />
          <div className="min-w-0 flex-1 leading-[1.15]" style={{ fontSize: `${text}pt` }}>
            <div className="whitespace-nowrap font-bold" style={fitPt(j.job.jobNo, true, small ? 10 : 12)}>{j.job.jobNo}</div>
            <div className="truncate" style={fitPt(who(j), false, text)}>{who(j)}</div>
            <div className="truncate font-bold" style={fitPt(deviceName(j.job), true, text)}>{deviceName(j.job)}</div>
            <div className="overflow-hidden break-words" style={{ display: "-webkit-box", WebkitBoxOrient: "vertical", WebkitLineClamp: problemLines }}>{problemText(j.job.problems, j.job.description)}</div>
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
