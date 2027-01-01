import "server-only";
import { sql, type SQL } from "drizzle-orm";
import { getDb } from "@/lib/db/client";
import type { Session } from "@/lib/auth/session";
import type { ReportDef, ReportFilters, ReportResult, Row } from "@/lib/reports/types";
import { window, locScope, pick, optionRows, userName, n2, accountScope, capRows, dayClock, dayBegins } from "@/lib/reports/sql";

/**
 * Payments & accounts reports (modules/reports.md §Payments, modules/payments.md). Everything reads the `payments`
 * table (never a soft-deleted row): direction in/out, `is_refund`, `is_change_return`, the method and account, the
 * register it was taken on and the documents it was allocated to. Account books follow account-statement.ts: an
 * account's opening balance is `payment_accounts.opening_balance` plus every payment before the window, and the
 * running balance moves by paid_at then id. Account books, cash flow and held balances are not per location, so
 * they hide the location select; the rest scope by `payments.location_id`.
 */

const bidOf = (s: Session) => s.business!.id;
const MAX = 2000;

/** Every live payment of the business inside the window (and the user's locations unless `noLoc`). */
function payWhere(session: Session, f: ReportFilters, noLoc = false): SQL {
  return sql`p.business_id = ${bidOf(session)} and p.deleted_at is null and ${window(f, "p.paid_at")} ${noLoc ? sql`` : sql`and ${locScope(session, f, "p.location_id")}`}`;
}
/** `p.paid_at` strictly before the window start (nothing when the range is open on the left). */
const beforeWindow = (f: ReportFilters) => (f.from ? sql`p.paid_at < ${dayBegins(f, sql`${f.from}::date`)}` : sql`false`);

/** Joins every payment line report shares: contact, method, account, who took it, first allocated document's type. */
const PAY_JOINS = sql`
  from payments p
  left join contacts c on c.id = p.contact_id
  left join payment_methods pm on pm.id = p.payment_method_id
  left join payment_accounts pa on pa.id = p.account_id
  left join users u on u.id = p.created_by
  left join lateral (select d.type from payment_allocations al join documents d on d.id = al.document_id where al.payment_id = p.id order by al.document_id limit 1) dt on true`;
const DOCS = sql`(select string_agg(coalesce(d.doc_no, '#' || d.id), ', ' order by d.id) from payment_allocations al join documents d on d.id = al.document_id where al.payment_id = p.id)`;
const KIND = sql`case when p.is_refund then 'Refund' when p.is_change_return then 'Change' when p.direction = 'in' then 'Received' else 'Paid' end`;
// a payment with no contact: a staff member / chart ledger named by the Money window (modules/accounting.md), a transfer, an expense
const PARTICULARS = sql`coalesce(c.display_name,
    (select trim(su.first_name || ' ' || coalesce(su.last_name, '')) || ' (staff)' from users su where p.ledger_key = 'staff:' || su.id),
    (select lg.name from ledgers lg where p.ledger_key = 'ledger:' || lg.id),
    case when dt.type = 'expense' then 'Expense' when p.transfer_id is not null then (case when p.direction = 'in' then 'Transfer in' else 'Transfer out' end)
         when p.direction = 'in' then 'Deposit / money in' else 'Withdrawal / money out' end)
  || case when p.is_refund then ' (refund)' when p.is_change_return then ' (change returned)' else '' end`;
/** A receipt that is real collection: money in that is neither a refund we received nor change. */
const COLLECTED = sql`p.direction = 'in' and not p.is_refund and not p.is_change_return`;
const NET_IN = sql`(case when p.direction = 'in' then p.amount else -p.amount end)`;
const IN_AMT = sql`case when p.direction = 'in' then p.amount end`;
const OUT_AMT = sql`case when p.direction = 'out' then p.amount end`;

const sumOf = (rows: Row[], k: string) => rows.reduce((a, r) => a + Number(r[k] ?? 0), 0);

