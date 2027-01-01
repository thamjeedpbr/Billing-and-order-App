import Link from "next/link";
import { Button, Input, Kbd, Keyed, SearchBox, Segmented, Select, Toolbar } from "@/components/ui";
import { AutoSubmitForm } from "./AutoSubmitForm";
import { SearchPick } from "./SearchPick";
import { RANGE_LABELS } from "@/lib/reports/range";
import type { ParamDef, RangeKey, ReportDef, ReportFilters, ReportView } from "@/lib/reports/types";

const PRESETS: RangeKey[] = ["today", "yesterday", "week", "month", "this_month", "fy"];

/**
 * The report's filter line (docs/mockups/report-view.html): period buttons, then — for "Pick dates" — the two dates
 * and Show, the location and the report's own selects (applied as soon as they change), the search (Enter). Filters
 * live in the URL so a report is a link you can share, bookmark or print. Print / export sit in the page header.
 */
export function ReportToolbar({ report, f, locations, params, href }: {
  report: ReportDef; f: ReportFilters; locations: Array<{ id: number; name: string }>; params: ParamDef[];
  href: (patch: Record<string, string | number | null | undefined>) => string;
}) {
  const hidden: Record<string, string> = {};
  if (f.sort) hidden.sort = f.sort;
  const views = report.views ?? [];
  const view = views.find((v) => v.value === f.view);
  if (view && view !== views[0]) hidden.view = view.value;
  const shown = params.filter((p) => !p.views || p.views.includes(f.view));
  const dated = report.dated !== false && !view?.undated;
  const custom = dated && f.range === "custom";
  // a select submits the form, so it must carry the period chosen with the buttons
  if (dated && !custom && f.range !== (report.defaultRange ?? "month")) hidden.range = f.range;
  const locs = !report.noLocation && locations.length > 1;
  const any = custom || f.locationId || f.q || Object.keys(f.params).some((k) => f.params[k] !== shown.find((p) => p.key === k)?.default);
  if (!dated && !locs && !view?.search && !shown.length) return null;
  return (
    <Toolbar filters={views.length > 1 && !report.tabsOnPhone ? <Segmented label="Show" value={f.view} href={(v) => href({ view: v === views[0]!.value ? null : v, sort: null, q: null })} options={views.map((v) => ({ value: v.value, label: v.label }))} /> : null}>
      {dated && (
        <Segmented value={f.range} href={(v) => (v === "custom" ? href({ range: null, from: f.from, to: f.to }) : href({ range: v, from: null, to: null }))}
          options={[...(report.ranges ?? PRESETS).map((k) => ({ value: k, label: RANGE_LABELS[k] })), { value: "custom", label: "Pick dates" }]} />
      )}
      <AutoSubmitForm className="flex flex-wrap items-center gap-2">
        {Object.entries(hidden).map(([k, v]) => <input key={k} type="hidden" name={k} value={v} />)}
        {custom && (<>
          <Input type="date" name="from" defaultValue={f.from} className="!w-[9.5rem] max-sm:!w-[calc(50%-1.5rem)]" aria-label="From" />
          <span className="text-[12px] text-ink-soft">to</span>
          <Input type="date" name="to" defaultValue={f.to} className="!w-[9.5rem] max-sm:!w-[calc(50%-1.5rem)]" aria-label="To" />
          <Button type="submit" variant="secondary">Show</Button>
        </>)}
        {locs && (
          <Select name="locationId" defaultValue={f.locationId ?? ""} className="!w-44" aria-label="Location">
            <option value="">All locations</option>
            {locations.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}
          </Select>
        )}
        {shown.map((p) => p.search ? (
          <SearchPick key={p.key} name={p.key} label={p.label} aria-label={p.label} placeholder={p.any ?? `Search ${p.label.toLowerCase()}`} options={p.options} value={f.params[p.key] ?? ""} />
        ) : (
          <Select key={p.key} name={p.key} defaultValue={f.params[p.key] ?? ""} className={p.key === "branch" ? "!w-52" : "!w-44"} aria-label={p.label}>
            {p.any !== undefined && <option value="">{p.any}</option>}
            {p.options.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
          </Select>
        ))}
        {view?.search && <SearchBox defaultValue={f.q} placeholder={view.search} className="w-64 max-sm:w-full" />}
        {any && <Link href={`/reports/${report.slug}${hidden.view ? `?view=${hidden.view}` : ""}`} className="px-1 text-[13px] font-medium text-accent hover:underline">Reset</Link>}
      </AutoSubmitForm>
    </Toolbar>
  );
}

/**
 * Tabs of a multi-view report (invoice-wise / item-wise …): underline tabs, keys 1–9. Switching keeps the window,
 * location and filters but drops the sort, since the columns differ between views. The hint is the tab's tooltip.
 */
export function ReportViewTabs({ views, value, href, inFilters = false }: { views: ReportView[]; value: string; /** phones: the tabs are a choice in the filter sheet instead */ inFilters?: boolean; href: (patch: Record<string, string | null>) => string }) {
  if (views.length < 2) return null;
  return (
    <nav className={`${inFilters ? "max-sm:hidden " : ""}-mt-1 mb-1 flex gap-0.5 overflow-x-auto border-b border-line`} aria-label="Report view">
      {views.map((v, i) => {
        const on = v.value === value;
        const tab = (
          <Link key={v.value} href={href({ view: i === 0 ? null : v.value, sort: null, q: null })} aria-current={on ? "page" : undefined} title={v.hint}
            className={`-mb-px flex shrink-0 items-center gap-1.5 whitespace-nowrap border-b-2 px-3 pb-2 pt-1.5 text-[13.5px] ${on ? "border-brand font-semibold text-brand" : "border-transparent font-medium text-ink-soft hover:text-ink"}`}>
            {i < 9 && <Kbd>{i + 1}</Kbd>}{v.label}
          </Link>
        );
        return i < 9 ? <Keyed key={v.value} k={String(i + 1)} label={`${v.label} tab`}>{tab}</Keyed> : tab;
      })}
    </nav>
  );
}
