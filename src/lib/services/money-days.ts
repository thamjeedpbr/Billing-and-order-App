import "server-only";
import { and, asc, desc, eq, gt, isNull, lt, ne, sql, type SQL } from "drizzle-orm";
import { z } from "zod";
import Decimal from "decimal.js";
import * as s from "@/lib/db/schema";
import { getDb } from "@/lib/db/client";
import { logEvent } from "@/lib/db/log";
import { AppError } from "@/lib/errors";
import { can, ForbiddenError, type Session } from "@/lib/auth/session";
import { allLocations, inMyLocations, payingBranch } from "@/lib/auth/locations";
import { atLocalDate, dayStartOf, shopDay } from "@/lib/dates";
import { fmtDate } from "@/lib/format";
import { branchRule } from "@/lib/payments/branch-accounts";
import { checkDiff, dayLine, totalDiff, type DayCheck, type DayExpect, type DayKind, type DayLine, type DayStatus } from "@/lib/payments/money-day";
import { branchSetups } from "./branch-accounts";
import { WALLET_TOP_UP } from "./customer-balance";
import { assertOpenPeriod } from "./period-lock";
import type { Tx } from "./stock";
import { branchTransfers } from "./transfers";

/**
 * Daily money report (docs/modules/payments.md §3f, docs/mockups/daily-money-report.html): what came into and went out of
 * a branch's accounts on a day, and the day's steps: start (count the drawer), close (count again, compare every way of
 * paying) and verify (a manager agrees). One `money_days` row per branch and day.
 *
 * The cash expected in the drawer runs from count to count: the last count + the cash entered since. So it is right for
 * a branch on the master's cash account too, where the account itself holds other branches' cash.
 */
const need = (session: Session, key: string) => { if (!can(session, key)) throw new ForbiddenError(key); };
/** The shop's clock: its time zone and the hour its day starts (docs/43 §3.5). */
type Clock = { tz: string; h: number };
const TZ = (session: Session): Clock => ({ tz: session.business!.timeZone ?? "Asia/Kolkata", h: dayStartOf(session.business) });
const SHORT = "sys:cash_short_excess";
type Db = Pick<Tx, "select" | "execute">;
type DayRow = typeof s.moneyDays.$inferSelect;

/** The branch's active ways of paying and where each one's money goes there. */
async function branchMethods(db: Db, bid: number, branchId: number) {
  const [methods, setups] = await Promise.all([
    db.select({ id: s.paymentMethods.id, name: s.paymentMethods.name, kind: s.paymentMethods.kind, isCash: s.paymentMethods.isCash, defaultAccountId: s.paymentMethods.defaultAccountId }).from(s.paymentMethods)
      .where(and(eq(s.paymentMethods.businessId, bid), isNull(s.paymentMethods.deletedAt), eq(s.paymentMethods.isActive, true))).orderBy(s.paymentMethods.sortOrder, s.paymentMethods.id),
    branchSetups(db as Tx, bid),
  ]);
  const setup = setups.find((b) => b.id === branchId)?.setup;
  return methods.filter((m) => m.kind !== "credit" && !branchRule(setup, m.id)?.off)
    .map((m) => ({ id: Number(m.id), name: m.name, kind: m.kind, cash: m.isCash === true, accountId: Number(branchRule(setup, m.id)?.accountId ?? m.defaultAccountId) || null }));
}

/** The drawer: the branch's cash method, its account, and which payments are this branch's cash. */
async function drawerOf(db: Db, bid: number, branchId: number) {
  const m = (await branchMethods(db, bid, branchId)).find((x) => x.cash);
  if (!m) return null;
  const [a] = m.accountId ? await db.select({ id: s.paymentAccounts.id, name: s.paymentAccounts.name, locationId: s.paymentAccounts.locationId }).from(s.paymentAccounts).where(and(eq(s.paymentAccounts.id, m.accountId), eq(s.paymentAccounts.businessId, bid))) : [];
  const own = !!a && Number(a.locationId) === branchId;
  const mine: SQL = !a ? sql`p.account_id is null and p.location_id = ${branchId} and exists (select 1 from payment_methods pm where pm.id = p.payment_method_id and pm.is_cash)`
    : own ? sql`p.account_id = ${a.id}` : sql`p.account_id = ${a.id} and p.location_id = ${branchId}`;
  return { methodId: m.id, name: m.name, account: a ?? null, own, mine };
}
type Drawer = NonNullable<Awaited<ReturnType<typeof drawerOf>>>;

