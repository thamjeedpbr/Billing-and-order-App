import Link from "next/link";
import { requireSession, can } from "@/lib/auth/session";
import { ForbiddenError } from "@/lib/auth/session";
import { laneReport, laneReportUsers, visibleReportLanes } from "@/lib/services/lane-report";
import { EmptyState, LinkButton, PageHeader, Segmented, Stat, Toolbar } from "@/components/ui";
import { fmt } from "@/components/documents/money";
import { fmtDate } from "@/lib/format";
import { str, linker, type SPRec } from "@/lib/list-params";
import { businessCountry } from "@/lib/countries";
import { showPhone } from "@/lib/phone-core";

/**
 * The lane report (modules/lanes-field-sales.md §Reporting rules).
 *
 * The window defaults to **today**: a route is worked a day at a time, and an open-ended default would sum every
 * round ever driven and read as noise. Sales are dated by the invoice and credited to whoever raised it; collections
 * are dated by when the money was taken and credited to whoever took it — never through the invoice.
 */
const RANGES: Record<string, { label: string; days: number }> = {
  today: { label: "Today", days: 0 },
  yesterday: { label: "Yesterday", days: 1 },
  week: { label: "Last 7 days", days: 6 },
  month: { label: "Last 30 days", days: 29 },
  quarter: { label: "Last 90 days", days: 89 },
};

const TABS = ["routes", "collections", "accounts", "customers", "reps", "daily"] as const;
type Tab = (typeof TABS)[number];

