import { Suspense } from "react";
import { notFound } from "next/navigation";
import { requireSession, can, ForbiddenError, type Session } from "@/lib/auth/session";
import { getReport } from "@/lib/reports/registry";
import { canSee, isDated, readFilters, runReport } from "@/lib/reports/run";
import { reportLocations } from "@/lib/reports/sql";
import { RANGE_LABELS } from "@/lib/reports/range";
import type { ReportDef, ReportFilters } from "@/lib/reports/types";
import { Keyed, KeyLine, LinkButton, PageHeader, StatsSkeleton, TableSkeleton } from "@/components/ui";
import { ReportToolbar, ReportViewTabs } from "@/components/reports/ReportToolbar";
import { KpiRow, ReportTable } from "@/components/reports/ReportTable";
import { fmtDate } from "@/lib/format";
import { linker, type SPRec } from "@/lib/list-params";

/** A header link shows only when the user can open it: its own key, or the linked report's own check. */
function linkOk(session: Session, l: { href: string; perm?: string }) {
  if (l.perm && !can(session, l.perm)) return false;
  const slug = l.href.match(/^\/reports\/([a-z0-9-]+)/)?.[1];
  const r = slug ? getReport(slug) : null;
  return !slug || (!!r && canSee(session, r));
}

/** Generic runner: any registered report renders here from its `run()` result. */
export default async function ReportPage({ params, searchParams }: { params: Promise<{ slug: string }>; searchParams: Promise<SPRec> }) {
  const { slug } = await params;
  const report = getReport(slug);
  if (!report || report.href || !report.run) notFound();
  const session = await requireSession();
  if (!canSee(session, report)) throw new ForbiddenError(report.perm.split("|")[0]!);
  const sp = await searchParams;
  const [paramDefs, locations] = await Promise.all([report.params?.(session) ?? Promise.resolve([]), report.noLocation ? Promise.resolve([]) : reportLocations(session)]);
  const f = readFilters(session, report, sp, paramDefs);

  const dated = isDated(report, f.view);
  // an undated tab keeps no range in its links, so the next dated tab opens on the report's own default
  const current: Record<string, string | number | null> = { range: f.range === "custom" || !dated ? null : f.range, from: f.range === "custom" ? f.from : null, to: f.range === "custom" ? f.to : null, locationId: f.locationId, sort: f.sort || null, view: f.view || null, q: f.q || null, ...f.params };
  const href = linker(`/reports/${slug}`, current, { range: report.defaultRange ?? "month", view: report.views?.[0]?.value ?? "" });
  const qs = href({}).split("?")[1] ?? "";
  const subtitle = report.subtitle ? report.subtitle(f) : !dated ? "As of now" : f.range === "custom" ? `${f.from ? fmtDate(f.from) : "…"} – ${f.to ? fmtDate(f.to) : "…"}` : f.range === "all" ? "All time" : f.from === f.to ? fmtDate(f.from) : `${RANGE_LABELS[f.range]} · ${fmtDate(f.from)} – ${fmtDate(f.to)}`;

  return (
    <div>
      <PageHeader title={report.title} subtitle={subtitle} actions={<>{report.download && can(session, "report.export") && <Keyed k="D" label={report.download.label.toLowerCase()}><LinkButton href={`/reports/${slug}/download${qs ? `?${qs}` : ""}`} prefetch={false}>{report.download.label}</LinkButton></Keyed>}{report.links?.filter((l) => linkOk(session, l)).map((l) => <LinkButton key={l.href} href={l.href}>{l.label}</LinkButton>)}<Keyed k="A" label="all reports"><LinkButton href="/reports">All reports</LinkButton></Keyed></>} />
      <KeyLine keys={[["P", "print"], can(session, "report.export") && ["X", "export CSV"], !!report.download && can(session, "report.export") && ["D", report.download.label.toLowerCase()], ["A", "all reports"]]} />
      {report.views && <ReportViewTabs views={report.views} value={f.view} href={href} />}
      <ReportToolbar report={report} f={f} locations={locations} params={paramDefs} href={href} canExport={can(session, "report.export")} printHref={`/print/reports/${slug}${qs ? `?${qs}` : ""}`} exportHref={`/reports/${slug}/export${qs ? `?${qs}` : ""}`} />
      <p className="mb-2 text-[11.5px] text-ink-soft max-sm:hidden">{report.description}</p>
      <Suspense key={qs} fallback={<><StatsSkeleton /><TableSkeleton cols={8} /></>}>
        <Body session={session} report={report} f={f} sortHref={(s) => href({ sort: s })} />
      </Suspense>
    </div>
  );
}

async function Body({ session, report, f, sortHref }: { session: Session; report: ReportDef; f: ReportFilters; sortHref: (s: string) => string }) {
  const result = await runReport(session, report, f);
  const sym = session.business!.currencySymbol;
  return (<>
    <KpiRow kpis={result.kpis} sym={sym} />
    {(result.note || result.truncated) && <p className="mb-2 rounded-md border border-line-soft bg-zebra px-3 py-1.5 text-[11.5px] text-ink-soft">{result.note}{result.truncated ? " Showing the first rows only — narrow the window or filters to see the rest." : ""}</p>}
    <div className="overflow-auto rounded-md border border-line bg-white shadow-[var(--shadow)]">
      <ReportTable result={result} sym={sym} sort={f.sort} sortHref={sortHref} />
    </div>
    <p className="mt-1 flex justify-between text-[11px] text-ink-soft">
      <span className="sm:hidden">{result.columns.length > 3 ? "Swipe the table sideways — the first column stays put" : ""}</span>
      <span className="ml-auto">{result.rows.length} row{result.rows.length === 1 ? "" : "s"}</span>
    </p>
  </>);
}
