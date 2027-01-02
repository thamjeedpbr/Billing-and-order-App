"use server";
import { revalidatePath } from "next/cache";
import { and, eq, isNull, or, sql, type SQL } from "drizzle-orm";
import { z } from "zod";
import Decimal from "decimal.js";
import { ulid } from "ulid";
import { getDb } from "@/lib/db/client";
import * as s from "@/lib/db/schema";
import { action, AppError } from "@/lib/actions";
import { assertServerSession, can, type Session } from "@/lib/auth/session";
import { moneyReturnSchema, moneyReturnTx, openingDueFor, openingFirstDefault, payLineSchema, refundContactTx, refundSchema, settleContactTx, settleSchema } from "./settle-post";
import type { Tx } from "./stock";
import { publicShop } from "./public-docs";
import { stampVoucherTx } from "./money-post";
import { localDay } from "@/lib/dates";
import { linkBusiness, linkToken, publicToken, tokenParts } from "@/lib/db/tenant";
import { paymentOnSideSql } from "./contact-side";
import { spendableWallet } from "./customer-balance";
import { openBillsDueTx, settleContactSplitTx, splitSchema } from "./wallet-settle";
import { taxWords } from "@/lib/tax-system";
import { advanceVatOptions } from "./advance-post";
import { companyLinkOrigin } from "@/lib/company-origin";

/**
 * modules/contacts.md §Statement & sharing + modules/payments.md — one ledger per contact:
 * opening balance, invoices/bills (debit), returns (credit), payments (credit for customers / debit for suppliers).
 * Sign convention shown to the user: positive balance = they owe us (customer) / we owe them (supplier).
 */
export type LedgerLine = { name: string; qty: string; unit: string | null; rate: string; amount: string };
export type LedgerRow = { at: string; kind: string; ref: string | null; docId: number | null; paymentId: number | null; note: string | null; debit: string; credit: string; balance: string; method?: string | null; account?: string | null; lines?: LedgerLine[] };

/** In SQL, one page of a contact statement: `page` counts back from the latest entry (page 1 = the newest `size`), `last` = the latest n. */
export type LedgerPageAsk = { page: number; size: number } | { last: number };

/**
 * `items` adds each invoice / bill / return's lines to its row (item-wise statement). `page` returns only that page
 * of entries (oldest first within it, balances as of each), worked out in SQL; opening, closing, total, debit and
 * credit are still the whole period's.
 */
