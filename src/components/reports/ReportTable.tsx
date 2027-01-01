import Link from "next/link";
import { Fragment } from "react";
import { Badge, SortTh, STAT_STRIP } from "@/components/ui";
import { fmtDate, fmtDateTime, money, qty } from "@/lib/format";
import type { Column, ReportResult, ReportSection, Cell, Row } from "@/lib/reports/types";
import { sumRows } from "@/lib/reports/format";
import { foldColumns, statusTone } from "@/lib/reports/fold";

export function cell(c: Column, v: Cell, sym: string): string {
  if (v == null || v === "") return "—";
  switch (c.kind) {
    case "money": return money(v, sym);
    case "qty": return qty(v);
    case "int": return String(Math.round(Number(v)));
    case "pct": case "bar": return `${Number(v).toFixed(1)}%`;
    case "date": return fmtDate(String(v));
    case "datetime": return fmtDateTime(String(v));
    default: return String(v);
  }
}

/** How much of a target is reached: the bar, a mark where it should be today, and the word for it (Column kind `bar`). */
function TargetBar({ c, r }: { c: Column; r: Row }) {
  const v = r[c.key], pct = Number(v), mark = r[`${c.key}_mark`], bad = Number(r[`${c.key}_bad`]) === 1;
  if (v == null) return <span className="text-ink-soft">No target</span>;
  return (
    <div className="clear-both min-w-[9rem] text-left">
      <div className="relative my-1 h-2 rounded bg-[#dce6f7]" aria-hidden>
        <div className="absolute inset-y-0 left-0 rounded bg-accent" style={{ width: `${Math.max(0, Math.min(100, pct))}%` }} />
        {mark != null && <div className="absolute -inset-y-[3px] w-0.5 bg-ink" style={{ left: `calc(${Math.max(0, Math.min(100, Number(mark)))}% - 1px)` }} />}
      </div>
      <div className={`text-[12px] leading-snug ${bad ? "font-semibold text-stop" : "font-normal text-ink-soft"}`}>{Math.round(pct)}% · {r[`${c.key}_note`]}</div>
    </div>
  );
}

const warns = (c: Column, v: Cell) => (c.warn === "above" && Number(v) > 0) || (c.warn === "below" && Number(v) < 0);
const isNum = (c: Column) => c.num || ["money", "qty", "int", "pct"].includes(c.kind ?? "");

/**
 * The one grid every report renders into: sortable headers (URL-driven), numeric columns right-aligned, a sticky
 * totals row. Rows are plain data; links come from a sibling field named by `column.href`.
 */
