import { requirePermission } from "@/lib/auth/session";
import { LinkButton, LinkTabs, PageHeader, SearchBox, Toolbar } from "@/components/ui";
import type { SP } from "@/components/crud/SimpleCrudPage";
import { PAGE_SIZE, str } from "@/lib/list-params";
import { rentalItemsPage } from "@/lib/services/list-actions";
import { rentalItems, taxCategoryOptions } from "@/lib/services/rental-queries";
import { RatesEditor } from "@/components/rentals/RatesEditor";

/** Rental items & rates (modules/rental.md §Features 6). URL params: q · show (rentable|all). */
export default async function RentalItemsPage({ searchParams }: { searchParams: SP }) {
  const session = await requirePermission("rental.rates.manage");
  const sp = await searchParams;
  const q = str(sp, "q"), show = str(sp, "show", "rentable");
  const filter = { q, all: show === "all" };
  // page 1 here; the rest load as the list scrolls (rentalItemsPage)
  const [items, taxes] = await Promise.all([rentalItems(session, { ...filter, page: 1, pageSize: PAGE_SIZE }), taxCategoryOptions(session)]);
  return (
    <div>
      <PageHeader title="Rental items & rates" subtitle="Which products you rent out, by unit or in bulk, their rates per hour / day / week / month or a custom block, the rental tax and the deposit."
        actions={<><LinkButton href="/rentals/addons">Add-ons</LinkButton><LinkButton href="/rentals/holds">Maintenance holds</LinkButton><LinkButton href="/rentals">Rentals</LinkButton></>} />
      <Toolbar>
        <form className="flex items-center gap-2"><SearchBox defaultValue={q} placeholder="Find any product to rent it" className="w-80" hidden={{ show: show !== "rentable" ? show : undefined }} /></form>
        <LinkTabs label="Show" value={show} href={(v) => `/rentals/items?show=${v}${q ? `&q=${encodeURIComponent(q)}` : ""}`} tabs={[{ value: "rentable", label: "For rent" }, { value: "all", label: "All products" }]} />
      </Toolbar>
      <RatesEditor initial={{ rows: items.rows, total: items.total, page: 1, pageSize: PAGE_SIZE }} loadMore={rentalItemsPage.bind(null, filter)} sym={session.business!.currencySymbol} taxes={taxes} />
      <p className="mt-2 text-[12px] text-ink-soft">Units for rent must sit at a rental fleet location (Settings › Rental) — move them there with a stock transfer, and keep the fleet apart from the counter&apos;s own location.</p>
    </div>
  );
}
