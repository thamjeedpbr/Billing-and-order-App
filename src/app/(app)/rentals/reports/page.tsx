import Link from "next/link";
import { Suspense } from "react";
import { can, ForbiddenError, requireSession, type Session } from "@/lib/auth/session";
import { Badge, Button, Card, Input, LinkButton, PageHeader, Stat, StatsSkeleton, TableSkeleton, Toolbar } from "@/components/ui";
import type { SP } from "@/components/crud/SimpleCrudPage";
import { str } from "@/lib/list-params";
import { rentalReport } from "@/lib/services/rental-reports";
import { fmt } from "@/components/documents/money";
import { fmtDateTime } from "@/lib/format";
import { businessCountry } from "@/lib/countries";
import { showPhone } from "@/lib/phone-core";
import { PrintPageButton } from "@/components/rentals/PrintPageButton";
import { STATUS_LABEL, STATUS_TONE } from "@/components/rentals/util";

/** Rental reports (modules/rental.md §Reports). URL params: from · to (shop dates, inclusive; default this month). */
export default async function RentalReportsPage({ searchParams }: { searchParams: SP }) {
  const session = await requireSession();
  if (!can(session, "rental.report.own") && !can(session, "rental.report.all")) throw new ForbiddenError("rental.report.own");
  const sp = await searchParams;
  const tz = session.business!.timeZone;
  const today = new Intl.DateTimeFormat("en-CA", { timeZone: tz }).format(new Date());
  const iso = /^\d{4}-\d{2}-\d{2}$/;
  const from = iso.test(str(sp, "from")) ? str(sp, "from") : `${today.slice(0, 8)}01`;
  const to = iso.test(str(sp, "to")) ? str(sp, "to") : today;
  const preset = (a: string, b: string, label: string) => <LinkButton href={`/rentals/reports?from=${a}&to=${b}`} variant={a === from && b === to ? "primary" : "ghost"}>{label}</LinkButton>;
  const d = new Date(`${today}T12:00:00Z`);
  const shift = (days: number) => new Date(d.getTime() + days * 86400000).toISOString().slice(0, 10);
  const lastMonthEnd = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 0)).toISOString().slice(0, 10);
  return (
    <div>
      <PageHeader title="Rental reports" subtitle="Rental income, late fees and damage, deposits held, overdue items and how busy each item is." actions={<>{can(session, "report.export") && <a href={`/rentals/reports/export?from=${from}&to=${to}`} className="inline-flex h-8 items-center rounded-md border border-line bg-white px-3 text-[13px] hover:border-accent print:hidden" download>Export CSV</a>}<PrintPageButton /><LinkButton href="/rentals">Rentals</LinkButton></>} />
      <Toolbar>
        <form className="flex items-center gap-2">
          <Input type="date" name="from" defaultValue={from} className="!w-36" aria-label="From" />
          <span className="text-ink-soft">to</span>
          <Input type="date" name="to" defaultValue={to} className="!w-36" aria-label="To" />
          <Button type="submit" variant="secondary">Show</Button>
        </form>
        {preset(today, today, "Today")}{preset(shift(-6), today, "7 days")}{preset(`${today.slice(0, 8)}01`, today, "This month")}{preset(`${lastMonthEnd.slice(0, 8)}01`, lastMonthEnd, "Last month")}
      </Toolbar>
      <Suspense key={`${from}|${to}`} fallback={<><StatsSkeleton n={4} /><TableSkeleton cols={6} /></>}><Body session={session} from={from} to={to} /></Suspense>
    </div>
  );
}

