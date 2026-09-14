import Link from "next/link";
import { requireSession, can } from "@/lib/auth/session";
import { Card, PageHeader } from "@/components/ui";

const SHORTCUTS = [
  { href: "/contacts/customers", label: "Customers", perm: "contact.customer.view_all", icon: "👤" },
  { href: "/contacts/suppliers", label: "Suppliers", perm: "contact.supplier.view_all", icon: "🏭" },
  { href: "/products", label: "Products", perm: "product.view", icon: "📦" },
  { href: "/products/price-groups", label: "Price groups", perm: "pricing.price_groups.manage", icon: "🏷️" },
  { href: "/payments/accounts", label: "Payment accounts", perm: "account.view", icon: "🏦" },
  { href: "/settings/taxes", label: "Taxes", perm: "settings.taxes", icon: "🧾" },
  { href: "/settings", label: "Settings", perm: "settings.business", icon: "⚙️" },
];

export default async function Dashboard() {
  const s = await requireSession();
  return (
    <div>
      <PageHeader title="Dashboard" subtitle={s.business?.name} />
      <div className="grid gap-4 lg:grid-cols-[1fr_320px]">
        <Card>
          <h2>Quick access</h2>
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-4">
            {SHORTCUTS.filter((x) => can(s, x.perm)).map((x) => (
              <Link key={x.href} href={x.href} className="flex h-20 flex-col items-center justify-center gap-1 rounded-[3px] border border-line bg-gradient-to-b from-white to-[#f1f4f8] hover:border-brand-2 hover:bg-sel">
                <span className="text-2xl">{x.icon}</span><span className="text-[12.5px] font-semibold">{x.label}</span>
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
