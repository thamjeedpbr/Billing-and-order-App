import "server-only";
import { and, asc, desc, eq, inArray, isNull, sql } from "drizzle-orm";
import { z } from "zod";
import Decimal from "decimal.js";
import * as s from "@/lib/db/schema";
import { COMMISSION_BASES_FOR, type CommissionBasis, type CommissionModule } from "@/lib/db/schema";
import { AGENT_MODES, agentModeOf } from "@/lib/commission-rules";
import { getDb } from "@/lib/db/client";
import { AppError } from "@/lib/errors";
import { can, type Session } from "@/lib/auth/session";
import { localDay } from "@/lib/dates";
import { createExpenseTx } from "./expense-post";
import type { Tx } from "./stock";
import { logEvent } from "@/lib/db/log";
import { syncDocumentLoyalty } from "./loyalty";

/**
 * Staff commissions (modules/commissions.md). Not a "use server" file: the posting services call
 * `syncDocumentCommissions` inside their own transaction; `app/(app)/commissions/actions.ts` wraps the rest.
 *
 * Sync-to-target: for one bill, work out what every rule *should* have produced and write a signed delta entry where
 * the ledger disagrees. The same path handles billing, edits, returns, cancellation and a changed earner.
 *
 * Decisions where the spec is silent (v1):
 * - Earner: sale = the sales agent picked on the bill (`documents.commission_agent_id`), else the user who billed it;
 *   repair = the job's technician at delivery; rental = the agent picked on the rental
 *   (`rental_orders.commission_agent_id`, copied to its bills), else the user who made the rental.
 * - The rules that count for a bill are the ones in force at the moment it was billed / delivered (no backfill, and
 *   a later return or cancel reverses with the same rules even if they were changed since).
 * - Bases are before tax and exclude delivery / other charges. `profit` never goes below 0. A fixed rate is paid once
 *   per bill while its base is above 0. `labour` = the lines whose item does not track stock (labour / service lines).
 * - The first entry is dated on the billing day; later deltas (return, edit, cancel) on the day they happen.
 * - `order_paid` (sale) = the bill total × the share of it that is paid; it follows refreshPaid, dated at the latest
 *   payment. The collector's `payment_collected`, repair `paid` and category overrides are not built.
 * - A "used items only" sale rule (`used_only`) earns on the bill's used (second-hand) lines alone — `products.is_used`
 *   — with the header discount shared by value; a person may hold one beside their ordinary sale rule (both earn).
 */

// ───────────────────────────── the engine ─────────────────────────────
type Live = { earner: number | null; at: Date | null; module: CommissionModule };
/** What the engine needs of the business (a session's, or loaded by id when a payment changes outside one). */
type Biz = { id: number; enabledModules: Record<string, unknown> | null; timeZone: string | null };

/** Which module a sale bill belongs to and who earns on it. */
async function earnerOf(tx: Tx, bid: number, d: { id: number; subType: string | null; createdBy: number | null; commissionAgentId: number | null; finalisedAt: Date | null; docDate: Date }): Promise<Live> {
  if (d.subType === "repair") {
    const [j] = await tx.select({ tech: s.repairJobs.technicianId, at: s.repairJobs.deliveredAt }).from(s.repairJobs)
      .where(and(eq(s.repairJobs.businessId, bid), eq(s.repairJobs.saleDocumentId, d.id), eq(s.repairJobs.status, "delivered"), eq(s.repairJobs.isInternal, false), isNull(s.repairJobs.deletedAt))).limit(1);
    return { module: "repair", earner: j?.tech ?? null, at: j?.at ?? null };
  }
  if (d.subType === "rental") {
    // the rental's own bill, or one of its interim / automatic monthly bills
    // the agent picked on the rental earns, else the person who made it
    const [r] = await tx.select({ by: sql<number>`coalesce(${s.rentalOrders.commissionAgentId}, ${s.rentalOrders.createdBy})` }).from(s.rentalOrders).where(and(eq(s.rentalOrders.businessId, bid),
      sql`(${s.rentalOrders.saleDocumentId} = ${d.id} or ${s.rentalOrders.id} in (select ib.rental_id from rental_interim_bills ib where ib.business_id = ${bid} and ib.document_id = ${d.id}))`)).limit(1);
    return { module: "rental", earner: r?.by == null ? null : Number(r.by), at: d.finalisedAt ?? d.docDate };
  }
  // a sales agent picked on the bill earns instead of the biller (modules/commissions.md §Rules)
  return { module: "sale", earner: d.commissionAgentId ?? d.createdBy, at: d.finalisedAt ?? d.docDate };
}