export async function contactLedger(tx: Tx, contactId: number, kind: "customer" | "supplier", range?: { from?: string; to?: string; items?: boolean; page?: LedgerPageAsk }) {
  const c = (await tx.select().from(s.contacts).where(eq(s.contacts.id, contactId)))[0];
  if (!c) throw new AppError("Contact not found");
  // the statement's entries, one row each: amount × dir is the debit (+) / credit (−) on the contact's side
  const union = sql`
    select 0 as ord, d.doc_date as at, d.type as kind, d.doc_no as ref, d.id as doc_id, null::bigint as payment_id, d.notes as note, d.grand_total as amount,
           case when d.type in ('sale','purchase') then 1 else -1 end as dir, null::text as method, null::text as account
      from documents d where d.contact_id = ${contactId} and d.type in ${kind === "customer" ? sql`('sale','sale_return')` : sql`('purchase','purchase_return')`}
        and (d.status = 'final' or (d.type = 'purchase' and d.status in ('received', 'partially_received')))
    union all
    select 1, p.paid_at, case when p.ref_type = 'investment_deal' then 'investment' when p.is_refund then 'refund' else 'payment' end, p.reference_no, (select pa.document_id from payment_allocations pa where pa.payment_id = p.id limit 1), p.id, p.note, p.amount,
           case when p.direction = ${kind === "customer" ? "in" : "out"} then -1 else 1 end, pm.name, acc.name
      from payments p join payment_methods pm on pm.id = p.payment_method_id left join payment_accounts acc on acc.id = p.account_id
      where p.contact_id = ${contactId} and p.deleted_at is null and p.purpose <> 'deposit'
        -- paying an expense (rent, a repair, a customer's delivery charge…) is not trade with the contact
        and not exists (select 1 from payment_allocations ea join documents ed on ed.id = ea.document_id where ea.payment_id = p.id and ed.type = 'expense')
        -- a contact that is both customer and supplier: each payment shows on its own side only
        ${c.kind === "both" ? sql`and ${paymentOnSideSql("p", kind)}` : sql``}
    ${kind === "customer" ? sql`union all
    -- a refundable deposit shows only once set against a bill: on the bill's date, as paying it (held money is not)
    select 1, d.doc_date, 'payment', p.reference_no, d.id, p.id, 'Deposit used for ' || coalesce(d.doc_no, 'the bill'), a.amount, -1, pm.name, acc.name
      from payments p join payment_allocations a on a.payment_id = p.id join documents d on d.id = a.document_id and d.status = 'final'
      join payment_methods pm on pm.id = p.payment_method_id left join payment_accounts acc on acc.id = p.account_id
     where p.contact_id = ${contactId} and p.deleted_at is null and p.purpose = 'deposit' and p.direction = 'in' and not p.is_refund
    union all
    -- modules/investments.md: wallet money kept for investments (locked or in a deal) can't pay the customer's bills, so
    -- it moves out of the statement when it is kept back and comes in again when it is free. Each investor entry's
    -- change in locked + in deals: lock / unlock move the whole amount; a deal takes from locked first (no change for
    -- that part) and the rest from free money; money back from a deal goes to locked first, the rest to free.
    select 1, e.created_at, 'investment', null::text, null::bigint, null::bigint,
           -- a deal's capital coming back is the investment return; its profit and a pay-out are their own payment lines
           case when e.kind = 'capital_return' then 'Investment return' || coalesce(' · ' || e.deal_no, '') || ' (capital)'
                else case when e.delta > 0 then 'Moved to investments' else 'Back from investments' end
                  || case e.kind when 'lock' then ' (locked)' when 'unlock' then ' (unlocked)' when 'invest' then coalesce(' · ' || e.deal_no, '') else '' end end,
           abs(e.delta), case when e.delta > 0 then 1 else -1 end, null::text, null::text
      from (select ie.created_at, ie.kind, dl.deal_no,
                   case ie.kind when 'lock' then ie.amount when 'unlock' then -ie.amount
                     when 'invest' then ie.amount - (lag(ie.locked_after, 1, 0::numeric) over w - ie.locked_after)
                     when 'capital_return' then -(ie.amount - (ie.locked_after - lag(ie.locked_after, 1, 0::numeric) over w))
                     else 0 end as delta
              from investor_entries ie join investors i on i.id = ie.investor_id left join investment_deals dl on dl.id = ie.deal_id
             where i.contact_id = ${contactId}
            window w as (partition by ie.investor_id order by ie.id)) e -- entry order: locked_after follows it
     where round(e.delta, 2) <> 0` : sql``}
    union all
    -- journal vouchers on this side (modules/accounting.md §Journal)
    select 1, j.journal_date, 'journal', j.doc_no, null::bigint, null::bigint, coalesce(l.narration, j.narration), l.amount,
           case when l.dr_key = ${`contact:${contactId}:${kind === "customer" ? "c" : "s"}`} then ${sql.raw(kind === "customer" ? "1" : "-1")} else ${sql.raw(kind === "customer" ? "-1" : "1")} end, null::text, null::text
      from journal_lines l join journals j on j.id = l.journal_id
     where j.cancelled_at is null and ${`contact:${contactId}:${kind === "customer" ? "c" : "s"}`} in (l.dr_key, l.cr_key)
  `;
  // payments are entered to the minute, bills carry seconds: within one minute the bill comes first, so a payment
  // made against it doesn't show the customer in credit for a line
  const order = sql`date_trunc('minute', x.at), x.ord, x.at, x.doc_id nulls last, x.payment_id nulls last, x.kind, x.ref, x.amount`;
  const openingSign = (c.openingBalanceType === "receivable") === (kind === "customer") ? 1 : -1;
  // both customer and supplier: the opening balance is one figure, on the side its type says (receivable / payable)
  const base = c.kind === "both" && openingSign < 0 ? new Decimal(0) : new Decimal(c.openingBalance).mul(openingSign);
  // the window is local calendar days on the business clock — the same days the ledger (gl.ts) and reports use
  const from = range?.from ?? null, to = range?.to ?? null;
  const tz = from || to || range?.page ? (await tx.select({ tz: s.businesses.timeZone }).from(s.businesses).where(eq(s.businesses.id, c.businessId)))[0]?.tz || "Asia/Kolkata" : null;
  const paged = range?.page ? await ledgerPage(tx, union, order, base, tz!, from, to, range.page) : null;
  let out: LedgerRow[]; let opening: Decimal; let bal: Decimal;
  let total: number, debit: string, credit: string;
  if (paged) ({ rows: out, opening, closing: bal, total, debit, credit } = paged);
  else {
    const rows = await tx.execute<{ at: string; kind: string; ref: string | null; doc_id: number | null; payment_id: number | null; note: string | null; amount: string; dir: number; method: string | null; account: string | null }>(sql`
      select at, kind, ref, doc_id, payment_id, note, amount, dir, method, account from (${union}) x order by ${order}`);
    bal = base;
    out = [];
    // rows before `from` are folded into the opening balance
    opening = bal;
    for (const r of rows) {
      const at = new Date(r.at); const amt = new Decimal(r.amount).mul(r.dir);
      const day = from || to ? localDay(at, tz) : "";
      if (from && day < from) { opening = opening.plus(amt); continue; }
      if (to && day > to) break;
      bal = (out.length ? bal : opening).plus(amt);
      out.push({ at: at.toISOString(), kind: r.kind, ref: r.ref, docId: r.doc_id, paymentId: r.payment_id, note: r.note, debit: amt.gt(0) ? amt.toFixed(2) : "", credit: amt.lt(0) ? amt.neg().toFixed(2) : "", balance: bal.toFixed(2), method: r.method, account: r.account });
    }
    if (!out.length) bal = opening;
    total = out.length;
    debit = out.reduce((a, r) => a.plus(r.debit || 0), new Decimal(0)).toFixed(2);
    credit = out.reduce((a, r) => a.plus(r.credit || 0), new Decimal(0)).toFixed(2);
  }
  const docIds = range?.items ? out.filter((r) => r.paymentId == null && r.docId != null).map((r) => Number(r.docId)) : [];
  if (docIds.length) {
    const lines = await tx.execute<{ doc_id: number; name: string; qty: string; unit: string | null; rate: string; amount: string }>(sql`
      select dl.document_id as doc_id, coalesce(nullif(dl.description, ''), p.name || case when v.name is not null and v.name <> 'DEFAULT' then ' - ' || v.name else '' end) as name,
             dl.quantity as qty, coalesce(lu.short_name, pu.short_name) as unit, dl.unit_price_inc as rate, dl.line_total as amount
        from document_lines dl join products p on p.id = dl.product_id join variations v on v.id = dl.variation_id
        left join units lu on lu.id = dl.unit_id left join units pu on pu.id = p.unit_id
       where dl.document_id in ${sql`(${sql.join(docIds.map((d) => sql`${d}`), sql`, `)})`}
       order by dl.document_id, dl.line_no`);
    const byDoc = new Map<number, LedgerLine[]>();
    for (const l of lines) { const k = Number(l.doc_id); if (!byDoc.has(k)) byDoc.set(k, []); byDoc.get(k)!.push({ name: l.name, qty: l.qty, unit: l.unit, rate: l.rate, amount: l.amount }); }
    for (const r of out) if (r.paymentId == null && r.docId != null) r.lines = byDoc.get(Number(r.docId)) ?? [];
  }
  return { contact: c, opening: opening.toFixed(2), rows: out, closing: bal.toFixed(2), kind, total, debit, credit };
}


