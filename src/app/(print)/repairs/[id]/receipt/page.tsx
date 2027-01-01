import { notFound } from "next/navigation";
import { headers } from "next/headers";
import Decimal from "decimal.js";
import QRCode from "qrcode";
import { pageSession } from "@/lib/auth/page-session";
import { batchJobIds, getJob } from "@/lib/services/repair";
import { publicShop } from "@/lib/services/public-docs";
import { repairSettings, warrantyStateText } from "@/lib/services/repair-settings";
import { fmt } from "@/components/documents/money";
import { fmtPts, loyaltySettings } from "@/lib/loyalty-config";
import { fmtDate, fmtDateTime } from "@/lib/format";
import { printShell } from "@/lib/print/shell";
import { PrintShell } from "@/components/print/templates/shell";

const RC_CSS = `.rc td { padding: 2px 4px; vertical-align: top } .rc { width: 100%; border-collapse: collapse } .rc th { text-align: left; border-bottom: 1px solid #000; padding: 2px 4px }`;
import { itemFacts, itemTypeOf } from "@/lib/services/repair-items";
import { deviceName } from "@/components/repairs/status";
import { businessCountry } from "@/lib/countries";
import { showPhone } from "@/lib/phone-core";
import { publicLinkOrigin } from "@/lib/public-origin";

/**
 * Delivery receipt / warranty card (modules/repair.md §Warranty): what was done, the parts fitted (with serials, when
 * Settings › Repair says so), the money and every payment, and the WARRANTY box — from, till, what it covers, each
 * part's own warranty — with the after-repair terms and the tracking QR. A4 by default, `?format=80` for the thermal
 * printer; `?batch=1` = one receipt for every delivered job of the batch. Never the lock, costs or staff notes.
 */
export const metadata = { title: "Delivery receipt" };

export default async function RepairReceipt({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ format?: string; batch?: string }> }) {
  const { id } = await params; const { format, batch } = await searchParams;
  const session = await pageSession("repair.print");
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
  // the website, also when printed on a shop PC (lib/public-origin.ts)
  const origin = publicLinkOrigin() ?? `${h.get("x-forwarded-proto") ?? "https"}://${h.get("x-forwarded-host") ?? h.get("host") ?? ""}`;
  const thermal = format === "80";
  const shell = await printShell(session, { kind: "repair_receipt", paper: thermal ? "thermal" : "a4", locationId: first.job.locationId });
  const qr = await QRCode.toString(`${origin}/t/${first.job.publicToken}`, { type: "svg", margin: 1, errorCorrectionLevel: "M" });
  const today = new Intl.DateTimeFormat("en-CA", { timeZone: tz }).format(new Date());
  const sum = (f: (j: (typeof jobs)[number]) => string | number) => jobs.reduce((a, j) => a + Number(f(j)), 0);
  const gross = sum((j) => j.money.gross), discount = sum((j) => Number(j.money.discount) + Number(j.money.lineDiscount)), total = sum((j) => j.money.total);
  const paid = sum((j) => (j.bill?.status === "final" ? j.money.paid : j.money.advanceLeft)), due = sum((j) => j.money.due), refunded = sum((j) => j.money.refunded);
  // a payment shared by the batch (the shared advance) shows once
  const seen = new Set<string>();
  const payments = jobs.flatMap((j) => j.payments).filter((p) => { const k = `${p.kind}${p.id}`; if (seen.has(k)) return false; seen.add(k); return true; }).sort((a, z) => a.at.localeCompare(z.at));
  const c = first.customer;
  // modules/loyalty.md §10: the points these jobs' bills gave, when Settings › Loyalty prints them on bills
  const earned = loyaltySettings(b.settings as Record<string, unknown>).printOnBill ? jobs.filter((j) => j.loyalty?.earned != null && j.bill?.status === "final") : [];
  const usedPts = loyaltySettings(b.settings as Record<string, unknown>).printOnBill ? jobs.reduce((a, j) => a.plus(j.loyalty?.spent?.points ?? 0), new Decimal(0)) : new Decimal(0);
  const points = earned.reduce((a, j) => a.plus(j.loyalty!.earned!), new Decimal(0));
  const KIND = { advance: "Advance", payment: "Paid", refund: "Refunded" } as const;
  return (
    <PrintShell head={shell.head} s={shell.s} paper={thermal ? "thermal" : "a4"} extraCss={RC_CSS} title={{ en: "Delivery Receipt", ar: "إيصال تسليم" }}
      meta={[["Job no.", jobs.length > 1 && first.job.batchNo ? `Batch ${first.job.batchNo}` : first.job.jobNo], first.job.deliveredAt && ["Delivered", fmtDateTime(first.job.deliveredAt, tz)]]}
      switchHref={{ href: `?format=${thermal ? "a4" : "80"}${batch === "1" ? "&batch=1" : ""}`, label: thermal ? "A4" : "80 mm" }}>
      <div><b>Customer: </b>{c?.name}{c?.mobile ? ` · ${showPhone(c.mobile, country)}` : ""}</div>
      {jobs.map((j) => {
        const work = j.lines.filter((l) => l.kind === "labour");
        const parts = j.lines.filter((l) => l.kind !== "labour");
        return (
          <div key={j.job.id} className="mt-2 border border-black p-2" style={{ breakInside: "avoid" }}>
            <div className="flex justify-between gap-2 font-bold"><span>{j.job.jobNo}</span><span>{deviceName(j.job)}</span></div>
            {itemFacts(itemTypeOf(rs.itemTypes, j.job.deviceType), j.job).map((x) => <div key={x.label}>{x.label}: <span className={x.code ? "font-mono" : ""}>{x.value}</span></div>)}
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
      {usedPts.gt(0) && <div className="mt-1">You used <b>{fmtPts(usedPts)}</b> points{earned.length === 0 && <> · balance <b>{fmtPts(jobs.find((j) => j.loyalty)!.loyalty!.balance)}</b></>}</div>}
      {earned.length > 0 && <div className="mt-1">You earned <b>{fmtPts(points)}</b> points · balance <b>{fmtPts(earned[0]!.loyalty!.balance)}</b></div>}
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
        {!thermal && <div className="text-[11.5px]">Keep this receipt — show it with the item for a warranty claim.</div>}
        <div className={thermal ? "" : "w-28 shrink-0 text-center"}>
          {/* the SVG comes from the qrcode library on our server */}
          <div dangerouslySetInnerHTML={{ __html: qr }} />
          <div className="text-[10px]">Scan for your warranty card</div>
        </div>
      </div>
      {first.job.batchNo && batch !== "1" && <div className="no-print mt-3 flex justify-center text-[12px]"><a className="rounded border px-3 py-1" href={`?batch=1${thermal ? "&format=80" : ""}`}>Whole batch</a></div>}
    </PrintShell>
  );
}
