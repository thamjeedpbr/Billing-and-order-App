import { requirePermission } from "@/lib/auth/session";
import { getRecipeForProduction, manufacturingOptions } from "@/lib/services/manufacturing";
import { ProductionForm } from "@/components/manufacturing/ProductionForm";
import type { SP } from "@/components/crud/SimpleCrudPage";

export default async function NewProduction({ searchParams }: { searchParams: SP }) {
  const session = await requirePermission("manufacturing.production.create");
  const sp = await searchParams; const recipe = Number(sp.recipe) || null;
  const opts = await manufacturingOptions(session);
  const preset = recipe && opts.defaultLocationId ? await getRecipeForProduction(recipe, opts.defaultLocationId, session) : null;
  return <ProductionForm opts={opts} preset={preset} />;
}
