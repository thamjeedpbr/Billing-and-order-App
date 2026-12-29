import { notFound } from "next/navigation";
import { requirePermission } from "@/lib/auth/session";
import { getRepairLayout } from "@/lib/services/repair-layouts";
import { LayoutEditor } from "@/components/repairs/layouts/LayoutEditor";

/** The layout editor (modules/repair.md §Print layouts): drag the fields to where they print. */
export default async function RepairLayoutPage({ params }: { params: Promise<{ id: string }> }) {
  const session = await requirePermission("repair.settings");
  const l = await getRepairLayout(session, Number((await params).id));
  if (!l) notFound();
  return <LayoutEditor key={l.id} layout={l} shop={session.business!.name} />;
}
