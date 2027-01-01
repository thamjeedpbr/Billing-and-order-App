import "server-only";
import { sql, type SQL } from "drizzle-orm";
import Decimal from "decimal.js";
import { getDb } from "@/lib/db/client";
import type { Session } from "@/lib/auth/session";
import { GROUPS, SYS, groupOf, parseKey, type Nature } from "@/lib/accounts/chart";
import { inTransitValue } from "./stock-value";

/**
 * The general ledger (modules/accounting.md), derived — never stored — from what the app already records, so it can
 * not drift from the operational screens. Every source event yields signed rows (+ debit / − credit) that sum to zero:
 *
 *   sale            Dr party = grand · Dr Discount Allowed · Cr Output tax per component · Cr Charges collected ·
 *                   Cr/Dr Round off · Cr Sales (the balancing figure: net taxable sales)
 *   sale return     the mirror, to Sales Return
 *   purchase        Cr party = grand · Cr Discount Received · Dr Input tax · Dr/Cr Round off · Dr Purchase (incl. freight)
 *   purchase return the mirror, to Purchase Return
 *   expense         Dr expense head (net) · Dr Input tax · Cr Expenses Payable (Cr the staff member when it is for one)
 *   asset bought    an expense document with an asset ledger: Dr that Fixed Assets ledger (net) in place of the expense head
 *   capitalised exp a refurbish expense whose cost went into a used phone's stock cost (meta.capitalised, used-devices.ts)
 *                   posts like any expense: stock is periodic, and addCostToLayer writes a `revaluation` movement
 *                   pair, so the phone's higher closing stock value offsets it until the phone sells (a separate "capitalised" stock ledger counted it twice). The FIFO
 *                   profit reports skip it instead (reports/profit.ts CAPITALISED): there it is in the phone's cost.
 *   payment         money in: Dr cash/bank account, Cr the other side; out: the reverse. The other side is the ledger a
 *                   Money window row named, else Contra for a transfer, else Expenses Payable when it paid an expense,
 *                   else the contact, else Suspense.
 *   journal         Dr / Cr as entered
 *   opening         contacts / accounts / chart ledgers against Opening Balance Difference (glView)
 *
 * Stock is periodic: no stock postings; P&L and the Balance Sheet take opening / closing stock from the stock ledger.
 * Contacts follow their trade balance exactly (expense-paying payments are excluded, as on the statement).
 */
export type GlRow = { at: string; key: string; amt: string; src: string; src_id: number | null; ref: string | null; note: string | null };

