import Link from "next/link";
import { can, getSession } from "@/lib/auth/session";
import { Icon } from "@/components/shell/icons";

/** Products and its masters — one switcher in each list's page header so you can hop between them (not on the product editor). */
const TABS = [
  { href: "/products", label: "Products", perm: "product.view", icon: "box" },
  { href: "/products/categories", label: "Categories", perm: "product.view", icon: "orders" },
  { href: "/products/units", label: "Units", perm: "product.view", icon: "adjust" },
  { href: "/products/price-groups", label: "Price groups", perm: "pricing.price_groups.manage", icon: "tag" },
  { href: "/products/brands", label: "Brands & models", perm: "product.view", icon: "shield" },
  { href: "/products/attributes", label: "Variations", perm: "product.view", icon: "transfer" },
  { href: "/products/warranties", label: "Warranties", perm: "product.view", icon: "check" },
] as const;

export type ProductTab = (typeof TABS)[number]["href"];

/** For `PageHeader tabs=` — sits between the title and the New button. */
export async function ProductTabs({ current }: { current: ProductTab }) {
  const s = await getSession(); // cached per request
  const tabs = s ? TABS.filter((t) => can(s, t.perm)) : [];
  if (tabs.length < 2) return null;
  return (
    <nav aria-label="Products sections" className="inline-flex w-max gap-0.5 rounded-lg border border-line bg-zebra p-0.5">
      {tabs.map((t) => {
        const on = t.href === current;
        return (
          <Link key={t.href} href={t.href} aria-current={on ? "page" : undefined}
            className={`flex items-center gap-1.5 whitespace-nowrap rounded-md px-2.5 py-1 text-[12.5px] font-medium transition-colors ${on ? "bg-white text-brand-2 shadow-[var(--shadow)]" : "text-ink-soft hover:bg-white/70 hover:text-ink"}`}>
            <Icon name={t.icon} className={`h-3.5 w-3.5 ${on ? "text-brand" : ""}`} />{t.label}
          </Link>
        );
      })}
    </nav>
  );
}