// ---------------------------------------------------------------- payment list
async function paymentsList(session: Session, f: ReportFilters): Promise<ReportResult> {
  const dir = pick(f.params.direction, ["any", "in", "out"] as const, "any");
  const method = Number(f.params.method) || null, account = Number(f.params.account) || null;
  const { rows, all, truncated, whole } = await capRows(f, sql`
    select p.id, p.paid_at, coalesce(c.display_name, case when dt.type = 'expense' then 'Expense' else '—' end) as contact, '/contacts/' || c.id as _chref,
      ${KIND} as kind, pm.name as method, pa.name as account, p.amount, p.reference_no, ${DOCS} as against,
      ${userName("u")} as taken_by, case when p.cash_register_id is not null then '#' || p.cash_register_id end as register, p.note, p.direction
    ${PAY_JOINS}
    where ${payWhere(session, f)}
      ${dir === "any" ? sql`` : sql`and p.direction = ${dir}`}
      ${method ? sql`and p.payment_method_id = ${method}` : sql``}
      ${account ? sql`and p.account_id = ${account}` : sql``}
    order by p.paid_at desc, p.id desc`, MAX, ["amount", "direction"]);
  const received = all.filter((r) => r.direction === "in").reduce((a, r) => a + Number(r.amount), 0);
  const paid = all.filter((r) => r.direction === "out").reduce((a, r) => a + Number(r.amount), 0);
  return {
    columns: [
      { key: "paid_at", label: "Paid at", kind: "datetime" }, { key: "contact", label: "Contact", href: "_chref" }, { key: "kind", label: "Kind" },
      { key: "method", label: "Method" }, { key: "account", label: "Account" }, { key: "amount", label: "Amount", kind: "money" },
      { key: "reference_no", label: "Reference", kind: "mono" }, { key: "against", label: "Against", kind: "mono" }, { key: "taken_by", label: "Taken by" },
      { key: "register", label: "Register", kind: "mono" }, { key: "note", label: "Note" },
    ],
    rows, truncated, whole,
    kpis: [
      { label: "Payments", value: String(all.length), kind: "int" },
      { label: "Received", value: n2(received), tone: "green" },
      { label: "Paid", value: n2(paid), tone: "red" },
      { label: "Net", value: n2(received - paid), tone: received - paid >= 0 ? "green" : "red" },
    ],
    note: "Every payment in the window. Received = all money in (including refunds suppliers gave back); Paid = all money out (supplier payments, expenses, refunds and change). \"Against\" lists the bills it was set off against; blank means an advance, deposit or transfer.",
  };
}

// ---------------------------------------------------------------- day book
async function dayBook(session: Session, f: ReportFilters): Promise<ReportResult> {
  const { rows, all, truncated, whole } = await capRows(f, sql`
    select p.id, p.paid_at, ${PARTICULARS} as particulars, '/contacts/' || c.id as _href,
      case when p.is_refund then 'Refund' when p.is_change_return then 'Change' when dt.type = 'expense' then 'Expense' when p.direction = 'in' then 'Receipt' else 'Payment' end as kind,
      ${DOCS} as docs, pm.name as method, pa.name as account, p.reference_no,
      ${IN_AMT} as receipt, ${OUT_AMT} as payment, ${userName("u")} as by_user
    ${PAY_JOINS}
    where ${payWhere(session, f)}
    order by p.paid_at, p.id`, MAX, ["receipt", "payment"]);
  const receipts = sumOf(all, "receipt"), payments = sumOf(all, "payment");
  return {
    columns: [
      { key: "paid_at", label: "Time", kind: "datetime" }, { key: "particulars", label: "Particulars", href: "_href" }, { key: "kind", label: "Kind" },
      { key: "docs", label: "Bills", kind: "mono" }, { key: "method", label: "Method" }, { key: "account", label: "Account" }, { key: "reference_no", label: "Reference", kind: "mono" },
      { key: "receipt", label: "Receipt", kind: "money" }, { key: "payment", label: "Payment", kind: "money" }, { key: "by_user", label: "By" },
    ],
    rows, truncated, whole,
    kpis: [
      { label: "Entries", value: String(all.length), kind: "int" },
      { label: "Receipts", value: n2(receipts), tone: "green" },
      { label: "Payments", value: n2(payments), tone: "red" },
      { label: "Net flow", value: n2(receipts - payments), tone: receipts - payments >= 0 ? "green" : "red" },
    ],
    note: "Every receipt and payment in the window in time order, across all accounts and methods. Refunds and change returned are payments; a supplier's refund to us is a receipt.",
  };
}

