"use client";
import { useEffect, useState } from "react";
import Link from "next/link";
import { Card } from "@/components/ui";
import { useTimeZone } from "@/components/phone/CountryContext";
import { productSalesAction } from "@/app/(app)/products/sales-actions";
import type { ProductSalesStats } from "@/lib/services/product-sales";
import { fmtDate, num2, qty as fq } from "@/lib/format";

const PERIODS = [{ v: 30, l: "30 days" }, { v: 90, l: "90 days" }, { v: 365, l: "12 months" }] as const;
const today = (tz: string) => new Intl.DateTimeFormat("en-CA", { timeZone: tz }).format(new Date());
const minus = (d: string, days: number) => { const x = new Date(`${d}T00:00:00Z`); x.setUTCDate(x.getUTCDate() - days + 1); return x.toISOString().slice(0, 10); };
const MON = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** Product page › Sales: qty, revenue, profit, average price for a period; 12-month trend; top customers. */
export function ProductSalesPanel({ productId, sym, unit }: { productId: number; sym: string; unit: string }) {
  const tz = useTimeZone() || "Asia/Kolkata";
  const [days, setDays] = useState<number>(30);
  const [data, setData] = useState<ProductSalesStats | null>(null);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    const to = today(tz);
    void productSalesAction({ productId, from: minus(to, days), to }).then((r) => { if (!live) return; if (r.ok) { setData(r.data); setErr(null); } else setErr(r.error.message); });
    return () => { live = false; };
  }, [productId, days, tz]);
  const max = Math.max(1, ...(data?.months.map((m) => m.revenue) ?? [0]));
  const m = (v: string | null) => (v == null ? "—" : `${sym}${num2(v)}`);
  return (
    <Card className="lg:col-span-2">
      <div className="mb-3 flex items-center gap-2">
        <h2 className="font-bold">Sales</h2>
        <div className="ml-auto flex gap-1">{PERIODS.map((p) => <button key={p.v} type="button" onClick={() => setDays(p.v)} className={`rounded-md px-2 py-0.5 text-[12px] ${days === p.v ? "bg-brand text-white" : "text-ink-soft hover:bg-sel"}`}>{p.l}</button>)}</div>
      </div>
      {err ? <p className="text-[12.5px] text-red-700">{err}</p> : !data ? <p className="text-[12.5px] text-ink-soft">Loading…</p> : (<>
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
          <Tile label="Qty sold" value={`${fq(data.qty)} ${unit}`} hint={`${data.bills} bill${data.bills === 1 ? "" : "s"}${Number(data.returned) > 0 ? ` · ${fq(data.returned)} returned` : ""}`} />
          <Tile label="Revenue (before tax)" value={m(data.revenue)} />
          <Tile label="Profit" value={m(data.profit)} hint={data.margin != null ? `${data.margin}% margin` : data.profit == null ? "needs cost permission" : undefined} tone={data.profit != null && Number(data.profit) < 0 ? "red" : undefined} />
          <Tile label="Average price" value={data.avgPrice ? `${sym}${num2(data.avgPrice)}` : "—"} hint={data.lowPrice && data.highPrice && data.lowPrice !== data.highPrice ? `sold from ${sym}${num2(data.lowPrice)} to ${sym}${num2(data.highPrice)}, with tax` : "per unit, before tax"} />
        </div>
        <div className="mt-3 grid gap-3 md:grid-cols-[1fr_260px]">
          <div>
            <div className="mb-1 text-[11.5px] font-semibold text-ink-soft">Last 12 months</div>
            <div className="flex h-24 items-end gap-1" role="img" aria-label="Revenue per month">
              {data.months.map((x) => <div key={x.month} className="flex flex-1 flex-col items-center gap-0.5" title={`${x.month}: ${sym}${num2(x.revenue)} · ${fq(x.qty)} ${unit}`}>
                <div className="w-full rounded-t bg-brand/80" style={{ height: `${Math.max(x.revenue > 0 ? 3 : 0, (x.revenue / max) * 80)}px` }} />
                <span className="text-[9.5px] text-ink-soft">{MON[Number(x.month.slice(5)) - 1]}</span>
              </div>)}
            </div>
          </div>
          <div>
            <div className="mb-1 text-[11.5px] font-semibold text-ink-soft">Top customers</div>
            {data.customers.length === 0 ? <p className="text-[12px] text-ink-soft">No sales in this period.</p> : (
              <ul className="space-y-1 text-[12.5px]">{data.customers.map((c) => <li key={c.id} className="flex justify-between gap-2">
                <Link href={`/contacts/${c.id}`} className="truncate text-brand hover:underline">{c.name}</Link><span className="shrink-0 tabular-nums">{sym}{num2(c.revenue)}</span>
              </li>)}</ul>
            )}
          </div>
        </div>
        {data.recent.length > 0 && (
          <div className="mt-3">
            <div className="mb-1 text-[11.5px] font-semibold text-ink-soft">Latest bills</div>
            <ul className="divide-y divide-line-soft text-[12.5px]">{data.recent.map((r, i) => <li key={`${r.id}-${i}`} className="flex flex-wrap items-baseline gap-x-2 py-1">
              <Link href={`/sales/${r.id}`} className="font-mono text-brand hover:underline">{r.docNo ?? `#${r.id}`}</Link><span className="text-ink-soft">{fmtDate(r.at, tz)}</span><span className="min-w-0 flex-1 truncate">{r.customer}</span>
              <span className="tabular-nums">{r.isReturn ? "returned " : ""}{fq(r.qty)} {unit} × {sym}{num2(r.price)}</span>
            </li>)}</ul>
          </div>
        )}
      </>)}
    </Card>
  );
}

function Tile({ label, value, hint, tone }: { label: string; value: string; hint?: string; tone?: "red" }) {
  return <div className="rounded-md border border-line-soft px-2.5 py-2"><div className="text-[11px] text-ink-soft">{label}</div><div className={`text-[15px] font-semibold tabular-nums ${tone === "red" ? "text-red-700" : ""}`}>{value}</div>{hint && <div className="text-[10.5px] text-ink-soft">{hint}</div>}</div>;
}