export function glSql(bid: number): SQL {
  return sql`(
  with d as (
    select d.id, d.type, d.doc_no, d.doc_date as at, d.contact_id, d.expense_category_id, d.asset_ledger_id, d.expense_for_user_id, d.notes,
           d.grand_total as g, d.tax_amount as tx, d.round_off as ro,
           -- a bill discount that also lowered the tax (computeTotals) books only its taxable part as Discount: the tax
           -- part is simply tax not charged (Σ line tax − tax_amount). 0 for documents billed before, and for those without lines.
           d.discount_amount - case when d.discount_amount > 0 then greatest(coalesce((select sum(dl.quantity * dl.unit_tax) from document_lines dl where dl.document_id = d.id), 0) - (d.tax_amount - d.charges_tax), 0) else 0 end as disc,
           -- shipping + delivery + packing (kitchen / delivery bills, kitchen.ts) + other charges: all inside grand_total.
           -- In a VAT business the VAT inside shipping / other charges (charges_tax) is output tax, already in tax_breakup.
           d.shipping_charges + d.delivery_charge + d.packing_charge + coalesce((select sum((o->>'amount')::numeric) from jsonb_array_elements(d.other_charges) o), 0) - d.charges_tax as chg,
           d.tax_breakup as tb, d.meta
      from documents d
     where d.business_id = ${bid}
       and ((d.type in ('sale', 'sale_return', 'purchase_return', 'expense') and d.status = 'final')
         or (d.type = 'purchase' and d.status in ('received', 'partially_received')))
  ),
  dtax as (
    select d.id, c->>'component' as comp, sum((c->>'amount')::numeric) as amt from d, jsonb_array_elements(d.tb) c group by 1, 2
  ),
  -- tax with no component breakup (an expense's tax amount) posts to a plain "Tax" ledger
  dtax_all as (
    select id, comp, amt from dtax
    union all
    select d.id, 'Tax', d.tx - coalesce(x.s, 0) from d left join (select id, sum(amt) s from dtax group by id) x on x.id = d.id
  ),
  sign as (select d.*, case when d.type in ('sale', 'purchase_return') then 1 else -1 end as party_sign from d)
  -- party side of each document
  select d.at, case when d.type = 'expense' then coalesce('staff:' || d.expense_for_user_id, 'sys:expenses_payable') else coalesce('contact:' || d.contact_id, 'sys:suspense') end as key,
         d.party_sign * d.g as amt, 'doc' as src, d.id as src_id, d.doc_no as ref, d.type as note from sign d
  union all
  select d.at, case when d.type like 'sale%' then 'sys:discount_allowed' else 'sys:discount_received' end,
         d.party_sign * d.disc, 'doc', d.id, d.doc_no, d.type from sign d where d.disc <> 0 and d.type <> 'expense'
  union all
  select d.at, (case when d.type like 'sale%' then 'tax:out:' else 'tax:in:' end) || t.comp,
         -d.party_sign * t.amt, 'doc', d.id, d.doc_no, d.type from sign d join dtax_all t on t.id = d.id where t.amt <> 0
  union all
  select d.at, 'sys:charges_collected', -d.party_sign * d.chg, 'doc', d.id, d.doc_no, d.type from sign d where d.chg <> 0 and d.type like 'sale%'
  union all
  select d.at, 'sys:round_off', -d.party_sign * d.ro, 'doc', d.id, d.doc_no, d.type from sign d where d.ro <> 0 and d.type <> 'expense'
  union all
  -- the balancing figure: net sales / returns / purchases (purchase freight stays in Purchase) / expense head or asset
  select d.at,
         case d.type when 'sale' then 'sys:sales' when 'sale_return' then 'sys:sales_return' when 'purchase' then 'sys:purchase'
                     when 'purchase_return' then 'sys:purchase_return' else coalesce('ledger:' || d.asset_ledger_id, 'expense:' || d.expense_category_id, 'expense:none') end,
         case when d.type = 'expense' then d.g - d.tx
              when d.type like 'sale%' then -d.party_sign * (d.g + d.disc - d.tx - d.chg - d.ro)
              else -d.party_sign * (d.g + d.disc - d.tx - d.ro) end,
         'doc', d.id, d.doc_no, d.type from sign d
  union all
  -- payments: the account side … (paid with loyalty points: no money came in, it is the shop's reward expense)
  select p.paid_at, case when exists (select 1 from payment_methods lm where lm.id = p.payment_method_id and lm.kind = 'loyalty') then 'sys:loyalty_rewards' else coalesce('account:' || p.account_id, 'account:none') end, case when p.direction = 'in' then p.amount else -p.amount end,
         'pay', p.id, p.reference_no, p.note
    from payments p where p.business_id = ${bid} and p.deleted_at is null
  union all
  -- … and the other side
  select p.paid_at,
         case when p.ledger_key is not null then p.ledger_key
              when p.transfer_id is not null then 'sys:contra'
              when exists (select 1 from payment_allocations ea join documents ed on ed.id = ea.document_id where ea.payment_id = p.id and ed.type = 'expense')
                then coalesce((select 'staff:' || ed.expense_for_user_id from payment_allocations ea join documents ed on ed.id = ea.document_id
                                where ea.payment_id = p.id and ed.type = 'expense' and ed.expense_for_user_id is not null limit 1), 'sys:expenses_payable')
              -- a refundable deposit (and its refund) is held for the customer, not paid against their bills
              when p.purpose = 'deposit' then 'sys:deposits_held'
              when p.contact_id is not null then 'contact:' || p.contact_id
              else 'sys:suspense' end,
         case when p.direction = 'in' then -p.amount else p.amount end, 'pay', p.id, p.reference_no, p.note
    from payments p where p.business_id = ${bid} and p.deleted_at is null
  union all
  -- a held deposit set against a bill (rental settle / cancel): it stops being held and pays the customer's bill
  select d.at, k.key, k.amt, 'pay', p.id, p.reference_no, 'Deposit used for ' || coalesce(d.doc_no, 'the bill')
    from payments p join payment_allocations a on a.payment_id = p.id join d on d.id = a.document_id
    cross join lateral (values ('sys:deposits_held', a.amount), ('contact:' || p.contact_id, -a.amount)) as k(key, amt)
   where p.business_id = ${bid} and p.deleted_at is null and p.purpose = 'deposit' and p.direction = 'in' and not p.is_refund and p.contact_id is not null
  union all
  -- ZATCA advance tax invoices (docs/36 B2, review H2): VAT is due when an advance is received, so the advance's VAT is
  -- Dr the customer, Cr output VAT on the day it was taken (the money itself is the payment above); a credit note giving
  -- an advance back (sub_type 'refund') reverses it. The VAT return reads the same documents (reports/vat.ts).
  select a.doc_date, k.key, k.amt, 'doc', a.id, a.doc_no, 'advance'
    from documents a
    cross join lateral (select case when a.sub_type = 'refund' then -1 else 1 end as sg) g
    cross join lateral (
      select 'tax:out:' || (c->>'component') as key, -g.sg * (c->>'amount')::numeric as amt from jsonb_array_elements(a.tax_breakup) c
      union all
      select coalesce('contact:' || a.contact_id, 'sys:suspense'), g.sg * coalesce((select sum((c->>'amount')::numeric) from jsonb_array_elements(a.tax_breakup) c), 0)
    ) k
   where a.business_id = ${bid} and a.type = 'advance' and a.status = 'final' and k.amt <> 0
  union all
  -- … and a bill that used such an advance deducted its VAT (meta.zatcaPrepaid): the bill's full output VAT is above,
  -- so the part already due on the advance comes back off it, and off what the customer was charged for it
  select d.at, k.key, k.amt, 'doc', d.id, d.doc_no, 'advance used'
    from d cross join lateral jsonb_array_elements(coalesce(d.meta->'zatcaPrepaid', '[]'::jsonb)) p
    cross join lateral (values
      ('tax:out:' || coalesce((select c->>'component' from jsonb_array_elements(d.tb) c limit 1), 'VAT'), (p->>'tax')::numeric),
      (coalesce('contact:' || d.contact_id, 'sys:suspense'), -(p->>'tax')::numeric)) as k(key, amt)
   where d.type = 'sale' and (p->>'tax')::numeric <> 0
  union all
  -- journals (a contact's side suffix only matters for its trade balance)
  select j.journal_date, regexp_replace(l.dr_key, '^(contact:[0-9]+):[cs]$', '\\1'), l.amount, 'jv', j.id, j.doc_no, coalesce(l.narration, j.narration)
    from journal_lines l join journals j on j.id = l.journal_id where j.business_id = ${bid} and j.cancelled_at is null
  union all
  select j.journal_date, regexp_replace(l.cr_key, '^(contact:[0-9]+):[cs]$', '\\1'), -l.amount, 'jv', j.id, j.doc_no, coalesce(l.narration, j.narration)
    from journal_lines l join journals j on j.id = l.journal_id where j.business_id = ${bid} and j.cancelled_at is null
  )`;
}


