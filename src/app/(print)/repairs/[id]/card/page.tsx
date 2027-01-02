import type { ReactNode } from "react";
import { notFound } from "next/navigation";
import QRCode from "qrcode";
import { pageSession } from "@/lib/auth/page-session";
import { batchJobIds, getJob } from "@/lib/services/repair";
import { publicShop } from "@/lib/services/public-docs";
import { repairSettings } from "@/lib/services/repair-settings";
import { fmt } from "@/components/documents/money";
import { fmtDate, fmtDateTime } from "@/lib/format";
import { printShell } from "@/lib/print/shell";
import { PrintShell } from "@/components/print/templates/shell";

const JC_CSS = `.jc td { padding: 2px 4px; vertical-align: top } .jc { width: 100%; border-collapse: collapse }`;
/** One-page card: tight lines, the facts side by side. A5 is the same card on the smaller sheet. */
const compactCss = (a5: boolean) => `${JC_CSS}
  .a4 { font-size: ${a5 ? 10 : 11.5}px; line-height: 1.25; padding: ${a5 ? "7mm" : "9mm 10mm"}; ${a5 ? "width: 148mm; min-height: 210mm;" : ""} }
  .a4 header { padding-bottom: 4px } .a4 header + div { padding-top: 4px } .a4 .mt-6 { margin-top: 8px }
  .jc td { padding: 1px 4px }
  .jobs .jc tbody { display: grid; grid-template-columns: 1fr 1fr; column-gap: 10px } .jobs .jc tr { display: flex } .jobs .jc td.w-28, .jobs .jc td:first-child { width: ${a5 ? 78 : 96}px; flex-shrink: 0; font-weight: 600 }
  ${a5 ? "@media print { @page { size: A5 portrait; margin: 0; } }" : ""}`;
import { FitOnePage } from "@/components/print/FitOnePage";
import { CARD_FORMATS } from "@/lib/services/repair-settings";
import { itemFacts, itemTypeOf } from "@/lib/services/repair-items";
import { deviceName } from "@/components/repairs/status";
import { getDb } from "@/lib/db/client";
import { listAttachments } from "@/lib/services/attachments";
import { latestSignatures } from "@/lib/signatures";
import { businessCountry } from "@/lib/countries";
import { showPhone } from "@/lib/phone-core";
import { linkOrigin } from "@/lib/link-origin";
import { jobLayoutValues, layoutFor } from "@/lib/services/repair-layouts";
import { layoutWarnings } from "@/lib/repair-layout";
import { ReceiptAutoPrint } from "@/components/print/auto-print";
import { LayoutPages } from "@/components/repairs/layouts/LayoutPages";
import { ThenPrint } from "@/components/repairs/layouts/ThenPrint";

/**
 * Job card (modules/repair.md §2 Print): one card per batch — every device of the batch the user may see — with the
 * tracking QR (made by our own qrcode library) and the job card terms. `?format=` a4 (full page with a tear-off slip) ·
 * compact (one A4 page) · a5 (one A5 page) · 80 (thermal printer); without it the size in Repair settings. Never prints the lock, costs or staff notes.
 * A branch with its own layout (§12) prints that instead, one page per item (`?layout=` picks another).
 */
export const metadata = { title: "Job card" };

