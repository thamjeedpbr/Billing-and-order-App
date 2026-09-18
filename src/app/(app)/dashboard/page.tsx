import Link from "next/link";
import { redirect } from "next/navigation";
import { requireSession, can } from "@/lib/auth/session";
import { landingPath } from "@/lib/auth/landing";
import { Card, PageHeader, Stat } from "@/components/ui";
import { Icon } from "@/components/shell/icons";
import { getDb, schema } from "@/lib/db/client";
import { and, eq, isNull, or, sql } from "drizzle-orm";
import { salesKpis } from "@/lib/services/sales";
import { fmt } from "@/components/documents/money";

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
  { href: "/kds", label: "Kitchen display", perm: "kitchen.kds.access", icon: "adjust" },
  { href: "/sales/orders", label: "Queue display", perm: "sales_order.view_all", icon: "tv" },
  { href: "/manufacturing/productions", label: "Productions", perm: "manufacturing.production.view_all", icon: "adjust" },
];

export default async function Dashboard() {
  const s = await requireSession();
  if (!can(s, "dashboard.view")) redirect(await landingPath(s)); // e.g. a cutter → their KDS
  const db = await getDb(); const bid = s.business!.id;
  // Every widget is permission-gated (dashboard.widget.* + the underlying module permission)
  const show = {
    sales: can(s, "dashboard.widget.kpis") && (can(s, "sale.view_all") || can(s, "report.sales")),
    customers: can(s, "contact.customer.view_all"), suppliers: can(s, "contact.supplier.view_all"), products: can(s, "product.view"),
  };
  const count = async (t: typeof schema.contacts | typeof schema.products, extra?: ReturnType<typeof eq>) => Number((await db.select({ n: sql<number>`count(*)` }).from(t).where(and(eq(t.businessId, bid), isNull(t.deletedAt), eq(t.isActive, true), extra)))[0]?.n ?? 0);
  const [customers, suppliers, products, kitchen, sales] = await Promise.all([
    show.customers ? count(schema.contacts, or(eq(schema.contacts.kind, "customer"), eq(schema.contacts.kind, "both")) as never) : 0,
    show.suppliers ? count(schema.contacts, or(eq(schema.contacts.kind, "supplier"), eq(schema.contacts.kind, "both")) as never) : 0,
    show.products ? count(schema.products) : 0, show.products ? count(schema.products, eq(schema.products.requiresProcessing, true)) : 0,
    show.sales ? salesKpis(s) : null,
  ]);
  return (
    <div>
      <PageHeader title="Dashboard" subtitle={s.business?.name} />
      <div className="mb-4 grid grid-cols-2 gap-3 lg:grid-cols-4">
        {sales && <Stat label="Today's sales" value={fmt(sales.today, s.business!.currencySymbol)} hint={`${sales.todayCount} bills · receivable ${fmt(sales.due, s.business!.currencySymbol)}`} href="/sales" tone="green" />}
        {show.customers && <Stat label="Customers" value={customers} href="/contacts/customers" tone="blue" />}
        {show.suppliers && <Stat label="Suppliers" value={suppliers} href="/contacts/suppliers" tone="blue" />}
        {show.products && <Stat label="Products" value={products} hint={kitchen ? `${kitchen} via kitchen` : undefined} href="/products" tone="green" />}
      </div>
      <div className="grid gap-4 lg:grid-cols-[1fr_320px]">
        <Card>
          <h2>Quick access</h2>
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-4">
            {SHORTCUTS.filter((x) => can(s, x.perm)).map((x) => (
              <Link key={`${x.href}|${x.label}`} href={x.href} className="group flex h-20 flex-col items-center justify-center gap-1.5 rounded-md border border-line bg-white hover:border-brand hover:bg-brand-soft">
                <span className="flex h-8 w-8 items-center justify-center rounded-md bg-brand-soft text-brand-2 group-hover:bg-white"><Icon name={x.icon} className="h-4.5 w-4.5" /></span><span className="text-[12.5px] font-medium">{x.label}</span>
              </Link>
            ))}
          </div>
        </Card>
        <Card>
          <h2>Session</h2>
          <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-[12.5px]">
            <dt className="text-ink-soft">User</dt><dd>{s.user.firstName} {s.user.lastName}</dd>
            <dt className="text-ink-soft">Permissions</dt><dd>{s.permissions.size}</dd>
            <dt className="text-ink-soft">Locations</dt><dd>{s.locationIds.length}</dd>
          </dl>
          <p className="mt-3 text-[11.5px] text-ink-soft">Sales, stock and cash widgets arrive in Phase 4.</p>
        </Card>
      </div>
    </div>
  );
}
