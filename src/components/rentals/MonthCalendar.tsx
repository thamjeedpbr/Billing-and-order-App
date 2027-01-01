"use client";
import { productColour } from "./colours";
import { useEffect, useState, type ReactNode } from "react";
import { Badge, LinkButton } from "@/components/ui";
import { fmtDateTime, fmtTime } from "@/lib/format";
import { useTimeZone } from "@/components/phone/CountryContext";
import { prefillHref } from "@/lib/rental-prefill";
import { STATUS_LABEL } from "./util";

export type MonthDay = { day: string; from: number; to: number; inMonth: boolean; today: boolean };
export type MonthBar = { id: number; rentalId: number; rentNo: string; customer: string; productId: number; product: string; serial: string | null; qty: number; startAt: string; endAt: string; status: string; overdue: boolean; delivery: boolean };

const MAX = 3;
const WEEK = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];

/**
 * The calendar's Month view (modules/rental.md §Calendar): each day lists its bookings as bars coloured by item, "+N more"
 * past three. A day opens a drawer with that day's pickups, returns and bookings and "New rental on this day"; a bar opens
 * a small drawer that links to its rental.
 */
export function MonthCalendar({ days, bars, locationId, canCreate }: { days: MonthDay[]; bars: MonthBar[]; locationId: number; canCreate: boolean }) {
  const tz = useTimeZone();
  const [day, setDay] = useState<MonthDay | null>(null);
  const [bar, setBar] = useState<MonthBar | null>(null);
  const on = (d: MonthDay) => bars.filter((b) => new Date(b.startAt).getTime() < d.to && new Date(b.endAt).getTime() > d.from);
  const within = (iso: string, d: MonthDay) => { const t = new Date(iso).getTime(); return t >= d.from && t < d.to; };
  const next = (d: string) => { const x = new Date(`${d}T00:00:00Z`); x.setUTCDate(x.getUTCDate() + 1); return x.toISOString().slice(0, 10); };
  return (
    <>
      <PhoneMonth days={days} on={on} within={within} openBar={setBar} tz={tz} newHref={canCreate ? (d) => prefillHref({ start: `${d}T09:00`, end: `${next(d)}T09:00`, locationId }) : null} />
      <div className="overflow-hidden rounded-md border border-line bg-white shadow-[var(--shadow)] max-sm:hidden">
        <div className="grid grid-cols-7 border-b border-line bg-zebra text-center text-[11px] font-semibold uppercase tracking-wider text-ink-soft">{WEEK.map((w) => <div key={w} className="py-1">{w}</div>)}</div>
        <div className="grid grid-cols-7">{days.map((d) => {
          const list = on(d);
          return (
            <div key={d.day} className={`min-h-24 border-b border-r border-line-soft p-1 ${d.inMonth ? "" : "bg-zebra/60 text-ink-soft"}`}>
              <button type="button" onClick={() => setDay(d)} className={`mb-0.5 flex w-full items-center justify-between rounded px-1 text-[11.5px] hover:bg-brand-soft ${d.today ? "font-bold text-brand" : ""}`}>
                <span>{Number(d.day.slice(8))}</span>{list.length > 0 && <span className="text-[10.5px] text-ink-soft">{list.length}</span>}
              </button>
              <div className="flex flex-col gap-0.5">
                {list.slice(0, MAX).map((b) => (
                  <button key={b.id} type="button" onClick={() => setBar(b)} title={`${b.rentNo} · ${b.customer} · ${b.product}`}
                    className={`truncate rounded px-1 text-left text-[10.5px] leading-4 text-white ${b.overdue ? "ring-2 ring-red-500" : ""} ${b.status === "returned" ? "opacity-50" : ""}`} style={{ background: productColour(b.productId) }}>
                    {b.product}{b.serial ? ` ${b.serial.slice(-4)}` : b.qty !== 1 ? ` ×${b.qty}` : ""} · {b.customer}
                  </button>))}
                {list.length > MAX && <button type="button" onClick={() => setDay(d)} className="text-left text-[10.5px] text-brand hover:underline">+{list.length - MAX} more</button>}
              </div>
            </div>);
        })}</div>
      </div>
      {day && <Drawer title={new Intl.DateTimeFormat("en-IN", { weekday: "long", day: "numeric", month: "long", timeZone: tz }).format(new Date(day.from + 12 * 3600000))} onClose={() => setDay(null)}>
        {canCreate && <LinkButton href={prefillHref({ start: `${day.day}T09:00`, end: `${next(day.day)}T09:00`, locationId })} variant="primary" className="mb-2 w-full">New rental on this day</LinkButton>}
        <Section title="Pickups" rows={on(day).filter((b) => within(b.startAt, day))} pick={setBar} tz={tz} time="startAt" />
        <Section title="Returns" rows={on(day).filter((b) => within(b.endAt, day))} pick={setBar} tz={tz} time="endAt" />
        <Section title="Booked all day" rows={on(day).filter((b) => !within(b.startAt, day) && !within(b.endAt, day))} pick={setBar} tz={tz} />
      </Drawer>}
      {bar && <Drawer title={bar.rentNo} onClose={() => setBar(null)}>
        <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-[12.5px]">
          <dt className="text-ink-soft">Customer</dt><dd>{bar.customer}</dd>
          <dt className="text-ink-soft">Item</dt><dd><span className="mr-1 inline-block h-2.5 w-2.5 rounded-sm" style={{ background: productColour(bar.productId) }} />{bar.product}{bar.serial ? ` · ${bar.serial}` : bar.qty !== 1 ? ` × ${bar.qty}` : ""}</dd>
          <dt className="text-ink-soft">From</dt><dd>{fmtDateTime(bar.startAt, tz)}</dd>
          <dt className="text-ink-soft">{bar.status === "returned" ? "Came back" : "Due back"}</dt><dd className={bar.overdue ? "font-semibold text-red-700" : ""}>{bar.overdue ? "not back yet" : fmtDateTime(bar.endAt, tz)}</dd>
          <dt className="text-ink-soft">Status</dt><dd><Badge tone={bar.overdue ? "red" : bar.status === "out" ? "amber" : bar.status === "returned" ? "green" : "blue"}>{bar.overdue ? "overdue" : bar.status === "held" ? "booked" : STATUS_LABEL[bar.status] ?? bar.status}</Badge>{bar.delivery && <Badge tone="neutral">delivery</Badge>}</dd>
        </dl>
        <LinkButton href={`/rentals/${bar.rentalId}`} variant="primary" className="mt-3 w-full">Open the rental</LinkButton>
      </Drawer>}
    </>
  );
}