/** The bases of one bill net of its final returns (all before tax). */
export async function documentBases(tx: Tx, bid: number, docId: number, opts: { usedOnly?: boolean; /** count the bill itself while it is still a draft */ draft?: boolean } = {}) {
  // "used items only": the same sums over the lines of used (second-hand) products
  const used = opts.usedOnly ? sql`and exists (select 1 from products up where up.id = dl.product_id and up.is_used)` : sql``;
  const usedMove = opts.usedOnly ? sql`and exists (select 1 from products up where up.id = m.product_id and up.is_used)` : sql``;
  const [r] = await tx.execute<{ lines: string; all_lines: string; labour: string; disc: string; money_only: string; cogs: string; grand: string; paid: string; returned: string }>(sql`
    with d as (
      select id, case when type = 'sale_return' then -1 else 1 end as sign, discount_amount, tax_amount - charges_tax as tax_amount, subtotal, meta from documents
       where business_id = ${bid} and ((status = 'final' and (id = ${docId} or (parent_id = ${docId} and type = 'sale_return'))) ${opts.draft ? sql`or id = ${docId}` : sql``})
    )
    select
      coalesce((select sum(d.sign * dl.quantity * dl.unit_price_exc) from document_lines dl join d on d.id = dl.document_id where true ${used}), 0)::text as lines,
      coalesce((select sum(d.sign * dl.quantity * dl.unit_price_exc) from document_lines dl join d on d.id = dl.document_id), 0)::text as all_lines,
      coalesce((select sum(d.sign * dl.quantity * dl.unit_price_exc) from document_lines dl join d on d.id = dl.document_id join products p on p.id = dl.product_id
                 where not p.manage_stock and p.stock_from_variation_id is null ${used}), 0)::text as labour,
      coalesce((select sum(d.sign * (d.discount_amount - case when d.discount_amount > 0 then greatest(coalesce((select sum(x.quantity * x.unit_tax) from document_lines x where x.document_id = d.id), 0) - d.tax_amount, 0) else 0 end)) from d), 0)::text as disc,
      coalesce((select sum(d.subtotal) from d where d.sign = -1 and d.meta->>'moneyOnly' = 'true'), 0)::text as money_only,
      coalesce((select sum(-m.quantity * coalesce(m.unit_cost, 0)) from stock_movements m where m.business_id = ${bid} and m.type in ('sale', 'sale_return')
                 -- a merged invoice's goods left under the invoice they were first billed on: found through the line
                 and (m.document_id in (select id from d) or m.document_line_id in (select dl.id from document_lines dl where dl.document_id in (select id from d))) ${usedMove}), 0)::text as cogs,
      -- order_paid: how much of the bill (net of its returns) is settled
      coalesce((select grand_total from documents where id = ${docId} and business_id = ${bid}), 0)::text as grand,
      coalesce((select paid_total from documents where id = ${docId} and business_id = ${bid}), 0)::text as paid,
      coalesce((select sum(r.grand_total) from documents r where r.business_id = ${bid} and r.parent_id = ${docId} and r.type = 'sale_return' and r.status = 'final'), 0)::text as returned`);
  // used only: the header discount (and a money-only return) is shared by the value of the used lines
  const all = new Decimal(r?.all_lines ?? 0);
  const share = opts.usedOnly ? (all.abs().gt(0.005) ? Decimal.min(Decimal.max(new Decimal(r?.lines ?? 0).div(all), 0), 1) : new Decimal(0)) : new Decimal(1);
  const net = new Decimal(r?.lines ?? 0).minus(new Decimal(r?.disc ?? 0).plus(r?.money_only ?? 0).mul(share));
  const cogs = new Decimal(r?.cogs ?? 0);
  const clamp = (v: Decimal) => Decimal.max(v, 0);
  return { order_total: clamp(net), bill_total: clamp(net), labour: clamp(new Decimal(r?.labour ?? 0)), profit: clamp(net.minus(cogs)), order_paid: clamp(net).mul(paidShare(r?.grand ?? 0, r?.paid ?? 0, r?.returned ?? 0)).toDecimalPlaces(4), cogs } satisfies Record<CommissionBasis, Decimal> & { cogs: Decimal };
}

/**
 * The share of a bill that is paid, 0…1: 1 − what is still due ÷ the bill net of its returns. `paid` is the settled
 * amount (money allocated + return credit set against it — documents.refreshPaid), so a return that clears an unpaid
 * bill does not count as money in.
 */
export function paidShare(grand: string | number | Decimal, paid: string | number | Decimal, returned: string | number | Decimal) {
  const net = new Decimal(grand).minus(returned);
  if (net.lte(0.005)) return new Decimal(0);
  const due = Decimal.max(new Decimal(grand).minus(paid), 0);
  return Decimal.min(Decimal.max(new Decimal(1).minus(due.div(net)), 0), 1);
}

type Bases = Awaited<ReturnType<typeof documentBases>>;
const BASE_KEYS = ["order_total", "bill_total", "labour", "profit", "order_paid", "cogs"] as const;
type FrozenBases = Partial<Record<(typeof BASE_KEYS)[number], string>>;
const thaw = (f: FrozenBases): Bases => Object.fromEntries(BASE_KEYS.map((k) => [k, new Decimal(f[k] ?? 0)])) as Bases;

/**
 * Merging invoices keeps who earned what: before a bill's lines move to the kept invoice, what it earns on is frozen
 * on it (meta.commissionBases). It keeps earning on that, under its own maker's rules, while the merged invoice stands;
 * the kept invoice earns only on the rest. Call inside the merge transaction, before the lines move.
 */
/** Bills merged into this one (bases frozen on them) — they keep earning for their own makers. */
async function mergedKids(tx: Tx, bid: number, docId: number) {
  return tx.execute<{ id: number; b: FrozenBases }>(sql`select id::int, meta->'commissionBases' as b from documents
    where business_id = ${bid} and type = 'sale' and (meta->'mergedInto'->>'id')::bigint = ${docId} and meta ? 'commissionBases'`);
}
/** What this bill itself earns on: its bases less the parts of the bills merged into it. */
async function ownBases(tx: Tx, bid: number, docId: number, usedOnly = false): Promise<Bases> {
  // a used-only rule reads the bill's own used lines (bases frozen on merged bills carry no used split)
  if (usedOnly) return documentBases(tx, bid, docId, { usedOnly: true });
  const [own, kids] = await Promise.all([documentBases(tx, bid, docId), mergedKids(tx, bid, docId)]);
  const less = kids.map((r) => thaw(r.b));
  return Object.fromEntries(BASE_KEYS.map((k) => [k, Decimal.max(less.reduce((a, x) => a.minus(x[k]), own[k]), 0)])) as Bases;
}