// ---------------------------------------------------------------- account book (all accounts / one account's statement)
async function accountBook(session: Session, f: ReportFilters): Promise<ReportResult> {
  const db = await getDb(); const bid = bidOf(session);
  const account = Number(f.params.account) || null;
  if (!account) {
    const rows = await db.execute<Row>(sql`
      select pa.id, pa.name as account, '/payments/accounts/' || pa.id as _href, at.name as type, pa.is_closed,
        pa.opening_balance + coalesce(pre.net, 0) as opening, coalesce(w.inflow, 0) as inflow, coalesce(w.outflow, 0) as outflow,
        pa.opening_balance + coalesce(pre.net, 0) + coalesce(w.inflow, 0) - coalesce(w.outflow, 0) as closing
      from payment_accounts pa
      left join account_types at on at.id = pa.account_type_id
      left join lateral (select sum(${NET_IN}) as net from payments p where p.account_id = pa.id and p.deleted_at is null and ${beforeWindow(f)}) pre on true
      left join lateral (select sum(${IN_AMT}) as inflow, sum(${OUT_AMT}) as outflow from payments p where p.account_id = pa.id and p.deleted_at is null and ${window(f, "p.paid_at")}) w on true
      where pa.business_id = ${bid} and pa.deleted_at is null and ${accountScope(session, "pa.location_id")}
      order by pa.is_closed, pa.name`);
    for (const r of rows) if (r.is_closed) r.type = `${r.type ?? ""} (closed)`.trim();
    const opening = sumOf(rows, "opening"), inflow = sumOf(rows, "inflow"), outflow = sumOf(rows, "outflow");
    return {
      columns: [
        { key: "account", label: "Account", href: "_href" }, { key: "type", label: "Type" },
        { key: "opening", label: "Opening", kind: "money" }, { key: "inflow", label: "Money in", kind: "money" }, { key: "outflow", label: "Money out", kind: "money" }, { key: "closing", label: "Closing", kind: "money" },
      ],
      rows,
      kpis: [
        { label: "Opening", value: n2(opening) }, { label: "Money in", value: n2(inflow), tone: "green" }, { label: "Money out", value: n2(outflow), tone: "red" },
        { label: "Closing", value: n2(opening + inflow - outflow), tone: "blue" },
      ],
      note: `Per account: opening = the account's opening balance plus every payment before ${f.from || "the start"}; closing = opening + in − out. Pick an account for its statement with a running balance — the cash book and bank book are this report filtered to that account.`,
    };
  }
  const [acc] = await db.execute<{ name: string; type: string | null; opening: string }>(sql`
    select pa.name, at.name as type,
      pa.opening_balance + coalesce((select sum(${NET_IN}) from payments p where p.account_id = pa.id and p.deleted_at is null and ${beforeWindow(f)}), 0) as opening
    from payment_accounts pa left join account_types at on at.id = pa.account_type_id
    where pa.id = ${account} and pa.business_id = ${bid} and pa.deleted_at is null and ${accountScope(session, "pa.location_id")}`);
  if (!acc) return { columns: [{ key: "particulars", label: "Particulars" }], rows: [], note: "Account not found." };
  const opening = Number(acc.opening);
  const { rows, truncated, whole } = await capRows(f, sql`
    select p.id, p.paid_at, ${PARTICULARS} as particulars, '/contacts/' || c.id as _href, ${DOCS} as docs, pm.name as method, p.reference_no,
      ${IN_AMT} as inflow, ${OUT_AMT} as outflow,
      ${opening} + sum(${NET_IN}) over (order by p.paid_at, p.id rows between unbounded preceding and current row) as balance, ${userName("u")} as by_user
    ${PAY_JOINS}
    where ${payWhere(session, f, true)} and p.account_id = ${account}
    order by p.paid_at, p.id`, MAX, ["inflow", "outflow"]);
  const [tot] = await db.execute<{ inflow: string; outflow: string }>(sql`
    select coalesce(sum(${IN_AMT}), 0) as inflow, coalesce(sum(${OUT_AMT}), 0) as outflow from payments p where ${payWhere(session, f, true)} and p.account_id = ${account}`);
  const inflow = Number(tot?.inflow ?? 0), outflow = Number(tot?.outflow ?? 0), closing = opening + inflow - outflow;
  const openingRow: Row = { id: 0, paid_at: f.from ? `${f.from}T00:00:00` : null, particulars: "Opening balance", balance: n2(opening) };
  return {
    columns: [
      { key: "paid_at", label: "Date", kind: "datetime" }, { key: "particulars", label: "Particulars", href: "_href" }, { key: "docs", label: "Bills", kind: "mono" },
      { key: "method", label: "Method" }, { key: "reference_no", label: "Reference", kind: "mono" },
      { key: "inflow", label: "Money in", kind: "money" }, { key: "outflow", label: "Money out", kind: "money" }, { key: "balance", label: "Balance", kind: "money", noTotal: true }, { key: "by_user", label: "By" },
    ],
    rows: [openingRow, ...rows], truncated, whole,
    totals: { particulars: "Closing balance", inflow: n2(inflow), outflow: n2(outflow), balance: n2(closing) },
    kpis: [
      { label: "Opening", value: n2(opening) }, { label: "Money in", value: n2(inflow), tone: "green" }, { label: "Money out", value: n2(outflow), tone: "red" },
      { label: "Closing", value: n2(closing), tone: "blue" },
    ],
    note: `${acc.name}${acc.type ? ` (${acc.type})` : ""}: every payment on the account in time order with the running balance. Opening = the account's opening balance plus all payments before ${f.from || "the start"}.${truncated ? " Only the first 2,000 lines are shown; the closing balance is still for the whole window." : ""}`,
  };
}

