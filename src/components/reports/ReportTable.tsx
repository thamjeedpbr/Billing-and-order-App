import Link from "next/link";
import { Badge, SortTh, STAT_STRIP } from "@/components/ui";
import { fmtDate, fmtDateTime, money, qty } from "@/lib/format";
import type { Column, ReportResult, Cell } from "@/lib/reports/types";
import { sumRows } from "@/lib/reports/format";
import { foldColumns, statusTone } from "@/lib/reports/fold";

export function cell(c: Column, v: Cell, sym: string): string {
  if (v == null || v === "") return "—";
  switch (c.kind) {
    case "money": return money(v, sym);
    case "qty": return qty(v);
    case "int": return String(Math.round(Number(v)));
    case "pct": return `${Number(v).toFixed(1)}%`;
    case "date": return fmtDate(String(v));
    case "datetime": return fmtDateTime(String(v));
    default: return String(v);
  }
}

const isNum = (c: Column) => c.num || ["money", "qty", "int", "pct"].includes(c.kind ?? "");

/**
 * The one grid every report renders into: sortable headers (URL-driven), numeric columns right-aligned, a sticky
 * totals row. Rows are plain data; links come from a sibling field named by `column.href`.
 */
export function ReportTable({ result, sym, sort, sortHref, print }: { result: ReportResult; sym: string; sort?: string; sortHref?: (s: string) => string; print?: boolean }) {
  const { rows } = result;
  const totals = result.totals === null ? null : result.totals ?? sumRows(result.columns, rows);
  // Screen: detail columns ride under the column they describe (lib/reports/fold.ts). Print keeps every column.
  const columns = print ? result.columns.map((c) => ({ ...c, sub: [] as Column[] })) : foldColumns(result.columns);
  const hasTotals = !!totals && Object.keys(totals).length > 0 && rows.length > 0;
  return (
    <table className={print ? "dt" : "dt report-grid"}>
      <thead><tr>{columns.map((c) => print || !sortHref ? <th key={c.key} className={isNum(c) ? "num" : undefined}>{c.label}</th> : <SortTh key={c.key} col={c.key} label={c.label} sort={sort ?? ""} href={sortHref} className={isNum(c) ? "num" : undefined} />)}</tr></thead>
      <tbody>
        {rows.length === 0 && <tr><td colSpan={columns.length} className="py-8 text-center text-ink-soft">Nothing in this window.</td></tr>}
        {rows.map((r, i) => (
          <tr key={i}>
            {columns.map((c) => {
              const text = cell(c, r[c.key], sym);
              const href = c.href ? r[c.href] : null;
              const tone = print ? null : statusTone(c, r[c.key]);
              const main = tone ? <Badge tone={tone}>{text.replace(/_/g, " ")}</Badge> : href && !print ? <Link href={String(href)} className={`text-brand hover:underline ${c.sub.length ? "font-semibold" : ""}`}>{text}</Link> : c.sub.length ? <span className="font-medium">{text}</span> : text;
              const sub = c.sub.map((x) => r[x.key] == null || r[x.key] === "" ? null : cell(x, r[x.key], sym)).filter(Boolean).join(" · ");
              return <td key={c.key} className={isNum(c) ? "num whitespace-nowrap tabular-nums" : c.kind === "mono" ? "whitespace-nowrap font-mono text-[11.5px]" : c.kind === "date" || c.kind === "datetime" ? "whitespace-nowrap tabular-nums" : undefined}>{main}{sub && <div className="whitespace-nowrap font-sans text-[11px] font-normal tabular-nums text-ink-soft">{sub}</div>}</td>;
            })}
          </tr>
        ))}
      </tbody>
      {hasTotals && (
        <tfoot className={print ? undefined : "sticky bottom-0"}>
          <tr>{columns.map((c, i) => <td key={c.key} className={`border-t-2 border-line bg-zebra font-semibold ${isNum(c) ? "num tabular-nums" : ""}`}>{i === 0 && totals![c.key] == null ? "Total" : totals![c.key] == null ? "" : cell(c, totals![c.key], sym)}</td>)}</tr>
        </tfoot>
      )}
    </table>
  );
}

export function KpiRow({ kpis, sym }: { kpis: ReportResult["kpis"]; sym: string }) {
  if (!kpis?.length) return null;
  const tone = { neutral: "text-ink", green: "text-accent", amber: "text-accent-2", red: "text-red-700", blue: "text-brand-2" };
  return (
    <div className={`mb-3 grid gap-3 ${STAT_STRIP}`} style={{ gridTemplateColumns: `repeat(auto-fit, minmax(150px, 1fr))` }}>
      {kpis.map((k) => (
        <div key={k.label} className="rounded-md border border-line bg-white px-4 py-3 shadow-[var(--shadow)] max-sm:px-3 max-sm:py-2">
          <div className="text-[11px] font-semibold uppercase tracking-wider text-ink-soft">{k.label}</div>
          <div className={`mt-1 text-[20px] font-bold leading-none tabular-nums ${tone[k.tone ?? "neutral"]}`}>{cell({ key: "", label: "", kind: k.kind === "text" ? "text" : k.kind ?? "money" }, k.value, sym)}</div>
          {k.hint && <div className="mt-1 text-[11.5px] text-ink-soft">{k.hint}</div>}
        </div>
      ))}
    </div>
  );
}