export async function freezeMergeBases(tx: Tx, bid: number, docId: number) {
  const b = await ownBases(tx, bid, docId);
  const frozen: FrozenBases = Object.fromEntries(BASE_KEYS.map((k) => [k, b[k].toFixed(4)]));
  await tx.execute(sql`update documents set meta = coalesce(meta, '{}'::jsonb) || jsonb_build_object('commissionBases', ${JSON.stringify(frozen)}::jsonb) where id = ${docId} and business_id = ${bid}`);
}

type Rule = typeof s.commissionRules.$inferSelect;
export function commissionFor(rule: Pick<Rule, "rateType" | "rate">, base: Decimal) {
  if (base.lte(0.005)) return new Decimal(0);
  return rule.rateType === "fixed" ? new Decimal(rule.rate) : base.mul(rule.rate).div(100).toDecimalPlaces(4);
}

const bizOf = (session: Session): Biz => ({ id: session.business!.id, enabledModules: (session.business!.enabledModules ?? null) as Record<string, unknown> | null, timeZone: session.business!.timeZone });

/**
 * Bring the commission ledger of one sale bill (any sub type) in line with what it should be. Call it inside the
 * posting transaction after the bill, a return on it, an edit or a cancellation is written. Cheap when the module is off.
 */
export async function syncDocumentCommissions(tx: Tx, session: Session, docId: number) {
  // every sale path calls this after a bill changes: the customer's loyalty points follow the same changes
  await syncDocumentLoyalty(tx, session.business!.id, docId);
  return syncCore(tx, bizOf(session), docId, false);
}

/**
 * A payment on a bill changed (documents.refreshPaid): re-sync when the business has any "when paid" rule, so that
 * commission follows the money in. Loads the business itself — payments are posted from many services.
 */
export async function syncPaidCommissions(tx: Tx, docId: number) {
  const [d] = await tx.execute<{ business_id: number; type: string }>(sql`select business_id::int, type from documents where id = ${docId}`);
  if (!d || d.type !== "sale") return { changed: 0 };
  // loyalty "earn when the bill is fully paid" follows the money too
  await syncDocumentLoyalty(tx, Number(d.business_id), docId);
  const [b] = await tx.execute<{ has: boolean; enabled_modules: Record<string, unknown> | null; time_zone: string | null }>(sql`
    select exists (select 1 from commission_rules where business_id = ${d.business_id} and basis = 'order_paid') as has, enabled_modules, time_zone from businesses where id = ${d.business_id}`);
  if (!b?.has) return { changed: 0 };
  return syncCore(tx, { id: Number(d.business_id), enabledModules: b.enabled_modules, timeZone: b.time_zone }, docId, false);
}

/**
 * `backfill` ("Recalculate period"): a bill that had no rule in force for its earner when it was billed takes the
 * earner's rule active now. Once applied, that rule keeps counting for the bill (later returns / cancels reverse it).
 */