// ---------------------------------------------------------------- cash flow
async function cashFlow(session: Session, f: ReportFilters): Promise<ReportResult> {
  const db = await getDb(); const bid = bidOf(session);
  const period = pick(f.params.period, ["day", "week", "month"] as const, "day");
  const account = Number(f.params.account) || null;
  // only the accounts this user's reports cover (shared ones and their shops'), one of them when picked
  const mine = sql`p.account_id in (select pa.id from payment_accounts pa where pa.business_id = ${bid} and ${accountScope(session, "pa.location_id")})`;
  const accWhere = account ? sql`and p.account_id = ${account} and ${mine}` : sql`and ${mine}`;
  const rows = await db.execute<Row>(sql`
    with opening as (
      select (select coalesce(sum(pa.opening_balance), 0) from payment_accounts pa where pa.business_id = ${bid} and pa.deleted_at is null and ${accountScope(session, "pa.location_id")} ${account ? sql`and pa.id = ${account}` : sql``})
           + (select coalesce(sum(${NET_IN}), 0) from payments p where p.business_id = ${bid} and p.deleted_at is null and ${beforeWindow(f)} ${accWhere}) as bal),
    per as (
      select date_trunc(${period}, ${dayClock(f, "p.paid_at")})::date as period,
        coalesce(sum(${IN_AMT}), 0) as inflow, coalesce(sum(${OUT_AMT}), 0) as outflow
      from payments p where ${payWhere(session, f, true)} ${accWhere}
      group by 1)
    select per.period::text as period, per.inflow, per.outflow, per.inflow - per.outflow as net,
      (select bal from opening) + sum(per.inflow - per.outflow) over (order by per.period rows between unbounded preceding and current row) as closing,
      (select bal from opening) as opening
    from per order by per.period`);
  const inflow = sumOf(rows, "inflow"), outflow = sumOf(rows, "outflow");
  const opening = rows.length ? Number(rows[0]!.opening) : null;
  const closing = rows.length ? Number(rows[rows.length - 1]!.closing) : opening;
  return {
    columns: [
      { key: "period", label: period === "day" ? "Day" : period === "week" ? "Week of" : "Month of", kind: "date" },
      { key: "inflow", label: "Money in", kind: "money" }, { key: "outflow", label: "Money out", kind: "money" }, { key: "net", label: "Net", kind: "money" },
      { key: "closing", label: "Closing balance", kind: "money", noTotal: true },
    ],
    rows,
    kpis: [
      ...(opening != null ? [{ label: "Opening", value: n2(opening) }] : []),
      { label: "Money in", value: n2(inflow), tone: "green" as const }, { label: "Money out", value: n2(outflow), tone: "red" as const },
      { label: "Net", value: n2(inflow - outflow), tone: inflow - outflow >= 0 ? ("green" as const) : ("red" as const) },
      ...(closing != null ? [{ label: "Closing", value: n2(closing), tone: "blue" as const }] : []),
    ],
    note: `Per ${period}${account ? " for the chosen account" : " across every account"}: money in, money out and the balance after each period. Opening = ${account ? "the account's" : "the sum of every account's"} opening balance plus all payments before ${f.from || "the start"}. Weeks start on Monday; periods with no payments are not listed.`,
  };
}

