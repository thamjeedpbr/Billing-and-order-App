import { and, eq, isNull } from "drizzle-orm";
import { requirePermission } from "@/lib/auth/session";
import { getDb, schema as s } from "@/lib/db/client";
import { listLayoutChoices, listRepairLayouts } from "@/lib/services/repair-layouts";
import { LinkButton, PageHeader } from "@/components/ui";
import { RepairLayoutList } from "@/components/repairs/layouts/RepairLayoutList";

/** Settings › Repair › Print layouts (modules/repair.md §Print layouts): the shop's own job cards and stickers, and which one each branch prints. */
export default async function RepairLayoutsPage() {
  const session = await requirePermission("repair.settings");
  const db = await getDb(); const bid = session.business!.id;
  const [layouts, choices, locations] = await Promise.all([listRepairLayouts(session), listLayoutChoices(session),
    db.select({ id: s.locations.id, name: s.locations.name }).from(s.locations).where(and(eq(s.locations.businessId, bid), isNull(s.locations.deletedAt), eq(s.locations.isActive, true))).orderBy(s.locations.name)]);
  return (
    <div>
      <PageHeader title="Repair print layouts" subtitle="Arrange your own job card and item sticker, also for paper that is already printed"
        actions={<LinkButton href="/settings/repair" variant="secondary" hotkey="Esc" data-hotkey="cancel">Back</LinkButton>} />
      <RepairLayoutList layouts={layouts} choices={choices} locations={locations} shop={session.business!.name} />
    </div>
  );
}