/** Cash in minus out entered since a count, less what was in that count and has been removed since. */
async function cashSince(db: Db, bid: number, drawer: Drawer, at: Date, countEntryId: number | null) {
  const t = at.toISOString();
  const [r] = await db.execute<{ v: string }>(sql`
    select coalesce(sum((case when p.direction = 'in' then p.amount else -p.amount end) * (case when p.created_at > ${t}::timestamptz then 1 else -1 end)), 0) as v from payments p
     where p.business_id = ${bid} and ${drawer.mine} and p.id is distinct from ${countEntryId}
       and ((p.created_at > ${t}::timestamptz and p.deleted_at is null) or (p.created_at <= ${t}::timestamptz and p.deleted_at > ${t}::timestamptz))`);
  return new Decimal(r?.v ?? 0);
}

const countedCash = (d: Pick<DayRow, "checks">) => d.checks.find((c) => c.cash)?.counted ?? null;

/** What should be in the drawer now, from the last closing; null = never counted here (the first count is the start). */
async function openingExpected(db: Db, bid: number, branchId: number, today: string, drawer: Drawer | null) {
  const [last] = await db.select().from(s.moneyDays).where(and(eq(s.moneyDays.businessId, bid), eq(s.moneyDays.locationId, branchId), lt(s.moneyDays.day, today))).orderBy(desc(s.moneyDays.day)).limit(1);
  const counted = last && last.status !== "open" && last.closedAt ? countedCash(last) : null;
  const expected = drawer && last?.closedAt && counted != null ? new Decimal(counted).plus(await cashSince(db, bid, drawer, last.closedAt, last.closingPaymentId)).toFixed(2) : null;
  return { last: last ?? null, counted, expected };
}

/** What the closing check compares: the drawer, and the day's receipts of every other way of paying that was used. */
async function closingExpected(db: Db, bid: number, d: DayRow, tz: Clock): Promise<DayExpect[]> {
  const drawer = await drawerOf(db, bid, Number(d.locationId));
  const out: DayExpect[] = [];
  if (drawer) out.push({ name: drawer.name, kind: "cash", cash: true, expected: new Decimal(d.openingCounted ?? 0).plus(await cashSince(db, bid, drawer, d.openedAt, d.openingPaymentId)).toFixed(2) });
  const { start, end } = span(d.day, tz);
  // money that only changed its name inside the app (a deposit kept as wallet money) never reached the UPI app or the card machine
  const rows = await db.execute<{ name: string; kind: string; total: string }>(sql`
    select pm.name, pm.kind, sum(p.amount) as total from payments p join payment_methods pm on pm.id = p.payment_method_id left join money_vouchers v on v.id = p.voucher_id
     where p.business_id = ${bid} and p.location_id = ${d.locationId} and p.deleted_at is null and p.direction = 'in' and p.paid_at >= ${start} and p.paid_at < ${end}
       and not pm.is_cash and pm.kind not in ('credit', 'loyalty') and p.transfer_id is null and v.reason is null and p.ledger_key is distinct from ${SHORT} and p.refund_of_payment_id is null
       and not (coalesce(p.note, '') like ${`${WALLET_TOP_UP}%`} and exists (select 1 from payments o where o.business_id = p.business_id and o.created_at = p.created_at and o.direction = 'out' and o.is_refund and o.contact_id = p.contact_id and o.amount = p.amount))
     group by pm.id, pm.name, pm.kind, pm.sort_order order by pm.sort_order, pm.id`);
  return [...out, ...rows.map((r) => ({ name: r.name, kind: r.kind, cash: false, expected: new Decimal(r.total).toFixed(2) }))];
}

/** The shop's day on the business clock, as instants. */
function span(day: string, { tz, h }: Clock) {
  const from = `T${String(h).padStart(2, "0")}:00`;
  const next = new Date(`${day}T00:00:00Z`); next.setUTCDate(next.getUTCDate() + 1);
  return { start: atLocalDate(`${day}${from}`, tz).toISOString(), end: atLocalDate(`${next.toISOString().slice(0, 10)}${from}`, tz).toISOString() };
}

