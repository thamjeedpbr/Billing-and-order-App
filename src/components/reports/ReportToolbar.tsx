import Link from "next/link";
import { Button, Input, LinkButton, Segmented, Select, Toolbar } from "@/components/ui";
import { RANGE_LABELS } from "@/lib/reports/range";
import type { ParamDef, RangeKey, ReportDef, ReportFilters } from "@/lib/reports/types";

const PRESETS: RangeKey[] = ["today", "yesterday", "week", "month", "this_month", "fy"];

/**
 * Filters live in the URL so a report is a link you can share, bookmark or print. Presets are links; the custom
 * from–to, location and report params are one GET form.
 */
export function ReportToolbar({ report, f, locations, params, href, canExport, printHref, exportHref }: {
  report: ReportDef; f: ReportFilters; locations: Array<{ id: number; name: string }>; params: ParamDef[];
  href: (patch: Record<string, string | number | null | undefined>) => string; canExport: boolean; printHref: string; exportHref: string;
}) {
  const hidden: Record<string, string> = {};
  if (f.sort) hidden.sort = f.sort;
  return (
    <Toolbar>
      {report.dated !== false && (
        <div className="max-w-full overflow-x-auto whitespace-nowrap"><Segmented value={f.range} href={(v) => href({ range: v, from: null, to: null })} options={PRESETS.map((k) => ({ value: k, label: RANGE_LABELS[k] }))} /></div>
      )}
      <form className="flex flex-wrap items-center gap-1.5">
        {Object.entries(hidden).map(([k, v]) => <input key={k} type="hidden" name={k} value={v} />)}
        {report.dated !== false && (<>
          <Input type="date" name="from" defaultValue={f.from} className="!w-36" aria-label="From" />
          <span className="text-[12px] text-ink-soft">to</span>
          <Input type="date" name="to" defaultValue={f.to} className="!w-36" aria-label="To" />
        </>)}
        {!report.noLocation && locations.length > 1 && (
          <Select name="locationId" defaultValue={f.locationId ?? ""} className="!w-44" aria-label="Location">
            <option value="">All locations</option>
            {locations.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}
          </Select>
        )}
        {params.map((p) => (
          <Select key={p.key} name={p.key} defaultValue={f.params[p.key] ?? ""} className="!w-44" aria-label={p.label}>
            {p.any !== undefined && <option value="">{p.any}</option>}
            {p.options.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
          </Select>
        ))}
        <Button type="submit" variant="secondary">Run</Button>
        {(f.range === "custom" || f.locationId || Object.keys(f.params).length > 0) && <LinkButton href={`/reports/${report.slug}`} variant="ghost">Reset</LinkButton>}
      </form>
      <span className="ml-auto" />
      {canExport && <LinkButton href={exportHref} variant="secondary" prefetch={false}>Export CSV</LinkButton>}
      <Link href={printHref} target="_blank" className="inline-flex h-[30px] items-center rounded-md border border-line bg-white px-3 text-[13px] font-semibold hover:bg-zebra">Print</Link>
    </Toolbar>
  );
}
