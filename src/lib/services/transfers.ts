import "server-only";
import { dayStartOf, shopDay } from "@/lib/dates";
import { shopDayOf } from "@/lib/shop-day";
import { and, eq, isNull, sql } from "drizzle-orm";
import { z } from "zod";
import Decimal from "decimal.js";
import { ulid } from "ulid";
import * as s from "@/lib/db/schema";
import { getDb } from "@/lib/db/client";
import { logEvent } from "@/lib/db/log";
import { AppError } from "@/lib/errors";
import { can, ForbiddenError, type Session } from "@/lib/auth/session";
import { allLocations, inMyLocations, myLocationsSql, payingBranch } from "@/lib/auth/locations";
import { moneyAmount } from "@/lib/money-input";
import { getAccountsForMethod } from "@/lib/payments/account-fit";
import { branchRule } from "@/lib/payments/branch-accounts";
import { fromAccounts, isAccountOf, ownsAccounts, REASONS, REASON_PERM, toAccounts, transferLine, type Reason, type TransferAccount } from "@/lib/payments/transfers";
import { ensureDefaultLedgers } from "./accounts-reports";
import { branchSetups } from "./branch-accounts";
import { assertDayTakesTransfers, dayStatus } from "./day-lock";
import { cancelMoneyVoucherTx } from "./money-post";
import { nextUniqueNumber } from "./numbering";
import { assertOpenPeriod } from "./period-lock";
import { openRegisterFor } from "./register";
import type { Tx } from "./stock";

/**
 * Transfer money (docs/modules/payments.md §3e, docs/mockups/daily-money-report.html): money between accounts with the
 * reason for it. One voucher each, dated today:
 *   self, master   both legs at once, linked by transfer_id
 *   branch         the money leaves now; the other branch confirms it and only then does it land (until then the books
 *                  hold it in "Transfers in Transit")
 *   adjust         one leg against "Cash Short / Excess", as a register that counts short does
 *   share          one leg against the person's capital ledger: out of the owners' profit, never an expense
 */
const optId = z.preprocess((v) => (v === "" || v == null ? null : v), z.coerce.number().int().positive().nullable()).default(null);
export const transferSchema = z.object({
  reason: z.enum(REASONS, { message: "Pick a reason" }),
  locationId: z.coerce.number({ message: "Pick a branch" }).int().positive(),
  fromAccountId: z.coerce.number({ message: "Pick an account" }).int().positive("Pick an account"),
  toAccountId: optId, toLocationId: optId,
  /** adjustment: the app shows too much (less) or too little (more) */
  change: z.enum(["less", "more"]).default("less"),
  /** profit share: a person already on the list, or a new name */
  personId: optId, personName: z.string().trim().max(80).nullable().default(null),
  amount: moneyAmount("Enter the amount", "Enter the amount"),
  referenceNo: z.string().trim().max(80).nullable().default(null), note: z.string().trim().max(300).nullable().default(null),
  clientKey: z.string().trim().min(8).max(64),
}).superRefine((v, c) => {
  if (v.reason === "adjust" && (v.note ?? "").length < 3) c.addIssue({ code: "custom", path: ["note"], message: "Write why it is wrong" });
  if (v.reason === "share" && (v.note ?? "").length < 3) c.addIssue({ code: "custom", path: ["note"], message: "Write the period, for example December 2026" });
  if (v.reason === "share" && !v.personId && !v.personName) c.addIssue({ code: "custom", path: ["personId"], message: "Pick who is paid" });
  if (["self", "branch", "master"].includes(v.reason) && !v.toAccountId) c.addIssue({ code: "custom", path: ["toAccountId"], message: "Pick where the money goes" });
});
export type TransferInput = z.infer<typeof transferSchema>;

const need = (session: Session, key: string) => { if (!can(session, key)) throw new ForbiddenError(key); };
const TZ = (session: Session) => session.business!.timeZone ?? "Asia/Kolkata";

async function openAccounts(tx: Pick<Tx, "select">, bid: number): Promise<TransferAccount[]> {
  const rows = await tx.select({ id: s.paymentAccounts.id, name: s.paymentAccounts.name, locationId: s.paymentAccounts.locationId }).from(s.paymentAccounts)
    .where(and(eq(s.paymentAccounts.businessId, bid), isNull(s.paymentAccounts.deletedAt), eq(s.paymentAccounts.isClosed, false))).orderBy(s.paymentAccounts.name, s.paymentAccounts.id);
  return rows.map((a) => ({ ...a, id: Number(a.id), locationId: a.locationId == null ? null : Number(a.locationId) }));
}