async function lockBranch(tx: Tx, session: Session, branchId: number) {
  const bid = session.business!.id;
  const [b] = await tx.select({ id: s.locations.id, name: s.locations.name }).from(s.locations).where(and(eq(s.locations.id, branchId), eq(s.locations.businessId, bid), isNull(s.locations.deletedAt)));
  if (!b || !inMyLocations(session, branchId)) throw new AppError("No access to this branch", "locationId");
  await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`${bid}:money_day:${branchId}`}, 0))`);
  return b;
}

/** A count that is short or extra: the cash account is set to what was counted, as a register's close does. */
async function postDifference(tx: Tx, session: Session, branchId: number, drawer: Drawer, diff: Decimal, at: Date, paidAt: Date, note: string) {
  if (diff.abs().lt(0.01)) return null;
  const [p] = await tx.insert(s.payments).values({ businessId: session.business!.id, locationId: branchId, contactId: null, direction: diff.gt(0) ? "in" : "out", paymentMethodId: drawer.methodId, accountId: drawer.account?.id ?? null,
    amount: diff.abs().toFixed(2), paidAt, createdAt: at, ledgerKey: SHORT, note, createdBy: session.user.id }).returning({ id: s.payments.id });
  return Number(p!.id);
}
const now = async (tx: Tx) => new Date((await tx.execute<{ t: string }>(sql`select clock_timestamp() as t`))[0]!.t);
const CHANGED = "New money came in while you were counting. Check the figures again.";
const why = z.string().trim().max(300).nullable().default(null);
/** A counted amount as typed; 0 is a count, an empty box is not. */
const counted = z.string().trim().regex(/^\d{1,12}(\.\d{0,2})?$/, "Enter the amount you counted");

export const startDaySchema = z.object({ locationId: z.coerce.number().int().positive(), counted: counted.nullable().default(null), /** what the screen said should be there */ seen: z.string().nullable().default(null), note: why });
export async function startDayTx(tx: Tx, session: Session, input: z.infer<typeof startDaySchema>) {
  need(session, "account.day_count");
  const bid = session.business!.id, tz = TZ(session), branch = await lockBranch(tx, session, input.locationId);
  const at = await now(tx), day = shopDay(at, tz.tz, tz.h);
  const [same] = await tx.select({ id: s.moneyDays.id }).from(s.moneyDays).where(and(eq(s.moneyDays.businessId, bid), eq(s.moneyDays.locationId, branch.id), eq(s.moneyDays.day, day)));
  if (same) throw new AppError(`${branch.name} is already started today`);
  const drawer = await drawerOf(tx, bid, Number(branch.id));
  const { last, expected } = await openingExpected(tx, bid, Number(branch.id), day, drawer);
  if (last?.status === "open") throw new AppError(`${fmtDate(last.day)} is still open for ${branch.name}. Close it first.`);
  if (drawer && input.counted == null) throw new AppError("Count the cash in the drawer", "counted");
  await assertOpenPeriod(tx, bid, day);
  const diff = drawer && expected != null ? new Decimal(input.counted!).minus(expected) : new Decimal(0);
  if (expected != null && input.seen != null && !new Decimal(input.seen).eq(expected)) throw new AppError(CHANGED);
  if (!diff.isZero() && (input.note ?? "").length < 3) throw new AppError("Write the reason for the difference", "note");
  const entry = drawer ? await postDifference(tx, session, Number(branch.id), drawer, diff, at, at, `Opening cash difference: ${input.note}`) : null;
  const [d] = await tx.insert(s.moneyDays).values({ businessId: bid, locationId: branch.id, day, status: "open", openedAt: at, openedBy: session.user.id, openingExpected: expected, openingCounted: drawer ? String(input.counted) : null,
    openingNote: diff.isZero() ? null : input.note, openingPaymentId: entry }).returning({ id: s.moneyDays.id });
  await logEvent(tx, { businessId: bid, userId: session.user.id, entity: "money_day", entityId: d!.id, action: "started", changes: { day, branch: branch.name, counted: input.counted, expected } });
  return { id: d!.id };
}

async function loadDay(tx: Tx, session: Session, id: number) {
  const bid = session.business!.id;
  const [d] = await tx.select().from(s.moneyDays).where(and(eq(s.moneyDays.id, id), eq(s.moneyDays.businessId, bid)));
  if (!d) throw new AppError("Day not found");
  const branch = await lockBranch(tx, session, Number(d.locationId));
  const [again] = await tx.select().from(s.moneyDays).where(eq(s.moneyDays.id, id)).for("update");
  return { d: again!, branch };
}

const openRegisters = (db: Db, bid: number, branchId: number) => db.select({ name: sql<string>`trim(${s.users.firstName} || ' ' || coalesce(${s.users.lastName}, ''))` }).from(s.cashRegisters).innerJoin(s.users, eq(s.users.id, s.cashRegisters.userId))
  .where(and(eq(s.cashRegisters.businessId, bid), eq(s.cashRegisters.locationId, branchId), eq(s.cashRegisters.status, "open"))).orderBy(asc(s.cashRegisters.id));

export const closeDaySchema = z.object({ id: z.coerce.number().int().positive(), note: why, denominations: z.record(z.string().max(10), z.coerce.number().int().min(0).max(1_000_000)).nullable().default(null),
  counts: z.array(z.object({ name: z.string().max(120), expected: z.string().max(30), counted })).max(40) });
export async function closeDayTx(tx: Tx, session: Session, input: z.infer<typeof closeDaySchema>) {
  need(session, "account.day_count");
  const bid = session.business!.id, tz = TZ(session);
  const { d, branch } = await loadDay(tx, session, input.id);
  if (d.status !== "open") throw new AppError(`${branch.name} is already closed`);
  const tills = await openRegisters(tx, bid, Number(branch.id));
  if (tills.length) throw new AppError(`Close the cash register of ${tills.map((t) => t.name).join(", ")} first`);
  await assertOpenPeriod(tx, bid, d.day);
  const at = await now(tx);
  const want = await closingExpected(tx, bid, d, tz);
  // the person agreed with the figures on their screen: money that came in since must be looked at, not slipped in
  if (want.length !== input.counts.length || want.some((w, i) => w.name !== input.counts[i]!.name || !new Decimal(w.expected).eq(input.counts[i]!.expected || 0))) throw new AppError(CHANGED);
  const checks: DayCheck[] = want.map((w, i) => ({ ...w, counted: new Decimal(input.counts[i]!.counted).toFixed(2) }));
  const bad = checks.some((c) => !checkDiff(c).isZero());
  if (bad && (input.note ?? "").length < 3) throw new AppError("Write the reason for the difference", "note");
  const cash = checks.find((c) => c.cash), drawer = cash ? await drawerOf(tx, bid, Number(branch.id)) : null;
  const diff = cash ? checkDiff(cash) : new Decimal(0);
  // closed after midnight: the difference still belongs to the day that was counted
  const paidAt = shopDay(at, tz.tz, tz.h) === d.day ? at : new Date(new Date(span(d.day, tz).end).getTime() - 1000);
  const entry = drawer ? await postDifference(tx, session, Number(branch.id), drawer, diff, at, paidAt, `${diff.gt(0) ? "Extra cash" : "Cash short"} at closing: ${input.note}`) : null;
  await tx.update(s.moneyDays).set({ status: "closed", closedAt: at, closedBy: session.user.id, checks, denominations: input.denominations, note: bad ? input.note : null, closingPaymentId: entry, updatedAt: at }).where(eq(s.moneyDays.id, d.id));
  await logEvent(tx, { businessId: bid, userId: session.user.id, entity: "money_day", entityId: d.id, action: "closed", changes: { day: d.day, branch: branch.name, difference: totalDiff(checks).toFixed(2) } });
  return { id: d.id };
}

export const verifyDaySchema = z.object({ id: z.coerce.number().int().positive(), step: z.enum(["verify", "send_back", "open_again"]) });
/**
 * verify      a manager agrees with the count: the day's money is locked (day-lock.ts)
 * send_back   staff count again: the day is open once more, and the difference posted at closing is taken off
 * open_again  a verified day is unlocked for a correction; the count stays, and it is verified again afterwards
 */
export async function verifyDayTx(tx: Tx, session: Session, input: z.infer<typeof verifyDaySchema>) {
  need(session, "account.day_verify");
  const bid = session.business!.id, { d, branch } = await loadDay(tx, session, input.id), at = await now(tx);
  if (input.step === "open_again" ? d.status !== "verified" : d.status !== "closed") throw new AppError(d.status === "open" ? `${branch.name} is not closed yet` : d.status === "verified" ? `${branch.name} is already verified` : `${branch.name} is not verified`);
  if (input.step === "send_back") {
    const [later] = await tx.select({ day: s.moneyDays.day }).from(s.moneyDays).where(and(eq(s.moneyDays.businessId, bid), eq(s.moneyDays.locationId, branch.id), gt(s.moneyDays.day, d.day))).limit(1);
    if (later) throw new AppError(`${branch.name} has already started ${fmtDate(later.day)}, so ${fmtDate(d.day)} can't be counted again`);
    await assertOpenPeriod(tx, bid, d.day);
    if (d.closingPaymentId) await tx.update(s.payments).set({ deletedAt: at, updatedAt: at }).where(and(eq(s.payments.id, d.closingPaymentId), eq(s.payments.businessId, bid)));
    await tx.update(s.moneyDays).set({ status: "open", closedAt: null, closedBy: null, checks: [], denominations: null, closingPaymentId: null, updatedAt: at }).where(eq(s.moneyDays.id, d.id));
  } else {
    const ok = input.step === "verify";
    await tx.update(s.moneyDays).set({ status: ok ? "verified" : "closed", verifiedAt: ok ? at : null, verifiedBy: ok ? session.user.id : null, updatedAt: at }).where(eq(s.moneyDays.id, d.id));
  }
  await logEvent(tx, { businessId: bid, userId: session.user.id, entity: "money_day", entityId: d.id, action: input.step === "verify" ? "verified" : input.step === "send_back" ? "sent_back" : "opened_again", changes: { day: d.day, branch: branch.name } });
  return { id: d.id };
}