async function Body({ session, from, to }: { session: Session; from: string; to: string }) {
  const r = await rentalReport(session, { from, to });
  const sym = session.business!.currencySymbol;
  const s = r.summary;
  return (
    <div className="flex flex-col gap-3">
      <div className="grid grid-cols-2 gap-2 lg:grid-cols-4">
        <Stat label="Rental income billed" value={fmt(s.billed, sym)} tone="green" hint={`${s.bills} bills · ${fmt(s.paid, sym)} paid`} />
        <Stat label="Late fees + damage" value={fmt(Number(s.lateFees) + Number(s.damage) + Number(s.addonCharges), sym)} tone="amber" hint={`late ${fmt(s.lateFees, sym)} · damage ${fmt(Number(s.damage) + Number(s.addonCharges), sym)}`} />
        <Stat label="Deposits held now" value={fmt(r.depositsHeld, sym)} tone="blue" hint={`${r.deposits.length} rentals · kept in period ${fmt(s.depositsKept, sym)}`} />
        <Stat label="Overdue now" value={String(r.overdue.length)} tone={r.overdue.length ? "red" : "neutral"} hint={`${r.overdue.reduce((a, o) => a + Number(o.lateFee), 0) ? `late fees so far ${fmt(r.overdue.reduce((a, o) => a + Number(o.lateFee), 0), sym)}` : "items past their end"}`} />
      </div>
      <div className="grid gap-3 lg:grid-cols-2">
        <Card><h2>Rentals by status</h2>
          <table className="dt"><thead><tr><th>Status</th><th className="num">Rentals</th><th className="num">Amount</th></tr></thead>
            <tbody>{r.statusCounts.rows.map((x) => <tr key={x.status}><td><Badge tone={STATUS_TONE[x.status] ?? "neutral"}>{STATUS_LABEL[x.status] ?? x.status}</Badge></td><td className="num">{x.n}</td><td className="num">{fmt(x.total, sym)}</td></tr>)}
              <tr><td><Badge tone="red">overdue now</Badge></td><td className="num">{r.statusCounts.overdue}</td><td /></tr></tbody></table>
          <p className="mt-1 text-[12px] text-ink-soft">Rentals whose period touches the dates chosen.</p>
        </Card>
        <Card><h2>Cash flow</h2>
          <dl className="grid grid-cols-[1fr_auto] gap-y-1 text-[13px]">
            <dt className="text-ink-soft">Booked ({r.cashFlow.bookedCount} confirmed)</dt><dd className="text-right tabular-nums">{fmt(r.cashFlow.booked, sym)}</dd>
            <dt className="text-ink-soft">Money in (advances + bill payments)</dt><dd className="text-right tabular-nums">{fmt(r.cashFlow.moneyIn, sym)}</dd>
            <dt className="text-ink-soft">Deposits taken</dt><dd className="text-right tabular-nums">{fmt(r.cashFlow.depositsTaken, sym)}</dd>
            <dt className="text-ink-soft">Refunded</dt><dd className="text-right tabular-nums text-red-700">−{fmt(r.cashFlow.refunded, sym)}</dd>
            <dt className="text-ink-soft">Deposits refunded</dt><dd className="text-right tabular-nums text-red-700">−{fmt(r.cashFlow.depositsRefunded, sym)}</dd>
            <dt className="border-t border-line-soft pt-1 font-semibold">Net cash</dt><dd className="border-t border-line-soft pt-1 text-right font-semibold tabular-nums">{fmt(r.cashFlow.net, sym)}</dd>
          </dl>
        </Card>
      </div>
      <Card><h2>Summary</h2>
        <dl className="grid grid-cols-2 gap-x-6 gap-y-1 text-[13px] sm:grid-cols-4">
          <dt className="text-ink-soft">Rentals billed</dt><dd className="tabular-nums">{s.rentals}</dd>
          <dt className="text-ink-soft">Rent</dt><dd className="tabular-nums">{fmt(s.rent, sym)}</dd>
          <dt className="text-ink-soft">Insurance</dt><dd className="tabular-nums">{fmt(s.insurance, sym)}</dd>
          <dt className="text-ink-soft">Add-ons</dt><dd className="tabular-nums">{fmt(s.addons, sym)}</dd>
          <dt className="text-ink-soft">Discounts</dt><dd className="tabular-nums">{fmt(s.discount, sym)}</dd>
          <dt className="text-ink-soft">Tax in bills</dt><dd className="tabular-nums">{fmt(s.tax, sym)}</dd>
          <dt className="text-ink-soft">Deposits taken</dt><dd className="tabular-nums">{fmt(s.depositsTaken, sym)}</dd>
          <dt className="text-ink-soft">Deposits refunded</dt><dd className="tabular-nums">{fmt(s.depositsRefunded, sym)}</dd>
          <dt className="text-ink-soft">New rentals</dt><dd className="tabular-nums">{s.created}</dd>
          <dt className="text-ink-soft">Closed</dt><dd className="tabular-nums">{s.closed}</dd>
          <dt className="text-ink-soft">Cancelled</dt><dd className="tabular-nums">{s.cancelled}</dd>
        </dl>
        <p className="mt-2 text-[12px] text-ink-soft">Income is counted on the bill date (interim bills on their own date). Rent / late / damage come from rentals whose last bill falls in the period.</p>
      </Card>
      <Card><h2>Utilisation &amp; revenue by item</h2>
        {!r.utilisation.length ? <p className="text-[13px] text-ink-soft">No rentable items.</p> : (
          <table className="dt"><thead><tr><th>Item</th><th className="num">In fleet</th><th className="num">Booked hours</th><th className="num">Available hours</th><th className="w-48">Utilisation</th><th className="num">Rentals</th><th className="num">Revenue</th></tr></thead>
            <tbody>{r.utilisation.map((u) => (
              <tr key={u.productId}>
                <td>{u.name} <span className="text-[11px] text-ink-soft">{u.tracking === "unit" ? "units" : "bulk"}</span></td>
                <td className="num">{u.units}</td><td className="num">{u.bookedHours}</td><td className="num">{u.availableHours}</td>
                <td><div className="flex items-center gap-2"><div className="h-2 flex-1 rounded-full bg-line-soft"><div className="h-2 rounded-full bg-brand" style={{ width: `${u.pct.toFixed(0)}%` }} /></div><span className="w-10 text-right tabular-nums text-[12px]">{u.pct.toFixed(0)}%</span></div></td>
                <td className="num">{u.rentals}</td><td className="num">{fmt(u.revenue, sym)}</td>
              </tr>))}</tbody></table>
        )}
      </Card>
      {r.unitUtilisation.length > 0 && <Card><h2>Utilisation by unit</h2>
        <table className="dt"><thead><tr><th>Unit</th><th>Item</th><th className="num">Booked hours</th><th className="num">Available hours</th><th className="w-48">Utilisation</th><th className="num">Rentals</th></tr></thead>
          <tbody>{r.unitUtilisation.map((u) => (
            <tr key={u.serialId}>
              <td><Link href={`/rentals/availability/${u.serialId}`} className="font-mono text-brand hover:underline">{u.serial}</Link>{u.status !== "in_stock" && u.status !== "rented" && <span className="ml-1 text-[11px] text-red-700">{u.status.replace(/_/g, " ")}</span>}</td>
              <td className="text-[12.5px]">{u.name}</td>
              <td className="num">{u.bookedHours}</td><td className="num">{u.availableHours}</td>
              <td><div className="flex items-center gap-2"><div className="h-2 flex-1 rounded-full bg-line-soft"><div className="h-2 rounded-full bg-brand" style={{ width: `${u.pct.toFixed(0)}%` }} /></div><span className="w-10 text-right tabular-nums text-[12px]">{u.pct.toFixed(0)}%</span></div></td>
              <td className="num">{u.rentals || <span className="text-ink-soft">idle</span>}</td>
            </tr>))}</tbody></table>
      </Card>}
      <div className="grid gap-3 lg:grid-cols-2">
        <Card><h2>Overdue</h2>
          {!r.overdue.length ? <p className="text-[13px] text-ink-soft">Nothing overdue.</p> : (
            <table className="dt"><thead><tr><th>Rental</th><th>Item</th><th>Due back</th><th className="num">Late</th><th className="num">Late fee now</th></tr></thead>
              <tbody>{r.overdue.map((o) => (
                <tr key={o.bookingId}>
                  <td><Link href={`/rentals/${o.rentalId}`} className="font-medium text-brand hover:underline">{o.rentNo}</Link><div className="text-[11.5px] text-ink-soft">{o.customer} · {showPhone(o.mobile, businessCountry(session.business))}</div></td>
                  <td className="text-[12.5px]">{o.name}{o.serial ? <span className="font-mono text-ink-soft"> · {o.serial}</span> : Number(o.qty) !== 1 ? ` × ${Number(o.qty)}` : ""}</td>
                  <td className="tabular-nums text-[12.5px] text-red-700">{fmtDateTime(o.endAt)}</td>
                  <td className="num">{o.hoursLate >= 48 ? `${Math.floor(o.hoursLate / 24)} d` : `${o.hoursLate} h`}</td>
                  <td className="num">{fmt(o.lateFee, sym)}</td>
                </tr>))}</tbody></table>
          )}
        </Card>
        <Card><h2>Deposits held</h2>
          {!r.deposits.length ? <p className="text-[13px] text-ink-soft">No deposits held.</p> : (
            <table className="dt"><thead><tr><th>Rental</th><th>Customer</th><th>Since</th><th>Status</th><th className="num">Held</th></tr></thead>
              <tbody>{r.deposits.map((x) => (
                <tr key={x.id}>
                  <td><Link href={`/rentals/${x.id}`} className="font-medium text-brand hover:underline">{x.rentNo}</Link></td>
                  <td className="text-[12.5px]">{x.customer}<div className="text-[11.5px] text-ink-soft">{showPhone(x.mobile, businessCountry(session.business))}</div></td>
                  <td className="tabular-nums text-[12.5px]">{fmtDateTime(x.since)}</td>
                  <td><Badge tone={x.status === "closed" ? "green" : x.status === "out" ? "amber" : "blue"}>{x.status}</Badge></td>
                  <td className="num">{fmt(x.held, sym)}</td>
                </tr>))}</tbody></table>
          )}
        </Card>
      </div>
    </div>
  );
}
