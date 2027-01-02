import { requireSession, can } from "@/lib/auth/session";
import { PageHeader } from "@/components/ui";
import { isDesktop } from "@/lib/runtime";
import { taxWords } from "@/lib/tax-system";
import { LinkHub, type HubGroup } from "@/components/ui/LinkHub";

type Item = { href: string; label: string; /** one of them is enough */ perm: string | string[]; desc: string; desktop?: true; /** website only */ cloud?: true; /** only for a business in this country (ISO code, tax-system.ts) */ country?: string };
/**
 * Settings home, in the order a shop owner sets things up: the business, its modules, selling and printing, tax, money,
 * the catalogue, each module's own settings, people, then PCs and data. A module's items show only while it is on (`can`
 * switches its permission keys off with the module).
 */
const GROUPS: Array<{ title: string; icon: string; items: Item[] }> = [
  { title: "Business", icon: "building", items: [
    { href: "/settings/business", label: "Business profile", perm: "settings.business", desc: "Name, country, currency, tax number, financial year, costing" },
    { href: "/settings/modules", label: "Modules", perm: "settings.modules", desc: "Switch Kitchen, Lanes, Repair, Rental and the other modules on or off" },
    { href: "/settings/home-shortcuts", label: "Home shortcuts", perm: "settings.business", desc: "The big buttons on Home: add repair job, rental and others, and set the order" },
    { href: "/settings/locations", label: "Locations", perm: "settings.locations", desc: "Shops, godowns, counters" },
    { href: "/settings/locations/targets", label: "Branch targets", perm: "location.targets", desc: "What each branch should sell, repair and earn in a month" },
    { href: "/settings/subscription", label: "Subscription", perm: "dashboard.view", desc: "Your plan, paid until, payments" },
  ]},
  { title: "Selling & printing", icon: "print", items: [
    { href: "/settings/pos", label: "POS settings", perm: "settings.business", desc: "Order now and pay later, order bill (estimate), kitchen slip, pay by QR, Weigh button, cash register, when the day starts" },
    { href: "/commissions/rules", label: "Sales agents & commission", perm: "commissions.rules.manage", desc: "Switch sales agents on bills on or off, who can be picked, and what each one earns" },
    { href: "/settings/printers", label: "Printers", perm: "printer.manage", desc: "Receipt, kitchen and label printers (network, USB)" },
    { href: "/settings/print-templates", label: "Print templates", perm: "settings.print_templates", desc: "Invoice and bill layouts: pick one per document, edit the header, headings, footer and QR" },
    { href: "/settings/labels", label: "Labels", perm: "settings.labels", desc: "Barcode label sizes and templates, weighing-scale labels" },
    { href: "/settings/order-alerts", label: "Order alerts", perm: "settings.business", desc: "Which new orders ring, how and for whom; accepting orders; reasons to reject" },
    { href: "/settings/order-alerts/device", label: "Order ring on this device", perm: "sales_order.view_all", desc: "Turn the ring on or off here, its volume, and test it" },
    { href: "/settings/message-templates", label: "Message templates", perm: "settings.messages", desc: "The WhatsApp words for bills, repairs, feedback, reminders, rentals and orders" },
    { href: "/settings/messaging", label: "WhatsApp messaging", perm: "settings.whatsapp_api", desc: "Auto-messages for repair jobs and rentals" },
  ]},
  { title: "Tax", icon: "percent", items: [
    { href: "/settings/taxes", label: "Tax categories & rules", perm: "settings.taxes", desc: "Rates (GST, VAT…) and the rules that pick them" },
    { href: "/settings/taxes/components", label: "Tax components", perm: "settings.taxes", desc: "CGST, SGST, IGST, CESS" },
    { href: "/settings/zatca", label: "ZATCA e-invoicing", perm: "settings.business", desc: "Saudi Arabia: Phase 2 onboarding, reporting and clearance", country: "SA" },
    { href: "/settings/einvoice", label: "GST e-invoice & e-way bill", perm: "settings.business", desc: "India: IRN / QR from the IRP, e-way bill limit and transport", country: "IN" },
    { href: "/settings/uae", label: "UAE VAT & e-invoicing", perm: "settings.business", desc: "UAE: emirates, free zone, e-invoicing dates and your ASP", country: "AE" },
  ]},
  { title: "Money", icon: "wallet", items: [
    { href: "/settings/payment-methods", label: "Payment methods", perm: "account.methods.manage", desc: "Cash, UPI, card, cheque…" },
    { href: "/settings/branch-accounts", label: "Branch payment accounts", perm: "account.methods.manage", desc: "Where each branch's money goes: the master accounts, or its own" },
    { href: "/payments/accounts", label: "Payment accounts", perm: "account.view", desc: "Cash drawer, bank, UPI accounts" },
    { href: "/payments/account-types", label: "Account types", perm: "account.view", desc: "Cash, Bank, Petty cash" },
    { href: "/settings/expense-categories", label: "Expense categories", perm: "expense.view_all", desc: "Rent, salaries, transport…" },
  ]},
  { title: "Catalogue", icon: "box", items: [
    { href: "/products/categories", label: "Categories", perm: "product.view", desc: "Two-level tree, kitchen defaults" },
    { href: "/products/units", label: "Units", perm: "product.view", desc: "kg, g, pcs, dozen + sub-units" },
    { href: "/products/brands", label: "Brands", perm: "product.view", desc: "Product brands. Repair brands and models are under Repair prices" },
    { href: "/products/attributes", label: "Variation attributes", perm: "product.view", desc: "Size, colour…" },
    { href: "/products/warranties", label: "Warranties", perm: "product.view", desc: "Warranty periods to print on bills" },
    { href: "/products/price-groups", label: "Price groups", perm: "pricing.price_groups.manage", desc: "Retail, wholesale…" },
    { href: "/contacts/groups", label: "Customer groups", perm: "contact.groups.manage", desc: "Discount % and default price group" },
  ]},
  { title: "Module settings", icon: "apps", items: [
    { href: "/settings/kitchen-stations", label: "Kitchen stations", perm: "kitchen.stations.manage", desc: "Kitchens and prep counters, their screens and printers" },
    { href: "/kitchen/screens", label: "Kitchen display screens", perm: "kitchen.stations.manage", desc: "TVs and tablets that show the kitchen's orders" },
    { href: "/settings/repair", label: "Repair", perm: "repair.settings", desc: "Job options, condition checklist, warranty, approval, job card terms" },
    { href: "/settings/repair-alerts", label: "Repair alerts on this device", perm: ["repair.view_all", "repair.view_assigned_only", "repair.view_own"], desc: "A message on your phone when a job is given to you or is ready", cloud: true },
    { href: "/settings/repair/layouts", label: "Repair print layouts", perm: "repair.settings", desc: "Arrange your own job card and item sticker, also on printed forms" },
    { href: "/settings/used-devices", label: "Used devices", perm: "used_devices.settings", desc: "Device types, and how they are bought, graded and priced" },
    { href: "/settings/rental", label: "Rental", perm: "rental.settings", desc: "Fleet location, grace time, agreement terms, fees" },
    { href: "/settings/loyalty", label: "Loyalty points", perm: "loyalty.settings", desc: "Points per amount spent, category rules, how points are redeemed" },
    { href: "/settings/feedback", label: "Feedback", perm: "feedback.settings", desc: "When customers are asked to rate you, the questions, call backs, Google reviews" },
    { href: "/settings/video-evidence", label: "Video evidence", perm: "video_evidence.settings", desc: "YouTube channel, where videos are recorded, how long they are kept" },
    { href: "/qr-menu/settings", label: "QR menu", perm: "qr_menu.view", desc: "The menu guests open by scanning a table's code" },
    { href: "/store/settings", label: "Online store", perm: "ecommerce.view", desc: "Shop front settings, API keys for your website or app" },
  ]},
  { title: "People & access", icon: "users", items: [
    { href: "/settings/users", label: "Staff", perm: "user.view", desc: "Staff with or without a sign-in; roles and locations for those who sign in" },
    { href: "/settings/roles", label: "Roles & permissions", perm: "role.view", desc: "What each role may see and do" },
    { href: "/settings/ai", label: "AI assistants", perm: "ai.connect", desc: "Connect Claude, ChatGPT and other AI apps to work as you" },
  ]},
  { title: "PCs & data", icon: "download", items: [
    { href: "/settings/desktop", label: "Desktop app", perm: "settings.business", desc: "Download for Windows / Mac — works offline" },
    { href: "/settings/devices", label: "Devices", perm: "settings.devices", desc: "Activated desktop PCs — remove a lost or replaced one" },
    { href: "/settings/sync", label: "Sync", perm: "settings.business", desc: "Is everything made on this PC on the website? What is waiting, sent, received or held back", desktop: true },
    { href: "/settings/shop-wifi", label: "Shop Wi-Fi", perm: "settings.business", desc: "Open this PC on tablets, other PCs and the TV — address and QR code", desktop: true },
    { href: "/settings/shop-pc", label: "Shop PC", perm: "settings.shop_pc", desc: "This PC's health, the devices on its Wi-Fi (approve, turn off, turn back on) and network checks", desktop: true },
    { href: "/settings/backups", label: "Backups", perm: "settings.backup", desc: "A copy of all your data every night — how long to keep them, download", cloud: true },
    { href: "/settings/storage", label: "Storage", perm: "settings.storage", desc: "Keep pictures and attachments in your own S3, R2 or Supabase bucket", cloud: true },
    { href: "/settings/conflicts", label: "Conflicts", perm: "settings.conflicts", desc: "Duplicates made on two PCs while apart, SKUs used twice, stock sold below zero" },
  ]},
];

export default async function SettingsHome() {
  const s = await requireSession();
  const country = taxWords(s.business).country;
  const groups: HubGroup[] = GROUPS.map((g) => ({
    title: g.title, icon: g.icon,
    items: g.items.filter((i) => [i.perm].flat().some((p) => can(s, p)) && (!i.desktop || isDesktop()) && (!i.cloud || !isDesktop()) && (!i.country || i.country === country)).map(({ href, label, desc }) => ({ href, label, desc })),
  })).filter((g) => g.items.length);
  return (
    <div>
      <PageHeader title="Settings" subtitle={s.business?.name} />
      <LinkHub groups={groups} placeholder="Find a setting — printers, GST, users…" />
    </div>
  );
}
