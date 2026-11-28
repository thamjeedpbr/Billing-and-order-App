import { Suspense } from "react";
import { requirePermission, can, type Session } from "@/lib/auth/session";
import { listProductions } from "@/lib/services/manufacturing";
import { productionsPage } from "@/lib/services/list-actions";
import { Button, EmptyState, LinkButton, PageHeader, SearchBox, Segmented, TableSkeleton, Toolbar } from "@/components/ui";
import { ProductionTable } from "@/components/manufacturing/ProductionTable";
import type { SP } from "@/components/crud/SimpleCrudPage";
import { linker, str } from "@/lib/list-params";

export default async function ProductionsPage({ searchParams }: { searchParams: SP }) {
  const session = await requirePermission("manufacturing.production.view_all");
  const sp = await searchParams; const q = str(sp, "q"), status = str(sp, "status", "all");
  const params = { status, search: q };
  const link = linker("/manufacturing/productions", { q, status }, { status: "all" });
  return (
    <div>
      <PageHeader title="Productions" subtitle="Batches made from raw materials" actions={<>{can(session, "manufacturing.recipe.view") && <LinkButton href="/manufacturing/recipes">Recipes</LinkButton>}{can(session, "manufacturing.production.create") && <LinkButton href="/manufacturing/productions/new" variant="primary" hotkey="F2" data-hotkey="new">New production</LinkButton>}</>} />
      <Toolbar>
        <form className="flex gap-1.5"><SearchBox defaultValue={q} placeholder="Search production no.…" className="w-72" hidden={{ status: status !== "all" ? status : undefined }} /><Button type="submit" variant="secondary">Find</Button></form>
        <span className="ml-auto" />
        <Segmented value={status} href={(v) => link({ status: v })} options={[{ value: "all", label: "All" }, { value: "draft", label: "Draft" }, { value: "final", label: "Finalised", tone: "green" }, { value: "cancelled", label: "Cancelled", tone: "red" }]} />
      </Toolbar>
      <Suspense key={JSON.stringify(params)} fallback={<TableSkeleton cols={6} />}><Grid session={session} params={params} /></Suspense>
    </div>
  );
}
async function Grid({ session, params }: { session: Session; params: { status: string; search: string } }) {
  const list = await listProductions(session, { ...params, page: 1 });
  return <ProductionTable initial={list} loadMore={productionsPage.bind(null, params)} sym={session.business!.currencySymbol} showCost={can(session, "manufacturing.recipe.view_cost")} empty={<EmptyState title="No productions yet" hint="Start a batch from a recipe, or pick inputs and outputs directly." />} />;
}