async function syncCore(tx: Tx, biz: Biz, docId: number, backfill: boolean): Promise<{ changed: number }> {
  const bid = biz.id;
  const existing = await tx.select({ ruleId: s.commissionEntries.ruleId, sum: sql<string>`sum(${s.commissionEntries.amount})::text` }).from(s.commissionEntries)
    .where(and(eq(s.commissionEntries.businessId, bid), eq(s.commissionEntries.sourceType, "document"), eq(s.commissionEntries.sourceId, docId)))
    .groupBy(s.commissionEntries.ruleId);
  if (!biz.enabledModules?.commissions && !existing.length) return { changed: 0 };
  const [d] = await tx.select({ id: s.documents.id, type: s.documents.type, status: s.documents.status, subType: s.documents.subType, createdBy: s.documents.createdBy, commissionAgentId: s.documents.commissionAgentId, finalisedAt: s.documents.finalisedAt, docDate: s.documents.docDate, meta: s.documents.meta })
    .from(s.documents).where(and(eq(s.documents.id, docId), eq(s.documents.businessId, bid)));
  if (!d || d.type !== "sale") return { changed: 0 };
  const meta = (d.meta ?? {}) as { mergedInto?: { id: number }; commissionBases?: FrozenBases };
  // merged into another invoice (with its bases frozen): it stands or falls with that invoice
  const frozen = meta.mergedInto && meta.commissionBases ? meta.commissionBases : null;
  let status = d.status;
  if (frozen) {
    const [t] = await tx.select({ status: s.documents.status }).from(s.documents).where(and(eq(s.documents.id, Number(meta.mergedInto!.id)), eq(s.documents.businessId, bid)));
    status = t?.status === "final" ? "final" : "cancelled";
  }
  const live = await earnerOf(tx, bid, d);
  const billed = status === "final" && live.earner != null && live.at != null;
  const had = new Map(existing.map((e) => [e.ruleId, new Decimal(e.sum)]));
  const hadRules = had.size ? await tx.select().from(s.commissionRules).where(and(eq(s.commissionRules.businessId, bid), inArray(s.commissionRules.id, [...had.keys()]))) : [];
  // the earner's rules for this module that were in force when the bill was made
  let applicable = billed ? await tx.select().from(s.commissionRules).where(and(
    eq(s.commissionRules.businessId, bid), eq(s.commissionRules.userId, live.earner!), eq(s.commissionRules.module, live.module),
    sql`${s.commissionRules.createdAt} <= ${live.at!.toISOString()}::timestamptz`,
    sql`(${s.commissionRules.deactivatedAt} is null or ${s.commissionRules.deactivatedAt} > ${live.at!.toISOString()}::timestamptz)`)) : [];
  if (billed && !applicable.length) {
    // filled in by an earlier "Recalculate period": that rule keeps counting for this bill
    applicable = hadRules.filter((r) => r.userId === live.earner && r.module === live.module);
    if (!applicable.length && backfill) applicable = await tx.select().from(s.commissionRules).where(and(eq(s.commissionRules.businessId, bid), eq(s.commissionRules.userId, live.earner!), eq(s.commissionRules.module, live.module), eq(s.commissionRules.isActive, true)));
  }
  const rules = [...applicable, ...hadRules.filter((r) => !applicable.some((a) => a.id === r.id))];
  if (!rules.length) return { changed: frozen ? 0 : await followKids(tx, biz, bid, docId, backfill) };
  // bills merged into this one keep their own part (frozen on them): this one earns on the rest
  const bases: Bases | null = applicable.length ? (frozen ? thaw(frozen) : await ownBases(tx, bid, docId)) : null;
  const usedBases: Bases | null = applicable.some((r) => r.usedOnly) && !frozen ? await ownBases(tx, bid, docId, true) : null;
  const tz = biz.timeZone;
  // "when paid" entries are dated when the money came in (the latest payment on the bill), not on the billing day
  let paidAt: Date | null | undefined;
  const lastPaid = async () => {
    if (paidAt !== undefined) return paidAt;
    const [x] = await tx.execute<{ at: string | null }>(sql`select max(p.paid_at)::text as at from payment_allocations pa join payments p on p.id = pa.payment_id where pa.document_id = ${docId} and p.deleted_at is null`);
    paidAt = x?.at ? new Date(x.at) : null;
    return paidAt;
  };
  let changed = 0;
  for (const rule of rules) {
    const on = applicable.some((r) => r.id === rule.id);
    const from = rule.usedOnly ? usedBases : bases;
    let base = on && from ? from[rule.basis as CommissionBasis] ?? new Decimal(0) : new Decimal(0);
    // a fixed amount "when paid" is earned once the whole bill is paid
    if (rule.basis === "order_paid" && rule.rateType === "fixed" && from && base.lt(from.order_total.minus(0.005))) base = new Decimal(0);
    const target = on ? commissionFor(rule, base) : new Decimal(0);
    const before = had.get(rule.id) ?? new Decimal(0);
    const delta = target.minus(before);
    if (delta.abs().lt(0.005)) continue;
    const first = !had.has(rule.id);
    const when = rule.basis === "order_paid" && on && delta.gt(0) ? ((await lastPaid()) ?? new Date()) : first && live.at ? live.at : new Date();
    await tx.insert(s.commissionEntries).values({
      businessId: bid, userId: rule.userId, ruleId: rule.id, module: rule.module, basis: rule.basis, rateType: rule.rateType, rate: rule.rate,
      sourceType: "document", sourceId: docId, baseAmount: base.toFixed(4), amount: delta.toFixed(4),
      entryDate: localDay(when, tz),
      note: status === "cancelled" ? (frozen ? "Merged bill cancelled" : "Bill cancelled") : !on ? "No longer earns on this bill" : rule.basis === "order_paid" ? (delta.gt(0) ? "Payment received" : "Payment reduced") : first ? (backfill ? "Recalculated" : null) : frozen ? "Merged into another bill" : "Bill changed",
    });
    changed++;
  }
  if (!frozen) changed += await followKids(tx, biz, bid, docId, backfill);
  return { changed };
}
/** This invoice was cancelled / restored: the bills merged into it follow. */
async function followKids(tx: Tx, biz: Biz, bid: number, docId: number, backfill: boolean) {
  let n = 0;
  for (const k of await mergedKids(tx, bid, docId)) n += (await syncCore(tx, biz, Number(k.id), backfill)).changed;
  return n;
}

// ───────────────────────────── recalculate a period ─────────────────────────────
export const recalcSchema = z.object({
  from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Pick the start date"),
  to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Pick the end date"),
}).refine((v) => v.from <= v.to, { message: "The start date is after the end date", path: ["to"] });

/**
 * "Recalculate period" (modules/commissions.md §Accrual engine): re-run the sync for every sale bill dated in the
 * period. Bills whose ledger disagrees are corrected; bills that had no rule for their earner when billed take the
 * earner's rule active now. Entries already written stay — corrections are signed deltas, as always.
 */
export async function recalculateCommissions(tx: Tx, session: Session, input: z.infer<typeof recalcSchema>) {
  const bid = session.business!.id, tz = session.business!.timeZone ?? "Asia/Kolkata";
  const days = Math.round((new Date(`${input.to}T00:00:00Z`).getTime() - new Date(`${input.from}T00:00:00Z`).getTime()) / 86400000);
  if (days > 366) throw new AppError("Recalculate at most one year at a time", "to");
  // one recalculation at a time per business
  await tx.execute(sql`select pg_advisory_xact_lock(hashtext('commission_recalc'), ${bid}::int)`);
  const docs = await tx.execute<{ id: number }>(sql`select id::int from documents where business_id = ${bid} and type = 'sale' and status in ('final', 'cancelled')
    and doc_date >= (${input.from}::date)::timestamp at time zone ${tz} and doc_date < (${input.to}::date + 1)::timestamp at time zone ${tz}
    order by doc_date, id limit 20001`);
  if (docs.length > 20000) throw new AppError("More than 20,000 bills in this period — pick a shorter one", "to");
  const biz = bizOf(session);
  let changed = 0, touched = 0;
  for (const d of docs) { const r = await syncCore(tx, biz, Number(d.id), true); changed += r.changed; if (r.changed) touched++; }
  await logEvent(tx, { businessId: bid, userId: session.user.id, entity: "commission_recalc", entityId: bid, action: "recalculated", changes: { ...input, bills: docs.length, changed, touched } });
  return { bills: docs.length, bills_changed: touched, entries: changed };
}