/**
 * contactLedger's page in SQL, the same rules as its walk in JS: entries before `from` (local day) fold into the
 * opening, the balance runs on from it in statement order, debit / credit totals sum each entry rounded to 2 places.
 */
async function ledgerPage(tx: Tx, union: SQL, order: SQL, base: Decimal, tz: string, from: string | null, to: string | null, ask: LedgerPageAsk) {
  const clamp = (n: number, hi: number) => Math.min(Math.max(Math.trunc(n) || 1, 1), hi);
  const size = "last" in ask ? clamp(ask.last, 1000) : clamp(ask.size, 1000);
  const skip = "last" in ask ? 0 : (clamp(ask.page, 1_000_000) - 1) * size;
  const day = sql`((x.at at time zone ${tz})::date)`;
  const rows = await tx.execute<{ at: string; kind: string; ref: string | null; doc_id: number | null; payment_id: number | null; note: string | null; amt: string; method: string | null; account: string | null;
    run: string; total: number; before: string; sum: string; debit: string; credit: string }>(sql`
    with x as materialized (
      select x.*, x.amount * x.dir as amt, ${day} as day, row_number() over (order by ${order}) as n from (${union}) x
    ), b as (
      select coalesce(sum(amt) filter (where ${from ? sql`day < ${from}::date` : sql`false`}), 0) as before from x
    ), w as (
      select x.*, sum(amt) over (order by n rows between unbounded preceding and current row) as run from x
       where ${from ? sql`day >= ${from}::date` : sql`true`} and ${to ? sql`day <= ${to}::date` : sql`true`}
    ), t as (
      select count(*)::int as total, coalesce(sum(amt), 0) as sum,
             coalesce(sum(round(amt, 2)) filter (where amt > 0), 0) as debit, coalesce(sum(round(-amt, 2)) filter (where amt < 0), 0) as credit from w
    ), pg as (select * from w order by n desc limit ${size} offset ${skip})
    select pg.at, pg.kind, pg.ref, pg.doc_id, pg.payment_id, pg.note, pg.amt, pg.method, pg.account, pg.run, t.total, b.before, t.sum, t.debit, t.credit
      from t cross join b left join pg on true order by pg.n nulls first`);
  const head = rows[0];
  const opening = base.plus(head?.before ?? 0);
  const out: LedgerRow[] = rows.filter((r) => r.at != null).map((r) => {
    const amt = new Decimal(r.amt);
    return { at: new Date(r.at).toISOString(), kind: r.kind, ref: r.ref, docId: r.doc_id, paymentId: r.payment_id, note: r.note, debit: amt.gt(0) ? amt.toFixed(2) : "", credit: amt.lt(0) ? amt.neg().toFixed(2) : "",
      balance: opening.plus(r.run).toFixed(2), method: r.method, account: r.account };
  });
  return { rows: out, opening, closing: opening.plus(head?.sum ?? 0), total: head?.total ?? 0, debit: new Decimal(head?.debit ?? 0).toFixed(2), credit: new Decimal(head?.credit ?? 0).toFixed(2) };
}