export function ReportTable({ result, sym, sort, sortHref, panelHref, print }: { result: ReportResult | ReportSection; sym: string; sort?: string; sortHref?: (s: string) => string; panelHref?: (key: string) => string; print?: boolean }) {
  const { rows } = result;
  const totals = result.totals === null ? null : result.totals ?? sumRows(result.columns, rows);
  // Screen: detail columns ride under the column they describe (lib/reports/fold.ts). Print keeps every column.
  // a `group` column becomes heading rows (Income, Cash flow…) while the rows keep their own order
  const groupBy = !sort ? result.columns.find((c) => c.group) : undefined;
  const visible = groupBy ? result.columns.filter((c) => c !== groupBy) : result.columns;
  const columns = print ? visible.map((c) => ({ ...c, sub: [] as Column[] })) : foldColumns(visible);
  const hasTotals = !!totals && Object.keys(totals).length > 0 && rows.length > 0;
  return (
    <table className={print ? "dt" : "dt report-grid"}>
      <thead><tr>{columns.map((c) => print || !sortHref ? <th key={c.key} className={isNum(c) ? (c.figure ? "num fig" : "num") : undefined}>{c.label}</th> : <SortTh key={c.key} col={c.key} label={c.label} sort={sort ?? ""} href={sortHref} className={isNum(c) ? (c.figure ? "num fig" : "num") : undefined} />)}</tr></thead>
      <tbody>
        {rows.length === 0 && <tr><td colSpan={columns.length} className="py-8 text-center text-ink-soft">Nothing in this window.</td></tr>}
        {rows.map((r, i) => (<Fragment key={i}>
          {groupBy && (i === 0 || rows[i - 1]![groupBy.key] !== r[groupBy.key]) && <tr className={groupBy.band ? "report-band" : undefined}><td colSpan={columns.length} className={groupBy.band ? "border-y border-brand/20 bg-brand-soft font-semibold text-ink" : `font-semibold text-ink ${i ? "pt-3" : ""}`}>{r[groupBy.key] ?? "—"}</td></tr>}
          <tr className={Number(r._strong) === 1 ? "bg-zebra font-semibold" : undefined}>
            {columns.map((col) => {
              const c = col.kindKey && r[col.kindKey] ? { ...col, kind: r[col.kindKey] as Column["kind"] } : col;
              if (c.kind === "bar") return <td key={c.key} className={col.wideOnly ? "num wide-only" : isNum(col) ? "num" : undefined}>{print ? (r[c.key] == null ? "No target" : `${Math.round(Number(r[c.key]))}% ${r[`${c.key}_note`] ?? ""}`) : <TargetBar c={c} r={r} />}</td>;
              const text = cell(c, r[c.key], sym);
              // a panel cell opens the report's side panel (?m=<key>); otherwise a plain link
              const panel = c.panel && panelHref && !print && r[c.panel] != null ? panelHref(String(r[c.panel])) : null;
              const href = panel ?? (c.href ? r[c.href] : null);
              const tone = print ? null : statusTone(c, r[c.key]);
              const main = tone ? <Badge tone={tone}>{text.replace(/_/g, " ")}</Badge> : href && !print ? <Link href={String(href)} scroll={panel ? false : undefined} className={`text-brand hover:underline ${c.sub.length || panel ? "font-semibold" : ""}`}>{text}{panel && <span aria-hidden className="ml-1 text-ink-soft">›</span>}</Link> : c.sub.length ? <span className="font-medium">{text}</span> : text;
              const sub = c.sub.map((x) => r[x.key] == null || r[x.key] === "" ? null : cell(x, r[x.key], sym)).filter(Boolean).join(" · ");
              return <td key={c.key} className={isNum(c) ? `num whitespace-nowrap tabular-nums${warns(c, r[c.key]) ? " font-semibold text-stop" : ""}${c.wideOnly ? " wide-only" : ""}` : c.kind === "mono" ? "whitespace-nowrap font-mono text-[11.5px]" : c.kind === "date" || c.kind === "datetime" ? "whitespace-nowrap tabular-nums" : undefined}>{main}{sub && <div className="whitespace-nowrap font-sans text-[11px] font-normal tabular-nums text-ink-soft">{sub}</div>}</td>;
            })}
          </tr>
        </Fragment>))}
      </tbody>
      {hasTotals && (
        <tfoot className={print ? undefined : "sticky bottom-0"}>
          <tr>{columns.map((c, i) => <td key={c.key} className={`border-t-2 border-line bg-zebra px-3 py-[7px] font-semibold ${isNum(c) ? "num tabular-nums" : ""} ${warns(c, totals![c.key]) ? "text-stop" : ""}`}>{i === 0 && totals![c.key] == null ? "Total" : c.kind === "bar" ? (print ? (totals![c.key] == null ? "" : `${Math.round(Number(totals![c.key]))}% ${totals![`${c.key}_note`] ?? ""}`) : <TargetBar c={c} r={totals!} />) : totals![c.key] == null ? "" : cell(c, totals![c.key], sym)}</td>)}</tr>
        </tfoot>
      )}
    </table>
  );
}

const TONE = { neutral: "text-ink", green: "text-accent", amber: "text-ink", red: "text-stop", blue: "text-accent" };

/**
 * The report sheet (docs/mockups/report-view.html): totals band, the note, the table and the row count in one white
 * panel, so a report's figures read as one thing. The totals band replaces the separate KPI cards on screen.
 */