// ───────────────────────────── rules ─────────────────────────────
export const ruleSchema = z.object({
  userId: z.coerce.number().int(),
  module: z.enum(s.COMMISSION_MODULES),
  basis: z.enum(s.COMMISSION_BASES),
  rateType: z.enum(["percentage", "fixed"]).default("percentage"),
  rate: z.coerce.number().min(0, "Rate can't be negative").max(1_000_000),
  /** sale rules: earn on the used (second-hand) items of a bill only */
  usedOnly: z.boolean().default(false),
}).refine((r) => !r.usedOnly || r.module === "sale", { message: "Only a sales rule can be limited to used items", path: ["usedOnly"] })
  .refine((r) => COMMISSION_BASES_FOR[r.module].includes(r.basis), { message: "That basis is not available for this module", path: ["basis"] })
  .refine((r) => r.rateType !== "percentage" || r.rate <= 100, { message: "A percentage can't be more than 100", path: ["rate"] });

async function assertStaff(tx: Tx, bid: number, userId: number) {
  const [u] = await tx.select({ id: s.users.id }).from(s.users).where(and(eq(s.users.id, userId), eq(s.users.businessId, bid), isNull(s.users.deletedAt)));
  if (!u) throw new AppError("Pick a staff member", "userId");
}

/**
 * Add a rule. One active rule per person and module — plus, for sales, one "used items only" rule beside it: the
 * person's active rule of the same kind is closed first.
 */
export async function saveRule(tx: Tx, session: Session, input: z.infer<typeof ruleSchema>) {
  const bid = session.business!.id;
  await assertStaff(tx, bid, input.userId);
  const now = new Date();
  const closed = await tx.update(s.commissionRules).set({ isActive: false, deactivatedAt: now })
    .where(and(eq(s.commissionRules.businessId, bid), eq(s.commissionRules.userId, input.userId), eq(s.commissionRules.module, input.module), eq(s.commissionRules.usedOnly, input.usedOnly), eq(s.commissionRules.isActive, true)))
    .returning({ id: s.commissionRules.id });
  const [r] = await tx.insert(s.commissionRules).values({ businessId: bid, userId: input.userId, module: input.module, basis: input.basis, rateType: input.rateType, rate: new Decimal(input.rate).toFixed(4), usedOnly: input.usedOnly, createdBy: session.user.id, createdAt: now })
    .returning({ id: s.commissionRules.id });
  await logEvent(tx, { businessId: bid, userId: session.user.id, entity: "commission_rule", entityId: r!.id, action: "created", changes: { ...input, replaced: closed.map((c) => c.id) } });
  return { id: r!.id };
}

export async function stopRule(tx: Tx, session: Session, id: number) {
  const bid = session.business!.id;
  const [r] = await tx.update(s.commissionRules).set({ isActive: false, deactivatedAt: new Date() })
    .where(and(eq(s.commissionRules.id, id), eq(s.commissionRules.businessId, bid), eq(s.commissionRules.isActive, true))).returning({ id: s.commissionRules.id });
  if (!r) throw new AppError("That rule is not active", undefined, "CONFLICT");
  await logEvent(tx, { businessId: bid, userId: session.user.id, entity: "commission_rule", entityId: id, action: "stopped", changes: {} });
  return { id };
}

export async function listRules(session: Session, opts: { userId?: number | null; activeOnly?: boolean } = {}) {
  const db = await getDb();
  const bid = session.business!.id;
  return db.select({
    id: s.commissionRules.id, userId: s.commissionRules.userId, module: s.commissionRules.module, basis: s.commissionRules.basis, rateType: s.commissionRules.rateType, rate: s.commissionRules.rate, usedOnly: s.commissionRules.usedOnly,
    isActive: s.commissionRules.isActive, createdAt: s.commissionRules.createdAt, deactivatedAt: s.commissionRules.deactivatedAt,
    name: sql<string>`trim(${s.users.firstName} || ' ' || coalesce(${s.users.lastName}, ''))`,
  }).from(s.commissionRules).innerJoin(s.users, eq(s.users.id, s.commissionRules.userId))
    .where(and(eq(s.commissionRules.businessId, bid), opts.userId ? eq(s.commissionRules.userId, opts.userId) : undefined, opts.activeOnly ? eq(s.commissionRules.isActive, true) : undefined))
    .orderBy(desc(s.commissionRules.isActive), asc(s.users.firstName), asc(s.commissionRules.module), desc(s.commissionRules.id));
}

/** Staff who can be given a rule (active users of this business). */
export async function commissionStaff(session: Session) {
  const db = await getDb();
  return db.select({ id: s.users.id, name: sql<string>`trim(${s.users.firstName} || ' ' || coalesce(${s.users.lastName}, ''))`, agent: s.users.isCommissionAgent })
    .from(s.users).where(and(eq(s.users.businessId, session.business!.id), isNull(s.users.deletedAt), eq(s.users.isActive, true))).orderBy(asc(s.users.firstName));
}

/**
 * Sales agents to pick on a bill (POS, sale form). Empty when the commissions module is off or the business pays the
 * biller (`agentMode` logged_in_user); "dedicated agents" lists only users marked as commission agents.
 */