// ---------------------------------------------------------------- collection by method
async function collectionByMethod(session: Session, f: ReportFilters): Promise<ReportResult> {
  const db = await getDb();
  const rows = await db.execute<Row>(sql`
    select pm.name as method, count(*)::int as payments,
      coalesce(sum(p.amount) filter (where ${COLLECTED}), 0) as received,
      coalesce(sum(p.amount) filter (where p.direction = 'out' and (p.is_refund or p.is_change_return)), 0) as refunded,
      coalesce(sum(p.amount) filter (where p.direction = 'out' and not p.is_refund and not p.is_change_return), 0) as paid,
      coalesce(sum(p.amount) filter (where p.direction = 'in' and (p.is_refund or p.is_change_return)), 0) as refunds_in,
      coalesce(sum(${NET_IN}), 0) as net
    from payments p join payment_methods pm on pm.id = p.payment_method_id
    where ${payWhere(session, f)}
    group by pm.id, pm.name, pm.sort_order order by received desc, pm.sort_order`);
  return {
    columns: [
      { key: "method", label: "Method" }, { key: "payments", label: "Payments", kind: "int" }, { key: "received", label: "Received", kind: "money" },
      { key: "refunded", label: "Refunds & change", kind: "money" }, { key: "paid", label: "Paid out", kind: "money" }, { key: "refunds_in", label: "Refunds in", kind: "money" }, { key: "net", label: "Net", kind: "money" },
    ],
    rows,
    kpis: [
      { label: "Received", value: n2(sumOf(rows, "received")), tone: "green" }, { label: "Refunds & change", value: n2(sumOf(rows, "refunded")), tone: "amber" },
      { label: "Paid out", value: n2(sumOf(rows, "paid")), tone: "red" }, { label: "Net", value: n2(sumOf(rows, "net")) },
    ],
    note: "Per payment method: money collected, refunds and change given back, supplier / expense payments, refunds suppliers gave us, and the net. Net = all money in − all money out.",
  };
}

