import { Suspense } from "react";
import { requirePermission, type Session } from "@/lib/auth/session";
import { getDb } from "@/lib/db/client";
import { listRepairPrices, repairPriceOptions, repairPriceRights, type RepairPriceOptions, type RepairPriceQuery } from "@/lib/services/repair-prices";
import { EmptyState, LinkButton, PageHeader, TableSkeleton } from "@/components/ui";
import { RepairPriceProvider } from "@/components/repairs/RepairPriceEdits";
import { PriceFilters, PriceHeaderButtons, RepairPriceGrid } from "@/components/repairs/RepairPriceGrid";
import { AddIssueButton, RepairIssues } from "@/components/repairs/RepairIssues";
import type { SP } from "@/components/crud/SimpleCrudPage";
import { num, str, PAGE_SIZE } from "@/lib/list-params";
import { repairPriceRowsPage } from "./actions";

/** Repairs › Repair prices (modules/repair.md §Repair prices): brands, models and what each issue costs; `?view=issues` = the issues and default charges. */
export default async function RepairPricesPage({ searchParams }: { searchParams: SP }) {
  const session = await requirePermission("repair.prices.open");
  const sp = await searchParams;
  const o = await repairPriceOptions((await getDb()) as never, session), rights = repairPriceRights(session);
  const cat = str(sp, "cat"), category = o.categories.some((c) => c.key === cat) ? cat : o.categories[0]?.key ?? "phone";
  const params: RepairPriceQuery = { category, brandId: num(sp, "brand"), search: str(sp, "q"), bare: str(sp, "bare") === "1" };
  // the same provider on both views: prices typed on one are still there on the other
  if (str(sp, "view") === "issues" && (rights.see || rights.charges)) return (
    <RepairPriceProvider options={o} rights={rights} query={params}>
      <PageHeader title="Issues & default charges" subtitle="What you repair and what you charge. Prices include tax." back={{ href: "/repairs/prices", label: "Repair prices" }} actions={<AddIssueButton />} />
      <RepairIssues />
    </RepairPriceProvider>
  );
  return (
    <RepairPriceProvider options={o} rights={rights} query={params}>
      <PageHeader title="Repair prices" subtitle="What each repair costs per model. Prices include tax." actions={<>
        {/* phones: the round + of the page bar (the button beside it is the computer's) */}
        {rights.add && <LinkButton data-phone="new" className="sm:!hidden" href={`/repairs/prices?${new URLSearchParams({ ...(cat ? { cat } : {}), ...(params.brandId ? { brand: String(params.brandId) } : {}), ...(params.search ? { q: params.search } : {}), ...(params.bare ? { bare: "1" } : {}), add: "1" })}`}>+ Add model</LinkButton>}
        <PriceHeaderButtons /></>} />
      <PriceFilters />
      <Suspense key={JSON.stringify(params)} fallback={<TableSkeleton cols={3 + (rights.see ? o.charges.length : 0)} />}>
        <Grid session={session} params={params} options={o} />
      </Suspense>
    </RepairPriceProvider>
  );
}

async function Grid({ session, params, options }: { session: Session; params: RepairPriceQuery; options: RepairPriceOptions }) {
  const list = await listRepairPrices((await getDb()) as never, session, { ...params, page: 1, pageSize: PAGE_SIZE });
  const filtered = !!(params.search || params.brandId || params.bare);
  const name = options.categories.find((c) => c.key === params.category)?.name ?? "";
  return <RepairPriceGrid initial={list} loadMore={repairPriceRowsPage.bind(null, params)}
    empty={<EmptyState title={filtered ? "No matches" : `No ${name} models yet`} hint={filtered ? "Try another brand or search." : "Press “Add devices from online” for the ready list, add a model yourself, or upload an Excel file."} />} />;
}
