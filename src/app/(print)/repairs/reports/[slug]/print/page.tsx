import { notFound } from "next/navigation";
import { requireSession } from "@/lib/auth/session";
import { runRepairReport } from "@/lib/services/reports/repair-run";
import { KpiRow, ReportTable } from "@/components/reports/ReportTable";
import { fmtDate, fmtDateTime } from "@/lib/format";
import type { SPRec } from "@/lib/list-params";
import { AutoPrint } from "@/app/(print)/print/reports/[slug]/print";

/** A4 print view of a repair report: no app chrome, same filters as the screen, auto-prints on open. */
export default async function PrintRepairReport({ params, searchParams }: { params: Promise<{ slug: string }>; searchParams: Promise<SPRec> }) {
  const { slug } = await params;
  const session = await requireSession();
  const out = await runRepairReport(session, slug, await searchParams);
  if (!out) notFound();
  const { report, f, result } = out;
  const b = session.business!;
  const range = report.dated === false ? `As of ${fmtDateTime(new Date())}` : `${f.from ? fmtDate(f.from) : "Start"} – ${f.to ? fmtDate(f.to) : "Today"}`;
  return (
    <div className="mx-auto max-w-[1100px] bg-white p-6 text-[12px] text-black print:max-w-none print:p-0">
      <style>{`@media print { @page { size: A4 landscape; margin: 10mm; } body { background: #fff; } .no-print { display: none } }`}</style>
      <div className="mb-3 flex items-end justify-between border-b border-black pb-2">
        <div><div className="text-[16px] font-bold">{b.name}</div><div className="text-[13px] font-semibold">{report.title}</div></div>
        <div className="text-right text-[11px]"><div>{range}</div><div>Printed {fmtDateTime(new Date())}</div></div>
      </div>
      <KpiRow kpis={result.kpis} sym={b.currencySymbol} />
      {result.note && <p className="mb-2 text-[11px]">{result.note}</p>}
      <ReportTable result={result} sym={b.currencySymbol} print />
      <AutoPrint />
    </div>
  );
}
