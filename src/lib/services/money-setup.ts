import { and, eq, isNull } from "drizzle-orm";
import { getDb } from "@/lib/db/client";
import * as s from "@/lib/db/schema";
import { assertServerSession, can, canPayDues, type Session } from "@/lib/auth/session";
import { localDate } from "@/lib/reports/range";
import { paymentOptions } from "./purchase-options";

export type QuickMoneySetup = Awaited<ReturnType<typeof moneySetupFor>>;

/** Shared with /money/pay and /money/receive. `error` when the user has no location. */
export async function moneySetupFor(session: Session, direction: "in" | "out", contactId: number | null) {
  assertServerSession(session);
  const db = await getDb(); const bid = session.business!.id;
  const locationId = session.user.defaultLocationId ?? session.locationIds[0] ?? null;
  if (!locationId) return { ok: false as const, error: "No location is set for you. Ask the owner to give your user a location under Settings, Users." };
  const [{ methods, accounts }, loc, contact] = await Promise.all([
    paymentOptions(session, locationId),
    db.select({ name: s.locations.name }).from(s.locations).where(and(eq(s.locations.id, locationId), eq(s.locations.businessId, bid))).limit(1),
    contactId && canPayDues(session, direction)
      ? db.select({ id: s.contacts.id, name: s.contacts.displayName, mobile: s.contacts.mobile }).from(s.contacts).where(and(eq(s.contacts.id, contactId), eq(s.contacts.businessId, bid), isNull(s.contacts.deletedAt), eq(s.contacts.isDefault, false))).limit(1)
      : Promise.resolve([]),
  ]);
  return {
    ok: true as const,
    direction, sym: session.business!.currencySymbol, locationId, locationName: loc[0]?.name ?? null, methods, accounts, initialContact: contact[0] ?? null,
    today: localDate(session.business!.timeZone ?? "Asia/Kolkata"),
    can: {
      contacts: canPayDues(session, direction), addCustomer: can(session, "contact.customer.create"), expense: can(session, "expense.create"), transfer: can(session, "account.transfer"),
      ...(direction === "out" ? { refund: can(session, "payment.refund"), payExpense: can(session, "expense.pay"), addHead: can(session, "expense.categories.manage") } : {}),
    },
  };
}

