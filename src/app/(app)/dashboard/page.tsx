import { Fragment, Suspense } from "react";
import Link from "next/link";
import { redirect } from "next/navigation";
import { requireSession, can, type Session } from "@/lib/auth/session";
import { landingPath } from "@/lib/auth/landing";
import { Button, PageHeader, Segmented, Select, StatsSkeleton, Toolbar } from "@/components/ui";
import { Icon } from "@/components/shell/icons";
import { QUICK_NEW } from "@/components/shell/nav";
import { StatementButton } from "@/components/money/StatementModal";
import { displayScreens } from "@/lib/services/screens";
import { reportLocations } from "@/lib/reports/sql";
import { RANGE_LABELS } from "@/lib/reports/range";
import { linker, type SPRec } from "@/lib/list-params";
import { DASH_RANGES, dashAccess, dashFilters } from "@/lib/services/dashboard";
import { KpiTiles, RevenueWidget, CreditWidget, DuesWidget, StockWidget, RecentWidget, TopWidget, SystemWidget, WidgetSkeleton } from "@/components/dashboard/widgets";

/** Dashboard shortcuts = the "+ New" options, except these open their list (the list has its own New button). */
const AS_LIST: Record<string, { href: string; label: string; perm: string; icon: string; desc: string; soon?: boolean }> = {
  "/contacts/new?kind=customer": { href: "/contacts/customers", label: "Customers", perm: "contact.customer.view_all", icon: "users", desc: "All customers and their balances" },
  "/contacts/new?kind=supplier": { href: "/contacts/suppliers", label: "Suppliers", perm: "contact.supplier.view_all", icon: "truck", desc: "All suppliers and what you owe" },
  "/products/new": { href: "/products", label: "Products", perm: "product.view", icon: "box", desc: "All products, stock and prices" },
};
const CHIP = "group inline-flex h-9 shrink-0 items-center gap-2 whitespace-nowrap rounded-md border border-line bg-white pl-1.5 pr-3 text-[12.5px] font-medium shadow-[var(--shadow)] hover:border-brand hover:bg-brand-soft";
const CHIP_ICON = "flex h-6 w-6 items-center justify-center rounded group-hover:bg-white";

/** Display-screen shortcuts: each location's customer order-status screen and each kitchen station's display (open in a new tab for the TV / tablet). */
async function ScreenShortcuts({ session }: { session: Session }) {
  const locations = await displayScreens(session);
  if (!locations.length) return null;
  const many = locations.length > 1;
  const canKds = can(session, "kitchen.kds.access");
  return (
    <>
      <span className="mx-1 hidden w-px shrink-0 self-stretch bg-line sm:block" aria-hidden />
      {locations.map((l) => (
        <Fragment key={l.id}>
          <a href={l.queuePath} target="_blank" rel="noopener" className={CHIP} title="Customer order status screen — opens in a new tab">
            <span className={`${CHIP_ICON} bg-slate-800 text-white group-hover:text-slate-800`}><Icon name="tv" className="h-4 w-4" /></span>Order status{many && ` · ${l.name}`}
          </a>
          {canKds && l.stations.map((st) => (
            <a key={st.id} href={`/kds/${st.id}`} target="_blank" rel="noopener" className={CHIP} title={`${st.name} kitchen display${many ? ` · ${l.name}` : ""} — opens in a new tab`}>
              <span className={`${CHIP_ICON} text-[10px] font-bold uppercase text-white`} style={{ backgroundColor: st.color ?? "#e11d48" }}>{st.code ?? st.name.slice(0, 2)}</span>{st.name} display
              {st.open > 0 && <span className="rounded-full bg-amber-100 px-1.5 text-[10.5px] font-semibold text-amber-800">{st.open}</span>}
            </a>
          ))}
        </Fragment>
      ))}
      <Link href="/kitchen/screens" className="inline-flex h-9 shrink-0 items-center whitespace-nowrap px-2 text-[12.5px] font-medium text-brand hover:underline">All screens →</Link>
    </>
  );
}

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
  const shortcuts = QUICK_NEW.map((x) => AS_LIST[x.href] ?? x).filter((x) => !x.soon && can(s, x.perm));
  const screens = can(s, "sales_order.view_all");
  const location = f.locationId ? locations.find((l) => l.id === f.locationId)?.name : null;

  return (
    <div>
      <PageHeader title="Dashboard" subtitle={`${s.business?.name}${location ? ` · ${location}` : ""}`} />
      {(shortcuts.length > 0 || screens) && (
        <nav aria-label="Quick access" className="-mx-1 mb-3 flex gap-2 overflow-x-auto px-1 pb-1 sm:flex-wrap sm:overflow-visible">
          {shortcuts.map((x) => (
            <Link key={x.href} href={x.href} title={x.desc} className={CHIP}>
              <span className={`${CHIP_ICON} bg-brand-soft text-brand-2`}><Icon name={x.icon} className="h-4 w-4" /></span>{x.label}
            </Link>
          ))}
          {["contact.view_ledger", "account.view", "expense.view_all"].some((k) => can(s, k)) && (
            <StatementButton variant="chip" className={CHIP} sym={s.business?.currencySymbol}>
              <span className={`${CHIP_ICON} bg-brand-soft text-brand-2`}><Icon name="chart" className="h-4 w-4" /></span>Statement
            </StatementButton>
          )}
          {screens && <Suspense fallback={null}><ScreenShortcuts session={s} /></Suspense>}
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
