import { and, eq, isNull } from "drizzle-orm";
import { requirePermission, can } from "@/lib/auth/session";
import { getDb } from "@/lib/db/client";
import * as s from "@/lib/db/schema";
import { paymentOptions } from "@/lib/services/purchase-options";
import { localDate } from "@/lib/reports/range";
import { MoneyWindow } from "@/components/money/MoneyWindow";
import { JournalWindow } from "@/components/money/JournalWindow";
import type { SPRec } from "@/lib/list-params";

/** Money window: Receive / Pay vouchers (rows of customers, suppliers, expenses, salary, transfers) + Statement. */
export default async function MoneyPage({ searchParams }: { searchParams: Promise<SPRec> }) {
  const session = await requirePermission("payment.create");
  const sp = await searchParams;
  const db = await getDb(); const bid = session.business!.id;
  const [{ methods, accounts }, locs] = await Promise.all([
    paymentOptions(session),
    db.select({ id: s.locations.id, name: s.locations.name }).from(s.locations).where(and(eq(s.locations.businessId, bid), isNull(s.locations.deletedAt))).orderBy(s.locations.id),
  ]);
  const locations = can(session, "location.access_all") ? locs : locs.filter((l) => session.locationIds.includes(l.id));
  if (sp.tab === "journal" && can(session, "account.journal.create")) {
    return <JournalWindow locations={locations} defaultLocationId={session.user.defaultLocationId ?? locations[0]?.id ?? null} sym={session.business!.currencySymbol}
      today={localDate(session.business!.timeZone ?? "Asia/Kolkata")} canCancel={can(session, "account.journal.cancel")} />;
  }
  return (
    <MoneyWindow
      initialTab={sp.tab === "pay" ? "out" : "in"}
      methods={methods} accounts={accounts} locations={locations}
      defaultLocationId={session.user.defaultLocationId ?? locations[0]?.id ?? null}
      sym={session.business!.currencySymbol} today={localDate(session.business!.timeZone ?? "Asia/Kolkata")}
      canCancel={can(session, "payment.delete")}
      canStatement={["contact.view_ledger", "account.view", "expense.view_all"].some((k) => can(session, k))}
      canNewHead={can(session, "expense.categories.manage")}
    />
  );
}
