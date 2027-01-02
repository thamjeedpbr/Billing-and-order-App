import { makesWhenSold } from "@/lib/make-when-sold";
import { notFound } from "next/navigation";
import { requirePermission, can } from "@/lib/auth/session";
import { getRecipe } from "@/lib/services/manufacturing";
import { RecipeForm } from "@/components/manufacturing/RecipeForm";
import { posOrdersOf } from "@/lib/pos-orders";

export default async function EditRecipe({ params }: { params: Promise<{ id: string }> }) {
  const session = await requirePermission("manufacturing.recipe.view");
  const { id } = await params;
  const recipe = await getRecipe(Number(id), session);
  if (!recipe) notFound();
  return <RecipeForm initial={recipe} sym={session.business!.currencySymbol} makesWhenSold={makesWhenSold(session.business!)} kitchenPrint={posOrdersOf(session.business!.settings as Record<string, unknown>).kotInstructions} canSeeCost={can(session, "manufacturing.recipe.view_cost")} canSave={can(session, "manufacturing.recipe.update")} />;
}