export async function agentOptions(session: Session): Promise<Array<{ id: number; name: string }>> {
  if (!session.business!.enabledModules?.commissions) return [];
  const mode = agentModeOf(session.business!.settings);
  if (mode === "logged_in_user") return [];
  const db = await getDb();
  return db.select({ id: s.users.id, name: sql<string>`trim(${s.users.firstName} || ' ' || coalesce(${s.users.lastName}, ''))` }).from(s.users)
    .where(and(eq(s.users.businessId, session.business!.id), isNull(s.users.deletedAt), eq(s.users.isActive, true), mode === "dedicated_agents" ? eq(s.users.isCommissionAgent, true) : undefined))
    .orderBy(asc(s.users.firstName));
}

/**
 * The agent a menu link or an order was given, when the bill may still go to them: agents are on, and they are still an
 * active staff member (an agent-flagged one in "agents only" mode). Else null, so an order can always be billed.
 */
export async function agentOrNull(tx: Tx, b: { id: number; settings: unknown; enabledModules: Record<string, boolean> | null }, id: number | null | undefined): Promise<number | null> {
  const mode = agentModeOf(b.settings as Record<string, unknown> | null);
  if (!id || mode === "logged_in_user" || !b.enabledModules?.commissions) return null;
  const [u] = await tx.select({ agent: s.users.isCommissionAgent }).from(s.users).where(and(eq(s.users.id, id), eq(s.users.businessId, b.id), isNull(s.users.deletedAt), eq(s.users.isActive, true)));
  return u && (mode !== "dedicated_agents" || u.agent) ? id : null;
}

/** Agents to filter sales by: whoever can be picked now, and whoever has bills from before. Empty without the module. */
export async function agentFilterOptions(session: Session): Promise<Array<{ id: number; name: string }>> {
  if (!session.business!.enabledModules?.commissions) return [];
  const bid = session.business!.id, now = await agentOptions(session);
  const past = await (await getDb()).select({ id: s.users.id, name: sql<string>`trim(${s.users.firstName} || ' ' || coalesce(${s.users.lastName}, ''))` }).from(s.users)
    .where(and(eq(s.users.businessId, bid), sql`${s.users.id} in (select d.commission_agent_id from documents d where d.business_id = ${bid} and d.commission_agent_id is not null)`));
  return [...new Map([...now, ...past].map((u) => [u.id, u])).values()].sort((a, b) => a.name.localeCompare(b.name));
}

export const agentModeSchema = z.object({ agentMode: z.enum(AGENT_MODES) });
/** Settings: who earns the sale commission (modules/commissions.md §Rules — commission_agent_mode). */
export async function saveAgentMode(tx: Tx, session: Session, input: z.infer<typeof agentModeSchema>) {
  const bid = session.business!.id;
  await tx.execute(sql`update businesses set settings = jsonb_set(coalesce(settings, '{}'::jsonb), '{commissions}', coalesce(settings->'commissions', '{}'::jsonb) || ${JSON.stringify({ agentMode: input.agentMode })}::jsonb), updated_at = now() where id = ${bid}`);
  await logEvent(tx, { businessId: bid, userId: session.user.id, entity: "commission_settings", entityId: bid, action: "updated", changes: input });
  return input;
}

// ───────────────────────────── reading the ledger ─────────────────────────────
/** view_all sees everyone; view_own only themselves (null = everyone). */
export function commissionScope(session: Session, userId?: number | null): number | null {
  if (can(session, "commissions.view_all")) return userId ?? null;
  return session.user.id;
}

export type PeriodQ = { from?: string; to?: string; userId?: number | null };
const inPeriod = (col: unknown, q: PeriodQ) => sql`${q.from ? sql`${col} >= ${q.from}::date` : sql`true`} and ${q.to ? sql`${col} <= ${q.to}::date` : sql`true`}`;
/** A payout counts while its expense stands. */
const PAYOUT_LIVE = sql`not exists (select 1 from documents e where e.id = p.expense_document_id and e.status = 'cancelled')`;

/** One row per person: earned / reversed / paid out in the period, and the pending balance (all time). */
export async function commissionSummary(session: Session, q: PeriodQ) {
  const db = await getDb();
  const bid = session.business!.id;
  const only = commissionScope(session, q.userId);
  const rows = await db.execute<{ user_id: number; name: string; earned: string; reversed: string; paid: string; total_earned: string; total_paid: string; entries: number }>(sql`
    with u as (
      select id, trim(first_name || ' ' || coalesce(last_name, '')) as name from users
       where business_id = ${bid} and ${only ? sql`id = ${only}` : sql`(id in (select user_id from commission_entries where business_id = ${bid}) or id in (select user_id from commission_rules where business_id = ${bid} and is_active))`}
    )
    select u.id::int as user_id, u.name,
      coalesce((select sum(amount) from commission_entries c where c.business_id = ${bid} and c.user_id = u.id and c.amount > 0 and ${inPeriod(sql`c.entry_date`, q)}), 0)::text as earned,
      coalesce((select -sum(amount) from commission_entries c where c.business_id = ${bid} and c.user_id = u.id and c.amount < 0 and ${inPeriod(sql`c.entry_date`, q)}), 0)::text as reversed,
      coalesce((select sum(amount) from commission_payouts p where p.business_id = ${bid} and p.user_id = u.id and ${PAYOUT_LIVE} and ${inPeriod(sql`p.paid_on`, q)}), 0)::text as paid,
      coalesce((select sum(amount) from commission_entries c where c.business_id = ${bid} and c.user_id = u.id), 0)::text as total_earned,
      coalesce((select sum(amount) from commission_payouts p where p.business_id = ${bid} and p.user_id = u.id and ${PAYOUT_LIVE}), 0)::text as total_paid,
      (select count(*) from commission_entries c where c.business_id = ${bid} and c.user_id = u.id and ${inPeriod(sql`c.entry_date`, q)})::int as entries
    from u order by u.name`);
  const out = rows.map((r) => {
    const earned = new Decimal(r.earned), reversed = new Decimal(r.reversed), paid = new Decimal(r.paid);
    return { userId: Number(r.user_id), name: r.name, entries: Number(r.entries), earned: earned.toFixed(2), reversed: reversed.toFixed(2), net: earned.minus(reversed).toFixed(2), paid: paid.toFixed(2), pending: new Decimal(r.total_earned).minus(r.total_paid).toFixed(2) };
  });
  const sum = (k: "earned" | "reversed" | "net" | "paid" | "pending") => out.reduce((a, r) => a.plus(r[k]), new Decimal(0)).toFixed(2);
  return { rows: out, totals: { earned: sum("earned"), reversed: sum("reversed"), net: sum("net"), paid: sum("paid"), pending: sum("pending") } };
}

