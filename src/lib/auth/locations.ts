import "server-only";
import { and, eq, inArray, sql, type AnyColumn, type SQL } from "drizzle-orm";
import { paymentAccounts } from "@/lib/db/schema";
import type { Tx } from "@/lib/services/stock";
import { AppError } from "@/lib/errors";
import { can, type Session } from "./session";

/**
 * Branch (location) access, the same rule everywhere: a user without `location.access_all` acts on and sees only the
 * locations assigned to them (`session.locationIds`). Ids arrive from the client, so every action that loads an
 * existing record by id checks the record's own location, not only the location being written to.
 * Someone given every branch one by one sees the same as `access_all`, until a new branch is added.
 */
export const allLocations = (session: Session) => can(session, "location.access_all") || !!session.everyLocation;

/** A record with no location (old rows, business-wide things) is open to everyone who passed the permission check. */
export const inMyLocations = (session: Session, locationId: number | null | undefined) =>
  locationId == null || allLocations(session) || session.locationIds.includes(Number(locationId));

/** Refuse a record of another branch as if it did not exist (no hint that the id is real). */
export function assertMyLocation(session: Session, locationId: number | null | undefined, message = "Not found") {
  if (!inMyLocations(session, locationId)) throw new AppError(message);
}

/** Drizzle condition: the column is one of my locations (or null); undefined when the user sees every location. */
export function myLocationsWhere(session: Session, col: AnyColumn): SQL | undefined {
  if (allLocations(session)) return undefined;
  const ids = session.locationIds.length ? session.locationIds : [-1];
  return sql`(${col} is null or ${inArray(col, ids)})`;
}

/** Raw-SQL form of `myLocationsWhere` for a column name like `d.location_id` (never user text). */
export function myLocationsSql(session: Session, col: string, opts: { nullOpen?: boolean } = {}): SQL {
  if (allLocations(session)) return sql`true`;
  const c = sql.raw(col);
  const ids = session.locationIds.length ? session.locationIds : [-1];
  const list = sql`(${sql.join(ids.map((i) => sql`${i}`), sql`, `)})`;
  return opts.nullOpen === false ? sql`${c} in ${list}` : sql`(${c} is null or ${c} in ${list})`;
}

/**
 * Money a user posts goes only into a shared account (no location) or one of their own shops' accounts — the cash
 * drawer of another branch is not theirs to fill or empty. Only accounts the client named are checked; a payment
 * method's default account is set by an admin.
 */
export async function assertAccountsMine(tx: Tx, session: Session, ids: Array<number | null | undefined>) {
  if (allLocations(session)) return;
  const want = [...new Set(ids.filter((i): i is number => i != null).map(Number))];
  if (!want.length) return;
  const rows = await tx.select({ id: paymentAccounts.id, locationId: paymentAccounts.locationId }).from(paymentAccounts)
    .where(and(eq(paymentAccounts.businessId, session.business!.id), inArray(paymentAccounts.id, want)));
  if (rows.some((r) => !inMyLocations(session, r.locationId))) throw new AppError("That account belongs to another shop — pick one of yours", "accountId");
}

/** The branch money belongs to when no record says so (a contact's dues, wallet, salaries): the user's own. */
export const payingBranch = (session: Session): number | null => session.user.defaultLocationId ?? session.locationIds[0] ?? null;

/** Accounts a user may pick: shared ones and their own shops' (a drizzle condition, undefined = all). */
export const myAccountsWhere = (session: Session) => myLocationsWhere(session, paymentAccounts.locationId);

/** Whole-business figures (the books, the activity log) and reports over every shop: who sees all of them. */
export const seesAllBranches = (session: Session) => allLocations(session) || can(session, "report.view_all_locations");