/** Local-date window on the business clock; either end may be open. */
const dayOf = (tz: string) => sql`((g.at at time zone ${tz})::date)`;

export type LedgerBalance = { key: string; opening: Decimal; debit: Decimal; credit: Decimal; closing: Decimal };

/** Per-ledger opening (before `from`), period debit / credit and closing (to `to`), signed + = debit. */
export async function ledgerBalances(session: Session, range: { from?: string | null; to?: string | null }) {
  const db = await getDb(); const bid = session.business!.id; const tz = session.business!.timeZone ?? "Asia/Kolkata";
  const day = dayOf(tz);
  const before = range.from ? sql`${day} < ${range.from}::date` : sql`false`;
  const upto = range.to ? sql`${day} <= ${range.to}::date` : sql`true`;
  const rows = await db.execute<{ key: string; opening: string; debit: string; credit: string }>(sql`
    select g.key,
           coalesce(sum(g.amt) filter (where ${before}), 0) as opening,
           coalesce(sum(greatest(g.amt, 0)) filter (where not ${before} and ${upto}), 0) as debit,
           coalesce(sum(greatest(-g.amt, 0)) filter (where not ${before} and ${upto}), 0) as credit
      from ${glView(bid)} g ${range.to ? sql`where ${upto}` : sql``} group by g.key`);
  return rows.map((r) => {
    const opening = new Decimal(r.opening), debit = new Decimal(r.debit), credit = new Decimal(r.credit);
    return { key: r.key, opening, debit, credit, closing: opening.plus(debit).minus(credit) };
  }).filter((r) => !r.opening.isZero() || !r.debit.isZero() || !r.credit.isZero());
}

