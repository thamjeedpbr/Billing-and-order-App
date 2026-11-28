import "server-only";
import { sql, type SQL } from "drizzle-orm";
import { getDb } from "@/lib/db/client";
import type { Session } from "@/lib/auth/session";
import type { ReportDef, ReportFilters, ReportResult, Row, Column } from "@/lib/reports/types";
import { window, locScope, pick, n2 } from "@/lib/reports/sql";

/**
 * Contact reports (modules/reports.md §Contacts). Balances follow contact-insights `balanceSql` exactly so every
 * screen agrees with the statement: positive = a customer owes us / we owe a supplier; opening ± final documents ∓
 * payments. A "billed" purchase is one whose goods were received (status received / partially_received); a billed
 * sale is a final invoice. Ageing works from what is still open on each invoice (grand_total − paid_total), so an
 * advance held for the contact is not netted — the balance columns on the summary are.
 */

const bidOf = (s: Session) => s.business!.id;
const MAX = 2000;

/** Which documents count on each side — the same rules as contact-insights `balanceSql`. */
const SIDES = {
  customer: { billed: sql`d.type = 'sale' and d.status = 'final'`, credited: sql`d.type = 'sale_return' and d.status = 'final'`, kinds: sql`('customer', 'both')`, noun: "Customer", docNoun: "invoices" },
  supplier: { billed: sql`d.type = 'purchase' and d.status in ('received', 'partially_received')`, credited: sql`d.type = 'purchase_return' and d.status = 'final'`, kinds: sql`('supplier', 'both')`, noun: "Supplier", docNoun: "bills" },
} as const;
type Side = keyof typeof SIDES;

/** Opening balance as a signed receivable (+ they owe us, − we owe them). */
const OPENING = sql`(case when c.opening_balance_type = 'receivable' then c.opening_balance else -c.opening_balance end)`;