export async function pendingFor(tx: Tx, bid: number, userId: number) {
  const [r] = await tx.execute<{ v: string }>(sql`select (
      coalesce((select sum(amount) from commission_entries where business_id = ${bid} and user_id = ${userId}), 0)
    - coalesce((select sum(amount) from commission_payouts p where p.business_id = ${bid} and p.user_id = ${userId} and ${PAYOUT_LIVE}), 0))::text as v`);
  return new Decimal(r?.v ?? 0);
}

export type EntryRow = { id: number; entryDate: string; module: string; basis: string; rateType: string; rate: string; baseAmount: string; amount: string; note: string | null; sourceId: number | null; docNo: string | null; jobId: number | null; rentalId: number | null; name: string };

/** The ledger lines of the period (newest first), with where they came from. */
export async function listCommissionEntries(session: Session, q: PeriodQ & { page?: number; pageSize?: number }) {
  const db = await getDb();
  const bid = session.business!.id;
  const only = commissionScope(session, q.userId);
  const size = q.pageSize ?? 30, page = Math.max(1, q.page ?? 1);
  const where = sql`c.business_id = ${bid} and ${only ? sql`c.user_id = ${only}` : sql`true`} and ${inPeriod(sql`c.entry_date`, q)}`;
  const rows = await db.execute<{ id: number; entry_date: string; module: string; basis: string; rate_type: string; rate: string; base_amount: string; amount: string; note: string | null; source_id: number | null; doc_no: string | null; job_id: number | null; rental_id: number | null; name: string }>(sql`
    select c.id::int, c.entry_date::text, c.module, c.basis, c.rate_type, c.rate::text, c.base_amount::text, c.amount::text, c.note, c.source_id::int, d.doc_no,
      (select j.id::int from repair_jobs j where j.business_id = ${bid} and j.sale_document_id = c.source_id limit 1) as job_id,
      coalesce((select r.id::int from rental_orders r where r.business_id = ${bid} and r.sale_document_id = c.source_id limit 1),
        (select ib.rental_id::int from rental_interim_bills ib where ib.business_id = ${bid} and ib.document_id = c.source_id limit 1)) as rental_id,
      trim(u.first_name || ' ' || coalesce(u.last_name, '')) as name
    from commission_entries c join users u on u.id = c.user_id left join documents d on d.id = c.source_id and c.source_type = 'document'
    where ${where} order by c.entry_date desc, c.id desc limit ${size} offset ${(page - 1) * size}`);
  const [t] = await db.execute<{ n: number }>(sql`select count(*)::int as n from commission_entries c where ${where}`);
  return {
    total: Number(t?.n ?? 0),
    rows: rows.map((r): EntryRow => ({ id: Number(r.id), entryDate: r.entry_date, module: r.module, basis: r.basis, rateType: r.rate_type, rate: r.rate, baseAmount: r.base_amount, amount: r.amount, note: r.note, sourceId: r.source_id == null ? null : Number(r.source_id), docNo: r.doc_no, jobId: r.job_id == null ? null : Number(r.job_id), rentalId: r.rental_id == null ? null : Number(r.rental_id), name: r.name })),
  };
}

export async function listPayouts(session: Session, q: PeriodQ) {
  const db = await getDb();
  const bid = session.business!.id;
  const only = commissionScope(session, q.userId);
  return db.execute<{ id: number; paid_on: string; amount: string; note: string | null; doc_no: string | null; expense_id: number | null; cancelled: boolean; name: string }>(sql`
    select p.id::int, p.paid_on::text, p.amount::text, p.note, e.doc_no, p.expense_document_id::int as expense_id, coalesce(e.status = 'cancelled', false) as cancelled, trim(u.first_name || ' ' || coalesce(u.last_name, '')) as name
    from commission_payouts p join users u on u.id = p.user_id left join documents e on e.id = p.expense_document_id
    where p.business_id = ${bid} and ${only ? sql`p.user_id = ${only}` : sql`true`} and ${inPeriod(sql`p.paid_on`, q)} order by p.paid_on desc, p.id desc limit 200`);
}

