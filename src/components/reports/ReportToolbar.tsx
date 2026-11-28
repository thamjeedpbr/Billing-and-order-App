import Link from "next/link";
import type { ReactNode } from "react";
import { Button, Input, Keyed, LinkButton, Segmented, Select, Toolbar } from "@/components/ui";
import { RANGE_LABELS } from "@/lib/reports/range";
import type { ParamDef, RangeKey, ReportDef, ReportFilters, ReportView } from "@/lib/reports/types";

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
  const views = report.views ?? [];
  const view = views.find((v) => v.value === f.view);
  if (view && view !== views[0]) hidden.view = view.value;
  const shown = params.filter((p) => !p.views || p.views.includes(f.view));
  const dated = report.dated !== false && !view?.undated;
  return (
    <Toolbar>
      {dated && (
        <div className="max-w-full overflow-x-auto whitespace-nowrap"><Segmented value={f.range} href={(v) => (v === "custom" ? href({ range: null, from: f.from, to: f.to }) : href({ range: v, from: null, to: null }))} options={[
          ...(report.ranges ?? PRESETS).map((k) => ({ value: k, label: RANGE_LABELS[k] })),
          // phones: the two date boxes stay hidden until "Pick dates"
          ...(f.range === "custom" ? [] : [{ value: "custom", label: "Pick dates", className: "sm:hidden" }]),
        ]} /></div>
      )}
      <form className="flex flex-wrap items-center gap-1.5">
        {Object.entries(hidden).map(([k, v]) => <input key={k} type="hidden" name={k} value={v} />)}
        {dated && (<>
          <Input type="date" name="from" defaultValue={f.from} className={`!w-36 ${f.range === "custom" ? "max-sm:!w-[calc(50%-1.25rem)]" : "max-sm:!hidden"}`} aria-label="From" />
          <span className={`text-[12px] text-ink-soft ${f.range === "custom" ? "" : "max-sm:hidden"}`}>to</span>
          <Input type="date" name="to" defaultValue={f.to} className={`!w-36 ${f.range === "custom" ? "max-sm:!w-[calc(50%-1.25rem)]" : "max-sm:!hidden"}`} aria-label="To" />
        </>)}
        {!report.noLocation && locations.length > 1 && (
          <Select name="locationId" defaultValue={f.locationId ?? ""} className="!w-44" aria-label="Location">
            <option value="">All locations</option>
            {locations.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}
          </Select>
        )}
        {view?.search && (
          <span className="relative">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} className="pointer-events-none absolute left-2 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-ink-soft"><circle cx="11" cy="11" r="7" /><path strokeLinecap="round" d="m20 20-3.5-3.5" /></svg>
            <Input type="search" name="q" defaultValue={f.q} placeholder={view.search} className="!w-56 !pl-7" aria-label={view.search} data-hotkey="search" />
          </span>
        )}
        {shown.map((p) => (
          <Select key={p.key} name={p.key} defaultValue={f.params[p.key] ?? ""} className="!w-44" aria-label={p.label}>
            {p.any !== undefined && <option value="">{p.any}</option>}
            {p.options.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
          </Select>
        ))}
        <Button type="submit" variant="secondary">Run</Button>
        {(f.range === "custom" || f.locationId || f.q || Object.keys(f.params).length > 0) && <LinkButton href={`/reports/${report.slug}${hidden.view ? `?view=${hidden.view}` : ""}`} variant="ghost">Reset</LinkButton>}
      </form>
      <span className="ml-auto" />
      {canExport && <Keyed k="X" label="export CSV"><LinkButton href={exportHref} variant="secondary" prefetch={false} title="Export CSV (X)">Export CSV</LinkButton></Keyed>}
      <Keyed k="P" label="print"><Link href={printHref} target="_blank" title="Print (P)" className="inline-flex h-[30px] items-center rounded-md border border-line bg-white px-3 text-[13px] font-semibold hover:bg-zebra">Print</Link></Keyed>
    </Toolbar>
  );
}

const VIEW_ICONS: Record<string, ReactNode> = {
  // a bill
  docs: <path strokeLinecap="round" strokeLinejoin="round" d="M6 3h9l4 4v14l-2.5-1.5L14 21l-2-1.5L10 21l-2.5-1.5L5 21V4a1 1 0 0 1 1-1Zm3 6h6M9 13h6M9 17h3" />,
  list: <path strokeLinecap="round" strokeLinejoin="round" d="M6 3h9l4 4v14l-2.5-1.5L14 21l-2-1.5L10 21l-2.5-1.5L5 21V4a1 1 0 0 1 1-1Zm3 6h6M9 13h6M9 17h3" />,
  // a person
  user: <path strokeLinecap="round" strokeLinejoin="round" d="M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8Zm-7 8a7 7 0 0 1 14 0" />,
  // a shop front
  contact: <path strokeLinecap="round" strokeLinejoin="round" d="M4 9.5 5.5 4h13L20 9.5M4 9.5a2.7 2.7 0 0 0 5.3 0 2.7 2.7 0 0 0 5.4 0 2.7 2.7 0 0 0 5.3 0M5 11.5V20h14v-8.5M10 20v-5h4v5" />,
  // tags
  category: <path strokeLinecap="round" strokeLinejoin="round" d="M3 12V4a1 1 0 0 1 1-1h8l9 9-9 9-9-9Zm4.5-4.5h.01" />,
  // a list of lines
  items: <path strokeLinecap="round" strokeLinejoin="round" d="M9 6h11M9 12h11M9 18h11M4.5 6h.01M4.5 12h.01M4.5 18h.01" />,
};

/**
 * Tabs for a multi-view report (invoice-wise / item-wise). Switching keeps the window, location and filters but drops
 * the sort, since the columns differ between views.
 */
export function ReportViewTabs({ views, value, href }: { views: ReportView[]; value: string; href: (patch: Record<string, string | null>) => string }) {
  if (views.length < 2) return null;
  return (
    <nav className="mb-3 flex gap-1 overflow-x-auto border-b border-line" aria-label="Report view">
      {views.map((v, i) => {
        const on = v.value === value;
        return (
          <Link key={v.value} href={href({ view: i === 0 ? null : v.value, sort: null, q: null })} aria-current={on ? "page" : undefined}
            className={`-mb-px flex shrink-0 items-center gap-2.5 border-b-2 px-3 pb-2 pt-1 ${on ? "border-brand text-ink" : "border-transparent text-ink-soft hover:border-line hover:text-ink"}`}>
            <span className={`grid h-7 w-7 place-items-center rounded-md ${on ? "bg-brand text-white" : "bg-[#eef1f5] text-ink-soft"}`}>
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} className="h-4 w-4">{VIEW_ICONS[v.value] ?? VIEW_ICONS.docs}</svg>
            </span>
            <span className="leading-tight">
              <span className="block text-[13px] font-semibold">{v.label}</span>
              <span className="block text-[11px] text-ink-soft">{v.hint}</span>
            </span>
          </Link>
        );
      })}
    </nav>
  );
}
