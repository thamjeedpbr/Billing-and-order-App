import Link from "next/link";
import { SidePanel } from "@/components/ui";
import type { ReportPanel } from "@/lib/reports/types";
import { ReportTable, cell } from "./ReportTable";
import { PanelTabs } from "./PanelTabs";
import { PlSplitForm } from "./PlSplitForm";

const TONE = { neutral: "text-ink", green: "text-accent", amber: "text-ink", red: "text-stop", blue: "text-accent" };

/**
 * A report's detail panel (`ReportDef.panel`, `?m=<key>`): right-hand panel on a computer, bottom sheet on a phone
 * (docs/mockups/pl-by-module.html). Figures, the worked-out sum, then tabs of small tables and the related report.
 */
export function ReportPanelView({ panel, sym, closeHref }: { panel: ReportPanel; sym: string; closeHref: string }) {
  const kind = (k?: string) => (k === "text" ? "text" : (k as "money" | "int" | "pct" | "qty" | undefined) ?? "money");
  return (
    <SidePanel sheet title={panel.title} subtitle={panel.subtitle} closeHref={closeHref}>
      {!!panel.kpis?.length && (
        <div className="grid overflow-hidden rounded-[10px] border border-line" style={{ gridTemplateColumns: `repeat(${panel.kpis.length}, minmax(0, 1fr))` }}>
          {panel.kpis.map((k) => (
            <div key={k.label} className="min-w-0 border-r border-line-soft px-3 py-2 last:border-r-0">
              <div className="truncate text-[12px] text-ink-soft">{k.label}</div>
              <div className={`truncate text-[16px] font-semibold tabular-nums ${TONE[k.tone ?? "neutral"]}`}>{cell({ key: "", label: "", kind: kind(k.kind) }, k.value, sym)}</div>
            </div>
          ))}
        </div>
      )}
      {!!panel.steps?.length && (
        <table className="mt-3 w-full text-[13px]">
          <tbody>
            {panel.steps.map((s, i) => (
              <tr key={i} className={s.total ? "border-t border-line font-semibold text-ink" : "text-ink"}>
                <td className={`py-1 pr-3 ${s.less ? "pl-3 text-ink-soft" : ""}`}>{s.less ? "− " : ""}{s.label}</td>
                <td className="whitespace-nowrap py-1 text-right tabular-nums">{cell({ key: "", label: "", kind: "money" }, s.amount, sym)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {panel.tabs.length > 0 && (
        <PanelTabs labels={panel.tabs.map((t) => t.label)}>
          {panel.tabs.map((t) => (
            <div key={t.label}>
              {t.result.note && <p className="mb-2 text-[12px] text-ink-soft">{t.result.note}</p>}
              <div className="max-h-[50vh] overflow-auto rounded-md border border-line [&_td]:whitespace-nowrap [&_th]:whitespace-nowrap"><ReportTable result={t.result} sym={sym} /></div>
            </div>
          ))}
        </PanelTabs>
      )}
      {!!panel.links?.length && (
        <div className="mt-3 flex flex-wrap gap-3 text-[13px]">
          {panel.links.map((l) => <Link key={l.href} href={l.href} className="font-medium text-brand hover:underline">{l.label} ›</Link>)}
        </div>
      )}
      {panel.settings?.kind === "pl-split" && <PlSplitForm split={panel.settings.split} fixed={panel.settings.fixed} modules={panel.settings.modules} />}
    </SidePanel>
  );
}