// ───────────────────────────── payouts ─────────────────────────────
export const payoutSchema = z.object({
  userId: z.coerce.number().int(),
  amount: z.coerce.number().positive("Enter the amount"),
  paidOn: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Pick the date"),
  locationId: z.coerce.number().int({ message: "Pick the location" }),
  paymentMethodId: z.coerce.number().int({ message: "Pick how it was paid" }),
  accountId: z.preprocess((v) => (v === "" || v == null ? null : v), z.coerce.number().int().nullable()).default(null),
  periodFrom: z.preprocess((v) => (v === "" ? null : v), z.string().nullable()).default(null),
  periodTo: z.preprocess((v) => (v === "" ? null : v), z.string().nullable()).default(null),
  note: z.preprocess((v) => (typeof v === "string" && v.trim() === "" ? null : v), z.string().trim().max(300).nullable()).default(null),
});

/** Hand commission to a person: an expense (category "Staff commission", paid now) + the payout row. */
export async function payCommission(tx: Tx, session: Session, input: z.infer<typeof payoutSchema>) {
  const bid = session.business!.id;
  await assertStaff(tx, bid, input.userId);
  // one payout at a time per person (pending is read, then written)
  await tx.execute(sql`select pg_advisory_xact_lock(hashtext('commission_payout'), ${input.userId}::int)`);
  const pending = await pendingFor(tx, bid, input.userId);
  if (new Decimal(input.amount).gt(pending.plus(0.005))) throw new AppError(`Only ${pending.toFixed(2)} is pending for this person`, "amount");
  let [cat] = await tx.select({ id: s.expenseCategories.id }).from(s.expenseCategories).where(and(eq(s.expenseCategories.businessId, bid), eq(s.expenseCategories.name, "Staff commission"), isNull(s.expenseCategories.deletedAt))).limit(1);
  if (!cat) [cat] = await tx.insert(s.expenseCategories).values({ businessId: bid, name: "Staff commission" }).returning({ id: s.expenseCategories.id });
  const [u] = await tx.select({ name: sql<string>`trim(${s.users.firstName} || ' ' || coalesce(${s.users.lastName}, ''))` }).from(s.users).where(eq(s.users.id, input.userId));
  const period = input.periodFrom || input.periodTo ? ` (${input.periodFrom ?? "…"} to ${input.periodTo ?? "…"})` : "";
  const exp = await createExpenseTx(tx, session, {
    expenseCategoryId: cat!.id, locationId: input.locationId, docDate: input.paidOn, amount: input.amount, taxAmount: 0, contactId: null, expenseForUserId: input.userId,
    referenceNo: null, notes: `Commission to ${u?.name ?? "staff"}${period}${input.note ? ` — ${input.note}` : ""}`, payNow: true, paymentMethodId: input.paymentMethodId, accountId: input.accountId, paymentRef: null,
    meta: { commissionPayout: true },
  });
  const [p] = await tx.insert(s.commissionPayouts).values({ businessId: bid, userId: input.userId, amount: new Decimal(input.amount).toFixed(4), paidOn: input.paidOn, expenseDocumentId: exp.id, paymentId: exp.paymentId,
    periodFrom: input.periodFrom, periodTo: input.periodTo, note: input.note, createdBy: session.user.id }).returning({ id: s.commissionPayouts.id });
  await logEvent(tx, { businessId: bid, userId: session.user.id, entity: "commission_payout", entityId: p!.id, action: "created", changes: { userId: input.userId, amount: input.amount, expense: exp.docNo } });
  return { id: p!.id, expenseId: exp.id, docNo: exp.docNo };
}

// ───────────────────────────── statement ─────────────────────────────
/**
 * One earner's commission statement for a period (print view): balance brought forward (entries − live payouts before
 * the period), every entry and payout in it, and the balance carried forward.
 */
export async function commissionStatement(session: Session, q: { userId: number; from: string; to: string }) {
  const db = await getDb();
  const bid = session.business!.id;
  const userId = commissionScope(session, q.userId) ?? q.userId;
  const [u] = await db.select({ id: s.users.id, name: sql<string>`trim(${s.users.firstName} || ' ' || coalesce(${s.users.lastName}, ''))`, mobile: s.users.mobile })
    .from(s.users).where(and(eq(s.users.id, userId), eq(s.users.businessId, bid)));
  if (!u) return null;
  const [open] = await db.execute<{ earned: string; paid: string }>(sql`select
      coalesce((select sum(amount) from commission_entries where business_id = ${bid} and user_id = ${userId} and entry_date < ${q.from}::date), 0)::text as earned,
      coalesce((select sum(amount) from commission_payouts p where p.business_id = ${bid} and p.user_id = ${userId} and p.paid_on < ${q.from}::date and ${PAYOUT_LIVE}), 0)::text as paid`);
  const { rows: entries } = await listCommissionEntries(session, { userId, from: q.from, to: q.to, page: 1, pageSize: 5000 });
  const payouts = await listPayouts(session, { userId, from: q.from, to: q.to });
  const opening = new Decimal(open?.earned ?? 0).minus(open?.paid ?? 0);
  const earned = entries.filter((e) => Number(e.amount) > 0).reduce((a, e) => a.plus(e.amount), new Decimal(0));
  const reversed = entries.filter((e) => Number(e.amount) < 0).reduce((a, e) => a.minus(e.amount), new Decimal(0));
  const paid = payouts.filter((p) => !p.cancelled).reduce((a, p) => a.plus(p.amount), new Decimal(0));
  return {
    user: u, from: q.from, to: q.to,
    entries: [...entries].reverse(), payouts: [...payouts].reverse(),
    opening: opening.toFixed(2), earned: earned.toFixed(2), reversed: reversed.toFixed(2), paid: paid.toFixed(2),
    closing: opening.plus(earned).minus(reversed).minus(paid).toFixed(2),
  };
}
