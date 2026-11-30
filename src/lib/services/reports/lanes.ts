import "server-only";
import { can, type Session } from "@/lib/auth/session";
import type { Column, Kpi, ReportDef, ReportFilters, ReportResult, Row } from "@/lib/reports/types";
import { laneReport, laneReportUsers, visibleReportLanes } from "@/lib/services/lane-report";
import { businessCountry } from "@/lib/countries";
import { showPhone } from "@/lib/phone-core";
import { fmt } from "@/components/documents/money";

/**
 * The lane report (modules/lanes-field-sales.md §Reporting rules) on the shared report screen. A lane is its
 * customers, not its sales; sales are dated by the invoice and credited to who raised them, collections by when the
 * money was taken and credited to who took it. The window defaults to today — a round is worked a day at a time.
 *
 * Scope: `lanes.reports.all` sees every lane, `.own` only lanes the user is a rep on; a rep held to their own patch
 * (`lanes.view_assigned_only` without `.all`) sees only their own figures, whatever the URL says.
 */

const c = (key: string, label: string, kind?: Column["kind"], extra: Partial<Column> = {}): Column => ({ key, label, kind, ...extra });
const ownOnly = (session: Session) => can(session, "lanes.view_assigned_only") && !can(session, "lanes.reports.all");

async function run(session: Session, f: ReportFilters): Promise<ReportResult> {
  const visible = await visibleReportLanes(session);
  const allowed = visible.map((l) => Number(l.id));
  const wanted = Number(f.params.laneIds) || 0;
  // an empty scope must never fall through to "every lane in the business"
  const laneIds = wanted ? allowed.filter((id) => id === wanted) : allowed;
  const rep = Number(f.params.userId) || 0;
  const userIds = ownOnly(session) ? [session.user.id] : rep ? [rep] : [];
  // the CSV export asks for more of the latest collections than the screen's 300
  const r = await laneReport(session, { laneIds, from: f.from, to: f.to, userIds, ...(f.rowCap ? { collectionRows: f.rowCap } : {}) });
  const sym = session.business!.currencySymbol;
  const s = r.summary;
  const kpis: Kpi[] = [
    { label: "Sold", value: s.salesTotal, hint: `${s.salesCount} invoice${s.salesCount === 1 ? "" : "s"}` },
    { label: "Collected", value: s.collected, tone: "green", hint: `${s.paymentsCount} payment${s.paymentsCount === 1 ? "" : "s"}` },
    { label: "Still unpaid", value: s.pending, tone: Number(s.pending) > 0.005 ? "red" : "neutral", hint: "of what was sold in this window" },
    { label: "Credit notes", value: s.writeoff, hint: "returned in this window" },
  ];
  const none = !laneIds.length ? "You are not assigned to any round yet — ask an administrator to add you as a rep." : undefined;
  const own = ownOnly(session) ? "Your own work only." : undefined;
  const note = (...x: Array<string | undefined>) => x.filter(Boolean).join(" ") || undefined;

  switch (f.view) {
    case "collections":
      return {
        // the list is the latest few hundred; the totals row and the count are every payment in the window (the summary)
        kpis, note: note(none, own), truncated: s.paymentsCount > r.collections.length, count: s.paymentsCount, totals: { amount: s.collected },
        columns: [c("paidAt", "When", "date"), c("shop", "Shop", "text", { href: "_href" }), c("lanes", "Lanes"), c("by", "Taken by"), c("method", "Method"), c("into", "Into"), c("ref", "Reference", "mono"), c("amount", "Amount", "money")],
        rows: r.collections.map((x): Row => ({ paidAt: x.paidAt, shop: x.contactName, _href: `/contacts/${x.contactId}`, lanes: x.laneNames, by: x.collectedBy, method: x.method, into: x.accountName, ref: x.reference, amount: x.amount })),
      };
    case "accounts":
      return {
        kpis, note: note(none, own),
        columns: [c("account", "Account"), c("n", "Payments", "int"), c("methods", "Split by method"), c("total", "Total", "money")],
        rows: r.byAccount.map((a): Row => ({ account: a.accountName, n: a.paymentsCount, methods: a.methods.map((m) => `${m.method} ${fmt(m.amount, sym)}`).join(" · "), total: a.total })),
      };
    case "customers": {
      const country = businessCountry(session.business);
      return {
        kpis, note: note(none, own),
        columns: [c("shop", "Shop", "text", { href: "_href" }), c("mobile", "Mobile"), c("n", "Invoices", "int"), c("sold", "Sold", "money"), c("collected", "Collected", "money"), c("due", "Unpaid", "money")],
        rows: r.byCustomer.map((x): Row => ({ shop: x.name, _href: `/contacts/${x.contactId}`, mobile: showPhone(x.mobile, country), n: x.salesCount, sold: x.salesTotal, collected: x.collected, due: x.due })),
      };
    }
    case "reps":
      return {
        kpis, note: note(none, own, "A rep's sales and their collections are separate figures — money is often taken on a later round, by someone else."),
        columns: [c("rep", "Rep"), c("n", "Invoices", "int"), c("sold", "Sold", "money"), c("payments", "Payments", "int"), c("collected", "Collected", "money")],
        rows: r.byUser.map((u): Row => ({ rep: u.name, n: u.salesCount, sold: u.salesTotal, payments: u.paymentsCount, collected: u.collected })),
      };
    case "lane-reps":
      return {
        kpis, note: note(none, own, "Who worked which round."),
        columns: [c("lane", "Lane"), c("rep", "Rep"), c("n", "Invoices", "int"), c("sold", "Sold", "money"), c("collected", "Collected", "money")],
        rows: r.byLaneUser.map((x): Row => ({ lane: x.laneName, rep: x.userName, n: x.salesCount, sold: x.salesTotal, collected: x.collected })),
      };
    case "daily":
      return {
        kpis, note: note(none, own),
        columns: [c("date", "Day", "date"), c("n", "Invoices", "int"), c("sold", "Sold", "money"), c("collected", "Collected", "money")],
        rows: r.byDay.map((d): Row => ({ date: d.date, n: d.salesCount, sold: d.salesTotal, collected: d.collected })),
      };
    default:
      return {
        kpis, note: note(none, own),
        columns: [c("lane", "Lane", "text", { href: "_href" }), c("code", "Code", "mono"), c("n", "Invoices", "int"), c("sold", "Sold", "money"), c("collected", "Collected", "money"), c("due", "Unpaid", "money")],
        rows: r.byLane.map((l): Row => ({ lane: l.name, _href: `/lanes/${l.laneId}`, code: l.code, n: l.salesCount, sold: l.salesTotal, collected: l.collected, due: l.pending })),
      };
  }
}