// ---------------------------------------------------------------- held balances (advances / credits)
async function heldBalances(session: Session, f: ReportFilters): Promise<ReportResult> {
  const bid = bidOf(session);
  const { rows, all, truncated, whole } = await capRows(f, sql`
    select x.id, x.name, x._href, x.kind, x.mobile, v.side, -v.bal as held, x.last_payment
    from (
      select c.id, c.display_name as name, '/contacts/' || c.id as _href, c.kind, c.mobile,
        (case when c.opening_balance_type = 'receivable' then c.opening_balance else -c.opening_balance end) as ob,
        coalesce((select sum(case when d.type = 'sale' and d.status = 'final' then d.grand_total when d.type = 'sale_return' and d.status = 'final' then -d.grand_total else 0 end)
                  from documents d where d.contact_id = c.id and d.type in ('sale', 'sale_return')), 0) as cust_docs,
        coalesce((select sum(case when d.type = 'purchase' and d.status in ('received', 'partially_received') then d.grand_total when d.type = 'purchase_return' and d.status = 'final' then -d.grand_total else 0 end)
                  from documents d where d.contact_id = c.id and d.type in ('purchase', 'purchase_return')), 0) as supp_docs,
        coalesce((select sum(${NET_IN}) from payments p where p.contact_id = c.id and p.deleted_at is null), 0) as net_in,
        (select max(p.paid_at) from payments p where p.contact_id = c.id and p.deleted_at is null) as last_payment
      from contacts c where c.business_id = ${bid} and c.deleted_at is null) x
    cross join lateral (values
      ('Customer advance', case when x.kind in ('customer', 'both') then x.ob + x.cust_docs - x.net_in end),
      ('Supplier credit', case when x.kind in ('supplier', 'both') then -x.ob + x.supp_docs + x.net_in end)) v(side, bal)
    where v.bal < -0.005
    order by v.bal, x.name`, MAX, ["held", "side"]);
  const adv = all.filter((r) => r.side === "Customer advance").reduce((a, r) => a + Number(r.held), 0);
  const cred = all.filter((r) => r.side === "Supplier credit").reduce((a, r) => a + Number(r.held), 0);
  return {
    columns: [
      { key: "name", label: "Contact", href: "_href" }, { key: "kind", label: "Kind" }, { key: "side", label: "Held as" },
      { key: "held", label: "Held", kind: "money" }, { key: "last_payment", label: "Last payment", kind: "datetime" }, { key: "mobile", label: "Mobile", kind: "mono" },
    ],
    rows, truncated, whole,
    kpis: [
      { label: "Contacts", value: String(all.length), kind: "int" },
      { label: "Customer advances", value: n2(adv), tone: "amber", hint: "Money we hold for customers" },
      { label: "Supplier credits", value: n2(cred), tone: "blue", hint: "Money suppliers hold for us" },
    ],
    note: "Contacts whose balance is on the other side: a customer who has paid more than they were billed (advance, unapplied credit note or an opening balance in their favour), or a supplier we have paid more than they billed. The same rules as the contact statement.",
  };
}

// ---------------------------------------------------------------- unlinked payments
async function unlinkedPayments(session: Session, f: ReportFilters): Promise<ReportResult> {
  const { rows, all, truncated, whole } = await capRows(f, sql`
    select p.id, p.paid_at, coalesce(c.display_name, '—') as contact, '/contacts/' || c.id as _chref, c.kind,
      case when p.direction = 'in' then 'Received' else 'Paid' end as direction, pm.name as method, pa.name as account, p.amount, p.reference_no, ${userName("u")} as by_user, p.note, p.direction as dir
    ${PAY_JOINS}
    where ${payWhere(session, f)} and not p.is_refund and not p.is_change_return
      and not exists (select 1 from payment_allocations al where al.payment_id = p.id)
    order by p.paid_at desc, p.id desc`, MAX, ["amount", "dir"]);
  const inAmt = all.filter((r) => r.dir === "in").reduce((a, r) => a + Number(r.amount), 0);
  const outAmt = all.filter((r) => r.dir === "out").reduce((a, r) => a + Number(r.amount), 0);
  return {
    columns: [
      { key: "paid_at", label: "Paid at", kind: "datetime" }, { key: "contact", label: "Contact", href: "_chref" }, { key: "kind", label: "Kind" }, { key: "direction", label: "Direction" },
      { key: "method", label: "Method" }, { key: "account", label: "Account" }, { key: "amount", label: "Amount", kind: "money" },
      { key: "reference_no", label: "Reference", kind: "mono" }, { key: "by_user", label: "By" }, { key: "note", label: "Note" },
    ],
    rows, truncated, whole,
    kpis: [
      { label: "Payments", value: String(all.length), kind: "int" },
      { label: "Received, unlinked", value: n2(inAmt), tone: "amber", hint: "Customer advances / deposits" },
      { label: "Paid, unlinked", value: n2(outAmt), tone: "amber", hint: "Supplier advances / withdrawals" },
    ],
    note: "Payments in the window not set off against any bill (refunds and change excluded): advances taken or given, deposits, withdrawals and transfers. Apply an advance from the contact's page to link it.",
  };
}

