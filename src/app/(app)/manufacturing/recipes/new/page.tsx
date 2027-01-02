import { makesWhenSold } from "@/lib/make-when-sold";
import { requirePermission, can } from "@/lib/auth/session";
import { getRecipe } from "@/lib/services/manufacturing";
import { RecipeForm } from "@/components/manufacturing/RecipeForm";
import { posOrdersOf } from "@/lib/pos-orders";
import type { SP } from "@/components/crud/SimpleCrudPage";

export default async function NewRecipe({ searchParams }: { searchParams: SP }) {
  const session = await requirePermission("manufacturing.recipe.create");
  const sp = await searchParams; const from = Number(sp.from);
  const initial = from ? await getRecipe(from, session) : null;
  return <RecipeForm initial={initial} duplicate={!!initial} sym={session.business!.currencySymbol} makesWhenSold={makesWhenSold(session.business!)} kitchenPrint={posOrdersOf(session.business!.settings as Record<string, unknown>).kotInstructions} canSeeCost={can(session, "manufacturing.recipe.view_cost")} />;
}
