import { redirect } from "next/navigation";
import Link from "next/link";
import { getSession, can } from "@/lib/auth/session";
import { supabaseServer } from "@/lib/auth/session";

async function signOut() { "use server"; const sb = await supabaseServer(); await sb.auth.signOut(); redirect("/login"); }

const NAV: Array<{ href: string; label: string; perm: string }> = [
  { href: "/dashboard", label: "Dashboard", perm: "dashboard.view" },
  { href: "/pos", label: "Sell", perm: "pos.access" },
  { href: "/sales/orders", label: "Orders", perm: "sales_order.view_all" },
  { href: "/contacts/customers", label: "Customers", perm: "contact.customer.view_all" },
  { href: "/contacts/suppliers", label: "Suppliers", perm: "contact.supplier.view_all" },
  { href: "/products", label: "Products", perm: "product.view" },
  { href: "/purchases", label: "Purchases", perm: "purchase.view_all" },
  { href: "/inventory/stock", label: "Inventory", perm: "stock.view" },
  { href: "/payments/accounts", label: "Accounts", perm: "account.view" },
  { href: "/reports", label: "Reports", perm: "report.sales" },
  { href: "/settings", label: "Settings", perm: "settings.business" },
];

export default async function AppLayout({ children }: { children: React.ReactNode }) {
  const s = await getSession();
  if (!s) redirect("/login");
  return (
    <div className="flex min-h-screen">
      <aside className="flex w-56 flex-col gap-1 border-r bg-white p-3">
        <div className="mb-3 px-2 font-bold">{s.business?.name ?? "Billing App"}</div>
        {NAV.filter((n) => can(s, n.perm)).map((n) => (
          <Link key={n.href} href={n.href} className="rounded-md px-3 py-2 text-sm hover:bg-stone-100">{n.label}</Link>
        ))}
        <form action={signOut} className="mt-auto"><button className="w-full rounded-md px-3 py-2 text-left text-sm text-stone-500 hover:bg-stone-100">Sign out · {s.user.firstName}</button></form>
      </aside>
      <main className="flex-1 p-6">{children}</main>
    </div>
  );
}
