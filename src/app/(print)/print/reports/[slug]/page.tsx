import { notFound } from "next/navigation";
import { ForbiddenError } from "@/lib/auth/session";
import { pageSession } from "@/lib/auth/page-session";
import { getReport } from "@/lib/reports/registry";
import { canSee, isDated, readFilters, reportFor, runReport } from "@/lib/reports/run";
import { KpiRow, ReportTable } from "@/components/reports/ReportTable";
import { fmtDate, fmtDateTime } from "@/lib/format";
import type { SPRec } from "@/lib/list-params";
import { AutoPrint } from "./print";

/** A4 print view of a report: no app chrome, same filters as the screen, auto-prints on open. */
export default async function PrintReport({ params, searchParams }: { params: Promise<{ slug: string }>; searchParams: Promise<SPRec> }) {
  const { slug } = await params;
  const def = getReport(slug);
  if (!def || !def.run) notFound();
  const session = await pageSession();
  const report = reportFor(session, def);
  if (!canSee(session, report)) throw new ForbiddenError(report.perm.split("|")[0]!);
  const sp = await searchParams;
  const paramDefs = await (report.params?.(session) ?? Promise.resolve([]));
  const f = readFilters(session, report, sp, paramDefs);
  const res = await runReport(session, report, f);
  const b = session.business!;
  const window = report.subtitle ? report.subtitle(f) : !isDated(report, f.view) ? `As of ${fmtDateTime(new Date())}` : `${f.from ? fmtDate(f.from) : "Start"} – ${f.to ? fmtDate(f.to) : "Today"}`;
  const viewLabel = report.views && report.views.length > 1 ? report.views.find((v) => v.value === f.view)?.label : undefined;
  const chosen = [viewLabel, f.q ? `Search: “${f.q}”` : "", paramDefs.filter((p) => f.params[p.key]).map((p) => `${p.label}: ${p.options.find((o) => o.value === f.params[p.key])?.label ?? f.params[p.key]}`).join(" · ")].filter(Boolean).join(" · ");
  return (
    <div className="mx-auto max-w-[1100px] bg-white p-6 text-[12px] text-black print:max-w-none print:p-0">
      <style>{`@media print { @page { size: A4 landscape; margin: 10mm; } body { background: #fff; } .no-print { display: none } .dt tbody tr:hover td { background: transparent } }`}</style>
      <div className="mb-3 flex items-end justify-between border-b border-black pb-2">
        <div><div className="text-[16px] font-bold">{b.name}</div><div className="text-[13px] font-semibold">{report.title}</div></div>
        <div className="text-right text-[11px]"><div>{window}</div>{chosen && <div>{chosen}</div>}<div>Printed {fmtDateTime(new Date())}</div></div>
      </div>
      <KpiRow kpis={res.kpis} sym={b.currencySymbol} />
      {res.note && <p className="mb-2 text-[11px]">{res.note}</p>}
      {res.title && <h2 className="mb-1 text-[13px] font-semibold">{res.title}</h2>}
      <ReportTable result={res} sym={b.currencySymbol} print />
      {res.sections?.map((x) => (
        <section key={x.title} className="mt-4 break-inside-avoid">
          <h2 className="mb-1 text-[13px] font-semibold">{x.title}</h2>
          <ReportTable result={x} sym={b.currencySymbol} print />
          {x.note && <p className="mt-1 text-[11px]">{x.note}</p>}
        </section>
      ))}
      <AutoPrint />
    </div>
  );
}