/** One GL rows relation with the opening pairs expanded (what every query reads). */
function glView(bid: number): SQL {
  return sql`(
    select at, key, amt, src, src_id, ref, note from ${glSql(bid)} g0
    union all
    select g1.at, v.key, v.amt, 'open', null::bigint, null::text, 'Opening balance'
      from ${openingSql(bid)} g1 cross join lateral (values (g1.key, g1.amt), ('sys:opening_diff', -g1.amt)) as v(key, amt)
  )`;
}
function openingSql(bid: number): SQL {
  return sql`(
    select timestamptz '1970-01-01' as at, k.key, k.amt from (
      select 'contact:' || c.id as key, case when c.opening_balance_type = 'receivable' then c.opening_balance else -c.opening_balance end as amt
        from contacts c where c.business_id = ${bid} and c.opening_balance <> 0
      union all
      select 'account:' || a.id, a.opening_balance from payment_accounts a where a.business_id = ${bid} and a.opening_balance <> 0
      union all
      select 'ledger:' || l.id, case when l.opening_dc = 'dr' then l.opening_balance else -l.opening_balance end
        from ledgers l where l.business_id = ${bid} and l.deleted_at is null and l.opening_balance <> 0
    ) k)`;
}

export type StatementLine = { at: string; src: string; srcId: number | null; docType: string | null; ref: string | null; note: string | null; debit: string; credit: string; balance: string };

/**
 * Ledger statement: opening (before `from`), the entries in the window with a running balance (+ = debit), closing.
 * With `page` only that page of entries comes back (`total` = entries in the window): the running balance is worked
 * out in SQL over the whole window, so page 5 carries the balance of pages 1–4 forward, and the totals are the whole
 * window's. `{ last: n }` returns just the latest n entries (still oldest first, balances as of each). Without either
 * every entry comes back (exports).
 */