export const LANE_REPORTS: ReportDef[] = [{
  slug: "lanes", title: "Lane / rep collection report", group: "lanes", module: "lane_reports", perm: "lanes.reports.own|lanes.reports.all", noLocation: true,
  defaultRange: "today", ranges: ["today", "yesterday", "week", "month", "quarter"],
  description: "Sales, collections, accounts and stops per lane, rep and customer.",
  links: [{ label: "Lanes", href: "/lanes" }],
  views: [
    { value: "routes", label: "Routes", hint: "Per lane" },
    { value: "collections", label: "Collections", hint: "Every payment taken" },
    { value: "accounts", label: "Accounts", hint: "Where the money went" },
    { value: "customers", label: "Customers", hint: "Per shop on the lanes" },
    { value: "reps", label: "Reps", hint: "Sold and collected" },
    { value: "lane-reps", label: "Lane × rep", hint: "Who worked which round" },
    { value: "daily", label: "Daily", hint: "Per day" },
  ],
  params: async (session) => {
    const lanes = await visibleReportLanes(session);
    const out = [{ key: "laneIds", label: "Lane", any: "All lanes", options: lanes.map((l) => ({ value: String(l.id), label: l.name })) }];
    if (ownOnly(session)) return out;
    const users = await laneReportUsers(session, lanes.map((l) => Number(l.id)));
    return users.length ? [...out, { key: "userId", label: "Rep", any: "All reps", options: users.map((u) => ({ value: String(u.id), label: u.name })) }] : out;
  },
  run,
}];