// ---------------------------------------------------------------- customer & supplier summary
async function customerSupplier(session: Session, f: ReportFilters): Promise<ReportResult> {
  const db = await getDb(); const bid = bidOf(session);
  const kind = pick(f.params.kind, ["all", "customer", "supplier"] as const, "all");
  const kindWhere: SQL = kind === "all" ? sql`true` : sql`c.kind in ${SIDES[kind].kinds}`;
  const rows = await db.execute<Row>(sql`
    with win_docs as (
      select d.contact_id,
        coalesce(sum(d.grand_total) filter (where ${SIDES.customer.billed}), 0) as sales,
        coalesce(sum(d.grand_total) filter (where ${SIDES.customer.credited}), 0) as sales_returns,
        coalesce(sum(d.grand_total) filter (where ${SIDES.supplier.billed}), 0) as purchases,
        coalesce(sum(d.grand_total) filter (where ${SIDES.supplier.credited}), 0) as purchase_returns
      from documents d
      where d.business_id = ${bid} and d.contact_id is not null and d.type in ('sale', 'sale_return', 'purchase', 'purchase_return') and d.status <> 'cancelled'
        and ${window(f, "d.doc_date")} and ${locScope(session, f, "d.location_id")}
      group by 1),
    win_pay as (
      select p.contact_id,
        coalesce(sum(p.amount) filter (where p.direction = 'in'), 0) as received,
        coalesce(sum(p.amount) filter (where p.direction = 'out'), 0) as paid
      from payments p
      where p.business_id = ${bid} and p.deleted_at is null and p.contact_id is not null and ${window(f, "p.paid_at")} and ${locScope(session, f, "p.location_id")}
      group by 1),
    all_docs as (
      select d.contact_id,
        coalesce(sum(case when ${SIDES.customer.billed} then d.grand_total when ${SIDES.customer.credited} then -d.grand_total else 0 end), 0) as cust_docs,
        coalesce(sum(case when ${SIDES.supplier.billed} then d.grand_total when ${SIDES.supplier.credited} then -d.grand_total else 0 end), 0) as supp_docs,
        max(d.doc_date) filter (where d.status <> 'cancelled') as last_doc
      from documents d
      where d.business_id = ${bid} and d.contact_id is not null and d.type in ('sale', 'sale_return', 'purchase', 'purchase_return')
      group by 1),
    all_pay as (
      select p.contact_id, coalesce(sum(case when p.direction = 'in' then p.amount else -p.amount end), 0) as net_in, max(p.paid_at) as last_pay
      from payments p where p.business_id = ${bid} and p.deleted_at is null and p.contact_id is not null
        -- paying an expense is not trade with the contact (as on the statement / balanceSql)
        and not exists (select 1 from payment_allocations ea join documents ed on ed.id = ea.document_id where ea.payment_id = p.id and ed.type = 'expense')
      group by 1),
    -- journal vouchers on each side (contact:<id>:c / :s — modules/accounting.md §Journal): customer side Dr raises what
    -- they owe, supplier side Cr raises what we owe
    all_jv as (
      select split_part(x.k, ':', 2)::bigint as contact_id,
        coalesce(sum(x.amt) filter (where split_part(x.k, ':', 3) = 'c'), 0) as cust_jv,
        coalesce(sum(-x.amt) filter (where split_part(x.k, ':', 3) = 's'), 0) as supp_jv
      from (select l.dr_key as k, l.amount as amt from journal_lines l join journals j on j.id = l.journal_id where j.business_id = ${bid} and j.cancelled_at is null and l.dr_key like 'contact:%'
            union all
            select l.cr_key, -l.amount from journal_lines l join journals j on j.id = l.journal_id where j.business_id = ${bid} and j.cancelled_at is null and l.cr_key like 'contact:%') x
      group by 1)
    select * from (
      select c.id, c.display_name as name, '/contacts/' || c.id as _href, c.kind, g.name as grp, c.mobile,
        coalesce(wd.sales, 0) as sales, coalesce(wd.sales_returns, 0) as sales_returns,
        coalesce(wd.purchases, 0) as purchases, coalesce(wd.purchase_returns, 0) as purchase_returns,
        coalesce(wp.received, 0) as received, coalesce(wp.paid, 0) as paid,
        ${OPENING} as opening,
        case when c.kind in ('customer', 'both') then ${OPENING} + coalesce(ad.cust_docs, 0) - coalesce(ap.net_in, 0) + coalesce(jv.cust_jv, 0) end as customer_due,
        case when c.kind in ('supplier', 'both') then -${OPENING} + coalesce(ad.supp_docs, 0) + coalesce(ap.net_in, 0) + coalesce(jv.supp_jv, 0) end as supplier_due,
        greatest(ad.last_doc, ap.last_pay) as last_activity,
        (wd.contact_id is not null or wp.contact_id is not null) as active
      from contacts c
      left join customer_groups g on g.id = c.customer_group_id
      left join win_docs wd on wd.contact_id = c.id
      left join win_pay wp on wp.contact_id = c.id
      left join all_docs ad on ad.contact_id = c.id
      left join all_pay ap on ap.contact_id = c.id
      left join all_jv jv on jv.contact_id = c.id
      where c.business_id = ${bid} and c.deleted_at is null and ${kindWhere}) x
    where x.active or abs(coalesce(x.customer_due, 0)) > 0.005 or abs(coalesce(x.supplier_due, 0)) > 0.005
    order by x.name limit ${MAX + 1}`);
  const truncated = rows.length > MAX; if (truncated) rows.length = MAX;
  const receivable = rows.reduce((a, r) => a + Math.max(Number(r.customer_due ?? 0), 0), 0);
  const payable = rows.reduce((a, r) => a + Math.max(Number(r.supplier_due ?? 0), 0), 0);
  const columns: Column[] = [
    { key: "name", label: "Contact", href: "_href" }, { key: "kind", label: "Kind" }, { key: "grp", label: "Group" }, { key: "mobile", label: "Mobile", kind: "mono" },
    { key: "sales", label: "Sales", kind: "money" }, { key: "sales_returns", label: "Sales returns", kind: "money" },
    { key: "purchases", label: "Purchases", kind: "money" }, { key: "purchase_returns", label: "Purchase returns", kind: "money" },
    { key: "received", label: "Received", kind: "money" }, { key: "paid", label: "Paid", kind: "money" },
    { key: "opening", label: "Opening balance", kind: "money" },
    { key: "customer_due", label: "Customer due", kind: "money" }, { key: "supplier_due", label: "Supplier due", kind: "money" },
    { key: "last_activity", label: "Last activity", kind: "datetime" },
  ];
  return {
    columns, rows, truncated,
    kpis: [
      { label: "Contacts", value: String(rows.length), kind: "int" },
      { label: "Total receivable", value: n2(receivable), tone: receivable > 0.005 ? "red" : "neutral", hint: "Customer dues (advances netted)" },
      { label: "Total payable", value: n2(payable), tone: payable > 0.005 ? "amber" : "neutral", hint: "Supplier dues (credits netted)" },
    ],
    note: "Sales, purchases, returns and money are for the window; opening balance and the due columns are as of now (a negative due is an advance / credit held). Contacts with no activity in the window and a zero balance are left out.",
  };
}