export async function ledgerStatement(session: Session, key: string, range: { from?: string | null; to?: string | null }, page?: { page: number; size: number } | { last: number }) {
  const db = await getDb(); const bid = session.business!.id; const tz = session.business!.timeZone ?? "Asia/Kolkata";
  const day = dayOf(tz);
  const k = key.replace(/^(contact:\d+):[cs]$/, "$1");
  const clamp = (n: number) => Math.min(Math.max(Math.floor(n) || 1, 1), 500);
  const last = page && "last" in page ? clamp(page.last) : null;
  const size = page && "size" in page ? clamp(page.size) : null;
  const pageNo = page && "page" in page ? Math.max(1, Math.floor(page.page) || 1) : 1;
  // one pass over the ledger's rows up to `to`: the opening, the window's totals, and the (paged) entries
  const rows = await db.execute<{ op: string; n: number; dr: string; cr: string; at: string | null; amt: string | null; run: string | null; src: string; src_id: number | null; ref: string | null; note: string | null; party: string | null }>(sql`
    with g as materialized (
      select g.at, g.amt, g.src, g.src_id, g.ref, g.note, ${range.from ? sql`${day} < ${range.from}::date` : sql`false`} as before
        from ${glView(bid)} g where g.key = ${k} ${range.to ? sql`and ${day} <= ${range.to}::date` : sql``}
    ),
    t as (
      select coalesce(sum(amt) filter (where before), 0) as op, (count(*) filter (where not before and amt <> 0))::int as n,
             coalesce(sum(greatest(amt, 0)) filter (where not before), 0) as dr, coalesce(sum(greatest(-amt, 0)) filter (where not before), 0) as cr
        from g
    ),
    w as (
      select at, amt, src, src_id, ref, note, sum(amt) over (order by at, src, src_id, ref, amt rows between unbounded preceding and current row) as run
        from g where not before and amt <> 0
       ${last ? sql`order by at desc, src desc, src_id desc, ref desc, amt desc limit ${last}` : sql`order by at, src, src_id, ref, amt`}
       ${size ? sql`limit ${size} offset ${(pageNo - 1) * size}` : sql``}
    )
    select t.op, t.n, t.dr, t.cr, w.at, w.amt, w.run, w.src, w.src_id, w.ref, w.note,
           case when w.src = 'doc' then (select c.display_name from documents dd left join contacts c on c.id = dd.contact_id where dd.id = w.src_id)
                when w.src = 'pay' then (select c.display_name from payments pp left join contacts c on c.id = pp.contact_id where pp.id = w.src_id) end as party
      from t left join w on true
     order by w.at, w.src, w.src_id, w.ref, w.amt`);
  const t = rows[0]; // `t` columns ride on every row (and on the one empty row when the page has no entries)
  const opening = new Decimal(t?.op ?? 0), dr = new Decimal(t?.dr ?? 0), cr = new Decimal(t?.cr ?? 0);
  const lines: StatementLine[] = rows.filter((r) => r.at != null).map((r) => {
    const a = new Decimal(r.amt!); const bal = opening.plus(r.run!);
    const what = r.src === "doc" ? r.note === "expense" && k.startsWith("ledger:") ? "Asset bought" : DOC_LABEL[r.note ?? ""] ?? r.note : r.src === "pay" ? "Payment" : r.src === "jv" ? "Journal" : "Opening";
    return { at: new Date(r.at!).toISOString(), src: r.src, srcId: r.src_id == null ? null : Number(r.src_id), docType: r.src === "doc" ? r.note : null, ref: r.ref,
      note: [what, r.party, r.src !== "doc" ? r.note : null].filter(Boolean).join(" · "), debit: a.gt(0) ? a.toFixed(2) : "", credit: a.lt(0) ? a.neg().toFixed(2) : "", balance: bal.toFixed(2) };
  });
  return { opening: opening.toFixed(2), debit: dr.toFixed(2), credit: cr.toFixed(2), closing: opening.plus(dr).minus(cr).toFixed(2), lines, total: Number(t?.n ?? 0) };
}
const DOC_LABEL: Record<string, string> = { sale: "Sale", sale_return: "Sales return", purchase: "Purchase", purchase_return: "Purchase return", expense: "Expense" };

export type LedgerInfo = { key: string; name: string; group: string; nature: Nature; sub?: string | null };