export default async function LaneReportPage({ searchParams }: { searchParams: Promise<SPRec> }) {
  const session = await requireSession();
  // Either permission opens the page; which lanes and whose figures it then shows is decided below.
  if (!can(session, "lanes.reports.all") && !can(session, "lanes.reports.own")) throw new ForbiddenError("lanes.reports.own");

  const sp = await searchParams;
  const sym = session.business!.currencySymbol;
  const tz = session.business!.timeZone ?? "Asia/Kolkata";
  const now = new Date();
  const day = (offset: number) => new Intl.DateTimeFormat("en-CA", { timeZone: tz }).format(new Date(now.getTime() - offset * 86400000));

  const rangeKey = RANGES[str(sp, "range")] ? str(sp, "range") : "today";
  const r = RANGES[rangeKey]!;
  const from = str(sp, "from") || (rangeKey === "yesterday" ? day(1) : day(r.days));
  const to = str(sp, "to") || (rangeKey === "yesterday" ? day(1) : day(0));

  const visible = await visibleReportLanes(session);
  const allowed = visible.map((l) => Number(l.id));
  const wanted = str(sp, "laneIds").split(",").map(Number).filter((n) => n > 0);
  // An empty scope must never fall through to "every lane in the business".
  const laneIds = wanted.length ? wanted.filter((id) => allowed.includes(id)) : allowed;

  // A rep restricted to their own patch is pinned to their own figures — the filter cannot widen it from the URL.
  const ownOnly = can(session, "lanes.view_assigned_only") && !can(session, "lanes.reports.all");
  const wantedUser = Number(str(sp, "userId")) || null;
  const userIds = ownOnly ? [session.user.id] : wantedUser ? [wantedUser] : [];

  const [report, users] = await Promise.all([
    laneReport(session, { laneIds, from, to, userIds }),
    ownOnly ? Promise.resolve([{ id: session.user.id, name: "You" }]) : laneReportUsers(session, allowed),
  ]);

  const tab: Tab = (TABS as readonly string[]).includes(str(sp, "tab")) ? (str(sp, "tab") as Tab) : "routes";
  const href = linker("/reports/lanes", { range: rangeKey, tab, laneIds: wanted.join(",") || null, userId: wantedUser, from: str(sp, "from") || null, to: str(sp, "to") || null }, { range: "today", tab: "routes" });

  return (
    <div>
      <PageHeader
        title="Lane report"
        subtitle={`${rangeKey === "today" ? fmtDate(to) : `${fmtDate(from)} – ${fmtDate(to)}`}${ownOnly ? " · your own work" : ""}`}
        actions={<LinkButton href="/lanes">Lanes</LinkButton>}
      />

      <div className="mb-3 grid gap-3 sm:grid-cols-4">
        <Stat label="Sold" value={fmt(report.summary.salesTotal, sym)} hint={`${report.summary.salesCount} invoice${report.summary.salesCount === 1 ? "" : "s"}`} />
        <Stat label="Collected" value={fmt(report.summary.collected, sym)} hint={`${report.summary.paymentsCount} payment${report.summary.paymentsCount === 1 ? "" : "s"}`} tone="green" />
        <Stat label="Still unpaid" value={fmt(report.summary.pending, sym)} hint="of what was sold in this window" tone={Number(report.summary.pending) > 0.005 ? "red" : "neutral"} />
        <Stat label="Credit notes" value={fmt(report.summary.writeoff, sym)} hint="returned in this window" />
      </div>

      <Toolbar>
        <Segmented value={rangeKey} href={(v) => href({ range: v, from: null, to: null })} options={Object.entries(RANGES).map(([k, x]) => ({ value: k, label: x.label }))} />
        {visible.length > 1 && (
          <div className="flex flex-wrap items-center gap-1">
            <Link href={href({ laneIds: null })} className={chip(!wanted.length)}>All lanes</Link>
            {visible.map((l) => <Link key={l.id} href={href({ laneIds: String(l.id) })} className={chip(wanted.length === 1 && wanted[0] === Number(l.id))}>{l.name}</Link>)}
          </div>
        )}
        {!ownOnly && users.length > 0 && (
          <div className="flex flex-wrap items-center gap-1">
            <Link href={href({ userId: null })} className={chip(!wantedUser)}>All reps</Link>
            {users.map((u) => <Link key={u.id} href={href({ userId: u.id })} className={chip(wantedUser === u.id)}>{u.name}</Link>)}
          </div>
        )}
      </Toolbar>

      <div className="mb-2 flex flex-wrap gap-1">
        {TABS.filter((t) => !(t === "reps" && ownOnly)).map((t) => (
          <Link key={t} href={href({ tab: t })} className={chip(tab === t)}>
            {{ routes: "Routes", collections: "Collections", accounts: "Accounts", customers: "Customers", reps: "Reps", daily: "Daily" }[t]}
            <span className="ml-1 opacity-60">{{ routes: report.byLane.length, collections: report.collections.length, accounts: report.byAccount.length, customers: report.byCustomer.length, reps: report.byUser.length, daily: report.byDay.length }[t]}</span>
          </Link>
        ))}
      </div>

      {!laneIds.length ? (
        <EmptyState title="No lanes to report on" hint="You are not assigned to any round yet — ask an administrator to add you as a rep." />
      ) : (
        <Panel>
          {tab === "routes" && (
            <Grid head={["Lane", "Invoices", "Sold", "Collected", "Unpaid"]} nums={[1, 2, 3, 4]}>
              {report.byLane.map((l) => (
                <tr key={l.laneId}>
                  <td><Link href={`/lanes/${l.laneId}`} className="font-medium text-brand hover:underline">{l.name}</Link>{l.code && <span className="ml-1.5 font-mono text-[11.5px] text-ink-soft">{l.code}</span>}</td>
                  <td className="num">{l.salesCount}</td>
                  <td className="num">{fmt(l.salesTotal, sym)}</td>
                  <td className="num font-semibold text-accent">{fmt(l.collected, sym)}</td>
                  <td className={`num ${Number(l.pending) > 0.005 ? "text-red-700" : "text-ink-soft"}`}>{fmt(l.pending, sym)}</td>
                </tr>
              ))}
            </Grid>
          )}

          {tab === "collections" && (
            <Grid head={["When", "Shop", "Taken by", "Method", "Into", "Reference", "Amount"]} nums={[6]} note={report.collections.length >= 300 ? "Showing the most recent 300 collections — narrow the window to see the rest." : undefined}>
              {report.collections.map((c) => (
                <tr key={c.id}>
                  <td className="whitespace-nowrap tabular-nums">{fmtDate(c.paidAt)}</td>
                  <td><Link href={`/contacts/${c.contactId}`} className="text-brand hover:underline">{c.contactName}</Link>{c.laneNames && <span className="ml-1.5 text-[11px] text-ink-soft">{c.laneNames}</span>}</td>
                  <td className="text-ink-soft">{c.collectedBy}</td>
                  <td className="text-ink-soft">{c.method}</td>
                  <td className="text-ink-soft">{c.accountName}</td>
                  <td className="font-mono text-[11.5px] text-ink-soft">{c.reference ?? "—"}</td>
                  <td className="num font-semibold text-accent">{fmt(c.amount, sym)}</td>
                </tr>
              ))}
            </Grid>
          )}

          {tab === "accounts" && (
            <Grid head={["Account", "Payments", "Split by method", "Total"]} nums={[1, 3]}>
              {report.byAccount.map((a) => (
                <tr key={a.accountId ?? 0}>
                  <td className="font-medium">{a.accountName}</td>
                  <td className="num">{a.paymentsCount}</td>
                  <td className="text-ink-soft">{a.methods.map((m) => `${m.method} ${fmt(m.amount, sym)}`).join(" · ")}</td>
                  <td className="num font-semibold text-accent">{fmt(a.total, sym)}</td>
                </tr>
              ))}
            </Grid>
          )}

          {tab === "customers" && (
            <Grid head={["Shop", "Invoices", "Sold", "Collected", "Unpaid"]} nums={[1, 2, 3, 4]}>
              {report.byCustomer.map((c) => (
                <tr key={c.contactId}>
                  <td><Link href={`/contacts/${c.contactId}`} className="text-brand hover:underline">{c.name}</Link>{c.mobile && <span className="ml-1.5 text-[11.5px] text-ink-soft">{showPhone(c.mobile, businessCountry(session.business))}</span>}</td>
                  <td className="num">{c.salesCount}</td>
                  <td className="num">{fmt(c.salesTotal, sym)}</td>
                  <td className="num font-semibold text-accent">{fmt(c.collected, sym)}</td>
                  <td className={`num ${Number(c.due) > 0.005 ? "text-red-700" : "text-ink-soft"}`}>{fmt(c.due, sym)}</td>
                </tr>
              ))}
            </Grid>
          )}

          {tab === "reps" && (
            <Grid head={["Rep", "Invoices", "Sold", "Payments", "Collected"]} nums={[1, 2, 3, 4]} note="A rep's sales and their collections are separate figures — money is often taken on a later round, by someone else.">
              {report.byUser.map((u) => (
                <tr key={u.userId ?? 0}>
                  <td className="font-medium">{u.name}</td>
                  <td className="num">{u.salesCount}</td>
                  <td className="num">{fmt(u.salesTotal, sym)}</td>
                  <td className="num">{u.paymentsCount}</td>
                  <td className="num font-semibold text-accent">{fmt(u.collected, sym)}</td>
                </tr>
              ))}
            </Grid>
          )}

          {tab === "daily" && (
            <Grid head={["Day", "Invoices", "Sold", "Collected"]} nums={[1, 2, 3]}>
              {report.byDay.map((d) => (
                <tr key={d.date}>
                  <td className="whitespace-nowrap tabular-nums">{fmtDate(d.date)}</td>
                  <td className="num">{d.salesCount}</td>
                  <td className="num">{fmt(d.salesTotal, sym)}</td>
                  <td className="num font-semibold text-accent">{fmt(d.collected, sym)}</td>
                </tr>
              ))}
            </Grid>
          )}
        </Panel>
      )}

      {!ownOnly && report.byLaneUser.length > 1 && tab === "routes" && (
        <div className="mt-3">
          <Panel>
            <Grid head={["Lane", "Rep", "Invoices", "Sold", "Collected"]} nums={[2, 3, 4]} note="Who worked which round.">
              {report.byLaneUser.map((r2, i) => (
                <tr key={i}>
                  <td>{r2.laneName}</td>
                  <td className="text-ink-soft">{r2.userName}</td>
                  <td className="num">{r2.salesCount}</td>
                  <td className="num">{fmt(r2.salesTotal, sym)}</td>
                  <td className="num font-semibold text-accent">{fmt(r2.collected, sym)}</td>
                </tr>
              ))}
            </Grid>
          </Panel>
        </div>
      )}
    </div>
  );
}

const chip = (on: boolean) =>
  `rounded-md px-2.5 py-1 text-[12px] font-semibold ${on ? "bg-brand text-white" : "bg-[#eef1f5] text-ink-soft hover:text-ink"}`;

function Panel({ children }: { children: React.ReactNode }) {
  return <div className="overflow-auto rounded-md border border-line bg-white shadow-[var(--shadow)]">{children}</div>;
}

function Grid({ head, nums = [], note, children }: { head: string[]; nums?: number[]; note?: string; children: React.ReactNode }) {
  const rows = Array.isArray(children) ? children.length : children ? 1 : 0;
  return (<>
    {note && <p className="border-b border-line-soft bg-zebra px-3 py-1.5 text-[11.5px] text-ink-soft">{note}</p>}
    <table className="dt">
      <thead><tr>{head.map((h, i) => <th key={h} className={nums.includes(i) ? "num" : undefined}>{h}</th>)}</tr></thead>
      <tbody>{rows === 0 ? <tr><td colSpan={head.length} className="py-6 text-center text-ink-soft">Nothing in this window.</td></tr> : children}</tbody>
    </table>
  </>);
}