// ---------------------------------------------------------------- ageing (receivables / payables)
function ageing(side: Side) {
  return async (session: Session, f: ReportFilters): Promise<ReportResult> => {
    const db = await getDb(); const bid = bidOf(session); const S = SIDES[side];
    const basis = pick(f.params.basis, ["due", "invoice"] as const, "due");
    const docDay = sql`(d.doc_date at time zone ${f.tz})::date`;
    const ageFrom = basis === "due" ? sql`coalesce(d.due_date, ${docDay})` : docDay;
    const rows = await db.execute<Row>(sql`
      with open_docs as (
        select d.contact_id, d.grand_total - d.paid_total as due, ${docDay} as doc_day, ((now() at time zone ${f.tz})::date - ${ageFrom}) as age
        from documents d
        where d.business_id = ${bid} and ${S.billed} and d.grand_total - d.paid_total > 0.005 and ${locScope(session, f, "d.location_id")})
      select c.id, c.display_name as name, '/contacts/' || c.id as _href, g.name as grp, c.mobile,
        count(*)::int as docs, min(o.doc_day)::text as oldest,
        coalesce(sum(o.due) filter (where o.age < 0), 0) as not_due,
        coalesce(sum(o.due) filter (where o.age between 0 and 30), 0) as b0,
        coalesce(sum(o.due) filter (where o.age between 31 and 60), 0) as b1,
        coalesce(sum(o.due) filter (where o.age between 61 and 90), 0) as b2,
        coalesce(sum(o.due) filter (where o.age > 90), 0) as b3,
        sum(o.due) as total
      from open_docs o
      join contacts c on c.id = o.contact_id
      left join customer_groups g on g.id = c.customer_group_id
      group by c.id, c.display_name, g.name, c.mobile
      order by total desc, c.display_name limit ${MAX + 1}`);
    const truncated = rows.length > MAX; if (truncated) rows.length = MAX;
    const sum = (k: string) => rows.reduce((a, r) => a + Number(r[k] ?? 0), 0);
    const t = { not_due: sum("not_due"), b0: sum("b0"), b1: sum("b1"), b2: sum("b2"), b3: sum("b3"), total: sum("total"), docs: sum("docs") };
    const columns: Column[] = [
      { key: "name", label: S.noun, href: "_href" },
      ...(side === "customer" ? [{ key: "grp", label: "Group" } as Column] : []),
      { key: "mobile", label: "Mobile", kind: "mono" },
      { key: "docs", label: `Open ${S.docNoun}`, kind: "int" }, { key: "oldest", label: "Oldest", kind: "date" },
      { key: "not_due", label: "Not yet due", kind: "money" }, { key: "b0", label: "0–30 days", kind: "money" }, { key: "b1", label: "31–60 days", kind: "money" },
      { key: "b2", label: "61–90 days", kind: "money" }, { key: "b3", label: "Over 90 days", kind: "money" }, { key: "total", label: "Total open", kind: "money" },
    ];
    return {
      columns, rows, truncated,
      totals: { name: "Total", docs: String(t.docs), not_due: n2(t.not_due), b0: n2(t.b0), b1: n2(t.b1), b2: n2(t.b2), b3: n2(t.b3), total: n2(t.total) },
      kpis: [
        { label: `${S.noun}s`, value: String(rows.length), kind: "int" },
        { label: "Total open", value: n2(t.total), tone: t.total > 0.005 ? (side === "customer" ? "red" : "amber") : "neutral" },
        { label: "Not yet due", value: n2(t.not_due) },
        { label: "0–30", value: n2(t.b0) }, { label: "31–60", value: n2(t.b1) }, { label: "61–90", value: n2(t.b2) },
        { label: "Over 90", value: n2(t.b3), tone: t.b3 > 0.005 ? "red" : "neutral" },
      ],
      note: `${side === "customer" ? "Final invoices" : "Received purchase bills"} still open (total − allocated payments), aged by ${basis === "due" ? "due date (invoice date when none)" : `${side === "customer" ? "invoice" : "bill"} date`} as of today. Advances / credits held for the contact are not netted here — see the ${side === "customer" ? "customer" : "supplier"} summary for the net balance.`,
    };
  };
}

const basisParam = { key: "basis", label: "Age from", options: [{ value: "due", label: "Due date" }, { value: "invoice", label: "Invoice date" }], default: "due" };

export const CONTACT_REPORTS: ReportDef[] = [
  { slug: "customer-supplier", title: "Customer & supplier summary", group: "contacts", description: "Per contact: sales, purchases, returns and money in the window, opening balance and what is due now.", perm: "report.contacts", defaultRange: "month",
    links: [{ label: "Customers", href: "/contacts/customers", perm: "contact.customer.view_all" }, { label: "Suppliers", href: "/contacts/suppliers", perm: "contact.supplier.view_all" }],
    params: async () => [{ key: "kind", label: "Kind", options: [{ value: "all", label: "Customers & suppliers" }, { value: "customer", label: "Customers" }, { value: "supplier", label: "Suppliers" }], default: "all" }],
    run: customerSupplier },
  { slug: "receivables-ageing", title: "Receivables ageing", group: "contacts", description: "What customers owe on open invoices, bucketed by how old it is: not yet due, 0–30, 31–60, 61–90 and over 90 days.", perm: "report.ageing_receivable", dated: false,
    links: [{ label: "Customers with dues", href: "/contacts/customers?due=due", perm: "contact.customer.view_all" }],
    params: async () => [basisParam], run: ageing("customer") },
  { slug: "payables-ageing", title: "Payables ageing", group: "contacts", description: "What we owe suppliers on received bills, bucketed by age: not yet due, 0–30, 31–60, 61–90 and over 90 days.", perm: "report.ageing_payable", dated: false,
    links: [{ label: "Suppliers with dues", href: "/contacts/suppliers?due=due", perm: "contact.supplier.view_all" }],
    params: async () => [{ ...basisParam, options: [{ value: "due", label: "Due date" }, { value: "invoice", label: "Bill date" }] }], run: ageing("supplier") },
];
