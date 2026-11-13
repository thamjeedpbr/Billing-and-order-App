"use client";
import Link from "next/link";
import { useState } from "react";
import { fmtTime } from "@/lib/format";
import { useTimeZone } from "@/components/phone/CountryContext";

type Brief = { count: number; rows: Array<{ id: number; rentNo: string; customer: string; at: string; items: number }> };
export type DayLists = { today: { pickups: Brief; returns: Brief }; tomorrow: { pickups: Brief; returns: Brief } };

/** The Rentals dashboard widget's Today / Tomorrow switch: who picks up and who brings back that day. */
export function RentalDayToggle({ days }: { days: DayLists }) {
  const tz = useTimeZone();
  const [day, setDay] = useState<"today" | "tomorrow">("today");
  const d = days[day];
  const list = (title: string, b: Brief) => (
    <div className="min-w-0 flex-1">
      <div className="mb-0.5 text-[11.5px] font-semibold text-ink-soft">{title} ({b.count})</div>
      {b.rows.length === 0 ? <p className="text-[12px] text-ink-soft">None.</p> : <ul className="divide-y divide-line-soft text-[12.5px]">{b.rows.map((r) => (
        <li key={r.id} className="flex gap-2 py-0.5"><Link href={`/rentals/${r.id}`} className="text-brand hover:underline">{r.rentNo.slice(-6)}</Link><span className="flex-1 truncate">{r.customer}</span><span className="tabular-nums text-ink-soft">{fmtTime(r.at, tz)}</span></li>))}
        {b.count > b.rows.length && <li className="py-0.5 text-[11.5px] text-ink-soft">+{b.count - b.rows.length} more — <Link href="/rentals/reminders" className="text-brand hover:underline">see all</Link></li>}</ul>}
    </div>
  );
  return (
    <div className="mt-2">
      <div className="mb-1 inline-flex rounded-md border border-line p-0.5 text-[12px]">{(["today", "tomorrow"] as const).map((k) => (
        <button key={k} type="button" onClick={() => setDay(k)} className={`rounded px-2 py-0.5 ${day === k ? "bg-brand text-white" : "text-ink-soft hover:bg-zebra"}`}>{k === "today" ? "Today" : "Tomorrow"}</button>))}</div>
      <div className="flex flex-col gap-3 sm:flex-row">{list("Pickups", d.pickups)}{list("Returns", d.returns)}</div>
    </div>
  );
}