/** Names and groups for ledger keys: contacts by kind (a "both" contact by its balance), accounts cash vs bank, … */
export async function describeLedgers(session: Session, keys: string[], balances?: Map<string, Decimal>): Promise<Map<string, LedgerInfo>> {
  const db = await getDb(); const bid = session.business!.id;
  const parsed = keys.map((k) => [k, parseKey(k)] as const);
  const ids = (kind: string) => [...new Set(parsed.filter(([, p]) => p.kind === kind && p.id != null).map(([, p]) => p.id!))];
  // one array parameter, not an `in (…)` list: a business can have more contacts than Postgres takes parameters
  const anyOf = (a: number[]) => sql`any(${`{${a.join(",")}}`}::bigint[])`;
  const ci = ids("contact"), ai = ids("account"), ei = ids("expense"), li = ids("ledger"), si = ids("staff");
  const [contactRows, accountRows, catRows, ledgerRows, staffRows] = await Promise.all([
    ci.length ? db.execute<{ id: number; name: string; kind: string; mobile: string | null }>(sql`select id, display_name as name, kind, mobile from contacts where business_id = ${bid} and id = ${anyOf(ci)}`) : [],
    ai.length ? db.execute<{ id: number; name: string; type: string | null; bank: string | null }>(sql`select a.id, a.name, t.name as type, a.bank_name as bank from payment_accounts a left join account_types t on t.id = a.account_type_id where a.business_id = ${bid} and a.id = ${anyOf(ai)}`) : [],
    ei.length ? db.execute<{ id: number; name: string }>(sql`select id, name from expense_categories where business_id = ${bid} and id = ${anyOf(ei)}`) : [],
    li.length ? db.execute<{ id: number; name: string; group_key: string }>(sql`select id, name, group_key from ledgers where business_id = ${bid} and id = ${anyOf(li)}`) : [],
    si.length ? db.execute<{ id: number; name: string; username: string }>(sql`select id, trim(first_name || ' ' || coalesce(last_name, '')) as name, username from users where business_id = ${bid} and id = ${anyOf(si)}`) : [],
  ]);
  const byId = <T extends { id: number }>(rows: readonly T[]) => new Map(rows.map((r) => [Number(r.id), r]));
  const contacts = byId(contactRows), accounts = byId(accountRows), cats = byId(catRows), ledgers = byId(ledgerRows), staff = byId(staffRows);
  const out = new Map<string, LedgerInfo>();
  const put = (key: string, name: string, group: string, sub?: string | null) => out.set(key, { key, name, group, nature: groupOf(group)?.nature ?? "asset", sub: sub ?? null });
  for (const [key, p] of parsed) {
    if (p.kind === "contact") {
      const c = contacts.get(p.id!);
      const bal = balances?.get(key);
      const group = c?.kind === "customer" ? "debtors" : c?.kind === "supplier" ? "creditors" : bal && bal.lt(0) ? "creditors" : "debtors";
      put(key, c?.name ?? `Contact #${p.id}`, group, c?.mobile);
    } else if (p.kind === "account") {
      if (p.id == null) { put(key, "Cash / bank (no account picked)", "cash"); continue; }
      const a = accounts.get(p.id);
      const isCash = /cash|drawer/i.test(`${a?.type ?? ""} ${a?.name ?? ""}`);
      put(key, a?.name ?? `Account #${p.id}`, isCash ? "cash" : "bank", a?.bank);
    } else if (p.kind === "expense") {
      put(key, p.id == null ? "Expenses (no head)" : cats.get(p.id)?.name ?? `Expense head #${p.id}`, "indirect_exp");
    } else if (p.kind === "ledger") {
      const l = p.id == null ? undefined : ledgers.get(p.id);
      put(key, l?.name ?? `Ledger #${p.id}`, l?.group_key ?? "suspense");
    } else if (p.kind === "staff") {
      const u = p.id == null ? undefined : staff.get(p.id);
      const bal = balances?.get(key);
      put(key, u?.name ?? `Staff #${p.id}`, bal && bal.gt(0) ? "staff_adv" : "staff_payable", u ? `Staff · ${u.username}` : "Staff");
    } else if (p.kind === "tax") {
      const [dir, ...name] = p.rest.split(":");
      put(key, `${dir === "out" ? "Output" : "Input"} ${name.join(":")}`, "duties");
    } else if (p.kind === "sys") {
      const s = SYS[p.rest]; put(key, s?.name ?? p.rest, s?.group ?? "suspense");
    } else put(key, key, "suspense");
  }
  return out;
}

/**
 * Value of stock on hand at the end of a local date (FIFO costs as recorded on each movement), and the value brought
 * in as opening stock (no purchase behind it) within a window. Goods in transit between shops count (review M10) — P&L treats that as opening stock, not profit.
 */
export async function stockValues(session: Session, at: { asOf: string; introducedFrom?: string | null }) {
  const db = await getDb(); const bid = session.business!.id; const tz = session.business!.timeZone ?? "Asia/Kolkata";
  const day = sql`((m.moved_at at time zone ${tz})::date)`;
  const [r] = await db.execute<{ value: string; introduced: string }>(sql`
    select coalesce(sum(m.quantity * m.unit_cost) filter (where ${day} <= ${at.asOf}::date), 0)
           + ${inTransitValue(bid, (col) => sql`((${col} at time zone ${tz})::date) <= ${at.asOf}::date`)} as value,
           coalesce(sum(m.quantity * m.unit_cost) filter (where m.type = 'opening' and ${day} <= ${at.asOf}::date ${at.introducedFrom ? sql`and ${day} >= ${at.introducedFrom}::date` : sql``}), 0) as introduced
      from stock_movements m where m.business_id = ${bid}`);
  return { value: new Decimal(r?.value ?? 0), introduced: new Decimal(r?.introduced ?? 0) };
}

export { GROUPS };