/** A payment's column on the report. `v` = its voucher. */
const KIND = sql`case when p.ledger_key = ${SHORT} then 'diff' when v.reason = 'share' then 'share' when p.transfer_id is not null or v.reason in ('self', 'master', 'branch') then 'move'
  when p.direction = 'in' or p.is_change_return then 'in' else 'out' end`;
const SIGNED = sql`case when p.direction = 'in' then p.amount else -p.amount end`;

/** The day's money by branch, account and kind. */
async function daySums(db: Db, bid: number, day: string, tz: Clock) {
  const { start, end } = span(day, tz);
  const rows = await db.execute<{ location_id: number | null; account_id: number | null; kind: DayKind; amount: string }>(sql`
    select p.location_id, p.account_id, ${KIND} as kind, sum(${SIGNED}) as amount from payments p left join money_vouchers v on v.id = p.voucher_id
     where p.business_id = ${bid} and p.deleted_at is null and p.paid_at >= ${start} and p.paid_at < ${end} group by 1, 2, 3`);
  return rows.map((r) => ({ branch: r.location_id == null ? null : Number(r.location_id), account: r.account_id == null ? null : Number(r.account_id), kind: r.kind, amount: r.amount }));
}

/** Every account and what it held when the day began. */
async function accountsAt(db: Db, bid: number, day: string, tz: Clock) {
  const rows = await db.execute<{ id: number; name: string; location_id: number | null; gone: boolean; opening: string }>(sql`
    select a.id, a.name, a.location_id, (a.deleted_at is not null or a.is_closed) as gone,
           a.opening_balance + coalesce((select sum(${SIGNED}) from payments p where p.account_id = a.id and p.business_id = ${bid} and p.deleted_at is null and p.paid_at < ${span(day, tz).start}), 0) as opening
      from payment_accounts a where a.business_id = ${bid} order by a.name, a.id`);
  return rows.map((r) => ({ id: Number(r.id), name: r.name, branch: r.location_id == null ? null : Number(r.location_id), gone: r.gone, opening: new Decimal(r.opening).toFixed(2) }));
}