/**
 * Statement for the PDF download: read again on the server for the chosen period (not what the screen happens to
 * show), oldest entry first, with the business and contact header. `items` adds each bill's lines.
 */
export const statementForPdf = action({
  schema: z.object({
    contactId: z.coerce.number().int(), side: z.enum(["customer", "supplier"]),
    from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().default(null), to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().default(null),
    items: z.boolean().default(false),
  }),
  permission: "contact.view_ledger",
  run: async ({ contactId, side, from, to, items }, session) => {
    const db = await getDb(); const b = session.business!;
    const c = await db.query.contacts.findFirst({ where: and(eq(s.contacts.id, contactId), eq(s.contacts.businessId, b.id)) });
    if (!c) throw new AppError("Contact not found");
    const [l, shop] = await Promise.all([contactLedger(db, c.id, side, { from: from ?? undefined, to: to ?? undefined, items }), publicShop(b.id, { contactId: c.id })]);
    return {
      business: { name: b.name, address: shop?.address ?? null, taxLabel: b.taxLabel1 || taxWords(b).number, taxNumber: b.taxNumber1 ?? null },
      contact: { name: c.displayName, mobile: c.mobile, taxNumber: c.taxNumber, code: c.code },
      side, from, to, items, opening: l.opening, closing: l.closing, rows: l.rows,
    };
  },
});
export type StatementPdfData = Extract<Awaited<ReturnType<typeof statementForPdf>>, { ok: true }>["data"];

