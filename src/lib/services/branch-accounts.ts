import "server-only";
import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import { z } from "zod";
import * as s from "@/lib/db/schema";
import { getDb } from "@/lib/db/client";
import { logEvent } from "@/lib/db/log";
import { can, ForbiddenError, type Session } from "@/lib/auth/session";
import { inMyLocations, myAccountsWhere, myLocationsWhere } from "@/lib/auth/locations";
import { AppError } from "@/lib/errors";
import { localDate } from "@/lib/reports/range";
import { branchRule, isOwn, payChoices, type BranchAccounts, type BranchRule } from "@/lib/payments/branch-accounts";
import type { PaymentAccountOption } from "@/lib/payments/account-fit";
import { assertOpeningOpen, signedOpening } from "./period-lock";
import type { Tx } from "./stock";

/**
 * Branch payment accounts (docs/modules/payments.md §Branch accounts): which ways of paying a branch uses and the account
 * each one's money goes into. `account.methods.manage` sets them, for the branches the person is given.
 */
export type BranchSetup = { id: number; name: string; setup: BranchAccounts };

/** The branches with their own setup; empty for a business that never made one (nothing changes for it). */
export async function branchSetups(tx: Pick<Tx, "select">, bid: number): Promise<BranchSetup[]> {
  const rows = await tx.select({ id: s.locations.id, name: s.locations.name, setup: s.locations.defaultPaymentAccounts }).from(s.locations)
    .where(and(eq(s.locations.businessId, bid), isNull(s.locations.deletedAt), sql`${s.locations.defaultPaymentAccounts} ->> 'own' = 'true'`));
  return rows.map((r) => ({ ...r, id: Number(r.id) }));
}

/**
 * Put each branch's own setup on the methods and accounts a payment screen gets. With `locationId` the lists are already
 * that branch's (a screen of one record); without it the screen picks with payChoices once it knows the branch.
 */
export async function withBranchAccounts<T extends { id: number; defaultAccountId?: number | null }, A extends PaymentAccountOption>(session: Session, o: { methods: T[]; accounts: A[] }, locationId?: number | null) {
  type M = T & { branches?: Record<number, BranchRule> };
  const db = await getDb(); const bid = session.business!.id;
  const setups = await branchSetups(db, bid);
  if (!setups.length) return o as { methods: M[]; accounts: A[] };
  const own = await db.select({ id: s.paymentAccounts.id, locationId: s.paymentAccounts.locationId }).from(s.paymentAccounts).where(and(eq(s.paymentAccounts.businessId, bid), sql`${s.paymentAccounts.locationId} is not null`));
  const at = new Map(own.map((a) => [a.id, Number(a.locationId)]));
  const methods: M[] = o.methods.map((m) => ({ ...m, branches: Object.fromEntries(setups.map((b) => {
    const r = b.setup.methods?.find((x) => Number(x.methodId) === m.id);
    return [b.id, { accountId: r?.accountId ?? null, off: !!r?.off && (m as { kind?: string }).kind !== "credit" }];
  })) }));
  const accounts = o.accounts.map((a) => { const l = at.get(a.id); return l == null ? a : { ...a, locationId: l, reserved: setups.some((b) => b.id === l) }; });
  return locationId === undefined ? { methods, accounts } : payChoices(methods, accounts, locationId);
}

/** The UPI ID a branch's bills ask to be paid on: the account its UPI method goes into. null = use the business's; "off" = this branch takes no UPI. */
export async function branchUpi(businessId: number, locationId: number | null | undefined): Promise<string | null | "off"> {
  if (locationId == null) return null;
  const db = await getDb();
  const here = (await branchSetups(db, businessId)).find((b) => b.id === Number(locationId));
  if (!here) return null;
  const methods = await db.select({ id: s.paymentMethods.id }).from(s.paymentMethods)
    .where(and(eq(s.paymentMethods.businessId, businessId), eq(s.paymentMethods.kind, "upi"), eq(s.paymentMethods.isActive, true), isNull(s.paymentMethods.deletedAt))).orderBy(s.paymentMethods.sortOrder, s.paymentMethods.id);
  const used = methods.map((m) => branchRule(here.setup, m.id)).filter((r) => !r?.off);
  if (methods.length && !used.length) return "off";
  const ids = used.flatMap((r) => (r?.accountId ? [Number(r.accountId)] : []));
  if (!ids.length) return null;
  const rows = await db.select({ id: s.paymentAccounts.id, upiId: s.paymentAccounts.upiId }).from(s.paymentAccounts)
    .where(and(eq(s.paymentAccounts.businessId, businessId), inArray(s.paymentAccounts.id, ids), isNull(s.paymentAccounts.deletedAt), eq(s.paymentAccounts.isClosed, false)));
  return ids.map((id) => rows.find((r) => r.id === id)?.upiId).find(Boolean) ?? null;
}

