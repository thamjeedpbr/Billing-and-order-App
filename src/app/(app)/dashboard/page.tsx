import { Suspense } from "react";
import Link from "next/link";
import { redirect } from "next/navigation";
import { requireSession, can } from "@/lib/auth/session";
import { landingPath } from "@/lib/auth/landing";
import { Button, PageHeader, Segmented, Select, StatsSkeleton, Toolbar } from "@/components/ui";
import { Icon } from "@/components/shell/icons";
import { reportLocations } from "@/lib/reports/sql";
import { RANGE_LABELS } from "@/lib/reports/range";
import { linker, type SPRec } from "@/lib/list-params";
import { DASH_RANGES, dashAccess, dashFilters } from "@/lib/services/dashboard";
import { KpiTiles, RevenueWidget, CreditWidget, DuesWidget, StockWidget, RecentWidget, TopWidget, SystemWidget, WidgetSkeleton } from "@/components/dashboard/widgets";

const SHORTCUTS = [
  { href: "/pos", label: "Sell (POS)", perm: "pos.access", icon: "pos" },
  { href: "/sales", label: "Sales", perm: "sale.view_own", icon: "invoice" },
  { href: "/contacts/customers", label: "Customers", perm: "contact.customer.view_all", icon: "users" },
  { href: "/contacts/suppliers", label: "Suppliers", perm: "contact.supplier.view_all", icon: "truck" },
  { href: "/products", label: "Products", perm: "product.view", icon: "box" },
  { href: "/products/price-groups", label: "Price groups", perm: "pricing.price_groups.manage", icon: "tag" },
  { href: "/payments/accounts", label: "Payment accounts", perm: "account.view", icon: "bank" },
  { href: "/settings/taxes", label: "Taxes", perm: "settings.taxes", icon: "percent" },
  { href: "/settings", label: "Settings", perm: "settings.business", icon: "cog" },
  { href: "/sales/orders", label: "Kitchen orders", perm: "sales_order.view_all", icon: "orders" },
  { href: "/kds", label: "Kitchen display", perm: "kitchen.kds.access", icon: "tv" },
  { href: "/kitchen/screens", label: "Display screens", perm: "sales_order.view_all", icon: "tv" },
  { href: "/manufacturing/productions", label: "Productions", perm: "manufacturing.production.view_all", icon: "adjust" },
  { href: "/reports", label: "Reports", perm: "report.sales", icon: "chart" },
];

export default async function Dashboard({ searchParams }: { searchParams: Promise<SPRec> }) {
  const s = await requireSession();
  if (!can(s, "dashboard.view")) redirect(await landingPath(s)); // e.g. a cutter → their KDS
  const sp = await searchParams;
  const f = dashFilters(s, sp);
  const a = dashAccess(s); // every widget = dashboard.widget.* AND the permission of the data behind it
  const locations = await reportLocations(s);
  const current = { range: f.range === "custom" ? null : f.range, from: f.range === "custom" ? f.from : null, to: f.range === "custom" ? f.to : null, locationId: f.locationId };
  const href = linker("/dashboard", current, { range: "month" });
  const key = `${f.from}|${f.to}|${f.locationId ?? ""}`; // re-suspend the widgets when the filters change
  const anyTile = a.kpis && Object.values(a.tiles).some(Boolean);
  const shortcuts = SHORTCUTS.filter((x) => can(s, x.perm));
  const location = f.locationId ? locations.find((l) => l.id === f.locationId)?.name : null;

  return (
    <div>
      <PageHeader title="Dashboard" subtitle={`${s.business?.name}${location ? ` · ${location}` : ""}`} />
      {shortcuts.length > 0 && (
        <nav aria-label="Quick access" className="-mx-1 mb-3 flex gap-2 overflow-x-auto px-1 pb-1 sm:flex-wrap sm:overflow-visible">
          {shortcuts.map((x) => (
            <Link key={`${x.href}|${x.label}`} href={x.href} className="group inline-flex h-9 shrink-0 items-center gap-2 whitespace-nowrap rounded-md border border-line bg-white pl-1.5 pr-3 text-[12.5px] font-medium shadow-[var(--shadow)] hover:border-brand hover:bg-brand-soft">
              <span className="flex h-6 w-6 items-center justify-center rounded bg-brand-soft text-brand-2 group-hover:bg-white"><Icon name={x.icon} className="h-4 w-4" /></span>{x.label}
            </Link>
          ))}
        </nav>
      )}
      {(a.revenue || a.top || locations.length > 1) && (
        <Toolbar>
          {(a.revenue || a.top) && <div className="max-w-full overflow-x-auto whitespace-nowrap"><Segmented value={f.range} href={(v) => href({ range: v, from: null, to: null })} options={DASH_RANGES.map((k) => ({ value: k, label: RANGE_LABELS[k] }))} /></div>}
          {locations.length > 1 && (
            <form className="flex items-center gap-1.5">
              {f.range === "custom" ? (<><input type="hidden" name="from" value={f.from} /><input type="hidden" name="to" value={f.to} /></>) : <input type="hidden" name="range" value={f.range} />}
              <Select name="locationId" defaultValue={f.locationId ?? ""} className="!w-44" aria-label="Location">
                <option value="">All locations</option>
                {locations.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}
              </Select>
              <Button type="submit" variant="secondary">Apply</Button>
            </form>
          )}
        </Toolbar>
      )}

      {anyTile && <Suspense key={`k${key}`} fallback={<StatsSkeleton n={4} />}><KpiTiles session={s} f={f} access={a} /></Suspense>}

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-[minmax(0,1fr)_340px]">
        <div className="grid min-w-0 grid-cols-1 content-start gap-4">
          {a.revenue && <Suspense key={`r${key}`} fallback={<WidgetSkeleton h={300} />}><RevenueWidget session={s} f={f} /></Suspense>}
          {a.dues && <Suspense key={`d${key}`} fallback={<WidgetSkeleton />}><DuesWidget session={s} f={f} access={a} /></Suspense>}
          {a.recent && <Suspense key={`a${key}`} fallback={<WidgetSkeleton />}><RecentWidget session={s} f={f} /></Suspense>}
        </div>
        <div className="grid min-w-0 grid-cols-1 content-start gap-4">
          {a.credit && <Suspense key={`c${key}`} fallback={<WidgetSkeleton />}><CreditWidget session={s} f={f} /></Suspense>}
          {a.top && <Suspense key={`t${key}`} fallback={<WidgetSkeleton />}><TopWidget session={s} f={f} /></Suspense>}
          {a.stock && <Suspense key={`s${key}`} fallback={<WidgetSkeleton />}><StockWidget session={s} f={f} /></Suspense>}
          {a.system && <Suspense key={`y${key}`} fallback={<WidgetSkeleton h={140} />}><SystemWidget session={s} f={f} /></Suspense>}
        </div>
      </div>
    </div>
  );
}