const NO_ACCOUNT = "Not put in any account";
const byWho = async (db: Db, ids: Array<number | null>) => {
  const want = [...new Set(ids.filter((i): i is number => i != null).map(Number))];
  if (!want.length) return new Map<number, string>();
  const rows = await db.execute<{ id: number; name: string }>(sql`select id, trim(first_name || ' ' || coalesce(last_name, '')) as name from users where id in (${sql.join(want.map((i) => sql`${i}`), sql`, `)})`);
  return new Map(rows.map((r) => [Number(r.id), r.name]));
};

const validDay = (v: string | null | undefined, today: string) => (v && /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(v)) && new Date(`${v}T00:00:00Z`).toISOString().startsWith(v) && v <= today ? v : today);

/** Money dated on the day that was entered, or taken out, after it was counted and closed. */
async function afterClosing(db: Db, bid: number, d: DayRow, tz: Clock) {
  if (!d.closedAt) return null;
  const { start, end } = span(d.day, tz), t = d.closedAt.toISOString();
  const [r] = await db.execute<{ n: number; v: string }>(sql`
    select count(*)::int as n, coalesce(sum((${SIGNED}) * (case when p.deleted_at is null then 1 else -1 end)), 0) as v from payments p
     where p.business_id = ${bid} and p.location_id = ${d.locationId} and p.paid_at >= ${start} and p.paid_at < ${end} and p.id is distinct from ${d.closingPaymentId}
       and ((p.created_at > ${t}::timestamptz and p.deleted_at is null) or (p.created_at <= ${t}::timestamptz and p.deleted_at > ${t}::timestamptz))`);
  return r && r.n > 0 ? { count: Number(r.n), net: new Decimal(r.v).toFixed(2) } : null;
}

