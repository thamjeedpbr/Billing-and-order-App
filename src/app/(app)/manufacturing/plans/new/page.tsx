import { requirePermission } from "@/lib/auth/session";
import { planningOptions } from "@/lib/services/planning";
import { PlanEditor } from "@/components/manufacturing/planning/PlanEditor";
import type { SP } from "@/components/crud/SimpleCrudPage";

/** New production plan; `?variation=&recipe=&qty=` comes from What can I make? on the plans list. */
export default async function NewPlan({ searchParams }: { searchParams: SP }) {
  const session = await requirePermission("mfg_planning.create");
  const sp = await searchParams;
  const opts = await planningOptions(session);
  const variationId = Number(sp.variation) || 0, recipeId = Number(sp.recipe) || 0, quantity = String(sp.qty ?? "");
  const preset = variationId && recipeId && Number(quantity) > 0 && opts.makeable.some((m) => m.variationId === variationId) ? { variationId, recipeId, quantity } : null;
  return <PlanEditor opts={opts} preset={preset} />;
}
