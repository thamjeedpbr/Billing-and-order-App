import "server-only";
import { sql, type SQL } from "drizzle-orm";
import { getDb } from "@/lib/db/client";
import type { Session } from "@/lib/auth/session";
import type { ReportDef, ReportFilters, ReportResult, Row } from "@/lib/reports/types";
import { window, localDay, locScope, pick, optionRows, userName, n2 } from "@/lib/reports/sql";

/**
 * Expense reports (modules/reports.md §Expenses). An expense is a document of type 'expense' (services/expenses.ts):
 * status 'final' when booked, 'cancelled' when voided; `grand_total` is the amount inc tax, `paid_total` what has been
 * paid against it (on the spot or later). "For" is the user the money was spent on/by (`expense_for_user_id`),
 * falling back to whoever booked it when the report groups by user.
 */

const bidOf = (s: Session) => s.business!.id;
const MAX = 2000;

/** Final expenses inside the window and the user's locations. */
function docWhere(session: Session, f: ReportFilters): SQL {
  return sql`d.business_id = ${bidOf(session)} and d.type = 'expense' and d.status = 'final'
    and ${window(f, "d.doc_date")} and ${locScope(session, f, "d.location_id")}`;
}

/** Filters shared by both reports: category and paid/due. */
function paramWhere(f: ReportFilters): SQL {
  const cat = Number(f.params.category) || null;
  const status = f.params.status;
  return sql`${cat ? sql`and d.expense_category_id = ${cat}` : sql``}
    ${status === "paid" ? sql`and d.payment_status = 'paid'` : status === "due" ? sql`and d.payment_status <> 'paid'` : sql``}`;
}

const JOINS = sql`
  from documents d
  left join expense_categories ec on ec.id = d.expense_category_id
  left join users fu on fu.id = coalesce(d.expense_for_user_id, d.created_by)
  left join contacts c on c.id = d.contact_id
  left join locations l on l.id = d.location_id
  left join users u on u.id = d.created_by`;

// ---------------------------------------------------------------- expense list
async function expenses(session: Session, f: ReportFilters): Promise<ReportResult> {
  const db = await getDb();
  const rows = await db.execute<Row>(sql`
    select d.id, d.doc_date, coalesce(d.doc_no, '#' || d.id) as doc_no, '/expenses/' || d.id as _href,
      coalesce(ec.name, 'Uncategorised') as category,
      case when d.expense_for_user_id is null then null else ${userName("fu")} end as for_user,
      c.display_name as contact, '/contacts/' || c.id as _chref, l.name as location,
      d.grand_total, d.tax_amount, d.paid_total, (d.grand_total - d.paid_total) as due, d.payment_status,
      d.reference_no, d.notes, ${userName("u")} as by_user
    ${JOINS}
    where ${docWhere(session, f)} ${paramWhere(f)}
    order by d.doc_date desc, d.id desc limit ${MAX + 1}`);
  const truncated = rows.length > MAX; if (truncated) rows.length = MAX;
  const total = rows.reduce((a, r) => a + Number(r.grand_total), 0), paid = rows.reduce((a, r) => a + Number(r.paid_total), 0);
  return {
    columns: [
      { key: "doc_date", label: "Date", kind: "datetime" }, { key: "doc_no", label: "No", kind: "mono", href: "_href" }, { key: "category", label: "Category" },
      { key: "for_user", label: "For" }, { key: "contact", label: "Contact", href: "_chref" }, { key: "location", label: "Location" },
      { key: "grand_total", label: "Amount", kind: "money" }, { key: "tax_amount", label: "Tax", kind: "money" }, { key: "paid_total", label: "Paid", kind: "money" }, { key: "due", label: "Due", kind: "money" },
      { key: "payment_status", label: "Payment" }, { key: "reference_no", label: "Reference", kind: "mono" }, { key: "notes", label: "Notes" }, { key: "by_user", label: "By" },
    ],
    rows, truncated,
    kpis: [
      { label: "Expenses", value: String(rows.length), kind: "int" },
      { label: "Total", value: n2(total) },
      { label: "Paid", value: n2(paid), tone: "green" },
      { label: "Due", value: n2(total - paid), tone: total - paid > 0.005 ? "red" : "neutral" },
    ],
    note: "Booked (final) expenses in the window; cancelled ones are left out. Amount is inclusive of tax; Due = amount − what has been paid against it.",
  };
}