const canUse = (session: Session) => can(session, "account.day_view") || can(session, "account.day_count") || can(session, "account.day_verify");

/** Everything the report and its steps show for one branch and day; null = the person has no branch. */
export async function dayPage(session: Session, ask: { branch: number | null; date?: string | null }) {
  if (!canUse(session)) throw new ForbiddenError("account.day_view");
  const db = await getDb(); const bid = session.business!.id, tz = TZ(session), today = shopDay(new Date(), tz.tz, tz.h), day = validDay(ask.date, today);
  const branches = (await db.select({ id: s.locations.id, name: s.locations.name }).from(s.locations).where(and(eq(s.locations.businessId, bid), isNull(s.locations.deletedAt), eq(s.locations.isActive, true))).orderBy(s.locations.name, s.locations.id))
    .map((b) => ({ id: Number(b.id), name: b.name })).filter((b) => inMyLocations(session, b.id));
  const branch = branches.find((b) => b.id === ask.branch) ?? branches.find((b) => b.id === Number(payingBranch(session))) ?? branches[0];
  if (!branch) return null;
  const view = can(session, "account.day_view");
  const mine = and(eq(s.moneyDays.businessId, bid), eq(s.moneyDays.locationId, branch.id));
  const [[d], [unclosed], accounts, sums, transfers, waiting] = await Promise.all([
    db.select().from(s.moneyDays).where(and(mine, eq(s.moneyDays.day, day))),
    db.select({ day: s.moneyDays.day }).from(s.moneyDays).where(and(mine, eq(s.moneyDays.status, "open"), ne(s.moneyDays.day, day))).orderBy(s.moneyDays.day).limit(1),
    view ? accountsAt(db, bid, day, tz) : [], view ? daySums(db, bid, day, tz) : [], branchTransfers(session, branch.id, day),
    can(session, "account.day_verify") ? db.select({ day: s.moneyDays.day, branchId: s.moneyDays.locationId }).from(s.moneyDays).where(and(eq(s.moneyDays.businessId, bid), eq(s.moneyDays.status, "closed"))).orderBy(s.moneyDays.day).limit(200) : [],
  ]);
  // an account's own figures are the whole account's; a master account shows only this branch's part of it
  const own: DayLine[] = accounts.filter((a) => a.branch === branch.id).map((a) => ({ a, parts: sums.filter((x) => x.account === a.id) })).filter(({ a, parts }) => !a.gone || parts.length > 0).map(({ a, parts }) => dayLine(a.id, a.name, a.opening, parts));
  const part = (id: number | null) => sums.filter((x) => x.account === id && x.branch === branch.id);
  const shared: DayLine[] = [...accounts.filter((a) => a.branch !== branch.id).map((a) => ({ id: a.id as number | null, name: a.name })), { id: null, name: NO_ACCOUNT }]
    .filter((a) => part(a.id).length > 0).map((a) => dayLine(a.id, a.name, null, part(a.id)));

  const canCount = can(session, "account.day_count");
  const drawer = !d && day === today && canCount ? await drawerOf(db, bid, branch.id) : null;
  const [opening, expect, tills, after, names] = await Promise.all([
    !d && day === today && canCount ? openingExpected(db, bid, branch.id, today, drawer) : null,
    d?.status === "open" && canCount ? closingExpected(db, bid, d, tz) : null,
    d?.status === "open" && canCount ? openRegisters(db, bid, branch.id) : [],
    d ? afterClosing(db, bid, d, tz) : null,
    byWho(db, d ? [d.openedBy, d.closedBy, d.verifiedBy] : []),
  ]);
  const who = (id: number | null) => names.get(Number(id)) ?? "";
  return {
    branches, branchId: branch.id, branch: branch.name, day, today, sym: session.business!.currencySymbol, everyBranch: allLocations(session) && view, view, canCount, canVerify: can(session, "account.day_verify"),
    /** an earlier (or later) day of this branch that nobody closed */
    unclosed: unclosed?.day ?? null,
    state: d ? { id: Number(d.id), status: d.status as DayStatus, openedAt: d.openedAt.toISOString(), openedBy: who(d.openedBy), closedAt: d.closedAt?.toISOString() ?? null, closedBy: who(d.closedBy), verifiedAt: d.verifiedAt?.toISOString() ?? null, verifiedBy: who(d.verifiedBy),
      checks: d.checks, note: d.note, openingNote: d.openingNote, after } : null,
    start: opening ? { drawer: !!drawer, account: drawer?.own ? drawer.account!.name : null, lastDay: opening.last?.day ?? null, lastAt: opening.last?.closedAt?.toISOString() ?? null, counted: opening.counted, expected: opening.expected } : null,
    close: expect ? { expect, tills: tills.map((t) => t.name) } : null,
    own, shared, transfers,
    toVerify: waiting.map((w) => ({ day: w.day, branchId: Number(w.branchId), branch: branches.find((b) => b.id === Number(w.branchId))?.name })).filter((w): w is { day: string; branchId: number; branch: string } => !!w.branch && !(w.branchId === branch.id && w.day === day)),
  };
}
export type DayPage = NonNullable<Awaited<ReturnType<typeof dayPage>>>;

