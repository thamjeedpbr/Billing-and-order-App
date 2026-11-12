import Link from "next/link";
import { notFound } from "next/navigation";
import { can, requireSession } from "@/lib/auth/session";
import { runRepairReport, repairReportQs } from "@/lib/services/reports/repair-run";
import { reportLocations } from "@/lib/reports/sql";
import { RANGE_LABELS } from "@/lib/reports/range";
import type { RangeKey } from "@/lib/reports/types";
import { Button, Input, LinkButton, PageHeader, Segmented, Select, Toolbar } from "@/components/ui";
import { ReportViewTabs } from "@/components/reports/ReportToolbar";
import { KpiRow, ReportTable } from "@/components/reports/ReportTable";
import { fmtDate } from "@/lib/format";
import { linker, type SPRec } from "@/lib/list-params";

const PRESETS: RangeKey[] = ["today", "week", "month", "this_month", "quarter", "fy", "all"];

/** One repair report: date range / location in the URL, CSV export (report.export) and print. */
export default async function RepairReportPage({ params, searchParams }: { params: Promise<{ slug: string }>; searchParams: Promise<SPRec> }) {
  const { slug } = await params;
  const session = await requireSession();
  const sp = await searchParams;
  const out = await runRepairReport(session, slug, sp);
  if (!out) notFound();
  const { report, f, result } = out;
  const locations = await reportLocations(session);
  const base = `/repairs/reports/${slug}`;
  const current: Record<string, string | number | null> = { range: f.range === "custom" ? null : f.range, from: f.range === "custom" ? f.from : null, to: f.range === "custom" ? f.to : null, locationId: f.locationId, sort: f.sort || null, view: f.view || null };
  const href = linker(base, current, { range: report.defaultRange ?? "month", view: report.views?.[0]?.value ?? "" });
  const qs = repairReportQs(report, f);
  const sym = session.business!.currencySymbol;
  const subtitle = report.dated === false ? "As of now" : f.range === "custom" ? `${f.from ? fmtDate(f.from) : "…"} – ${f.to ? fmtDate(f.to) : "…"}` : f.range === "all" ? "All time" : `${RANGE_LABELS[f.range]} · ${fmtDate(f.from)} – ${fmtDate(f.to)}`;
  return (
    <div>
      <PageHeader title={report.title} subtitle={subtitle} actions={<LinkButton href="/repairs/reports">All repair reports</LinkButton>} />
      {report.views && <ReportViewTabs views={report.views} value={f.view} href={href} />}
      <Toolbar>
        {report.dated !== false && <div className="max-w-full overflow-x-auto whitespace-nowrap"><Segmented value={f.range} href={(v) => href({ range: v, from: null, to: null })} options={PRESETS.map((k) => ({ value: k, label: RANGE_LABELS[k] }))} /></div>}
        <form className="flex flex-wrap items-center gap-1.5">
          {f.view && f.view !== report.views?.[0]?.value && <input type="hidden" name="view" value={f.view} />}
          {report.dated !== false && <><Input type="date" name="from" defaultValue={f.from} className="!w-36" aria-label="From" /><span className="text-[12px] text-ink-soft">to</span><Input type="date" name="to" defaultValue={f.to} className="!w-36" aria-label="To" /></>}
          {locations.length > 1 && <Select name="locationId" defaultValue={f.locationId ?? ""} className="!w-44" aria-label="Location"><option value="">All locations</option>{locations.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}</Select>}
          <Button type="submit" variant="secondary">Run</Button>
          {(f.range === "custom" || f.locationId) && <LinkButton href={href({ range: null, from: null, to: null, locationId: null })} variant="ghost">Reset</LinkButton>}
        </form>
        <span className="ml-auto" />
        {can(session, "report.export") && <LinkButton href={`${base}/export${qs ? `?${qs}` : ""}`} variant="secondary" prefetch={false}>Export CSV</LinkButton>}
        <Link href={`/repairs/reports/${slug}/print${qs ? `?${qs}` : ""}`} target="_blank" className="inline-flex h-[30px] items-center rounded-md border border-line bg-white px-3 text-[13px] font-semibold hover:bg-zebra">Print</Link>
      </Toolbar>
      <p className="mb-2 text-[11.5px] text-ink-soft">{report.description}</p>
      <KpiRow kpis={result.kpis} sym={sym} />
      {(result.note || result.truncated) && <p className="mb-2 rounded-md border border-line-soft bg-zebra px-3 py-1.5 text-[11.5px] text-ink-soft">{result.note}{result.truncated ? " Showing the first rows only — narrow the window." : ""}</p>}
      <div className="overflow-auto rounded-md border border-line bg-white shadow-[var(--shadow)]">
        <ReportTable result={result} sym={sym} sort={f.sort} sortHref={(s) => href({ sort: s })} />
      </div>
      <p className="mt-1 text-right text-[11px] text-ink-soft">{result.rows.length} row{result.rows.length === 1 ? "" : "s"}</p>
    </div>
  );
}