export function ReportSheet({ result, sym, sort, sortHref, panelHref }: { result: ReportResult; sym: string; sort?: string; sortHref?: (s: string) => string; panelHref?: (key: string) => string }) {
  const kpis = result.kpis ?? [];
  const shownOf = result.truncated && result.count ? `${result.rows.length} of ${result.count}` : "";
  const note = [result.note, !result.truncated ? "" : shownOf
    ? `Showing the first ${shownOf} rows — the totals cover all of them. Download the CSV for every row, or narrow the window or filters.`
    : "Showing the first rows only — narrow the window or filters to see the rest."].filter(Boolean).join(" ");
  return (
    <div className="overflow-hidden rounded-[10px] border border-line bg-white">
      {kpis.length > 0 && (
        <div className="grid border-b border-line max-sm:!grid-cols-2" style={{ gridTemplateColumns: "repeat(auto-fit, minmax(170px, 1fr))" }}>
          {kpis.map((k) => (
            <div key={k.label} className="min-w-0 border-r border-line-soft px-3.5 pb-2.5 pt-2 last:border-r-0 max-sm:border-b">
              <div className="truncate text-[12.5px] text-ink-soft" title={k.label}>{k.label}</div>
              <div className={`mt-0.5 truncate text-[20px] font-semibold tabular-nums tracking-tight max-sm:text-[17px] ${TONE[k.tone ?? "neutral"]}`}>{cell({ key: "", label: "", kind: k.kind === "text" ? "text" : k.kind ?? "money" }, k.value, sym)}</div>
              {k.hint && <div className="truncate text-[12px] text-ink-soft" title={k.hint}>{k.hint}</div>}
            </div>
          ))}
        </div>
      )}
      {note && (
<>
        <details className="border-b border-line-soft bg-zebra px-3.5 py-2 text-[13px] text-ink-soft sm:hidden"><summary className="cursor-pointer font-medium text-ink">How this is counted{result.truncated ? " · first rows only" : ""}</summary><p className="mt-1.5 leading-relaxed">{note}</p></details>
        <p className="flex items-start gap-2 border-b border-line-soft bg-zebra px-3.5 py-2 text-[12.5px] text-ink-soft max-sm:hidden">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} className="mt-0.5 h-3.5 w-3.5 shrink-0"><circle cx="12" cy="12" r="9" /><path strokeLinecap="round" d="M12 11v5M12 8h.01" /></svg>{note}
        </p></>
      )}
      {result.title && <h2 className="px-3.5 pb-1.5 pt-3 text-[15px] font-semibold text-ink">{result.title}</h2>}
      <div className="overflow-auto">
        <ReportTable result={result} sym={sym} sort={result.fixed ? undefined : sort} sortHref={result.fixed ? undefined : sortHref} panelHref={panelHref} />
      </div>
      {result.sections?.map((x) => (
        <section key={x.title} className="border-t border-line" aria-label={x.title}>
          <h2 className="px-3.5 pb-1.5 pt-3.5 text-[15px] font-semibold text-ink">{x.title}</h2>
          <div className="overflow-auto"><ReportTable result={x} sym={sym} /></div>
          {x.note && <p className="border-t border-line-soft px-3.5 py-2 text-[12.5px] text-ink-soft">{x.note}</p>}
        </section>
      ))}
      <div className="flex justify-between gap-3 border-t border-line-soft px-3.5 py-1.5 text-[12px] text-ink-soft">
        <span className="max-lg:hidden">Press <span className="kbd">?</span> for every key on this page</span>
        <span className="sm:hidden"></span>
        <span className={result.sections?.length ? "hidden" : "ml-auto"}>{shownOf || result.rows.length} row{!shownOf && result.rows.length === 1 ? "" : "s"}</span>
      </div>
    </div>
  );
}

/** KPI cards above a table: the print views and pages outside the report screen. */
export function KpiRow({ kpis, sym }: { kpis: ReportResult["kpis"]; sym: string }) {
  if (!kpis?.length) return null;
  const tone = { neutral: "text-ink", green: "text-accent", amber: "text-accent-2", red: "text-red-700", blue: "text-brand-2" };
  return (
    <div className={`report-strip mb-3 grid gap-2 ${STAT_STRIP}`} style={{ gridTemplateColumns: `repeat(auto-fit, minmax(150px, 1fr))` }}>
      {kpis.map((k) => (
        <div key={k.label} className="rounded-[10px] border border-line bg-white px-3 py-2">
          <div className="truncate text-[12px] font-medium text-ink-soft" title={k.label}>{k.label}</div>
          <div className={`mt-1 text-[18px] font-semibold leading-none tabular-nums ${tone[k.tone ?? "neutral"]}`}>{cell({ key: "", label: "", kind: k.kind === "text" ? "text" : k.kind ?? "money" }, k.value, sym)}</div>
          {k.hint && <div className="mt-1 truncate text-[11.5px] text-ink-soft" title={k.hint}>{k.hint}</div>}
        </div>
      ))}
    </div>
  );
}
