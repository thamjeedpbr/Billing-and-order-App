import Link from "next/link";
import Decimal from "decimal.js";
import type { AllBranchesDay } from "@/lib/services/money-days";
import { Alert } from "@/components/ui";
import { signed as fmt } from "@/lib/payments/money-day";
import { Diff, StatusBadge } from "./DailyMoney";

const BOX = "rounded-[10px] border border-line bg-white";
type Row = AllBranchesDay["rows"][number];

/** Every branch on one day, and where each master account's money came from. */
export function AllBranchesMoney({ day, today, sym, rows, master, way, plain }: AllBranchesDay & { plain?: boolean }) {
  const z = (v: string) => (new Decimal(v).isZero() ? <span className="text-ink-soft">–</span> : fmt(v, sym));
  const neg = (v: string) => new Decimal(v).neg().toFixed(2);
  const sum = (l: string[]) => l.reduce((a, v) => a.plus(v), new Decimal(0)).toFixed(2);
  const share = rows.some((r) => !new Decimal(r.share).isZero());
  const cols: Array<[string, (r: Row) => string]> = [["Received", (r) => r.received], ["Paid out", (r) => neg(r.paid)], ...(share ? [["Profit shared", (r: Row) => neg(r.share)] as [string, (r: Row) => string]] : []), ["To master accounts", (r) => r.master], ["In its own accounts", (r) => r.own]];
  const name = (r: Row) => (r.id == null || plain ? r.name : <Link className="font-medium text-accent hover:underline" href={`/reports/daily-money?branch=${r.id}${day === today ? "" : `&date=${day}`}`}>{r.name}</Link>);
  const diff = (r: Row) => (r.id == null ? null : r.difference == null ? <span className="text-ink-soft">Not closed</span> : <Diff value={r.difference} sym={sym} />);
  const wide = plain ? "" : "overflow-x-auto max-sm:hidden";
  return (
    <div className="grid gap-4">
      <section className={BOX}><h2 className="border-b border-line-soft px-4 py-2.5 text-[15px] font-semibold">Branches</h2>
        <div className={wide}><table className="dt w-full"><thead><tr><th>Branch</th><th>Day</th>{cols.map(([l]) => <th key={l} className="num">{l}</th>)}<th className="num">Short / extra</th></tr></thead>
          <tbody>{rows.map((r) => <tr key={r.id ?? "none"}><td>{name(r)}</td><td>{r.id != null && <StatusBadge status={r.status} />}</td>{cols.map(([l, f]) => <td key={l} className="num">{z(f(r))}</td>)}<td className="num">{diff(r)}</td></tr>)}
            <tr className="font-semibold"><td>All branches</td><td />{cols.map(([l, f]) => <td key={l} className="num">{z(sum(rows.map(f)))}</td>)}<td /></tr></tbody></table></div>
        {!plain && <div className="sm:hidden">{rows.map((r) => <div key={r.id ?? "none"} className="border-b border-line-soft px-4 py-2.5 last:border-b-0"><div className="mb-1 flex items-center justify-between gap-2">{name(r)}{r.id != null && <StatusBadge status={r.status} />}</div>
          {cols.map(([l, f]) => <div key={l} className="flex justify-between py-0.5 text-[13.5px]"><span className="text-ink-soft">{l}</span><span className="tabular-nums">{z(f(r))}</span></div>)}
          {r.id != null && <div className="flex justify-between py-0.5 text-[13.5px]"><span className="text-ink-soft">Short / extra</span>{diff(r)}</div>}</div>)}</div>}
      </section>
      {!new Decimal(way).isZero() && <Alert tone="info"><b className="font-semibold">{fmt(way, sym)} on the way between branches.</b> It is in no account until the other branch confirms it.</Alert>}
      {master.length > 0 && <section className={BOX}><div className="border-b border-line-soft px-4 py-2.5"><h2 className="text-[15px] font-semibold">Master accounts</h2><p className="text-[12.5px] text-ink-soft">How much of each came from which branch</p></div>
        <div className={wide}><table className="dt w-full"><thead><tr><th>Account</th><th className="num">Opening</th>{rows.map((r) => <th key={r.id ?? "none"} className="num">{r.id == null ? r.name : `From ${r.name}`}</th>)}<th className="num">Closing</th></tr></thead>
          <tbody>{master.map((a) => <tr key={a.id}><td>{a.name}</td><td className="num">{z(a.opening)}</td>{a.from.map((v, i) => <td key={i} className="num">{z(v)}</td>)}<td className="num font-semibold">{fmt(a.closing, sym)}</td></tr>)}
            <tr className="font-semibold"><td>Total</td><td className="num">{z(sum(master.map((a) => a.opening)))}</td>{rows.map((_, i) => <td key={i} className="num">{z(sum(master.map((a) => a.from[i]!)))}</td>)}<td className="num">{fmt(sum(master.map((a) => a.closing)), sym)}</td></tr></tbody></table></div>
        {!plain && <div className="sm:hidden">{master.map((a) => <div key={a.id} className="border-b border-line-soft px-4 py-2.5 last:border-b-0"><div className="flex justify-between font-medium"><span>{a.name}</span><span className="tabular-nums">{fmt(a.closing, sym)}</span></div>
          <div className="flex justify-between py-0.5 text-[13.5px]"><span className="text-ink-soft">Opening</span><span className="tabular-nums">{z(a.opening)}</span></div>
          {a.from.map((v, i) => !new Decimal(v).isZero() && <div key={i} className="flex justify-between py-0.5 text-[13.5px]"><span className="text-ink-soft">{rows[i]!.id == null ? rows[i]!.name : `From ${rows[i]!.name}`}</span><span className="tabular-nums">{fmt(v, sym)}</span></div>)}</div>)}</div>}
      </section>}
    </div>);
}
