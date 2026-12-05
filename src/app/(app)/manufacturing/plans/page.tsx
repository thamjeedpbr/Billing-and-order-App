import { Suspense } from "react";
import { requirePermission, can, type Session } from "@/lib/auth/session";
import { listPlans, planningOptions } from "@/lib/services/planning";
import { plansPage } from "@/lib/services/list-actions";
import { Button, EmptyState, LinkButton, PageHeader, SearchBox, Segmented, TableSkeleton, Toolbar } from "@/components/ui";
import { PlanTable } from "@/components/manufacturing/planning/PlanTable";
import { WhatCanIMakeButton } from "@/components/manufacturing/planning/WhatCanIMake";
import type { SP } from "@/components/crud/SimpleCrudPage";
import { linker, str } from "@/lib/list-params";

export default async function PlansPage({ searchParams }: { searchParams: SP }) {
  const session = await requirePermission("mfg_planning.view");
  const sp = await searchParams; const q = str(sp, "q"), tab = str(sp, "tab", "open");
  const params = { tab, q };
  const link = linker("/manufacturing/plans", { q, tab }, { tab: "open" });
  const opts = await planningOptions(session);
  return (
    <div>
      <PageHeader title="Production plans" subtitle="What to make, what it needs, what to buy" actions={<>
        <WhatCanIMakeButton materials={opts.materials} defaultLocationId={opts.defaultLocationId} />
        {can(session, "manufacturing.production.view_all") && <LinkButton href="/manufacturing/productions">Productions</LinkButton>}
        {can(session, "mfg_planning.create") && <LinkButton href="/manufacturing/plans/new" variant="primary" hotkey="F2" data-hotkey="new">New plan</LinkButton>}
      </>} />
      <Toolbar>
        <form className="flex gap-1.5"><SearchBox defaultValue={q} placeholder="Search plan no. or product…" className="w-72" hidden={{ tab: tab !== "open" ? tab : undefined }} /><Button type="submit" variant="secondary">Find</Button></form>
        <span className="ml-auto" />
        <Segmented value={tab} href={(v) => link({ tab: v })} options={[{ value: "open", label: "Open" }, { value: "done", label: "Done", tone: "green" }, { value: "cancelled", label: "Cancelled", tone: "red" }, { value: "all", label: "All" }]} />
      </Toolbar>
      <Suspense key={JSON.stringify(params)} fallback={<TableSkeleton cols={8} />}><Grid session={session} params={params} canCreate={can(session, "mfg_planning.create")} /></Suspense>
    </div>
  );
}

async function Grid({ session, params, canCreate }: { session: Session; params: { tab: string; q: string }; canCreate: boolean }) {
  const list = await listPlans(session, { ...params, page: 1 });
  return <PlanTable initial={list} loadMore={plansPage.bind(null, params)} sym={session.business!.currencySymbol}
    empty={<EmptyState title={params.tab === "open" ? "No open plans" : "No plans here"} hint="Say what you want to make and by when — the plan works out the raw materials from your recipes." action={canCreate ? <LinkButton href="/manufacturing/plans/new" variant="primary">New plan</LinkButton> : undefined} />} />;
}
