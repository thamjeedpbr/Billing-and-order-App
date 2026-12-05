import { notFound, redirect } from "next/navigation";
import { requirePermission } from "@/lib/auth/session";
import { getProduction, manufacturingOptions } from "@/lib/services/manufacturing";
import { ProductionForm } from "@/components/manufacturing/ProductionForm";
import { productionPlan } from "@/lib/services/plan-variance";

export default async function EditProduction({ params }: { params: Promise<{ id: string }> }) {
  const session = await requirePermission("manufacturing.production.update");
  const { id } = await params;
  const [doc, opts] = await Promise.all([getProduction(Number(id), session), manufacturingOptions(session)]);
  if (!doc) notFound();
  if (doc.status !== "draft") redirect(`/manufacturing/productions/${id}`);
  const plan = await productionPlan(session, doc.id);
  const step = plan?.step;
  const fromPlan = plan && step ? { planId: plan.planId, planNo: plan.planNo, name: step.name, unit: step.unit, qty: step.planned.qty, productionCost: step.planned.productionCost,
    materials: Object.fromEntries(step.materials.filter((m) => m.note !== "extra").map((m) => [m.variationId, m.plannedQty])) } : null;
  return <ProductionForm opts={opts} initial={doc} fromPlan={fromPlan} />;
}
