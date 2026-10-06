/** Menu tree shared by the menu bar and the sidebar. `soon` = designed but not built yet (shown disabled). */
export type NavItem = { href: string; label: string; perm: string; icon: string; hotkey?: string; soon?: boolean };
export type NavGroup = { title: string; items: NavItem[] };

export const NAV_GROUPS: NavGroup[] = [
  { title: "Home", items: [{ href: "/dashboard", label: "Dashboard", perm: "dashboard.view", icon: "home" }] },
  { title: "Sales", items: [
    { href: "/pos", label: "Sell (POS)", perm: "pos.access", icon: "pos" },
    { href: "/sales/new", label: "Sale invoice", perm: "sale.create", icon: "invoice" },
    { href: "/sales", label: "Sales list", perm: "sale.view_own", icon: "invoice" },
    { href: "/sales/orders", label: "Sales orders", perm: "sales_order.view_all", icon: "orders" },
    { href: "/register", label: "Cash register", perm: "cash_register.view_own", icon: "cash" },
    { href: "/sales/returns", label: "Sales returns", perm: "sale.return.view", icon: "returns" },
    { href: "/contacts/customers", label: "Customers", perm: "contact.customer.view_all", icon: "users" },
  ]},
  { title: "Kitchen", items: [
    { href: "/sales/orders", label: "Kitchen orders", perm: "sales_order.view_all", icon: "orders" },
    { href: "/kds", label: "Kitchen display", perm: "kitchen.kds.access", icon: "tv" },
    { href: "/kitchen/screens", label: "Display screens", perm: "sales_order.view_all", icon: "tv" },
    { href: "/settings/kitchen-stations", label: "Kitchen stations", perm: "kitchen.stations.manage", icon: "cog" },
  ]},
  { title: "Purchases", items: [
    { href: "/purchases", label: "Purchases", perm: "purchase.view_all", icon: "truck" },
    { href: "/purchases/returns", label: "Purchase returns", perm: "purchase.return.view", icon: "returns" },
    { href: "/contacts/suppliers", label: "Suppliers", perm: "contact.supplier.view_all", icon: "truck" },
  ]},
  { title: "Inventory", items: [
    { href: "/products", label: "Products", perm: "product.view", icon: "box" },
    { href: "/inventory/stock", label: "Stock", perm: "stock.view", icon: "stock" },
    { href: "/inventory/adjustments", label: "Adjustments", perm: "stock.adjust.view", icon: "adjust" },
    { href: "/inventory/transfers", label: "Transfers", perm: "stock.transfer.view", icon: "transfer" },
    { href: "/products/price-groups", label: "Price groups", perm: "pricing.price_groups.manage", icon: "tag" },
  ]},
  { title: "Lanes", items: [
    { href: "/lanes", label: "Lanes", perm: "lanes.view", icon: "pin" },
    { href: "/lanes/trips", label: "Trips", perm: "lanes.view", icon: "truck" },
    { href: "/reports/lanes", label: "Lane report", perm: "lanes.reports.own", icon: "chart" },
  ]},
  { title: "Manufacturing", items: [
    { href: "/manufacturing/productions", label: "Productions", perm: "manufacturing.production.view_all", icon: "adjust" },
    { href: "/manufacturing/recipes", label: "Recipes (BOM)", perm: "manufacturing.recipe.view", icon: "box" },
  ]},
  { title: "Accounts", items: [
    { href: "/money?tab=receive", label: "Receive payment", perm: "payment.create", icon: "cash" },
    { href: "/money?tab=pay", label: "Make payment", perm: "payment.create", icon: "cash" },
    { href: "/money?tab=journal", label: "Journal", perm: "account.journal.create", icon: "transfer" },
    { href: "/accounts", label: "Chart of accounts", perm: "account.view", icon: "chart" },
    { href: "/accounts/profit-loss", label: "Profit & Loss", perm: "report.profit_loss", icon: "chart" },
    { href: "/accounts/balance-sheet", label: "Balance Sheet", perm: "report.balance_sheet", icon: "chart" },
    { href: "/payments/accounts", label: "Payment accounts", perm: "account.view", icon: "bank" },
    { href: "/expenses", label: "Expenses", perm: "expense.view_own", icon: "expense" },
  ]},
  { title: "Reports", items: [{ href: "/reports", label: "All reports", perm: "report.*", icon: "chart" }] },
  { title: "Settings", items: [
    { href: "/settings", label: "All settings", perm: "settings.business", icon: "cog" },
    { href: "/settings/business", label: "Business profile", perm: "settings.business", icon: "building" },
    { href: "/settings/locations", label: "Locations", perm: "settings.locations", icon: "pin" },
    { href: "/settings/taxes", label: "Taxes", perm: "settings.taxes", icon: "percent" },
    { href: "/settings/users", label: "Users", perm: "user.view", icon: "user" },
    { href: "/settings/roles", label: "Roles", perm: "role.view", icon: "shield" },
  ]},
];

/** "+ New" quick-create menu (Quikpair-style). Filtered by permission in the layout. */
/** Section in the New panel — also picks the tile colour. */
export type QuickGroup = "Sales" | "Purchases" | "People" | "Inventory" | "Money" | "Lanes";
export const QUICK_NEW: Array<{ href: string; label: string; perm: string; icon: string; desc: string; group: QuickGroup; soon?: boolean }> = [
  { href: "/pos", label: "Sale (POS)", perm: "pos.access", icon: "pos", group: "Sales", desc: "Bill at the counter" },
  { href: "/sales/new", label: "Sale invoice", perm: "sale.create", icon: "invoice", group: "Sales", desc: "Detailed table-view invoice" },
  { href: "/sales/new?order=1", label: "Sales order", perm: "sales_order.create", icon: "orders", group: "Sales", desc: "Kitchen / delivery order" },
  { href: "/purchases/new", label: "Purchase", perm: "purchase.create", icon: "truck", group: "Purchases", desc: "Order / receive stock from a supplier" },
  { href: "/contacts/new?kind=customer", label: "Customer", perm: "contact.customer.create", icon: "users", group: "People", desc: "Person or business you sell to" },
  { href: "/contacts/new?kind=supplier", label: "Supplier", perm: "contact.supplier.create", icon: "truck", group: "People", desc: "Who you buy from" },
  { href: "/products/new", label: "Product", perm: "product.create", icon: "box", group: "Inventory", desc: "Item, with prices and tax" },
  { href: "/money?tab=receive", label: "Receive payment", perm: "payment.create", icon: "cash", group: "Money", desc: "Collect dues / advances — many parties in one go" },
  { href: "/money?tab=pay", label: "Make payment", perm: "payment.create", icon: "cash", group: "Money", desc: "Suppliers, expenses, salary, transfers" },
  { href: "/expenses/new", label: "Expense", perm: "expense.create", icon: "expense", group: "Money", desc: "Rent, salary, transport…" },
  { href: "/manufacturing/productions/new", label: "Production", perm: "manufacturing.production.create", icon: "adjust", group: "Inventory", desc: "Turn raw materials into finished goods" },
  { href: "/lanes/new", label: "Lane", perm: "lanes.create", icon: "pin", group: "Lanes", desc: "A van-sales or collection round" },
];
