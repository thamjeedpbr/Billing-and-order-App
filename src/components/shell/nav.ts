/** Menu tree shared by the menu bar and the sidebar. `soon` = designed but not built yet (shown disabled). */
export type NavItem = { href: string; label: string; perm: string; icon: string; hotkey?: string; soon?: boolean };
export type NavGroup = { title: string; items: NavItem[] };

export const NAV_GROUPS: NavGroup[] = [
  { title: "Home", items: [{ href: "/dashboard", label: "Dashboard", perm: "dashboard.view", icon: "home" }] },
  { title: "Sales", items: [
    { href: "/pos", label: "Sell (POS)", perm: "pos.access", icon: "pos", hotkey: "Ctrl+1", soon: true },
    { href: "/sales/orders", label: "Sales orders", perm: "sales_order.view_all", icon: "orders", soon: true },
    { href: "/sales", label: "Invoices", perm: "sale.view_all", icon: "invoice", soon: true },
    { href: "/sales/returns", label: "Sales returns", perm: "sale_return.view_all", icon: "returns", soon: true },
    { href: "/contacts/customers", label: "Customers", perm: "contact.customer.view_all", icon: "users" },
  ]},
  { title: "Purchases", items: [
    { href: "/purchases", label: "Purchases", perm: "purchase.view_all", icon: "truck", soon: true },
    { href: "/purchases/returns", label: "Purchase returns", perm: "purchase_return.view_all", icon: "returns", soon: true },
    { href: "/contacts/suppliers", label: "Suppliers", perm: "contact.supplier.view_all", icon: "truck" },
  ]},
  { title: "Inventory", items: [
    { href: "/products", label: "Products", perm: "product.view", icon: "box" },
    { href: "/inventory/stock", label: "Stock", perm: "stock.view", icon: "stock", soon: true },
    { href: "/inventory/adjustments", label: "Adjustments", perm: "stock.adjust", icon: "adjust", soon: true },
    { href: "/inventory/transfers", label: "Transfers", perm: "stock.transfer", icon: "transfer", soon: true },
    { href: "/products/price-groups", label: "Price groups", perm: "pricing.price_groups.manage", icon: "tag" },
  ]},
  { title: "Accounts", items: [
    { href: "/payments/accounts", label: "Payment accounts", perm: "account.view", icon: "bank" },
    { href: "/expenses", label: "Expenses", perm: "expense.view_all", icon: "expense", soon: true },
  ]},
  { title: "Reports", items: [{ href: "/reports", label: "Reports", perm: "report.sales", icon: "chart", soon: true }] },
  { title: "Settings", items: [
    { href: "/settings", label: "All settings", perm: "settings.business", icon: "cog" },
    { href: "/settings/business", label: "Business profile", perm: "settings.business", icon: "building" },
    { href: "/settings/locations", label: "Locations", perm: "settings.locations", icon: "pin" },
    { href: "/settings/taxes", label: "Taxes", perm: "settings.taxes", icon: "percent" },
    { href: "/settings/users", label: "Users", perm: "user.view", icon: "user", soon: true },
    { href: "/settings/roles", label: "Roles", perm: "role.view", icon: "shield", soon: true },
  ]},
];

/** "+ New" quick-create menu (Quikpair-style). Filtered by permission in the layout. */
export const QUICK_NEW: Array<{ href: string; label: string; perm: string; icon: string; desc: string; soon?: boolean }> = [
  { href: "/pos", label: "Sale", perm: "pos.access", icon: "pos", desc: "Bill at the counter", soon: true },
  { href: "/sales/orders/new", label: "Sales order", perm: "sales_order.create", icon: "orders", desc: "Kitchen / delivery order", soon: true },
  { href: "/purchases/new", label: "Purchase", perm: "purchase.create", icon: "truck", desc: "Receive stock from a supplier", soon: true },
  { href: "/contacts/new?kind=customer", label: "Customer", perm: "contact.customer.create", icon: "users", desc: "Person or business you sell to" },
  { href: "/contacts/new?kind=supplier", label: "Supplier", perm: "contact.supplier.create", icon: "truck", desc: "Who you buy from" },
  { href: "/products/new", label: "Product", perm: "product.create", icon: "box", desc: "Item, with prices and tax" },
  { href: "/expenses/new", label: "Expense", perm: "expense.create", icon: "expense", desc: "", soon: true },
];