export type DayEntry = { id: number; at: string; what: string; amount: string; balance: string | null };
/** One account's entries on the day, as its line on the report counts them. `accountId` null = money in no account. */
export async function dayEntries(session: Session, ask: { branchId: number; accountId: number | null; day: string }): Promise<{ rows: DayEntry[]; more: boolean }> {
  need(session, "account.day_view");
  if (!inMyLocations(session, ask.branchId)) throw new AppError("No access to this branch");
  const db = await getDb(); const bid = session.business!.id, tz = TZ(session), { start, end } = span(ask.day, tz), CAP = 1000;
  const acc = ask.accountId == null ? null : (await accountsAt(db, bid, ask.day, tz)).find((a) => a.id === ask.accountId);
  if (ask.accountId != null && !acc) throw new AppError("Account not found");
  const own = acc?.branch === ask.branchId;
  const rows = await db.execute<{ id: number; paid_at: string; direction: "in" | "out"; amount: string; note: string | null; reason: string | null; ledger_key: string | null; transfer_id: string | null; is_refund: boolean; is_change_return: boolean;
    party: string | null; ledger: string | null; docs: string | null; types: string[] | null; method: string | null }>(sql`
    select p.id, p.paid_at, p.direction, p.amount, p.note, v.reason, p.ledger_key, p.transfer_id, p.is_refund, p.is_change_return, pm.name as method,
           case when c.is_default then null else c.display_name end as party,
           coalesce((select l.name from ledgers l where l.business_id = p.business_id and 'ledger:' || l.id = p.ledger_key), (select trim(u.first_name || ' ' || coalesce(u.last_name, '')) from users u where 'staff:' || u.id = p.ledger_key)) as ledger, x.docs, x.types
      from payments p left join money_vouchers v on v.id = p.voucher_id left join contacts c on c.id = p.contact_id left join payment_methods pm on pm.id = p.payment_method_id
      left join lateral (select string_agg(coalesce(d.doc_no, '#' || d.id), ', ' order by d.id) as docs, array_agg(distinct d.type) as types from payment_allocations pa join documents d on d.id = pa.document_id where pa.payment_id = p.id) x on true
     where p.business_id = ${bid} and p.deleted_at is null and p.paid_at >= ${start} and p.paid_at < ${end}
       and ${ask.accountId == null ? sql`p.account_id is null` : sql`p.account_id = ${ask.accountId}`} and ${own ? sql`true` : sql`p.location_id = ${ask.branchId}`}
     order by p.paid_at, p.id limit ${CAP + 1}`);
  let bal = new Decimal(own ? acc!.opening : 0);
  return { more: rows.length > CAP, rows: rows.slice(0, CAP).map((r) => {
    const amount = new Decimal(r.amount).mul(r.direction === "in" ? 1 : -1); bal = bal.plus(amount);
    return { id: Number(r.id), at: new Date(r.paid_at).toISOString(), what: entryText(r), amount: amount.toFixed(2), balance: own ? bal.toFixed(2) : null };
  }) };
}