/** Phones: a small month with a dot per item, and the tapped day's bookings listed under it. */
function PhoneMonth({ days, on, within, openBar, tz, newHref }: { days: MonthDay[]; on: (d: MonthDay) => MonthBar[]; within: (iso: string, d: MonthDay) => boolean; openBar: (b: MonthBar) => void; tz: string; newHref: ((day: string) => string) | null }) {
  const [at, setAt] = useState<string | null>(null);
  const d = days.find((x) => x.day === at) ?? days.find((x) => x.today && x.inMonth) ?? days.find((x) => x.inMonth && on(x).length > 0) ?? days.find((x) => x.inMonth)!;
  const list = on(d); const rank = (b: MonthBar) => (within(b.startAt, d) ? 0 : within(b.endAt, d) ? 1 : 2);
  return (
    <div className="flex flex-col gap-3 sm:hidden">
      <div className="overflow-hidden rounded-2xl border border-line bg-white p-2">
        <div className="grid grid-cols-7 text-center text-[12px] font-medium text-ink-soft">{WEEK.map((w) => <div key={w} className="py-1">{w[0]}</div>)}</div>
        <div className="grid grid-cols-7">{days.map((x) => {
          const mine = on(x), sel = x.day === d.day, late = mine.some((b) => b.overdue);
          return (
            <button key={x.day} type="button" onClick={() => setAt(x.day)} aria-pressed={sel} aria-label={`${Number(x.day.slice(8))}, ${mine.length} booking${mine.length === 1 ? "" : "s"}`} className={`flex h-[50px] flex-col items-center justify-start gap-1 rounded-xl pt-1.5 text-[15px] ${sel ? "bg-accent font-semibold text-white" : x.today ? "font-bold text-accent" : x.inMonth ? "text-ink" : "text-ink-soft/50"}`}>
              {Number(x.day.slice(8))}
              <span className="flex h-1.5 gap-0.5">{late && <i className="h-1.5 w-1.5 rounded-full bg-stop ring-1 ring-white" />}{[...new Set(mine.map((b) => b.productId))].slice(0, late ? 2 : 3).map((p) => <i key={p} className="h-1.5 w-1.5 rounded-full" style={{ background: sel ? "#fff" : productColour(p) }} />)}</span>
            </button>
          );
        })}</div>
      </div>
      <div className="flex items-center justify-between gap-2"><h2 className="text-[16px] font-semibold">{new Intl.DateTimeFormat("en-IN", { weekday: "long", day: "numeric", month: "short", timeZone: tz }).format(new Date(d.from + 12 * 3600000))}</h2>{newHref && <LinkButton href={newHref(d.day)} variant="primary">New rental</LinkButton>}</div>
      {list.length === 0 && <p className="rounded-2xl border border-dashed border-line bg-white py-7 text-center text-[14px] text-ink-soft">Nothing booked on this day.</p>}
      <ul className="flex flex-col gap-2">{[...list].sort((a, b) => rank(a) - rank(b) || a.startAt.localeCompare(b.startAt)).map((b) => (
        <li key={b.id}><button type="button" onClick={() => openBar(b)} className="flex w-full items-center gap-3 rounded-2xl border border-line bg-white px-3 py-2.5 text-left active:bg-zebra">
          <i className="h-9 w-1.5 shrink-0 rounded-full" style={{ background: productColour(b.productId) }} />
          <span className="min-w-0 flex-1"><b className="block truncate text-[15px] font-semibold">{b.product}{b.qty !== 1 && !b.serial ? ` × ${b.qty}` : ""}</b><span className="block truncate text-[13px] text-ink-soft">{b.customer}{b.serial ? ` · ${b.serial}` : ""} · {b.rentNo}</span></span>
          <span className={`shrink-0 text-right text-[13px] ${b.overdue ? "font-semibold text-stop" : "text-ink-soft"}`}>{b.overdue ? "Overdue" : rank(b) === 0 ? <>Goes out<br /><b className="text-ink">{fmtTime(b.startAt, tz)}</b></> : rank(b) === 1 ? <>{b.status === "returned" ? "Came back" : "Due back"}<br /><b className="text-ink">{fmtTime(b.endAt, tz)}</b></> : "All day"}</span>
        </button></li>))}</ul>
    </div>
  );
}