// ---------------------------------------------------------------- cash registers
async function registers(session: Session, f: ReportFilters): Promise<ReportResult> {
  const bid = bidOf(session);
  const { rows, all, truncated, whole } = await capRows(f, sql`
    select r.id, r.opened_at, r.closed_at, ${userName("u")} as cashier, l.name as location, r.status, r.opening_amount,
      coalesce(t.cash_in, 0) as cash_in, coalesce(t.other_in, 0) as other_in, coalesce(t.refunds_out, 0) as refunds_out,
      case when r.status = 'closed' then r.expected_amount else r.opening_amount + coalesce(t.cash_in, 0) - coalesce(t.cash_out, 0) end as expected,
      r.closing_amount,
      case when r.closing_amount is not null then r.closing_amount - case when r.status = 'closed' then r.expected_amount else r.opening_amount + coalesce(t.cash_in, 0) - coalesce(t.cash_out, 0) end end as variance,
      r.closing_note
    from cash_registers r
    join users u on u.id = r.user_id
    join locations l on l.id = r.location_id
    left join lateral (
      select sum(p.amount) filter (where ${COLLECTED} and pm.is_cash) as cash_in,
        sum(p.amount) filter (where ${COLLECTED} and not pm.is_cash) as other_in,
        sum(p.amount) filter (where p.direction = 'out' or p.is_refund or p.is_change_return) as refunds_out,
        sum(p.amount) filter (where (p.direction = 'out' or p.is_refund or p.is_change_return) and pm.is_cash) as cash_out
      from payments p join payment_methods pm on pm.id = p.payment_method_id
      where p.cash_register_id = r.id and p.deleted_at is null) t on true
    where r.business_id = ${bid} and ${window(f, "r.opened_at")} and ${locScope(session, f, "r.location_id")}
    order by r.opened_at desc`, MAX, ["cash_in", "other_in", "refunds_out", "variance", "status"]);
  const variance = sumOf(all, "variance"), cash = sumOf(all, "cash_in");
  return {
    columns: [
      { key: "opened_at", label: "Opened", kind: "datetime" }, { key: "closed_at", label: "Closed", kind: "datetime" }, { key: "cashier", label: "Cashier" }, { key: "location", label: "Location" }, { key: "status", label: "Status" },
      { key: "opening_amount", label: "Opening float", kind: "money", noTotal: true }, { key: "cash_in", label: "Cash in", kind: "money" }, { key: "other_in", label: "Other methods", kind: "money" }, { key: "refunds_out", label: "Refunds & change", kind: "money" },
      { key: "expected", label: "Expected cash", kind: "money", noTotal: true }, { key: "closing_amount", label: "Counted", kind: "money", noTotal: true }, { key: "variance", label: "Variance", kind: "money" }, { key: "closing_note", label: "Note" },
    ],
    rows, truncated, whole,
    kpis: [
      { label: "Registers", value: String(all.length), kind: "int" },
      { label: "Open", value: String(all.filter((r) => r.status === "open").length), kind: "int" },
      { label: "Cash collected", value: n2(cash), tone: "green" },
      { label: "Total variance", value: n2(variance), tone: Math.abs(variance) > 0.005 ? "red" : "green", hint: "Counted − expected, closed registers" },
    ],
    note: "Registers opened in the window. Expected cash = opening float + cash receipts − cash refunds and change (frozen at close; live while open). Variance = counted − expected. Card, UPI and other methods are shown for the session but do not sit in the drawer.",
  };
}