/** A purchase is owed once goods came in (received / partially received); a sale once it is final. */
const BILLED = (type: "sale" | "purchase") => type === "sale" ? eq(s.documents.status, "final") : sql`${s.documents.status} in ('received', 'partially_received')`;
/** Open (unsettled) documents for allocation, oldest first. */
async function openDocs(tx: Tx, contactId: number, type: "sale" | "purchase") {
  return tx.select({ id: s.documents.id, docNo: s.documents.docNo, docDate: s.documents.docDate, grandTotal: s.documents.grandTotal, paidTotal: s.documents.paidTotal })
    .from(s.documents).where(and(eq(s.documents.contactId, contactId), eq(s.documents.type, type), BILLED(type), sql`${s.documents.grandTotal} - ${s.documents.paidTotal} > 0.005`)).orderBy(s.documents.docDate, s.documents.id);
}
export async function openDocsFor(session: Session, contactId: number, type: "sale" | "purchase") {
  assertServerSession(session);
  const db = await getDb(); const c = await db.query.contacts.findFirst({ where: and(eq(s.contacts.id, contactId), eq(s.contacts.businessId, session.business!.id)) });
  if (!c) return []; return openDocs(db, contactId, type);
}

/** Receive from a customer (direction in) or pay a supplier (direction out); allocated oldest-first; any excess stays as unallocated advance. */
export const settleContact = action({
  schema: settleSchema,
  permission: "payment.pay_contact_due",
  run: async (input, session) => {
    const db = await getDb();
    const res = await db.transaction(async (tx) => {
      const r = await settleContactTx(tx, session, input);
      const voucher = await stampVoucherTx(tx, session, { direction: input.direction, paymentIds: [r.id], note: input.note });
      return { ...r, voucherNo: voucher?.docNo ?? null };
    });
    revalidatePath(`/contacts/${res.contactId}`); revalidatePath("/sales"); revalidatePath("/purchases"); revalidatePath("/money");
    return res;
  },
});

/**
 * Several methods at once (cash + UPI …) from the payment sheet: one payment per method, all in one transaction so a
 * split is recorded whole or not at all. Each is allocated oldest-first, so the second continues where the first stopped.
 */
export const settleContactSplit = action({
  schema: splitSchema,
  permission: "payment.pay_contact_due",
  run: async (input, session) => {
    const db = await getDb();
    const res = await db.transaction((tx) => settleContactSplitTx(tx, session, input));
    revalidatePath(`/contacts/${res.contactId}`); revalidatePath("/contacts/customers"); revalidatePath("/contacts/suppliers"); revalidatePath("/sales"); revalidatePath("/purchases");
    return res;
  },
});

/** For the payment sheet: opening balance still owed, whether the business clears it first by default, and how much of
 *  the wallet can go on open bills now (spendable wallet, capped at what those bills owe; 0 without the bill-pay right). */
export const settleOptions = action({
  schema: z.object({ contactId: z.coerce.number().int(), direction: z.enum(["in", "out"]) }),
  permission: "payment.pay_contact_due",
  run: async ({ contactId, direction }, session) => {
    const db = await getDb();
    const c = await db.query.contacts.findFirst({ where: and(eq(s.contacts.id, contactId), eq(s.contacts.businessId, session.business!.id)) });
    if (!c) throw new AppError("Contact not found");
    const due = await openingDueFor(db, session.business!.id, c, direction);
    const side = direction === "out" ? "supplier" : "customer";
    const mayUse = !c.isDefault && can(session, side === "supplier" ? "purchase.add_payment" : "sale.add_payment");
    const wallet = mayUse ? Decimal.min(await spendableWallet(db, c.id, side), await openBillsDueTx(db, session, c.id, side)) : new Decimal(0);
    return { openingDue: due.toFixed(2), openingFirst: openingFirstDefault(session.business!.settings), wallet: Decimal.max(wallet, 0).toFixed(2),
      // ZATCA: money kept as a customer's advance gets an advance tax invoice in the VAT picked here
      advanceVat: direction === "in" && !c.isDefault ? await advanceVatOptions(session) : null };
  },
});

