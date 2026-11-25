import Link from "next/link";
import { requireSession, can } from "@/lib/auth/session";
import { Card, PageHeader } from "@/components/ui";
import { isDesktop } from "@/lib/runtime";
import { taxWords } from "@/lib/tax-system";

type Item = { href: string; label: string; perm: string; desc: string; desktop?: true; /** website only */ cloud?: true; /** only for a business in this country (ISO code, tax-system.ts) */ country?: string };
const GROUPS: Array<{ title: string; items: Item[] }> = [
  { title: "Business", items: [
    { href: "/settings/business", label: "Business profile", perm: "settings.business", desc: "Name, currency, tax system and number, financial year, costing" },
    { href: "/settings/locations", label: "Locations", perm: "settings.locations", desc: "Shops, godowns, counters" },
    { href: "/settings/kitchen-stations", label: "Kitchen stations", perm: "kitchen.stations.manage", desc: "Cutting stations, KDS displays, prep counters" },
    { href: "/settings/printers", label: "Printers", perm: "printer.manage", desc: "Receipt, kitchen and label printers (network, USB)" },
    { href: "/settings/labels", label: "Labels", perm: "settings.labels", desc: "Barcode label sizes and templates, weighing-scale labels" },
    { href: "/settings/rental", label: "Rental", perm: "rental.settings", desc: "Fleet location, grace time, agreement terms, fees" },
    { href: "/settings/messaging", label: "Messaging", perm: "settings.whatsapp_api", desc: "WhatsApp auto-messages for repair jobs and rentals" },
    { href: "/settings/share-messages", label: "Share messages", perm: "settings.messages", desc: "WhatsApp text for sharing a bill, quotation or payment receipt" },
    { href: "/settings/shop-wifi", label: "Shop Wi-Fi", perm: "settings.business", desc: "Open this PC on tablets, other PCs and the TV — address and QR code", desktop: true },
    { href: "/settings/desktop", label: "Desktop app", perm: "settings.business", desc: "Download for Windows / Mac — works offline" },
    { href: "/settings/subscription", label: "Subscription", perm: "dashboard.view", desc: "Your plan, paid until, payments" },
    { href: "/settings/conflicts", label: "Conflicts", perm: "settings.conflicts", desc: "Duplicates made on two PCs while apart, SKUs used twice, stock sold below zero" },
    { href: "/settings/backups", label: "Backups", perm: "settings.backup", desc: "A copy of all your data every night — how long to keep them, download", cloud: true },
    { href: "/settings/storage", label: "Storage", perm: "settings.storage", desc: "Keep pictures and attachments in your own S3, R2 or Supabase bucket", cloud: true },
    { href: "/settings/devices", label: "Devices", perm: "settings.business", desc: "Activated desktop PCs — remove a lost or replaced one" },
    { href: "/settings/ai", label: "AI assistants", perm: "ai.connect", desc: "Connect Claude, ChatGPT and other AI apps to work as you" },
    { href: "/store", label: "Online store", perm: "ecommerce.view", desc: "Shop front settings, API keys for your website or app" },
  ]},
  { title: "Tax", items: [
    { href: "/settings/taxes", label: "Tax categories & rules", perm: "settings.taxes", desc: "Rates (GST, VAT…) and the rules that pick them" },
    { href: "/settings/taxes/components", label: "Tax components", perm: "settings.taxes", desc: "CGST, SGST, IGST, CESS" },
    { href: "/settings/zatca", label: "ZATCA e-invoicing", perm: "settings.business", desc: "Saudi Arabia: Phase 2 onboarding, reporting and clearance", country: "SA" },
    { href: "/settings/einvoice", label: "GST e-invoice & e-way bill", perm: "settings.business", desc: "India: IRN / QR from the IRP, e-way bill limit and transport", country: "IN" },
    { href: "/settings/uae", label: "UAE VAT & e-invoicing", perm: "settings.business", desc: "UAE: emirates, free zone, e-invoicing dates and your ASP", country: "AE" },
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
  const country = taxWords(s.business).country;
  return (
    <div>
      <PageHeader title="Settings" />
      <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
        {GROUPS.map((g) => (
          <Card key={g.title}>
            <h2>{g.title}</h2>
            <ul className="divide-y divide-line-soft">
              {g.items.filter((i) => can(s, i.perm) && (!i.desktop || isDesktop()) && (!i.cloud || !isDesktop()) && (!i.country || i.country === country)).map((i) => (
                <li key={i.href}><Link href={i.href} className="-mx-2 block rounded-md px-2 py-1.5 hover:bg-sel"><div className="font-medium text-brand">{i.label}</div>{i.desc && <div className="text-[11.5px] text-ink-soft">{i.desc}</div>}</Link></li>
              ))}
            </ul>
          </Card>
        ))}
      </div>
    </div>
  );
}
