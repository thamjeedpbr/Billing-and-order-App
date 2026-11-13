import { requirePermission } from "@/lib/auth/session";
import { PageHeader } from "@/components/ui";
import { rentalSettingsView } from "@/lib/services/rental-queries";
import { RentalSettingsForm } from "@/components/rentals/RentalSettingsForm";

export default async function RentalSettingsPage() {
  const session = await requirePermission("rental.settings");
  const v = await rentalSettingsView(session);
  return (
    <div>
      <PageHeader title="Rental settings" subtitle="Fleet location, grace time, terms and fees for rentals." />
      <RentalSettingsForm settings={v.settings} locations={v.locations} sym={session.business!.currencySymbol} />
    </div>
  );
}
