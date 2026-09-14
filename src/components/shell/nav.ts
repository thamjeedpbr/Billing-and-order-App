/** Menu tree shared by the menu bar and the sidebar. `soon` = designed but not built yet (shown disabled). */
export type NavItem = { href: string; label: string; perm: string; hotkey?: string; soon?: boolean };
export type NavGroup = { title: string; items: NavItem[] };

export const NAV_GROUPS: NavGroup[] = [
  { title: "Home", items: [{ href: "/dashboard", label: "Dashboard", perm: "dashboard.view" }] },
  { title: "Sales", items: [
    { href: "/pos", label: "Sell (POS)", perm: "pos.access", hotkey: "Ctrl+1", soon: true },
    { href: "/sales/orders", label: "Sales orders", perm: "sales_order.view_all", soon: true },
    { href: "/sales", label: "Invoices", perm: "sale.view_all", soon: true },
    { href: "/sales/returns", label: "Sales returns", perm: "sale_return.view_all", soon: true },
    { href: "/contacts/customers", label: "Customers", perm: "contact.customer.view_all" },
  ]},
  { title: "Purchases", items: [
    { href: "/purchases", label: "Purchases", perm: "purchase.view_all", soon: true },
    { href: "/purchases/returns", label: "Purchase returns", perm: "purchase_return.view_all", soon: true },
    { href: "/contacts/suppliers", label: "Suppliers", perm: "contact.supplier.view_all" },
  ]},
  { title: "Inventory", items: [
    { href: "/products", label: "Products", perm: "product.view" },
    { href: "/inventory/stock", label: "Stock", perm: "stock.view", soon: true },
    { href: "/inventory/adjustments", label: "Adjustments", perm: "stock.adjust", soon: true },
    { href: "/inventory/transfers", label: "Transfers", perm: "stock.transfer", soon: true },
    { href: "/products/price-groups", label: "Price groups", perm: "pricing.price_groups.manage" },
  ]},
  { title: "Accounts", items: [
    { href: "/payments/accounts", label: "Payment accounts", perm: "account.view" },
    { href: "/expenses", label: "Expenses", perm: "expense.view_all", soon: true },
  ]},
  { title: "Reports", items: [{ href: "/reports", label: "Reports", perm: "report.sales", soon: true }] },
  { title: "Settings", items: [
    { href: "/settings", label: "All settings", perm: "settings.business" },
    { href: "/settings/business", label: "Business profile", perm: "settings.business" },
    { href: "/settings/locations", label: "Locations", perm: "settings.locations" },
    { href: "/settings/taxes", label: "Taxes", perm: "settings.taxes" },
    { href: "/settings/users", label: "Users", perm: "user.view", soon: true },
    { href: "/settings/roles", label: "Roles", perm: "role.view", soon: true },
  ]},
];