export default async function JobCard({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ format?: string; layout?: string; then?: string; qty?: string }> }) {
  const { id } = await params; const sp = await searchParams; const asked = sp.format;
  const session = await pageSession("repair.print");
  const first = await getJob(session, Number(id));
  if (!first) notFound();
  const ids = await batchJobIds(session, first.job);
  const jobs = (await Promise.all(ids.map((x) => (x === first.job.id ? first : getJob(session, x))))).filter((x): x is NonNullable<typeof x> => !!x);
  const b = session.business!; const sym = b.currencySymbol;
  const shop = await publicShop(b.id, { locationId: first.job.locationId });
  const settings = repairSettings(b.settings);
  const origin = await linkOrigin(session.business!.id);
  // New job with both ticked: this page, then the stickers
  const copies = Math.min(Math.max(Math.floor(Number(sp.qty)) || 1, 1), 50);
  const then = sp.then === "sticker" ? `then=sticker&qty=${copies}` : "";
  const next = then ? <ThenPrint href={`/repairs/${first.job.id}/sticker?qty=${copies}`} label="print sticker" /> : null;
  // the shop's own layout (§12): the one picked, else the branch's; a standard size picked with ?format= wins
  const own = await layoutFor(session, "card", first.job.locationId, Number(sp.layout) || null);
  const link = (q: string) => `?${[q, then].filter(Boolean).join("&")}`;
  if (own.layout && !(asked && CARD_FORMATS.some(([k]) => k === asked))) {
    const l = own.layout, signed = l.design.els.some((e) => e.k === "sign"), signs = new Map<number, string>();
    if (signed) for (const j of jobs) { const u = latestSignatures(await listAttachments(await getDb(), b.id, "repair_job", j.job.id)).intake?.url; if (u) signs.set(j.job.id, u); }
    const values = await jobLayoutValues(session, jobs, origin, signs);
    const warnings = [...new Set(values.flatMap((v) => layoutWarnings(l.design, v)))];
    const chip = "rounded border border-line bg-white px-2.5 py-1 hover:border-accent";
    return (<>
      <LayoutPages design={l.design} pages={jobs.map((j, i) => ({ key: j.job.id, values: values[i]! }))} />
      {warnings.length > 0 && <ul className="no-print mx-auto mb-2 max-w-xl rounded border border-amber-300 bg-amber-50 px-3 py-1.5 text-[12.5px] text-amber-900">{warnings.map((w) => <li key={w}>{w}</li>)}</ul>}
      <div className="no-print mx-auto flex max-w-xl flex-wrap justify-center gap-1.5 px-2 text-[12px]">
        {own.layouts.map((x) => <a key={x.id} className={x.id === l.id ? "rounded border border-accent bg-sel px-2.5 py-1 font-semibold text-accent" : chip} href={link(`layout=${x.id}`)}>{x.name}</a>)}
        {CARD_FORMATS.map(([k, label]) => <a key={k} className={chip} href={link(`format=${k}`)}>Standard: {label}</a>)}
      </div>
      <ReceiptAutoPrint kind={l.design.w <= 90 ? "receipt" : "document"} />
      {next}
    </>);
  }
  const format = CARD_FORMATS.find(([k]) => k === asked)?.[0] ?? settings.cardFormat;
  const thermal = format === "80", a5 = format === "a5", compact = a5 || format === "compact";
  const shell = await printShell(session, { kind: "repair_job_card", paper: thermal ? "thermal" : "a4", locationId: first.job.locationId });
  const qr = first.job.isInternal ? null : await QRCode.toString(`${origin}/t/${first.job.publicToken}`, { type: "svg", margin: 1, errorCorrectionLevel: "M" });
  const advance = jobs.reduce((a, j) => a + Number(j.money.advanceTaken), 0);
  const billed = jobs.reduce((a, j) => a + Number(j.money.total), 0);
  const discount = jobs.reduce((a, j) => a + Number(j.money.discount) + Number(j.money.lineDiscount), 0);
  const estimate = jobs.reduce((a, j) => a + Number(j.job.estimate ?? 0), 0);
  const c = first.customer;
  // the customer's on-screen signatures (intake, and delivery once handed back)
  const sig = first.job.isInternal ? {} : latestSignatures(await listAttachments(await getDb(), b.id, "repair_job", first.job.id));
  return (<>
    <PrintShell head={shell.head} s={shell.s} paper={thermal ? "thermal" : "a4"} extraCss={compact ? compactCss(a5) : JC_CSS}
      title={first.job.batchNo && jobs.length > 1 ? { en: "Batch job card" } : undefined}
      meta={[["Job no.", first.job.batchNo && jobs.length > 1 ? `Batch ${first.job.batchNo}` : first.job.jobNo], ["Received", fmtDateTime(first.job.createdAt)]]}
      switchHref={[...CARD_FORMATS.filter(([k]) => k !== format).map(([k, label]) => ({ href: link(`format=${k}`), label })), ...own.layouts.map((x) => ({ href: link(`layout=${x.id}`), label: x.name }))]}>
      <Fit mm={compact ? (a5 ? 210 : 297) : null}>
      <table className="jc"><tbody>
        <tr><td className="w-28 font-semibold">Customer</td><td>{c?.name}{c?.mobile && !first.job.isInternal ? ` · ${showPhone(c.mobile, businessCountry(session.business))}` : ""}</td></tr>
        {first.job.promisedAt && <tr><td className="font-semibold">Promised</td><td>{fmtDateTime(first.job.promisedAt)}</td></tr>}
        {first.technicianName && <tr><td className="font-semibold">Technician</td><td>{first.technicianName}</td></tr>}
      </tbody></table>
      <div className="jobs">{jobs.map((j) => (
        <div key={j.job.id} className={compact ? "mt-1 border border-black px-1.5 py-1" : "mt-2 border border-black p-2"} style={{ breakInside: "avoid" }}>
          <div className="flex justify-between font-bold"><span>{j.job.jobNo}</span><span>{deviceName(j.job)}</span></div>
          <table className="jc"><tbody>
            {itemFacts(itemTypeOf(settings.itemTypes, j.job.deviceType), j.job).map((x) => <tr key={x.label}><td className="w-28">{x.label}</td><td className={x.code ? "font-mono" : ""}>{x.value}</td></tr>)}
            {settings.refLabel && j.job.refNo && <tr><td className="w-28">{settings.refLabel.replace(/\.$/, "")}</td><td className="font-mono">{j.job.refNo}</td></tr>}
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
            {j.job.intakeWarranty && <tr><td>Under warranty</td><td>Yes{j.job.intakeWarrantyUntil ? ` — till ${fmtDate(j.job.intakeWarrantyUntil)}` : ""}{j.job.intakeWarrantyNote ? ` · ${j.job.intakeWarrantyNote}` : ""}</td></tr>}
            {Number(j.money.total) > 0 && (Number(j.money.discount) > 0.005 || Number(j.money.lineDiscount) > 0.005) && <tr><td>Bill</td><td>{fmt(j.money.gross, sym)} − discount {fmt(Number(j.money.discount) + Number(j.money.lineDiscount), sym)} = <b>{fmt(j.money.total, sym)}</b></td></tr>}
          </tbody></table>
        </div>
      ))}</div>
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
      {!thermal && !compact && !first.job.isInternal && (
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
              <div className="mt-1 text-[10.5px]">Bring this slip when you collect it.</div>
            </div>
            {qr && <div className="w-20 shrink-0 text-center"><div dangerouslySetInnerHTML={{ __html: qr }} /><div className="text-[9px]">Track</div></div>}
          </div>
        </div>
      )}
      </Fit>
    </PrintShell>
    {next}
  </>);
}

/** The one-page sizes shrink to fit; the full page and the roll take the length they need. */
const Fit = ({ mm, children }: { mm: number | null; children: ReactNode }) => (mm ? <FitOnePage mm={mm}>{children}</FitOnePage> : <>{children}</>);