function entryText(r: { direction: string; note: string | null; reason: string | null; ledger_key: string | null; transfer_id: string | null; is_refund: boolean; is_change_return: boolean; party: string | null; ledger: string | null; docs: string | null; types: string[] | null; method: string | null }) {
  if (r.reason || r.transfer_id || r.ledger_key === SHORT) return r.note || (r.direction === "in" ? "Received" : "Paid");
  const t = new Set(r.types ?? []), into = r.direction === "in";
  const what = r.is_change_return ? "Change given" : r.is_refund ? "Refund" : t.has("expense") ? "Expense" : t.has("sales_order") ? "Order advance" : t.has("sale") ? "Bill" : t.has("purchase") ? "Supplier payment" : r.ledger ? (into ? "Received from" : "Paid to") : into ? "Received" : "Paid";
  return [[what, r.docs ?? (r.ledger || null)].filter(Boolean).join(" "), r.party, !r.docs && !r.ledger ? r.note : null].filter(Boolean).join(", ");
}

/** The whole company on one day: each branch, and how much of each master account came from which branch. */
export async function allBranchesDay(session: Session, date?: string | null) {
  need(session, "account.day_view");
  if (!allLocations(session)) throw new ForbiddenError("location.access_all");
  const db = await getDb(); const bid = session.business!.id, tz = TZ(session), today = shopDay(new Date(), tz.tz, tz.h), day = validDay(date, today), { end } = span(day, tz);
  const [locs, accounts, sums, days, [way]] = await Promise.all([
    db.select({ id: s.locations.id, name: s.locations.name, on: sql<boolean>`${s.locations.isActive} and ${s.locations.deletedAt} is null` }).from(s.locations).where(eq(s.locations.businessId, bid)).orderBy(s.locations.name, s.locations.id),
    accountsAt(db, bid, day, tz), daySums(db, bid, day, tz),
    db.select().from(s.moneyDays).where(and(eq(s.moneyDays.businessId, bid), eq(s.moneyDays.day, day))),
    db.execute<{ total: string }>(sql`select coalesce(sum(total), 0) as total from money_vouchers where business_id = ${bid} and reason = 'branch' and cancelled_at is null and voucher_date < ${end} and (confirmed_at is null or confirmed_at >= ${end})`),
  ]);
  const used = (id: number | null) => sums.some((x) => x.branch === id);
  const cols: Array<{ id: number | null; name: string }> = [...locs.filter((l) => l.on || used(Number(l.id))).map((l) => ({ id: Number(l.id) as number | null, name: l.name })), ...(used(null) ? [{ id: null, name: "No branch" }] : [])];
  const at = new Map(accounts.map((a) => [a.id, a]));
  const add = (f: (x: (typeof sums)[number]) => boolean) => sums.filter(f).reduce((a, x) => a.plus(x.amount), new Decimal(0)).toFixed(2);
  const isMaster = (x: (typeof sums)[number]) => x.account != null && at.get(x.account)?.branch == null;
  const rows = cols.map((b) => {
    const d = days.find((x) => Number(x.locationId) === b.id), own = accounts.filter((a) => b.id != null && a.branch === b.id);
    return { ...b, status: (d?.status ?? null) as DayStatus | null, difference: d && d.status !== "open" ? totalDiff(d.checks).toFixed(2) : null,
      received: add((x) => x.branch === b.id && x.kind === "in"), paid: add((x) => x.branch === b.id && x.kind === "out"), share: add((x) => x.branch === b.id && x.kind === "share"),
      master: add((x) => x.branch === b.id && isMaster(x)), own: own.reduce((a, x) => a.plus(x.opening), new Decimal(add((x) => own.some((o) => o.id === x.account)))).toFixed(2) };
  });
  const master = accounts.filter((a) => a.branch == null && (!a.gone || sums.some((x) => x.account === a.id))).map((a) => ({ id: a.id, name: a.name, opening: a.opening, from: cols.map((b) => add((x) => x.account === a.id && x.branch === b.id)), closing: new Decimal(a.opening).plus(add((x) => x.account === a.id)).toFixed(2) }));
  return { day, today, sym: session.business!.currencySymbol, rows, master, way: new Decimal(way?.total ?? 0).toFixed(2) };
}
export type AllBranchesDay = Awaited<ReturnType<typeof allBranchesDay>>;
