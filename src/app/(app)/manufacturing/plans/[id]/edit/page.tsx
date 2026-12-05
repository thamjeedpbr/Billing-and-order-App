import { notFound, redirect } from "next/navigation";
import { requirePermission } from "@/lib/auth/session";
import { getPlan, planningOptions } from "@/lib/services/planning";
import { PlanEditor } from "@/components/manufacturing/planning/PlanEditor";

/** Edit a draft plan; an approved one is reopened first (plan page › Reopen). */
export default async function EditPlan({ params }: { params: Promise<{ id: string }> }) {
  const session = await requirePermission("mfg_planning.update");
  const { id } = await params;
  const plan = await getPlan(Number(id), session);
  if (!plan) notFound();
  if (plan.status !== "draft") redirect(`/manufacturing/plans/${plan.id}`);
  const opts = await planningOptions(session);
  return <PlanEditor opts={opts} initial={plan} />;
}