// ── the settings screen ──
const need = (session: Session, key: string) => { if (!can(session, key)) throw new ForbiddenError(key); };

export async function branchAccountsPage(session: Session) {
  need(session, "account.methods.manage");
  const db = await getDb(); const bid = session.business!.id;
  const [branches, methods, accounts] = await Promise.all([
    db.select({ id: s.locations.id, name: s.locations.name, setup: s.locations.defaultPaymentAccounts }).from(s.locations)
      .where(and(eq(s.locations.businessId, bid), isNull(s.locations.deletedAt), eq(s.locations.isActive, true), myLocationsWhere(session, s.locations.id))).orderBy(s.locations.name, s.locations.id),
    db.select({ id: s.paymentMethods.id, name: s.paymentMethods.name, kind: s.paymentMethods.kind, defaultAccountId: s.paymentMethods.defaultAccountId, accountTypeId: s.paymentMethods.accountTypeId }).from(s.paymentMethods)
      .where(and(eq(s.paymentMethods.businessId, bid), isNull(s.paymentMethods.deletedAt), eq(s.paymentMethods.isActive, true))).orderBy(s.paymentMethods.sortOrder, s.paymentMethods.id),
    db.select({ id: s.paymentAccounts.id, name: s.paymentAccounts.name, locationId: s.paymentAccounts.locationId, upiId: s.paymentAccounts.upiId, accountTypeId: s.paymentAccounts.accountTypeId, accountTypeName: s.accountTypes.name }).from(s.paymentAccounts)
      .leftJoin(s.accountTypes, eq(s.accountTypes.id, s.paymentAccounts.accountTypeId))
      .where(and(eq(s.paymentAccounts.businessId, bid), myAccountsWhere(session), isNull(s.paymentAccounts.deletedAt), eq(s.paymentAccounts.isClosed, false))).orderBy(s.paymentAccounts.name),
  ]);
  return { branches, methods, accounts, canAdd: can(session, "account.create") };
}

export const saveBranchAccountsSchema = z.object({
  locationId: z.coerce.number().int().positive(), own: z.boolean(),
  methods: z.array(z.object({ methodId: z.coerce.number().int().positive(), accountId: z.coerce.number().int().positive().nullable(), off: z.boolean() })).max(200),
});

async function myBranch(tx: Tx, session: Session, id: number) {
  const [loc] = await tx.select({ id: s.locations.id, name: s.locations.name, setup: s.locations.defaultPaymentAccounts }).from(s.locations)
    .where(and(eq(s.locations.id, id), eq(s.locations.businessId, session.business!.id), isNull(s.locations.deletedAt))).for("update");
  if (!loc || !inMyLocations(session, id)) throw new AppError("Branch not found");
  return loc;
}

export async function saveBranchAccountsTx(tx: Tx, session: Session, input: z.infer<typeof saveBranchAccountsSchema>) {
  need(session, "account.methods.manage");
  const bid = session.business!.id;
  const loc = await myBranch(tx, session, input.locationId);
  if (new Set(input.methods.map((m) => m.methodId)).size !== input.methods.length) throw new AppError("A payment method is in the list twice");
  const methods = await tx.select({ id: s.paymentMethods.id, name: s.paymentMethods.name, kind: s.paymentMethods.kind }).from(s.paymentMethods)
    .where(and(eq(s.paymentMethods.businessId, bid), isNull(s.paymentMethods.deletedAt), eq(s.paymentMethods.isActive, true)));
  // a method removed or switched off while the screen was open is left out
  const picked = input.methods.flatMap((x) => { const m = methods.find((k) => k.id === x.methodId); return m && m.kind !== "credit" ? [{ ...x, name: m.name }] : []; });
  if (input.own) {
    if (!methods.some((m) => m.kind !== "credit" && !picked.find((x) => x.methodId === m.id)?.off)) throw new AppError(`Keep at least one way to pay at ${loc.name}`);
    const ids = [...new Set(picked.filter((x) => !x.off && x.accountId).map((x) => x.accountId!))];
    const accounts = ids.length ? await tx.select({ id: s.paymentAccounts.id, name: s.paymentAccounts.name, locationId: s.paymentAccounts.locationId, isClosed: s.paymentAccounts.isClosed }).from(s.paymentAccounts)
      .where(and(eq(s.paymentAccounts.businessId, bid), isNull(s.paymentAccounts.deletedAt), inArray(s.paymentAccounts.id, ids))) : [];
    for (const x of picked) {
      if (x.off || !x.accountId) continue;
      const a = accounts.find((k) => k.id === x.accountId), field = `method.${x.methodId}`;
      if (!a || a.isClosed) throw new AppError(`Pick an open account for ${x.name}`, field);
      if (a.locationId != null && Number(a.locationId) !== input.locationId) throw new AppError(`${a.name} belongs to another branch`, field);
    }
  }
  // back on the master: the picks are kept, so turning it on again brings them back
  const next: BranchAccounts = { own: input.own, methods: picked.map((x) => ({ methodId: x.methodId, accountId: x.off ? null : x.accountId, off: x.off })) };
  await tx.update(s.locations).set({ defaultPaymentAccounts: next, updatedAt: sql`now()` }).where(eq(s.locations.id, loc.id));
  await logEvent(tx, { businessId: bid, userId: session.user.id, entity: "locations", entityId: Number(loc.id), action: "payment_accounts", changes: { from: loc.setup, to: next } });
  return { own: input.own };
}

