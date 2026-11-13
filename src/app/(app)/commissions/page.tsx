import { Suspense } from "react";
import Link from "next/link";
import { can, ForbiddenError, requireSession, type Session } from "@/lib/auth/session";
import { commissionSummary, commissionStaff } from "@/lib/services/commissions";
import { expenseOptions } from "@/lib/services/expenses";
import { Button, EmptyState, Input, LinkButton, PageHeader, Segmented, Select, Stat, StatsSkeleton, TableSkeleton, Toolbar } from "@/components/ui";
import { PayButton, RecalcButton, type PayoutOptions } from "@/components/commissions/CommissionsUI";
import type { SP } from "@/components/crud/SimpleCrudPage";
import { fmt } from "@/components/documents/money";
import { linker, num, str } from "@/lib/list-params";
import { presetRange } from "@/lib/dates";

/** Staff commissions (modules/commissions.md): one row per person — earned, reversed, paid out in the period, pending now. */
export default async function CommissionsPage({ searchParams }: { searchParams: SP }) {
  const session = await requireSession();
  if (!can(session, "commissions.view_own") && !can(session, "commissions.view_all")) throw new ForbiddenError("commissions.view_own");
  const sp = await searchParams;
  const range = str(sp, "range", sp.from || sp.to ? "custom" : "month");
  const preset = presetRange(range, session.business!.timeZone);
  const from = preset?.from ?? str(sp, "from"), to = preset?.to ?? str(sp, "to");
  const user = can(session, "commissions.view_all") ? num(sp, "user") : session.user.id;
  const link = linker("/commissions", { range, from: preset ? "" : from, to: preset ? "" : to, user }, { range: "month" });
  return (
    <div>
      <PageHeader title="Staff commissions" subtitle="Earned on bills, repairs and rentals; pending = earned − paid out"
        actions={<>
          <LinkButton href={`/commissions/entries${user ? `?user=${user}` : ""}`}>All entries</LinkButton>
          {can(session, "commissions.rules.manage") && <LinkButton href="/commissions/rules">Rules</LinkButton>}
          {can(session, "commissions.report") && <LinkButton href="/reports/staff-commission">Report</LinkButton>}
          {can(session, "commissions.recalculate") && <RecalcButton from={from || undefined} to={to || undefined} />}
        </>} />
      <Suspense key={JSON.stringify({ from, to, user })} fallback={<><StatsSkeleton n={4} /><TableSkeleton cols={7} /></>}>
        <Body session={session} from={from} to={to} user={user} range={range} link={link} />
      </Suspense>
    </div>
  );
}

async function Body({ session, from, to, user, range, link }: { session: Session; from: string; to: string; user: number | null; range: string; link: (p: Record<string, string | number | null | undefined>) => string }) {
  const all = can(session, "commissions.view_all");
  const payout = can(session, "commissions.payout");
  const [sum, staff, opt] = await Promise.all([
    commissionSummary(session, { from: from || undefined, to: to || undefined, userId: user }),
    all ? commissionStaff(session) : Promise.resolve([]),
    payout ? expenseOptions(session) : Promise.resolve(null),
  ]);
  const sym = session.business!.currencySymbol;
  const opts: PayoutOptions | null = opt ? { methods: opt.methods, accounts: opt.accounts, locations: opt.locations, defaultLocationId: opt.defaultLocationId } : null;
  const entriesHref = (id: number) => `/commissions/entries?user=${id}${from ? `&from=${from}` : ""}${to ? `&to=${to}` : ""}`;
  return (<>
    <div className="mb-3 grid grid-cols-2 gap-3 lg:grid-cols-4">
      <Stat label="Earned in the period" value={fmt(sum.totals.earned, sym)} />
      <Stat label="Reversed (returns, cancels)" value={fmt(sum.totals.reversed, sym)} tone={Number(sum.totals.reversed) > 0 ? "red" : "neutral"} />
      <Stat label="Paid out in the period" value={fmt(sum.totals.paid, sym)} />
      <Stat label="Pending now" value={fmt(sum.totals.pending, sym)} tone="blue" />
    </div>
    <Toolbar>
      <form className="flex flex-wrap gap-1.5">
        <input type="hidden" name="range" value="custom" />
        <Input type="date" name="from" defaultValue={from} className="!w-36" aria-label="From" />
        <Input type="date" name="to" defaultValue={to} className="!w-36" aria-label="To" />
        {all && <Select name="user" defaultValue={user ?? ""} className="!w-44" aria-label="Staff"><option value="">Everyone</option>{staff.map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}</Select>}
        <Button type="submit" variant="secondary">Find</Button>
      </form>
      <span className="ml-auto" />
      <Segmented value={range} href={(v) => link({ range: v, from: "", to: "" })} options={[{ value: "today", label: "Today" }, { value: "week", label: "This week" }, { value: "month", label: "This month" }, { value: "all", label: "All time" }]} />
    </Toolbar>
    {sum.rows.length === 0
      ? <EmptyState title="No commissions yet" hint="Give a person a rule; their bills, repairs and rentals earn from then on." action={can(session, "commissions.rules.manage") ? <LinkButton href="/commissions/rules" variant="primary">Set up rules</LinkButton> : undefined} />
      : <div className="overflow-x-auto rounded-[10px] border border-line bg-white">
        <table className="dt">
          <thead><tr><th>Staff</th><th className="num">Entries</th><th className="num">Earned</th><th className="num">Reversed</th><th className="num">Net</th><th className="num">Paid out</th><th className="num">Pending now</th><th />{payout && <th />}</tr></thead>
          <tbody>{sum.rows.map((r) => (
            <tr key={r.userId}>
              <td><Link href={entriesHref(r.userId)} className="font-semibold text-accent hover:underline">{r.name}</Link></td>
              <td className="num">{r.entries}</td>
              <td className="num">{fmt(r.earned, sym)}</td>
              <td className="num">{Number(r.reversed) ? <span className="text-stop">−{fmt(r.reversed, sym)}</span> : "—"}</td>
              <td className="num font-semibold">{fmt(r.net, sym)}</td>
              <td className="num">{Number(r.paid) ? fmt(r.paid, sym) : "—"}</td>
              <td className="num font-semibold text-accent">{fmt(r.pending, sym)}</td>
              <td className="text-right"><a href={`/commissions/statement?user=${r.userId}${from ? `&from=${from}` : ""}${to ? `&to=${to}` : ""}`} target="_blank" rel="noopener" className="text-[12.5px] text-brand hover:underline">Statement</a></td>
              {payout && <td className="text-right">{opts && <PayButton userId={r.userId} name={r.name} pending={r.pending} sym={sym} opts={opts} from={from || undefined} to={to || undefined} />}</td>}
            </tr>
          ))}</tbody>
          <tfoot><tr><td className="font-semibold">Total</td><td /><td className="num">{fmt(sum.totals.earned, sym)}</td><td className="num">{fmt(sum.totals.reversed, sym)}</td><td className="num font-semibold">{fmt(sum.totals.net, sym)}</td><td className="num">{fmt(sum.totals.paid, sym)}</td><td className="num font-semibold">{fmt(sum.totals.pending, sym)}</td><td />{payout && <td />}</tr></tfoot>
        </table>
      </div>}
  </>);
}