function Section({ title, rows, pick, tz, time }: { title: string; rows: MonthBar[]; pick: (b: MonthBar) => void; tz: string; time?: "startAt" | "endAt" }) {
  if (!rows.length) return null;
  return (
    <div className="mb-2">
      <div className="mb-1 text-[11px] font-semibold uppercase tracking-wider text-ink-soft">{title} ({rows.length})</div>
      <ul className="divide-y divide-line-soft rounded-md border border-line-soft text-[12.5px]">{rows.map((b) => (
        <li key={b.id}><button type="button" onClick={() => pick(b)} className="flex w-full items-center gap-2 px-2 py-1 text-left hover:bg-brand-soft">
          <span className="h-2.5 w-2.5 shrink-0 rounded-sm" style={{ background: productColour(b.productId) }} />
          <span className="flex-1 truncate">{b.product}{b.serial ? ` · ${b.serial}` : ""} — {b.customer}</span>
          {time && <span className="tabular-nums text-ink-soft">{fmtTime(b[time], tz)}</span>}<span className="font-mono text-[11px] text-ink-soft">{b.rentNo.slice(-5)}</span>
        </button></li>))}</ul>
    </div>
  );
}

function Drawer({ title, children, onClose }: { title: ReactNode; children: ReactNode; onClose: () => void }) {
  useEffect(() => { const k = (e: KeyboardEvent) => { if (e.key === "Escape") { e.stopPropagation(); onClose(); } }; window.addEventListener("keydown", k, true); return () => window.removeEventListener("keydown", k, true); }, [onClose]);
  return (
    <div className="fixed inset-0 z-[150] flex justify-end bg-title/30" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <aside className="flex h-full w-[360px] max-w-full flex-col bg-white shadow-xl">
        <div className="flex h-10 items-center justify-between border-b border-line px-3"><b className="text-[13.5px]">{title}</b><button type="button" onClick={onClose} aria-label="Close" className="rounded px-1.5 text-ink-soft hover:bg-zebra">✕</button></div>
        <div className="flex-1 overflow-auto p-3">{children}</div>
      </aside>
    </div>
  );
}

