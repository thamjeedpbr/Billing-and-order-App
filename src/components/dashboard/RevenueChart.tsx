"use client";
import { useState } from "react";
import { money, num2 } from "@/lib/format";
import type { RevenuePoint } from "@/lib/services/dashboard";

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
/** `YYYY-MM-DD` → "21 Sep" / "Sep 26" without touching time zones (the server already bucketed on the shop's clock). */
function label(day: string, unit: "day" | "week" | "month") {
  const [y, m, d] = day.split("-").map(Number) as [number, number, number];
  return unit === "month" ? `${MONTHS[m - 1]} ${String(y).slice(2)}` : `${d} ${MONTHS[m - 1]}`;
}
/** Round the axis top up to 1 / 2 / 2.5 / 5 × 10ⁿ so the gridlines land on readable numbers. */
function niceMax(v: number) {
  if (v <= 0) return 1;
  const p = 10 ** Math.floor(Math.log10(v));
  return ([1, 2, 2.5, 5, 10].find((m) => m * p >= v) ?? 10) * p;
}
const compact = (v: number) => (v >= 1e7 ? `${num2(v / 1e7).replace(/\.00$/, "")}Cr` : v >= 1e5 ? `${num2(v / 1e5).replace(/\.00$/, "")}L` : v >= 1e3 ? `${Math.round(v / 1e3)}k` : String(Math.round(v)));

/**
 * Net sales per bucket as bars (one series, so no legend — the card title names it). Hover or focus a bar for the
 * figures; "Table" swaps the plot for the same numbers as rows (the accessible view).
 */
export function RevenueChart({ points, unit, sym }: { points: RevenuePoint[]; unit: "day" | "week" | "month"; sym: string }) {
  const [hover, setHover] = useState<number | null>(null);
  const [table, setTable] = useState(false);
  const max = niceMax(Math.max(0, ...points.map((p) => p.net)));
  const ticks = [max, max / 2, 0];
  const every = Math.max(1, Math.ceil(points.length / 7));
  const h = hover == null ? null : points[hover];
  const unitWord = unit === "day" ? "Day" : unit === "week" ? "Week of" : "Month";

  return (
    <div>
      <div className="mb-2 flex items-center gap-3 text-[12px] text-ink-soft">
        <span>Net sales (after returns) per {unit}</span>
        <button type="button" onClick={() => setTable((t) => !t)} className="ml-auto rounded border border-line bg-white px-2 py-0.5 text-[11.5px] font-semibold text-ink-soft hover:text-ink">{table ? "Chart" : "Table"}</button>
      </div>
      {table ? (
        <div className="max-h-[220px] overflow-auto rounded border border-line-soft">
          <table className="dt">
            <thead><tr><th>{unitWord}</th><th className="text-right">Invoices</th><th className="text-right">Net sales</th><th className="text-right">Collected</th></tr></thead>
            <tbody>{points.map((p) => <tr key={p.day}><td>{label(p.day, unit)}</td><td className="text-right tabular-nums">{p.invoices}</td><td className="text-right tabular-nums">{money(p.net, sym)}</td><td className="text-right tabular-nums">{money(p.collected, sym)}</td></tr>)}</tbody>
          </table>
        </div>
      ) : (
        <div className="relative">
          <div className="grid grid-cols-[44px_1fr] gap-x-2">
            {/* y axis + recessive gridlines */}
            <div className="relative h-[200px] text-right text-[10.5px] tabular-nums text-ink-soft">
              {ticks.map((t, i) => <span key={i} className="absolute right-0 -translate-y-1/2" style={{ top: `${(1 - t / max) * 100}%` }}>{compact(t)}</span>)}
            </div>
            <div className="relative h-[200px]" onMouseLeave={() => setHover(null)}>
              {ticks.map((t, i) => <div key={i} className="pointer-events-none absolute inset-x-0 border-t border-line-soft" style={{ top: `${(1 - t / max) * 100}%` }} />)}
              <div className="absolute inset-0 flex items-end gap-[2px]">
                {points.map((p, i) => (
                  <button
                    key={p.day} type="button" aria-label={`${label(p.day, unit)}: ${money(p.net, sym)}, ${p.invoices} invoices`}
                    onMouseEnter={() => setHover(i)} onFocus={() => setHover(i)} onBlur={() => setHover(null)}
                    className="group relative flex h-full min-w-0 flex-1 items-end focus:outline-none"
                  >
                    <span
                      className={`block w-full rounded-t-[4px] ${hover === i ? "bg-brand-2" : "bg-brand"} ${hover != null && hover !== i ? "opacity-60" : ""}`}
                      style={{ height: `${(Math.max(p.net, 0) / max) * 100}%`, minHeight: p.net > 0 ? 2 : 0 }}
                    />
                  </button>
                ))}
              </div>
              {h && hover != null && (
                <div
                  className="pointer-events-none absolute top-1 z-10 w-44 rounded-md border border-line bg-white px-2.5 py-2 text-[12px] shadow-[0_8px_24px_rgba(16,24,40,.12)]"
                  style={hover < points.length / 2 ? { left: `calc(${((hover + 1) / points.length) * 100}% + 6px)` } : { right: `calc(${((points.length - hover) / points.length) * 100}% + 6px)` }}
                >
                  <div className="mb-1 font-semibold text-ink">{unit === "week" ? "Week of " : ""}{label(h.day, unit)}</div>
                  <div className="flex justify-between gap-2"><span className="text-ink-soft">Net sales</span><span className="font-semibold tabular-nums">{money(h.net, sym)}</span></div>
                  <div className="flex justify-between gap-2"><span className="text-ink-soft">Invoices</span><span className="tabular-nums">{h.invoices}</span></div>
                  <div className="flex justify-between gap-2"><span className="text-ink-soft">Collected</span><span className="tabular-nums">{money(h.collected, sym)}</span></div>
                </div>
              )}
            </div>
            <div />
            <div className="relative mt-1 h-4 text-[10.5px] text-ink-soft">
              {points.map((p, i) => {
                if (i % every !== 0) return null;
                const x = (i + 0.5) / points.length; // keep edge labels inside the plot instead of clipping them; phones get every other label
                return <span key={p.day} className={`absolute whitespace-nowrap ${(i / every) % 2 ? "hidden sm:inline" : ""} ${x < 0.08 ? "" : x > 0.85 ? "-translate-x-full" : "-translate-x-1/2"}`} style={{ left: x < 0.08 ? 0 : x > 0.85 ? "100%" : `${x * 100}%` }}>{label(p.day, unit)}</span>;
              })}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