const TYPES = { cash: "Cash", upi: "UPI", bank: "Bank" } as const;
export const addBranchAccountSchema = z.object({
  locationId: z.coerce.number().int().positive(), name: z.string().trim().min(1, "Enter a name").max(80), type: z.enum(["cash", "upi", "bank"]),
  upiId: z.string().trim().max(120).nullable().default(null), openingBalance: z.coerce.number({ message: "Enter a number" }).min(-1e12).max(1e12).default(0),
});

/** A new account of this branch, from the setup screen. */
export async function addBranchAccountTx(tx: Tx, session: Session, input: z.infer<typeof addBranchAccountSchema>) {
  need(session, "account.methods.manage"); need(session, "account.create");
  const bid = session.business!.id;
  const loc = await myBranch(tx, session, input.locationId);
  if (input.type === "upi" && input.upiId && !/^[\w.\-]{2,}@[\w.\-]{2,}$/.test(input.upiId)) throw new AppError("Check the UPI ID, for example shop@bank", "upiId");
  const same = await tx.select({ id: s.paymentAccounts.id }).from(s.paymentAccounts).where(and(eq(s.paymentAccounts.businessId, bid), isNull(s.paymentAccounts.deletedAt), sql`lower(${s.paymentAccounts.name}) = ${input.name.toLowerCase()}`)).limit(1);
  if (same.length) throw new AppError("There is already an account with this name", "name");
  await assertOpeningOpen(tx, bid, signedOpening(0), signedOpening(input.openingBalance));
  const word = TYPES[input.type];
  let [type] = await tx.select({ id: s.accountTypes.id }).from(s.accountTypes).where(and(eq(s.accountTypes.businessId, bid), isNull(s.accountTypes.deletedAt), sql`lower(${s.accountTypes.name}) = ${word.toLowerCase()}`)).limit(1);
  if (!type) [type] = await tx.insert(s.accountTypes).values({ businessId: bid, name: word }).returning({ id: s.accountTypes.id });
  const [a] = await tx.insert(s.paymentAccounts).values({
    businessId: bid, locationId: loc.id, name: input.name, accountTypeId: type!.id, upiId: input.type === "upi" ? input.upiId || null : null,
    openingBalance: String(input.openingBalance), openingDate: localDate(session.business!.timeZone ?? "Asia/Kolkata"),
  }).returning({ id: s.paymentAccounts.id });
  await logEvent(tx, { businessId: bid, userId: session.user.id, entity: "payment-accounts", entityId: a!.id, action: "created", changes: { name: input.name, type: word, locationId: loc.id, openingBalance: input.openingBalance } });
  return { id: a!.id, name: input.name, locationId: Number(loc.id), upiId: input.type === "upi" ? input.upiId || null : null, accountTypeId: type!.id, accountTypeName: word };
}

/** An account a branch's payments go into can't be closed, deleted or given to another branch until that branch picks another. */
export async function assertNotBranchAccount(tx: Pick<Tx, "select">, bid: number, accountId: number, movedTo?: number | null) {
  const uses = (await branchSetups(tx, bid)).filter((b) => isOwn(b.setup) && b.setup.methods?.some((m) => !m.off && Number(m.accountId) === Number(accountId)) && (movedTo === undefined || (movedTo !== null && Number(movedTo) !== b.id)));
  if (uses.length) throw new AppError(`${uses.map((b) => b.name).join(", ")} ${uses.length === 1 ? "takes" : "take"} payments into this account. Pick another one in Settings › Branch payment accounts first`);
}
