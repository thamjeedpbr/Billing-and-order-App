import { Suspense } from "react";
import { notFound } from "next/navigation";
import { requireSession, can, ForbiddenError, type Session } from "@/lib/auth/session";
import { getReport } from "@/lib/reports/registry";
import { canSee, isDated, readFilters, reportFor, runReport } from "@/lib/reports/run";
import { reportLocations } from "@/lib/reports/sql";
import { RANGE_LABELS } from "@/lib/reports/range";
import type { ReportDef, ReportFilters } from "@/lib/reports/types";
import { Keyed, LinkButton, PageHeader, StatsSkeleton, TableSkeleton } from "@/components/ui";
import { ReportToolbar, ReportViewTabs } from "@/components/reports/ReportToolbar";
import { ReportSheet } from "@/components/reports/ReportTable";
import { ReportPdfButton } from "@/components/reports/ReportPdfButton";
import { ReportPanelView } from "@/components/reports/ReportPanelView";
import { dayStartNote } from "@/lib/dates";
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
  const def = getReport(slug);
  if (!def || def.href || !def.run) notFound();
  const session = await requireSession();
  const report = reportFor(session, def);
  if (!canSee(session, report)) throw new ForbiddenError(report.perm.split("|")[0]!);
  const sp = await searchParams;
  const [paramDefs, locations] = await Promise.all([report.params?.(session) ?? Promise.resolve([]), report.noLocation ? Promise.resolve([]) : reportLocations(session)]);
  const f = readFilters(session, report, sp, paramDefs);

  const dated = isDated(report, f.view);
  // an undated tab keeps no range in its links, so the next dated tab opens on the report's own default
  const current: Record<string, string | number | null> = { range: f.range === "custom" || !dated ? null : f.range, from: f.range === "custom" ? f.from : null, to: f.range === "custom" ? f.to : null, locationId: f.locationId, sort: f.sort || null, view: f.view || null, q: f.q || null, ...f.params };
  const href = linker(`/reports/${slug}`, current, { range: report.defaultRange ?? "month", view: report.views?.[0]?.value ?? "" });
  const qs = href({}).split("?")[1] ?? "";
  const period = report.subtitle ? report.subtitle(f) : !dated ? "As of now" : f.range === "custom" ? `${f.from ? fmtDate(f.from) : "…"} – ${f.to ? fmtDate(f.to) : "…"}` : f.range === "all" ? "All time" : f.from === f.to ? `${RANGE_LABELS[f.range]}, ${fmtDate(f.from)}` : `${RANGE_LABELS[f.range]}, ${fmtDate(f.from)} – ${fmtDate(f.to)}`;
  const canExport = can(session, "report.export");
  const q = qs ? `?${qs}` : "";
  // a row's side panel (ReportDef.panel): `?m=<key>`, closed by the same URL without it
  const m = report.panel && typeof sp.m === "string" ? sp.m.slice(0, 40) : "";
  const panelHref = report.panel ? (key: string) => href({ m: key }) : undefined;

  // docs/mockups/report-view.html: header (back, title + period, actions with their keys) → tabs → filters → one sheet
  return (
    <div>
      <PageHeader title={report.title} desc={report.description}
        // investment reports are opened from Investments (its menu and dashboard): back goes there when they may open it
        back={report.group === "investments" && can(session, "investments.dashboard") ? { href: "/investments", label: "Investments" } : undefined}
        badge={<span className={`whitespace-nowrap rounded-md px-2 py-0.5 text-[13.5px] font-medium ${dated ? "bg-brand-soft text-brand" : "bg-[#e9edf3] text-ink-soft"}`}>{period}{dated && !report.subtitle && f.dayStart ? ` · ${dayStartNote(f.dayStart)}` : ""}</span>}
        actions={<>
          <Keyed k="P" label="print"><LinkButton href={`/print/reports/${slug}${q}`} target="_blank" prefetch={false} hotkey="P">Print</LinkButton></Keyed>
          {canExport && <Keyed k="X" label="export CSV"><LinkButton href={`/reports/${slug}/export${q}`} prefetch={false} hotkey="X">Export CSV</LinkButton></Keyed>}
          {report.pdf && canExport && <Keyed k="D" label="download PDF"><ReportPdfButton slug={slug} qs={qs} /></Keyed>}
          {report.download && !report.pdf && canExport && <Keyed k="D" label={report.download.label.toLowerCase()}><LinkButton href={`/reports/${slug}/download${q}`} prefetch={false} hotkey="D">{report.download.label}</LinkButton></Keyed>}
          {report.links?.filter((l) => linkOk(session, l)).map((l) => <LinkButton key={l.href} href={l.href}>{l.label}</LinkButton>)}
        </>} />
      {report.views && <ReportViewTabs views={report.views} value={f.view} href={href} inFilters={!report.tabsOnPhone && (dated || (!report.noLocation && locations.length > 1) || paramDefs.some((p) => !p.views || p.views.includes(f.view)))} />}
      <ReportToolbar report={report} f={f} locations={locations} params={paramDefs} href={href} />
      <Suspense key={qs} fallback={<><StatsSkeleton n={4} /><TableSkeleton cols={8} /></>}>
        <Body session={session} report={report} f={f} sortHref={(s) => href({ sort: s })} panelHref={panelHref} />
      </Suspense>
      {m && <Suspense key={`${qs}|${m}`} fallback={null}><Panel session={session} report={report} f={f} m={m} closeHref={href({})} /></Suspense>}
    </div>
  );
}

async function Body({ session, report, f, sortHref, panelHref }: { session: Session; report: ReportDef; f: ReportFilters; sortHref: (s: string) => string; panelHref?: (key: string) => string }) {
  const result = await runReport(session, report, f);
  const sym = session.business!.currencySymbol;
  return <ReportSheet result={result} sym={sym} sort={f.sort} sortHref={sortHref} panelHref={panelHref} />;
}

async function Panel({ session, report, f, m, closeHref }: { session: Session; report: ReportDef; f: ReportFilters; m: string; closeHref: string }) {
  const panel = await report.panel!(session, f, m);
  if (!panel) return null;
  return <ReportPanelView panel={panel} sym={session.business!.currencySymbol} closeHref={closeHref} />;
}
