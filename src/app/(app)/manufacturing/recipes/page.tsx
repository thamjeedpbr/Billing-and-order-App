import { requirePermission, can } from "@/lib/auth/session";
import { listRecipes } from "@/lib/services/manufacturing";
import { Badge, Button, EmptyState, LinkButton, PageHeader, SearchBox, Toolbar } from "@/components/ui";
import { ActionsHeader } from "@/components/ui/RowActions";
import { RecipeRowActions } from "@/components/manufacturing/RecipeRowActions";
import { RowLink } from "@/components/manufacturing/RowLink";
import { fmt } from "@/components/documents/money";
import { qty } from "@/lib/format";
import type { SP } from "@/components/crud/SimpleCrudPage";
import { str } from "@/lib/list-params";

export default async function RecipesPage({ searchParams }: { searchParams: SP }) {
  const session = await requirePermission("manufacturing.recipe.view");
  const sp = await searchParams; const q = str(sp, "q");
  const rows = await listRecipes(session, { search: q });
  const sym = session.business!.currencySymbol; const cost = can(session, "manufacturing.recipe.view_cost");
  const perms = { update: can(session, "manufacturing.recipe.update"), create: can(session, "manufacturing.recipe.create"), produce: can(session, "manufacturing.production.create"), del: can(session, "manufacturing.recipe.delete") };
  return (
    <div>
      <PageHeader title="Recipes (BOM)" subtitle="What goes into a batch and what comes out" actions={<><LinkButton href="/manufacturing/productions">Productions</LinkButton>{perms.create && <LinkButton href="/manufacturing/recipes/new" variant="primary" hotkey="F2" data-hotkey="new">New recipe</LinkButton>}</>} />
      <Toolbar><form className="flex gap-1.5"><SearchBox defaultValue={q} placeholder="Search recipe…" className="w-72" /><Button type="submit" variant="secondary">Find</Button></form></Toolbar>
      {rows.length === 0 ? <EmptyState title="No recipes yet" hint="A recipe lists the raw materials for one batch and the products it yields." action={perms.create && <LinkButton href="/manufacturing/recipes/new" variant="primary">New recipe</LinkButton>} /> : (
        <div className="overflow-auto rounded-md border border-line bg-white shadow-[var(--shadow)]">
          <table className="dt">
            <thead><tr><th>Recipe</th><th>Primary output</th><th className="num">By-products</th><th className="num">Ingredients</th>{cost && <><th className="num">Batch cost</th><th className="num">Primary unit cost</th></>}<th>Cost split</th><th>Status</th><th className="act"><ActionsHeader /></th></tr></thead>
            <tbody>{rows.map((r) => (
              <tr key={r.id}>
                <td className="whitespace-nowrap"><RowLink href={`/manufacturing/recipes/${r.id}`} className="font-medium text-brand hover:underline">{r.name}</RowLink></td>
                <td className="whitespace-nowrap">{r.primaryOutput ? <>{r.primaryOutput.productName}{r.primaryOutput.variationName && ` · ${r.primaryOutput.variationName}`} <span className="text-ink-soft">— {qty(Number(r.primaryOutput.quantity))} {r.primaryOutput.unit}</span></> : "—"}</td>
                <td className="num">{r.byProductsCount || "—"}</td><td className="num">{r.ingredientsCount}</td>
                {cost && <><td className="num font-semibold">{fmt(r.batchCost, sym)}</td><td className="num">{r.primaryOutput && Number(r.primaryOutput.quantity) > 0 ? fmt((Number(r.batchCost) * Number(r.primaryOutput.costSharePercent)) / 100 / Number(r.primaryOutput.quantity), sym) : "—"}</td></>}
                <td className="text-ink-soft">{{ manual_percent: "Manual %", by_sale_value: "By sale value", primary_only: "Primary only" }[r.costAllocation] ?? r.costAllocation}</td>
                <td><Badge tone={r.isActive ? "green" : "neutral"}>{r.isActive ? "active" : "inactive"}</Badge></td>
                <td className="act"><RecipeRowActions id={r.id} name={r.name} can={perms} /></td>
              </tr>))}</tbody>
          </table>
        </div>
      )}
    </div>
  );
}