const touchContact = (contactId: number) => {
  revalidatePath(`/contacts/${contactId}`); revalidatePath("/contacts/customers"); revalidatePath("/contacts/suppliers");
};

/** Give money back: a customer's advance / credit, or a supplier returning an advance we paid (settle-post.ts). */
export const refundContact = action({
  schema: refundSchema, permission: "payment.refund",
  run: async (input, session) => {
    const db = await getDb();
    const res = await db.transaction((tx) => refundContactTx(tx, session, input));
    touchContact(res.contactId);
    return res;
  },
});

/** A refund from the payment sheet, split across methods (cash + UPI …): one refund per method, whole or not at all. */
export const refundContactSplit = action({
  schema: z.object({
    contactId: z.coerce.number().int(), side: z.enum(["customer", "supplier"]), paidAt: z.string().min(1),
    note: z.string().trim().max(200).nullable().default(null), lines: z.array(payLineSchema).min(1, "Enter an amount"),
  }),
  permission: "payment.refund",
  run: async ({ lines, ...input }, session) => {
    const db = await getDb();
    const res = await db.transaction(async (tx) => {
      let total = new Decimal(0);
      for (const l of lines) { await refundContactTx(tx, session, { ...input, ...l, documentId: null }); total = total.plus(l.amount); }
      return { contactId: input.contactId, amount: total.toFixed(2) };
    });
    touchContact(res.contactId);
    return res;
  },
});

/** A return in money only (no items): credit note for a customer, debit note for a supplier; optionally paid out now. */
export const moneyReturn = action({
  schema: moneyReturnSchema, permission: "payment.refund",
  run: async (input, session) => {
    const db = await getDb();
    const res = await db.transaction((tx) => moneyReturnTx(tx, session, input));
    touchContact(res.contactId); revalidatePath("/reports/sales-returns"); revalidatePath("/reports/purchase-returns");
    return res;
  },
});

/** Public magic link for the statement (docs: contacts.md §Sharing). Rotating invalidates old links. */
export const ensurePublicToken = action({
  schema: z.object({ contactId: z.coerce.number().int(), rotate: z.boolean().default(false) }), permission: "contact.share_statement",
  run: async ({ contactId, rotate }, session) => {
    const db = await getDb();
    const c = await db.query.contacts.findFirst({ where: and(eq(s.contacts.id, contactId), eq(s.contacts.businessId, session.business!.id)) });
    if (!c) throw new AppError("Contact not found");
    let token = c.publicToken;
    if (!token || rotate) { token = publicToken(await linkBusiness(db, session.business!.id), ulid().toLowerCase()); await db.update(s.contacts).set({ publicToken: token }).where(eq(s.contacts.id, contactId)); }
    token = linkToken(await linkBusiness(db, session.business!.id), token); // an older token, saved without its business: the link adds it
    revalidatePath(`/contacts/${contactId}`);
    return { token, url: `${(await companyLinkOrigin(session.business!.id)) ?? ""}/s/${token}` };
  },
});
export async function contactByToken(token: string) {
  const db = await getDb();
  // `<businessId>-<rest>`: the row holds the whole token, or only <rest> when it was saved before tokens carried their business
  const { businessId, rest } = tokenParts(token);
  const match = businessId == null ? eq(s.contacts.publicToken, token) : or(eq(s.contacts.publicToken, token), and(eq(s.contacts.publicToken, rest), eq(s.contacts.businessId, businessId)));
  return db.query.contacts.findFirst({ where: and(match, isNull(s.contacts.deletedAt)) });
}