async function balancesOf(tx: Pick<Tx, "execute">, bid: number, ids: number[]): Promise<Map<number, Decimal>> {
  if (!ids.length) return new Map();
  const rows = await tx.execute<{ id: number; v: string }>(sql`
    select a.id, a.opening_balance + coalesce((select sum(case when p.direction = 'in' then p.amount else -p.amount end) from payments p
                                                where p.account_id = a.id and p.business_id = ${bid} and p.deleted_at is null), 0) as v
      from payment_accounts a where a.business_id = ${bid} and a.id in (${sql.join(ids.map((i) => sql`${i}`), sql`, `)})`);
  return new Map(rows.map((r) => [Number(r.id), new Decimal(r.v)]));
}

/** May this person see what is in the account, on this branch's screen? The master's only when the branch works on it. */
const seesBalance = (session: Session, accounts: TransferAccount[], a: TransferAccount, branchId: number) =>
  a.locationId == null ? allLocations(session) || !ownsAccounts(accounts, branchId) : a.locationId === branchId && inMyLocations(session, branchId);

/**
 * The way of paying a leg is listed under: the one whose money goes into the account at that branch. `drawer` = it is
 * the cash the branch's cashiers take, so it belongs on their open register too.
 */
async function methodOf(tx: Tx, bid: number, accountId: number, locationId: number) {
  const [methods, setups, [account]] = await Promise.all([
    tx.select({ id: s.paymentMethods.id, name: s.paymentMethods.name, accountTypeId: s.paymentMethods.accountTypeId, kind: s.paymentMethods.kind, isCash: s.paymentMethods.isCash, defaultAccountId: s.paymentMethods.defaultAccountId }).from(s.paymentMethods)
      .where(and(eq(s.paymentMethods.businessId, bid), isNull(s.paymentMethods.deletedAt), eq(s.paymentMethods.isActive, true))).orderBy(s.paymentMethods.sortOrder, s.paymentMethods.id),
    branchSetups(tx, bid),
    tx.select({ id: s.paymentAccounts.id, name: s.paymentAccounts.name, accountTypeId: s.paymentAccounts.accountTypeId, accountTypeName: s.accountTypes.name }).from(s.paymentAccounts)
      .leftJoin(s.accountTypes, eq(s.accountTypes.id, s.paymentAccounts.accountTypeId)).where(and(eq(s.paymentAccounts.businessId, bid), eq(s.paymentAccounts.id, accountId))),
  ]);
  const money = methods.filter((m) => m.kind !== "credit");
  const setup = setups.find((b) => b.id === locationId)?.setup;
  const here = money.filter((m) => { const r = branchRule(setup, m.id); return !r?.off && Number(r?.accountId ?? m.defaultAccountId) === accountId; });
  const hit = here.find((m) => m.isCash) ?? here[0];
  if (hit) return { id: hit.id, drawer: hit.isCash === true };
  // no method goes there: the one that suits the account (cash for a cash box, UPI for a UPI account)
  const suits = account ? money.filter((m) => getAccountsForMethod(m, [account]).length > 0) : [];
  const other = money.find((m) => Number(m.defaultAccountId) === accountId) ?? ["cash", "upi", "bank", "bank_transfer"].flatMap((k) => suits.filter((m) => m.kind === k))[0] ?? money.find((m) => m.kind === "bank" || m.kind === "bank_transfer") ?? money.find((m) => !m.isCash) ?? money[0];
  if (!other) throw new AppError("Add a way of paying under Settings first");
  return { id: other.id, drawer: false };
}

type Leg = { direction: "in" | "out"; accountId: number; locationId: number; amount: string; at: Date; note: string; referenceNo: string | null; voucherId: number; transferId?: string; ledgerKey?: string };
async function postLeg(tx: Tx, session: Session, l: Leg) {
  const bid = session.business!.id;
  const m = await methodOf(tx, bid, l.accountId, l.locationId);
  // cash that leaves or enters the drawer of the cashier who does it: their register expects it (or it would close short)
  const reg = m.drawer ? await openRegisterFor(tx, session.user.id) : null;
  await tx.insert(s.payments).values({ businessId: bid, locationId: l.locationId, contactId: null, direction: l.direction, paymentMethodId: m.id, accountId: l.accountId, amount: l.amount, paidAt: l.at,
    referenceNo: l.referenceNo, note: l.note, voucherId: l.voucherId, transferId: l.transferId ?? null, ledgerKey: l.ledgerKey ?? null,
    cashRegisterId: reg && Number(reg.locationId) === l.locationId ? reg.id : null, createdBy: session.user.id });
}