// ---------------------------------------------------------------- grouped
const GROUPS = {
  category: { label: "Category", key: sql`coalesce(ec.id, 0)`, name: sql`coalesce(ec.name, 'Uncategorised')`, col: "Category" },
  user:     { label: "User",     key: sql`coalesce(d.expense_for_user_id, d.created_by)`, name: sql`coalesce(${userName("fu")}, '—')`, col: "User" },
  location: { label: "Location", key: sql`coalesce(l.id, 0)`, name: sql`coalesce(l.name, '—')`, col: "Location" },
  day:      { label: "Day",      key: sql`null`, name: sql`null`, col: "Day" },
  month:    { label: "Month",    key: sql`null`, name: sql`null`, col: "Month" },
} as const;
type GroupKey = keyof typeof GROUPS;
const GROUP_KEYS = Object.keys(GROUPS) as GroupKey[];

function groupExprs(g: GroupKey, f: ReportFilters) {
  const G = GROUPS[g];
  if (g === "day") { const day = localDay(f, "d.doc_date"); return { ...G, key: day, name: day }; }
  if (g === "month") { const month = sql`to_char(d.doc_date at time zone ${f.tz}, 'YYYY-MM')`; return { ...G, key: month, name: month }; }
  return G;
}

async function expensesBy(session: Session, f: ReportFilters): Promise<ReportResult> {
  const db = await getDb();
  const g = pick(f.params.groupBy, GROUP_KEYS, "category");
  const G = groupExprs(g, f);
  const rows = await db.execute<Row>(sql`
    select ${G.key}::text as gkey, ${G.name} as name,
      count(*)::int as expenses, sum(d.grand_total) as amount, sum(d.tax_amount) as tax, sum(d.paid_total) as paid, sum(d.grand_total - d.paid_total) as due
    ${JOINS}
    where ${docWhere(session, f)} ${paramWhere(f)}
    group by 1, 2 order by ${g === "day" || g === "month" ? sql`gkey desc` : sql`amount desc`} limit ${MAX + 1}`);
  const truncated = rows.length > MAX; if (truncated) rows.length = MAX;
  const total = rows.reduce((a, r) => a + Number(r.amount), 0), paid = rows.reduce((a, r) => a + Number(r.paid), 0);
  return {
    columns: [
      { key: "name", label: G.col, kind: g === "day" ? "date" : g === "month" ? "mono" : "text" }, { key: "expenses", label: "Expenses", kind: "int" },
      { key: "amount", label: "Amount", kind: "money" }, { key: "tax", label: "Tax", kind: "money" }, { key: "paid", label: "Paid", kind: "money" }, { key: "due", label: "Due", kind: "money" },
    ],
    rows, truncated,
    kpis: [
      { label: "Expenses", value: String(rows.reduce((a, r) => a + Number(r.expenses), 0)), kind: "int" },
      { label: "Total", value: n2(total) },
      { label: "Paid", value: n2(paid), tone: "green" },
      { label: "Due", value: n2(total - paid), tone: total - paid > 0.005 ? "red" : "neutral" },
    ],
    note: g === "user" ? "An expense counts for the user it was booked for; when none was chosen, for whoever booked it." : "Booked (final) expenses in the window, inclusive of tax; Due = amount − paid.",
  };
}

const STATUS_PARAM = { key: "status", label: "Payment", options: [{ value: "paid", label: "Paid" }, { value: "due", label: "Due / partly paid" }], any: "Any payment status" };

export const EXPENSE_REPORTS: ReportDef[] = [
  { slug: "expenses", title: "Expense report", group: "expenses", description: "Every booked expense: category, who it was for, contact, amount, tax, paid and due.", perm: "report.expenses", defaultRange: "month",
    links: [{ label: "Expenses list", href: "/expenses" }],
    params: async (s) => [
      { key: "category", label: "Category", options: await optionRows(s, "expense_categories"), any: "All categories" },
      STATUS_PARAM,
    ], run: expenses },
  { slug: "expenses-by", title: "Expenses by category / user", group: "expenses", description: "Count, amount, tax, paid and due grouped by category, user, location, day or month.", perm: "report.expenses", defaultRange: "month",
    params: async (s) => [
      { key: "groupBy", label: "Group by", options: GROUP_KEYS.map((k) => ({ value: k, label: GROUPS[k].label })), default: "category" },
      { key: "category", label: "Category", options: await optionRows(s, "expense_categories"), any: "All categories" },
      STATUS_PARAM,
    ], run: expensesBy },
];
