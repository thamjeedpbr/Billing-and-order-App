import { can, ForbiddenError, requireSession } from "@/lib/auth/session";
import { LinkButton, PageHeader } from "@/components/ui";
import { rentalReminders } from "@/lib/services/rental-reports";
import { RemindersBoard } from "@/components/rentals/RemindersBoard";

/** Who to message today (modules/rental.md §Messages): WhatsApp click-to-chat with the quote / agreement link. */
export default async function RentalRemindersPage() {
  const session = await requireSession();
  if (!can(session, "rental.view_all") && !can(session, "rental.view_own")) throw new ForbiddenError("rental.view_own");
  const r = await rentalReminders(session);
  return (
    <div>
      <PageHeader title="Rental reminders" subtitle="Going out, due back and overdue — tap WhatsApp to send the reminder with the rental's link." actions={<LinkButton href="/rentals">Rentals</LinkButton>} />
      <RemindersBoard groups={[
        { kind: "overdue", title: "Overdue", rows: r.overdue },
        { kind: "due_today", title: "Due back today", rows: r.dueToday },
        { kind: "due_tomorrow", title: "Due back tomorrow", rows: r.dueTomorrow },
        { kind: "pickup", title: "Going out today", rows: r.pickupToday },
        { kind: "pickup", title: "Going out tomorrow", rows: r.pickupTomorrow },
      ]} shop={session.business!.name} sym={session.business!.currencySymbol} timeZone={session.business!.timeZone} />
    </div>
  );
}