/** The capital ledger a profit share goes to; a new name makes one. */
async function personLedger(tx: Tx, bid: number, input: Pick<TransferInput, "personId" | "personName">) {
  const pick = { id: s.ledgers.id, name: s.ledgers.name, groupKey: s.ledgers.groupKey };
  const mine = and(eq(s.ledgers.businessId, bid), isNull(s.ledgers.deletedAt));
  if (input.personId) {
    const [l] = await tx.select(pick).from(s.ledgers).where(and(mine, eq(s.ledgers.id, input.personId)));
    if (!l || l.groupKey !== "capital") throw new AppError("Pick who is paid", "personId");
    return l;
  }
  const name = input.personName!;
  const [same] = await tx.select(pick).from(s.ledgers).where(and(mine, sql`lower(${s.ledgers.name}) = ${name.toLowerCase()}`));
  if (same && same.groupKey !== "capital") throw new AppError("There is already an account with this name. Use another name.", "personName");
  if (same) return same;
  const [l] = await tx.insert(s.ledgers).values({ businessId: bid, name, groupKey: "capital" }).returning(pick);
  return l!;
}

export async function transferTx(tx: Tx, session: Session, input: TransferInput) {
  const bid = session.business!.id, b = input.locationId;
  need(session, "payment.create"); need(session, REASON_PERM[input.reason]);
  // the same form sent twice gets the first one back
  await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`${bid}:voucher:${input.clientKey}`}, 0))`);
  const [dup] = await tx.select({ id: s.moneyVouchers.id, docNo: s.moneyVouchers.docNo }).from(s.moneyVouchers).where(and(eq(s.moneyVouchers.businessId, bid), eq(s.moneyVouchers.clientKey, input.clientKey)));
  if (dup) return { id: dup.id, docNo: dup.docNo };

  const branches = await tx.select({ id: s.locations.id }).from(s.locations).where(and(eq(s.locations.businessId, bid), isNull(s.locations.deletedAt), eq(s.locations.isActive, true)));
  const isBranch = (id: number | null) => branches.some((x) => Number(x.id) === id);
  if (!isBranch(b) || !inMyLocations(session, b)) throw new AppError("No access to this branch", "locationId");

  const accounts = await openAccounts(tx, bid), every = allLocations(session);
  const from = fromAccounts(accounts, b, every, input.reason).find((a) => a.id === input.fromAccountId);
  if (!from) throw new AppError("Pick an account of this branch", "fromAccountId");
  let to: TransferAccount | null = null, toLocationId: number | null = null;
  if (input.reason === "self" || input.reason === "master") {
    to = toAccounts(accounts, b, every, input.reason, from).find((a) => a.id === input.toAccountId) ?? null;
    if (!to) throw new AppError(input.reason === "self" ? "Pick another account of the same branch" : "One of the two must be a master account", "toAccountId");
  } else if (input.reason === "branch") {
    toLocationId = input.toLocationId;
    if (!toLocationId || toLocationId === b || !isBranch(toLocationId)) throw new AppError("Pick another branch", "toAccountId");
    to = accounts.find((a) => a.id === input.toAccountId) ?? null;
    if (!to || !isAccountOf(accounts, to, toLocationId)) throw new AppError("Pick an account of that branch", "toAccountId");
    if (to.locationId == null && from.locationId == null) throw new AppError("Both branches use the master accounts, so there is nothing to move", "toAccountId");
  }

  const amount = new Decimal(input.amount), up = input.reason === "adjust" && input.change === "more";
  if (!up) {
    // two people emptying the same account at once: the second waits, then sees what is left
    await tx.select({ id: s.paymentAccounts.id }).from(s.paymentAccounts).where(eq(s.paymentAccounts.id, from.id)).for("no key update");
    const left = (await balancesOf(tx, bid, [from.id])).get(from.id) ?? new Decimal(0);
    if (amount.gt(left)) throw new AppError(seesBalance(session, accounts, from, b) ? `Only ${session.business!.currencySymbol}${Decimal.max(left, 0).toFixed(2)} in ${from.name}` : `Not enough money in ${from.name}`, "amount");
  }

  const at = new Date();
  await assertOpenPeriod(tx, bid, at);
  await assertDayTakesTransfers(tx, bid, b, at);
  const person = input.reason === "share" ? await personLedger(tx, bid, input) : null;
  const direction = up ? "in" : "out";
  const docNo = await nextUniqueNumber(tx as never, { businessId: bid, docType: up ? "receipt_voucher" : "payment_voucher", at, timeZone: TZ(session), fyStartMonth: session.business!.fyStartMonth ?? 4 },
    async (n) => (await tx.select({ id: s.moneyVouchers.id }).from(s.moneyVouchers).where(and(eq(s.moneyVouchers.businessId, bid), eq(s.moneyVouchers.docNo, n))).limit(1)).length > 0);
  const total = amount.toFixed(4);
  const [v] = await tx.insert(s.moneyVouchers).values({ businessId: bid, locationId: b, direction, docNo, voucherDate: at, total, note: input.note, clientKey: input.clientKey, createdBy: session.user.id,
    reason: input.reason, toLocationId, toAccountId: to?.id ?? null }).returning({ id: s.moneyVouchers.id });

  const names = { reason: input.reason, from: from.name, to: to?.name ?? null, who: person?.name ?? null, note: input.note };
  const text = (received = false) => [transferLine(names, received), to && input.note].filter(Boolean).join(": ");
  const base = { voucherId: v!.id, amount: total, at, referenceNo: input.referenceNo };
  const transferId = to ? ulid() : undefined;
  await postLeg(tx, session, { ...base, direction, accountId: from.id, locationId: b, note: text(), transferId,
    ledgerKey: person ? `ledger:${person.id}` : input.reason === "adjust" ? "sys:cash_short_excess" : undefined });
  if (to && input.reason !== "branch") await postLeg(tx, session, { ...base, direction: "in", accountId: to.id, locationId: b, note: text(true), transferId });
  await logEvent(tx, { businessId: bid, userId: session.user.id, entity: "money_voucher", entityId: v!.id, action: "transfer", changes: { docNo, reason: input.reason, from: from.id, to: to?.id ?? null, toLocationId, person: person?.id ?? null, direction, amount: amount.toFixed(2), note: input.note } });
  return { id: v!.id, docNo };
}

async function waiting(tx: Tx, session: Session, id: number) {
  const [v] = await tx.select().from(s.moneyVouchers).where(and(eq(s.moneyVouchers.id, id), eq(s.moneyVouchers.businessId, session.business!.id), eq(s.moneyVouchers.reason, "branch"))).for("update");
  if (!v || (!inMyLocations(session, v.locationId) && !inMyLocations(session, v.toLocationId))) throw new AppError("Transfer not found");
  if (v.cancelledAt) throw new AppError("This transfer was taken back");
  if (v.confirmedAt) throw new AppError("This transfer is already confirmed");
  return v;
}

/** The branch the money was sent to has it: it lands in the account now. */
export async function confirmTransferTx(tx: Tx, session: Session, id: number) {
  need(session, "payment.create");
  const bid = session.business!.id;
  const v = await waiting(tx, session, id);
  if (!inMyLocations(session, v.toLocationId)) throw new AppError("The branch the money was sent to confirms it");
  const at = new Date();
  await assertOpenPeriod(tx, bid, at);
  await assertDayTakesTransfers(tx, bid, Number(v.toLocationId), at);
  const [out] = await tx.select({ transferId: s.payments.transferId, referenceNo: s.payments.referenceNo, from: s.paymentAccounts.name }).from(s.payments)
    .leftJoin(s.paymentAccounts, eq(s.paymentAccounts.id, s.payments.accountId))
    .where(and(eq(s.payments.voucherId, v.id), eq(s.payments.direction, "out"), isNull(s.payments.deletedAt)));
  if (!out?.transferId) throw new AppError("Transfer not found");
  const [to] = await tx.select({ id: s.paymentAccounts.id, name: s.paymentAccounts.name, isClosed: s.paymentAccounts.isClosed, deletedAt: s.paymentAccounts.deletedAt }).from(s.paymentAccounts).where(and(eq(s.paymentAccounts.id, v.toAccountId!), eq(s.paymentAccounts.businessId, bid)));
  if (!to || to.isClosed || to.deletedAt) throw new AppError(`${to?.name ?? "The account"} is closed. Ask the other branch to take the money back and send it to another account.`);
  await postLeg(tx, session, { direction: "in", accountId: to.id, locationId: Number(v.toLocationId), amount: v.total, at, voucherId: v.id, transferId: out.transferId, referenceNo: out.referenceNo,
    note: [transferLine({ reason: "branch", from: out.from, to: to.name, who: null, note: v.note }, true), v.note].filter(Boolean).join(": ") });
  await tx.update(s.moneyVouchers).set({ confirmedAt: at, confirmedBy: session.user.id, updatedAt: at }).where(eq(s.moneyVouchers.id, v.id));
  await logEvent(tx, { businessId: bid, userId: session.user.id, entity: "money_voucher", entityId: v.id, action: "transfer_confirmed", changes: { docNo: v.docNo, to: to.id, amount: new Decimal(v.total).toFixed(2) } });
  return { id: v.id, docNo: v.docNo };
}

/** Money still on the way goes back to where it came from. Once confirmed, it is cancelled like any voucher. */
export async function takeBackTransferTx(tx: Tx, session: Session, id: number, reason: string) {
  need(session, "account.transfer");
  const v = await waiting(tx, session, id);
  if (!inMyLocations(session, v.locationId)) throw new AppError("The branch that sent the money takes it back");
  return cancelMoneyVoucherTx(tx, session, v.id, reason);
}

export type TransferRow = { id: number; docNo: string; at: string; by: string; reason: Reason; line: string; note: string | null; ref: string | null; amount: string; /** + came in, - went out, "" stayed in the branch */ sign: "+" | "-" | "";
  state: "done" | "waiting" | "cancelled"; branch: string | null; canConfirm: boolean; canTakeBack: boolean };

/** A branch's transfers on a day; today also every one still on the way to or from it. */
export async function branchTransfers(session: Session, b: number, date?: string): Promise<TransferRow[]> {
  const db = await getDb(); const bid = session.business!.id, days = shopDayOf(session.business), today = shopDay(new Date(), TZ(session), dayStartOf(session.business)), on = date ?? today;
  const day = (c: string) => sql`${days.of(sql.raw(c))} = ${on}::date`;
  const rows = await db.execute<{ id: number; doc_no: string; at: string; by: string; reason: Reason; direction: "in" | "out"; note: string | null; total: string; location_id: number; to_location_id: number | null; from_branch: string | null; to_branch: string | null;
    confirmed_at: string | null; cancelled_at: string | null; ref: string | null; out_name: string | null; to_name: string | null; to_at: number | null; who: string | null }>(sql`
    select v.id, v.doc_no, v.voucher_date as at, trim(u.first_name || ' ' || coalesce(u.last_name, '')) as by, v.reason, v.direction, v.note, v.total, v.location_id, v.to_location_id, fl.name as from_branch, tl.name as to_branch,
           v.confirmed_at, v.cancelled_at, p.reference_no as ref, a.name as out_name, ta.name as to_name, ta.location_id as to_at, (select l.name from ledgers l where 'ledger:' || l.id = p.ledger_key and l.business_id = v.business_id) as who
      from money_vouchers v join users u on u.id = v.created_by
      left join lateral (select x.account_id, x.reference_no, x.ledger_key from payments x where x.voucher_id = v.id and x.direction = v.direction order by x.id limit 1) p on true
      left join payment_accounts a on a.id = p.account_id left join payment_accounts ta on ta.id = v.to_account_id
      left join locations fl on fl.id = v.location_id left join locations tl on tl.id = v.to_location_id
     where v.business_id = ${bid} and v.reason is not null and (v.location_id = ${b} or v.to_location_id = ${b})
       and (${day("v.voucher_date")} or ${day("v.confirmed_at")} or (${on === today} and v.reason = 'branch' and v.confirmed_at is null and v.cancelled_at is null))
     order by (v.reason = 'branch' and v.confirmed_at is null and v.cancelled_at is null) desc, v.id desc limit 200`);
  // someone who only confirms sees what was sent to them, not adjustments or profit shares
  return rows.filter((r) => can(session, REASON_PERM[r.reason]) || Number(r.to_location_id) === b).map((r) => {
    const received = Number(r.to_location_id) === b || (r.reason === "master" && Number(r.to_at) === b), state = r.cancelled_at ? "cancelled" : r.reason === "branch" && !r.confirmed_at ? "waiting" : "done";
    return { id: Number(r.id), docNo: r.doc_no, at: new Date(r.at).toISOString(), by: r.by, reason: r.reason, note: r.reason === "adjust" || r.reason === "share" ? null : r.note, ref: r.ref, amount: new Decimal(r.total).toFixed(2),
      line: transferLine({ reason: r.reason, from: r.out_name, to: r.to_name, who: r.who, note: r.note }, received), sign: received || r.direction === "in" ? "+" : r.reason === "self" ? "" : "-", state,
      branch: r.reason === "branch" ? (received ? r.from_branch : r.to_branch) : r.reason === "adjust" ? r.out_name : null,
      canConfirm: state === "waiting" && received && inMyLocations(session, b) && can(session, "payment.create"),
      canTakeBack: state === "waiting" && !received && inMyLocations(session, b) && can(session, "account.transfer") };
  });
}

/** Money sent to this person's branches that nobody has confirmed yet, one line per branch (the notice on Home). */
export async function moneyOnTheWay(session: Session): Promise<Array<{ branchId: number; branch: string; count: number; total: string }>> {
  if (!can(session, "payment.create")) return [];
  const db = await getDb();
  const rows = await db.execute<{ id: number; name: string; n: number; total: string }>(sql`
    select l.id, l.name, count(*)::int as n, sum(v.total) as total from money_vouchers v join locations l on l.id = v.to_location_id
     where v.business_id = ${session.business!.id} and v.reason = 'branch' and v.confirmed_at is null and v.cancelled_at is null and ${myLocationsSql(session, "v.to_location_id", { nullOpen: false })}
     group by l.id, l.name order by l.name`);
  return rows.map((r) => ({ branchId: Number(r.id), branch: r.name, count: Number(r.n), total: new Decimal(r.total).toFixed(2) }));
}

/** Everything the Transfer money screen shows for one branch; null = the person has no branch. */
export async function transferPage(session: Session, wanted: number | null) {
  need(session, "payment.create");
  const db = await getDb(); const bid = session.business!.id;
  const branches = (await db.select({ id: s.locations.id, name: s.locations.name }).from(s.locations).where(and(eq(s.locations.businessId, bid), isNull(s.locations.deletedAt), eq(s.locations.isActive, true))).orderBy(s.locations.name, s.locations.id)).map((b) => ({ ...b, id: Number(b.id) }));
  const mine = branches.filter((b) => inMyLocations(session, b.id));
  const branch = mine.find((b) => b.id === wanted) ?? mine.find((b) => b.id === Number(payingBranch(session))) ?? mine[0];
  if (!branch) return null;
  const allowed = REASONS.filter((r) => can(session, REASON_PERM[r]));
  if (allowed.includes("share")) await ensureDefaultLedgers(session);
  const [open, people, rows, day] = await Promise.all([
    openAccounts(db, bid),
    allowed.includes("share") ? db.select({ id: s.ledgers.id, name: s.ledgers.name }).from(s.ledgers).where(and(eq(s.ledgers.businessId, bid), isNull(s.ledgers.deletedAt), eq(s.ledgers.groupKey, "capital"), sql`lower(${s.ledgers.name}) <> 'capital'`)).orderBy(s.ledgers.name) : [],
    branchTransfers(session, branch.id),
    dayStatus(db, bid, branch.id, shopDay(new Date(), TZ(session), dayStartOf(session.business))),
  ]);
  const shown = open.filter((a) => seesBalance(session, open, a, branch.id)).map((a) => a.id);
  const bal = await balancesOf(db, bid, shown);
  return { branches, mine, branchId: branch.id, everyBranch: allLocations(session), allowed, people, rows, /** the branch has closed today: transfers wait for the next day */ closed: !!day && day !== "open", sym: session.business!.currencySymbol,
    accounts: (allowed.length ? open : []).map((a) => ({ ...a, balance: bal.get(a.id)?.toFixed(2) ?? null })) };
}
export type TransferPage = NonNullable<Awaited<ReturnType<typeof transferPage>>>;