const accountParam = async (s: Session) => ({ key: "account", label: "Account", options: await optionRows(s, "payment_accounts"), any: "All accounts" });

export const PAYMENT_REPORTS: ReportDef[] = [
  { slug: "payments", title: "Payments", group: "payments", description: "Every receipt and payment: contact, method, account, amount, the bills it settled, who took it and the register.", perm: "report.payments", defaultRange: "month",
    params: async (s) => [
      { key: "direction", label: "Direction", options: [{ value: "in", label: "Received" }, { value: "out", label: "Paid" }], any: "Received & paid" },
      { key: "method", label: "Method", options: await optionRows(s, "payment_methods"), any: "All methods" },
      await accountParam(s),
    ], run: paymentsList },
  { slug: "daily-money", href: "/reports/daily-money", title: "Daily money report", group: "payments", description: "Each branch's accounts on a day: opening, received, paid out, moved and closing, with the start, close and verify steps.", perm: "account.day_view|account.day_count|account.day_verify" },
  { slug: "day-book", title: "Day book", group: "payments", description: "Every receipt and payment in time order with the net flow — the day's cash movement at a glance.", perm: "report.day_book", defaultRange: "today", run: dayBook },
  { slug: "account-book", title: "Cash & bank book", group: "payments", description: "Per account: opening, money in, money out and closing; pick an account for its statement with a running balance.", perm: "report.cash_book", defaultRange: "month", noLocation: true,
    links: [{ label: "Payment accounts", href: "/payments/accounts", perm: "account.view" }],
    params: async (s) => [await accountParam(s)], run: accountBook },
  { slug: "cash-flow", title: "Cash flow", group: "payments", description: "Money in, money out, net and the running balance per day, week or month, across every account or one.", perm: "report.cash_flow", defaultRange: "month", noLocation: true,
    links: [{ label: "Payment accounts", href: "/payments/accounts", perm: "account.view" }],
    params: async (s) => [
      { key: "period", label: "Per", options: [{ value: "day", label: "Day" }, { value: "week", label: "Week" }, { value: "month", label: "Month" }], default: "day" },
      await accountParam(s),
    ], run: cashFlow },
  { slug: "collection-by-method", title: "Collection by method", group: "payments", description: "Per payment method: money received, refunds and change, paid out and the net.", perm: "report.payments", defaultRange: "month", run: collectionByMethod },
  { slug: "held-balances", title: "Held balances", group: "payments", description: "Customer advances we hold and supplier credits held for us — contacts whose balance is in their favour.", perm: "report.payments", dated: false, noLocation: true,
    links: [{ label: "Customers", href: "/contacts/customers", perm: "contact.customer.view_all" }, { label: "Suppliers", href: "/contacts/suppliers", perm: "contact.supplier.view_all" }],
    run: heldBalances },
  { slug: "unlinked-payments", title: "Unlinked payments", group: "payments", description: "Payments not set off against any bill: advances, deposits, withdrawals and transfers.", perm: "report.payments", defaultRange: "month", run: unlinkedPayments },
  { slug: "registers", title: "Cash registers", group: "payments", description: "Per register session: cashier, opening float, cash and other collections, refunds, expected vs counted and the variance.", perm: "report.register", defaultRange: "week",
    links: [{ label: "Register", href: "/register", perm: "cash_register.view_own" }], run: registers },
];
