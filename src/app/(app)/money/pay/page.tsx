import { and, eq, isNull } from "drizzle-orm";
import { requirePermission, can } from "@/lib/auth/session";
import { getDb } from "@/lib/db/client";
import * as s from "@/lib/db/schema";
import { paymentOptions } from "@/lib/services/purchase-options";
import { SimpleMoney } from "@/components/money/SimpleMoney";
import { EmptyState, LinkButton } from "@/components/ui";
import type { SPRec } from "@/lib/list-params";
import { localDate } from "@/lib/reports/range";

/**
 * Make payment: one person, one amount, one button (docs/mockups/simple-everyday.html), with one search over everything
 * that can be paid and a new expense / a customer's advance given back on the same screen (docs/mockups/make-payment-one-screen.html).
 * `?contact=<id>` opens it for that person.
 */
export default async function MakePayment({ searchParams }: { searchParams: Promise<SPRec> }) {
  const session = await requirePermission("payment.create");
  const sp = await searchParams;
  const db = await getDb(); const bid = session.business!.id;
  const locationId = session.user.defaultLocationId ?? session.locationIds[0] ?? null;
  if (!locationId) return <EmptyState title="No location is set for you" hint="Ask the owner to give your user a location under Settings, Users." action={<LinkButton href="/dashboard">Back</LinkButton>} />;
  const contactId = typeof sp.contact === "string" ? Number(sp.contact) || null : null;
  const [{ methods, accounts }, loc, contact] = await Promise.all([
    paymentOptions(session),
    db.select({ name: s.locations.name }).from(s.locations).where(and(eq(s.locations.id, locationId), eq(s.locations.businessId, bid))).limit(1),
    contactId && can(session, "payment.pay_contact_due")
      ? db.select({ id: s.contacts.id, name: s.contacts.displayName, mobile: s.contacts.mobile }).from(s.contacts).where(and(eq(s.contacts.id, contactId), eq(s.contacts.businessId, bid), isNull(s.contacts.deletedAt), eq(s.contacts.isDefault, false))).limit(1)
      : Promise.resolve([]),
  ]);
  return (
    <SimpleMoney direction="out" sym={session.business!.currencySymbol} locationId={locationId} locationName={loc[0]?.name ?? null} methods={methods} accounts={accounts} initialContact={contact[0] ?? null} today={localDate(session.business!.timeZone ?? "Asia/Kolkata")}
      can={{ contacts: can(session, "payment.pay_contact_due"), addCustomer: can(session, "contact.customer.create"), expense: can(session, "expense.create"), transfer: can(session, "account.transfer"),
        refund: can(session, "payment.refund"), payExpense: can(session, "expense.pay"), addHead: can(session, "expense.categories.manage") }} />
  );
}
