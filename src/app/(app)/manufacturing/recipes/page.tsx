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
      <PageHeader title="Recipes (BOM)" subtitle="What goes into a batch and what comes out" actions={<>{(can(session, "manufacturing.production.view_all") || can(session, "manufacturing.production.view_own")) && <LinkButton href="/manufacturing/productions">Productions</LinkButton>}{perms.create && <LinkButton href="/manufacturing/recipes/new" variant="primary" hotkey="F2" data-hotkey="new">New recipe</LinkButton>}</>} />
      <Toolbar><form className="flex gap-1.5"><SearchBox defaultValue={q} placeholder="Search recipe…" className="w-72" /><Button type="submit" variant="secondary">Find</Button></form></Toolbar>
      {rows.length === 0 ? <EmptyState title="No recipes yet" hint="A recipe lists the raw materials for one batch and the products it yields." action={perms.create && <LinkButton href="/manufacturing/recipes/new" variant="primary">New recipe</LinkButton>} /> : (
        <div className="overflow-auto rounded-md border border-line bg-white shadow-[var(--shadow)]">
          <table className="dt">
            <thead><tr><th>Recipe</th><th>Makes</th>{cost && <th className="num">Batch cost</th>}<th className="act"><ActionsHeader /></th></tr></thead>
            <tbody>{rows.map((r) => {
              const o = r.primaryOutput; const unitCost = cost && o && Number(o.quantity) > 0 ? (Number(r.batchCost) * Number(o.costSharePercent)) / 100 / Number(o.quantity) : null;
              return (
              <tr key={r.id}>
                <td>
                  <div className="flex flex-wrap items-center gap-1.5"><RowLink href={`/manufacturing/recipes/${r.id}`} className="font-medium text-brand hover:underline">{r.name}</RowLink>{!r.isActive && <Badge>inactive</Badge>}</div>
                  <div className="text-[11.5px] text-ink-soft">{r.ingredientsCount} ingredient{r.ingredientsCount === 1 ? "" : "s"} · cost split {({ manual_percent: "manual %", by_sale_value: "by sale value", primary_only: "primary only" } as Record<string, string>)[r.costAllocation] ?? r.costAllocation}</div>
                </td>
                <td>
                  {o ? <div className="font-medium">{o.productName}{o.variationName && <span className="font-normal text-ink-soft"> · {o.variationName}</span>}</div> : <span className="text-ink-soft">—</span>}
                  {o && <div className="text-[11.5px] tabular-nums text-ink-soft">{qty(Number(o.quantity))} {o.unit} per batch{r.byProductsCount > 0 && <> · +{r.byProductsCount} by-product{r.byProductsCount > 1 ? "s" : ""}</>}</div>}
                </td>
                {cost && <td className="num"><div className="whitespace-nowrap font-semibold tabular-nums">{fmt(r.batchCost, sym)}</div>{unitCost != null && <div className="whitespace-nowrap text-[10.5px] tabular-nums text-ink-soft">@ {fmt(unitCost, sym)}{o?.unit ? ` / ${o.unit}` : ""}</div>}</td>}
                <td className="act"><RecipeRowActions id={r.id} name={r.name} can={perms} /></td>
              </tr>); })}</tbody>
          </table>
        </div>
      )}
    </div>
  );
}
