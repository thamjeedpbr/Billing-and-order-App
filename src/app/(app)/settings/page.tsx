import Link from "next/link";
import { requireSession, can } from "@/lib/auth/session";
import { Card, PageHeader } from "@/components/ui";

const GROUPS: Array<{ title: string; items: Array<{ href: string; label: string; perm: string; desc: string }> }> = [
  { title: "Business", items: [
    { href: "/settings/business", label: "Business profile", perm: "settings.business", desc: "Name, currency, GSTIN, financial year, costing" },
    { href: "/settings/locations", label: "Locations", perm: "settings.locations", desc: "Shops, godowns, counters" },
  ]},
  { title: "Tax", items: [
    { href: "/settings/taxes", label: "Tax categories & rules", perm: "settings.taxes", desc: "GST 5/12/18/28, intra/inter-state rules" },
    { href: "/settings/taxes/components", label: "Tax components", perm: "settings.taxes", desc: "CGST, SGST, IGST, CESS" },
  ]},
  { title: "Money", items: [
    { href: "/settings/payment-methods", label: "Payment methods", perm: "account.methods.manage", desc: "Cash, UPI, card, cheque…" },
    { href: "/payments/accounts", label: "Payment accounts", perm: "account.view", desc: "Cash drawer, bank, UPI accounts" },
    { href: "/payments/account-types", label: "Account types", perm: "account.view", desc: "Cash, Bank, Petty cash" },
    { href: "/settings/expense-categories", label: "Expense categories", perm: "expense.view_all", desc: "Rent, salaries, transport…" },
  ]},
  { title: "Catalogue", items: [
    { href: "/products/units", label: "Units", perm: "product.view", desc: "kg, g, pcs, dozen + sub-units" },
    { href: "/products/brands", label: "Brands", perm: "product.view", desc: "" },
    { href: "/products/categories", label: "Categories", perm: "product.view", desc: "Two-level tree, kitchen defaults" },
    { href: "/products/attributes", label: "Variation attributes", perm: "product.view", desc: "Size, colour…" },
    { href: "/products/warranties", label: "Warranties", perm: "product.view", desc: "" },
    { href: "/products/price-groups", label: "Price groups", perm: "pricing.price_groups.manage", desc: "Retail, wholesale…" },
    { href: "/contacts/groups", label: "Customer groups", perm: "contact.groups.manage", desc: "Discount % and default price group" },
  ]},
  { title: "People", items: [
    { href: "/settings/users", label: "Users", perm: "user.view", desc: "Staff logins, roles, locations" },
    { href: "/settings/roles", label: "Roles & permissions", perm: "role.view", desc: "" },
  ]},
];

export default async function SettingsHome() {
  const s = await requireSession();
  return (
    <div>
      <PageHeader title="Settings" />
      <div className="grid gap-5 md:grid-cols-2">
        {GROUPS.map((g) => (
          <Card key={g.title}>
            <h2 className="mb-3 text-xs font-semibold uppercase tracking-wide text-stone-500">{g.title}</h2>
            <ul className="divide-y divide-stone-100">
              {g.items.filter((i) => can(s, i.perm)).map((i) => (
                <li key={i.href}><Link href={i.href} className="block py-3 hover:bg-stone-50"><div className="font-medium">{i.label}</div>{i.desc && <div className="text-sm text-stone-500">{i.desc}</div>}</Link></li>
              ))}
            </ul>
          </Card>
        ))}
      </div>
    </div>
  );
}
