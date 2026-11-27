import { requirePermission } from "@/lib/auth/session";
import { getDb } from "@/lib/db/client";
import { KpiRow, ReportTable } from "@/components/reports/ReportTable";
import { fmtDate, fmtDateTime } from "@/lib/format";
import type { SPRec } from "@/lib/list-params";
import { AutoPrint } from "@/app/(print)/print/reports/[slug]/print";
import { UNDATED_VIEWS, USED_REPORT_VIEWS, usedReportTable } from "@/lib/services/used-devices-report-table";
import { usedReportArgs } from "@/lib/services/used-devices-report-args";

/** A4 print of the used-phone report on screen (same view and filters), like every other report's print view. */
export default async function PrintUsedReport({ searchParams }: { searchParams: Promise<SPRec> }) {
  const session = await requirePermission("used_devices.report");
  const { view, f } = usedReportArgs(await searchParams, session.business!.timeZone);
  const res = await usedReportTable(await getDb(), session, view, f);
  const b = session.business!;
  const window = UNDATED_VIEWS.includes(view) ? `As of ${fmtDateTime(new Date())}` : f.from && f.to ? `${fmtDate(f.from)} – ${fmtDate(f.to)}` : "All dates";
  return (
    <div className="mx-auto max-w-[1100px] bg-white p-6 text-[12px] text-black print:max-w-none print:p-0">
      <style>{`@media print { @page { size: A4 landscape; margin: 10mm; } body { background: #fff; } .no-print { display: none } .dt tbody tr:hover td { background: transparent } }`}</style>
      <div className="mb-3 flex items-end justify-between border-b border-black pb-2">
        <div><div className="text-[16px] font-bold">{b.name}</div><div className="text-[13px] font-semibold">Used devices — {USED_REPORT_VIEWS[view]}</div></div>
        <div className="text-right text-[11px]"><div>{window}</div>{res.note && <div>{res.note}</div>}<div>Printed {fmtDateTime(new Date())}</div></div>
      </div>
      <KpiRow kpis={res.kpis} sym={b.currencySymbol} />
      <ReportTable result={res} sym={b.currencySymbol} print />
      <AutoPrint />
    </div>
  );
}
