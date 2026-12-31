/** Menu tree shared by the menu bar and the sidebar. `soon` = designed but not built yet (shown disabled). */
/** `also`: a second permission the screen needs too (the item shows only with both). */
/** `badge`: a live count shown beside the item (components/whatsapp/UnreadBadge). */
/** `country`: only for a business in this country (ISO code, tax-system.ts `taxWords().country`). */
export type NavItem = { href: string; label: string; perm: string; also?: string; icon: string; hotkey?: string; soon?: boolean; badge?: "whatsapp"; country?: string };
export type NavGroup = { title: string; items: NavItem[] };

export const NAV_GROUPS: NavGroup[] = [
  { title: "Home", items: [{ href: "/dashboard", label: "Dashboard", perm: "dashboard.view", icon: "home" }] },
  { title: "Sales", items: [
    { href: "/pos", label: "Sell (POS)", perm: "pos.access", icon: "pos" },
    { href: "/sales/new", label: "New bill", perm: "sale.create", icon: "invoice" },
    { href: "/sales", label: "Sales bills", perm: "sale.view_own", icon: "invoice" },
    { href: "/sales/orders", label: "Sales orders", perm: "sales_order.view_all", icon: "orders" },
    { href: "/register", label: "Cash register", perm: "cash_register.view_own", icon: "cash" },
    { href: "/sales/returns", label: "Sales returns", perm: "sale.return.view", icon: "returns" },
    { href: "/contacts/customers", label: "Customers", perm: "contact.customer.view_all", icon: "users" },
  ]},
  // docs/31 §B4 — the WhatsApp inbox (module whatsapp, switched on by Super admin)
  { title: "WhatsApp", items: [{ href: "/whatsapp", label: "WhatsApp", perm: "whatsapp.inbox.view", icon: "whatsapp", badge: "whatsapp" }] },
  { title: "Kitchen", items: [
    { href: "/sales/orders", label: "Kitchen orders", perm: "kitchen.orders.view", also: "sales_order.view_all", icon: "orders" },
    { href: "/kds", label: "Kitchen display", perm: "kitchen.kds.access", icon: "tv" },
    { href: "/kitchen/screens", label: "Display screens", perm: "kitchen.stations.manage", icon: "tv" },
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
    { href: "/inventory/prices", label: "Price update", perm: "product.edit_prices", icon: "tag" },
    { href: "/inventory/adjustments", label: "Adjustments", perm: "stock.adjust.view", icon: "adjust" },
    { href: "/inventory/transfers", label: "Transfers", perm: "stock.transfer.view", icon: "transfer" },
    { href: "/inventory/serials", label: "IMEI / serials", perm: "product.serials.view", icon: "search" },
    { href: "/products/price-groups", label: "Price groups", perm: "pricing.price_groups.manage", icon: "tag" },
  ]},
  // docs/35 — Weighing scales (module scales)
  { title: "Weighing scales", items: [
    { href: "/scales", label: "Scales overview", perm: "scales.view", icon: "stock" },
    { href: "/scales/items", label: "Scale items", perm: "scales.view", icon: "tag" },
    { href: "/scales/devices", label: "Scales & connections", perm: "scales.view", icon: "cog" },
    { href: "/scales/log", label: "Send log", perm: "scales.view", icon: "book" },
    { href: "/scales/settings", label: "Scale settings", perm: "scales.manage", icon: "cog" },
  ]},
  // docs/25 shop-type modules
  { title: "Repair", items: [
    { href: "/repairs", label: "Repair jobs", perm: "repair.view_all|repair.view_own|repair.view_assigned_only", icon: "adjust" },
    { href: "/repairs/new", label: "New repair job", perm: "repair.create", icon: "adjust" },
    { href: "/repairs/board", label: "Technician board", perm: "repair.board", icon: "adjust" },
    { href: "/repairs/crm", label: "Repair CRM", perm: "repair.view_all|repair.view_own|repair.view_assigned_only", also: "feedback.follow_up", icon: "users" },
    { href: "/repairs/prices", label: "Repair prices", perm: "repair.prices.open", icon: "tag" },
    { href: "/repairs/parts", label: "Parts to order", perm: "repair.view_all|repair.view_own|repair.view_assigned_only", icon: "box" },
    { href: "/reports?find=Repairs", label: "Repair reports", perm: "repair.report.own|repair.report.all", icon: "book" },
  ]},
  { title: "Used devices", items: [
    { href: "/used-devices", label: "Used devices", perm: "used_devices.view", icon: "box" },
    { href: "/used-devices/buy", label: "Buy a device", perm: "used_devices.buy", icon: "cash" },
    { href: "/used-devices/register", label: "Buy register (KYC)", perm: "used_devices.kyc_register", icon: "book" },
    { href: "/reports/used-devices", label: "Used device reports", perm: "used_devices.report", icon: "chart" },
  ]},
  { title: "Rental", items: [
    { href: "/rentals", label: "Rentals", perm: "rental.view_all|rental.view_own", icon: "orders" },
    { href: "/rentals/new", label: "New rental", perm: "rental.create", icon: "orders" },
    { href: "/rentals/calendar", label: "Rental calendar", perm: "rental.calendar", icon: "calendar" },
    { href: "/rentals/availability", label: "Rental availability", perm: "rental.calendar", icon: "calendar" },
    { href: "/rentals/items", label: "Rental items & rates", perm: "rental.rates.manage", icon: "tag" },
    { href: "/rentals/addons", label: "Rental add-ons", perm: "rental.addons.manage", icon: "tag" },
    { href: "/rentals/holds", label: "Maintenance holds", perm: "rental.holds.manage", icon: "adjust" },
    { href: "/rentals/reminders", label: "Rental reminders", perm: "rental.view_all|rental.view_own", icon: "calendar" },
    { href: "/reports/rentals", label: "Rental reports", perm: "rental.report.own|rental.report.all", icon: "chart" },
  ]},
  // docs/30 — customer feedback and video evidence
  { title: "Feedback", items: [
    { href: "/feedback", label: "Feedback", perm: "feedback.view", icon: "chart" },
    { href: "/feedback?tab=follow_up", label: "Feedback to call back", perm: "feedback.view", also: "feedback.follow_up", icon: "users" },
    { href: "/videos", label: "Video evidence", perm: "video_evidence.view", icon: "box" },
  ]},
  // docs/27 — Online store (module ecommerce): what a shop front built on the Store API shows (mock-up docs/mockups/online-store.html)
  { title: "Online store", items: [
    { href: "/store", label: "Online store", perm: "ecommerce.view", icon: "apps" },
    { href: "/store/products", label: "Online products", perm: "ecommerce.view", icon: "box" },
    { href: "/store/categories", label: "Online categories", perm: "ecommerce.view", icon: "tag" },
    { href: "/store/banners", label: "Banners", perm: "ecommerce.view", icon: "layers" },
    { href: "/store/settings", label: "Store settings", perm: "ecommerce.view", icon: "cog" },
    { href: "/store/payments", label: "Online payments", perm: "ecommerce.payments", also: "ecommerce.view", icon: "card" },
    { href: "/store/keys", label: "Store API keys", perm: "ecommerce.keys", icon: "shield" },
  ]},
  // docs/41 — QR menu (module qr_menu): the public menu guests open from a table's code
  { title: "QR menu", items: [
    { href: "/qr-menu", label: "Arrange menu", perm: "qr_menu.view", icon: "layers" },
    { href: "/qr-menu/design", label: "Menu design", perm: "qr_menu.view", icon: "tag" },
    { href: "/qr-menu/tables", label: "Tables & codes", perm: "qr_menu.view", icon: "apps" },
    { href: "/qr-menu/guests", label: "Guests", perm: "qr_menu.guests", icon: "users" },
    { href: "/qr-menu/offers", label: "Offers", perm: "qr_menu.offers", icon: "percent" },
    { href: "/qr-menu/settings", label: "QR menu settings", perm: "qr_menu.view", icon: "cog" },
  ]},
  { title: "Lanes", items: [
    { href: "/lanes", label: "Lanes", perm: "lanes.view", icon: "pin" },
    { href: "/lanes/trips", label: "Trips", perm: "lanes.view", icon: "truck" },
    { href: "/reports/lanes", label: "Lane report", perm: "lanes.reports.own|lanes.reports.all", icon: "chart" },
  ]},
  { title: "Commissions", items: [
    { href: "/commissions", label: "Staff commissions", perm: "commissions.view_own|commissions.view_all", icon: "cash" },
    { href: "/commissions/rules", label: "Commission rules", perm: "commissions.rules.manage", icon: "cog" },
  ]},
  // modules/investments.md — investors, their deals and profit (module investments; each entry has its own key)
  { title: "Investments", items: [
    { href: "/investments", label: "Investments dashboard", perm: "investments.dashboard", icon: "chart" },
    { href: "/investments/investors", label: "Investors", perm: "investments.view", icon: "wallet" },
    { href: "/reports/investments", label: "Investment reports", perm: "investments.reports", icon: "book" },
    { href: "/reports/investment-statement", label: "Investment statement", perm: "investments.statement", icon: "invoice" },
  ]},
  // docs/32 — Staff & HR (module hrm)
  { title: "Staff & HR", items: [
    { href: "/staff", label: "Staff", perm: "hrm.view", icon: "users" },
    { href: "/my-hr", label: "My HR", perm: "hrm.self", icon: "users" },
    { href: "/staff/reminders", label: "Papers & reminders", perm: "hrm.view", icon: "clock" },
    { href: "/staff/attendance", label: "Attendance", perm: "hrm.view", icon: "calendar" },
    { href: "/staff/leave", label: "Leave", perm: "hrm.view", icon: "calendar" },
    { href: "/staff/payroll", label: "Payroll", perm: "hrm.payroll.create", icon: "wallet" },
    { href: "/staff/settlements", label: "Final settlements", perm: "hrm.payroll.create", icon: "wallet" },
    { href: "/staff/end-of-service", label: "End of service owed", perm: "hrm.pay_details", icon: "chart" },
    { href: "/staff/dues", label: "Government dues", perm: "hrm.pay_details", icon: "wallet" },
    { href: "/reports?find=Staff", label: "HR reports", perm: "hrm.view", icon: "chart" },
    { href: "/staff/settings", label: "HR settings", perm: "hrm.settings", icon: "cog" },
  ]},
  { title: "Manufacturing", items: [
    { href: "/manufacturing/productions", label: "Productions", perm: "manufacturing.production.view_all", icon: "adjust" },
    { href: "/manufacturing/recipes", label: "Recipes (BOM)", perm: "manufacturing.recipe.view", icon: "box" },
    { href: "/manufacturing/plans", label: "Production plans", perm: "mfg_planning.view", icon: "calendar" },
  ]},
  { title: "Accounts", items: [
    { href: "/money/receive", label: "Receive payment", perm: "payment.create", icon: "cash" },
    { href: "/money/pay", label: "Make payment", perm: "payment.create", icon: "cash" },
    { href: "/money/transfer", label: "Transfer money", perm: "payment.create", icon: "transfer" },
    { href: "/reports/daily-money", label: "Daily money report", perm: "account.day_view", icon: "chart" },
    { href: "/money?tab=receive", label: "Many payments at once", perm: "payment.create", icon: "book" },
    { href: "/money?tab=journal", label: "Journal", perm: "account.journal.create", also: "payment.create", icon: "transfer" },
    { href: "/accounts", label: "Chart of accounts", perm: "account.view", icon: "chart" },
    { href: "/accounts/profit-loss", label: "Profit & Loss", perm: "report.profit_loss", icon: "chart" },
    { href: "/accounts/balance-sheet", label: "Balance Sheet", perm: "report.balance_sheet", icon: "chart" },
    { href: "/accounts/fixed-assets", label: "Fixed assets", perm: "account.view", icon: "building" },
    { href: "/payments/accounts", label: "Payment accounts", perm: "account.view", icon: "bank" },
    { href: "/expenses", label: "Expenses", perm: "expense.view_own", icon: "expense" },
  ]},
  { title: "Reports", items: [
    { href: "/reports/branches", label: "Branch reports", perm: "location.overview", icon: "building" },
    { href: "/reports", label: "All reports", perm: "report.*", icon: "chart" },
  ]},
  { title: "Settings", items: [
    { href: "/settings", label: "All settings", perm: "settings.business", icon: "cog" },
    { href: "/settings/business", label: "Business profile", perm: "settings.business", icon: "building" },
    { href: "/settings/modules", label: "Modules", perm: "settings.modules", icon: "apps" },
    { href: "/settings/locations", label: "Locations", perm: "settings.locations", icon: "pin" },
    { href: "/settings/taxes", label: "Taxes", perm: "settings.taxes", icon: "percent" },
    { href: "/settings/zatca", label: "ZATCA", perm: "settings.business", icon: "invoice", country: "SA" },
    { href: "/settings/users", label: "Staff", perm: "user.view", icon: "user" },
    { href: "/settings/roles", label: "Roles", perm: "role.view", icon: "shield" },
    { href: "/settings/ai", label: "AI assistants", perm: "ai.connect", icon: "sparkles" },
  ]},
];

/** Section in the Actions panel — also the order the groups appear in. */
export type QuickGroup = "Sell" | "Money" | "Buy and stock" | "People and more";
/**
 * Every action a user can start, shown in the Actions panel (top bar, any page) and, for the first six, on Home.
 * Filtered by permission in the layout.
 */
export const QUICK_NEW: Array<{ href: string; label: string; perm: string; also?: string; icon: string; desc: string; group: QuickGroup; hotkey?: string; home?: boolean; soon?: boolean }> = [
  { href: "/pos", label: "Sell at counter", perm: "pos.access", icon: "pos", group: "Sell", desc: "Scan or tap, then pay", hotkey: "F4", home: true },
  { href: "/sales/new", label: "New bill", perm: "sale.create", icon: "invoice", group: "Sell", desc: "Detailed bill with GST", hotkey: "F2", home: true },
  { href: "/sales/new?order=1", label: "Sales order", perm: "sales_order.create", also: "sale.create", icon: "orders", group: "Sell", desc: "Kitchen or delivery order for later" },
  { href: "/sales/returns", label: "Sales return", perm: "sale.return.view", icon: "returns", group: "Sell", desc: "Take items back, refund" },
  { href: "/repairs/new", label: "Repair job", perm: "repair.create", icon: "adjust", group: "Sell", desc: "Take in a device to repair" },
  { href: "/rentals/new", label: "Rental", perm: "rental.create", icon: "calendar", group: "Sell", desc: "Rent items out for a time" },
  { href: "/money/receive", label: "Receive payment", perm: "payment.create", icon: "coins", group: "Money", desc: "A customer pays you", home: true },
  { href: "/money/pay", label: "Make payment", perm: "payment.create", icon: "wallet", group: "Money", desc: "Supplier, salary, expense", home: true },
  { href: "/money/transfer", label: "Transfer money", perm: "account.transfer", also: "payment.create", icon: "transfer", group: "Money", desc: "To a bank, a branch or an owner" },
  { href: "/expenses/new", label: "Add expense", perm: "expense.create", icon: "expense", group: "Money", desc: "Rent, salary, fuel", home: true },
  { href: "/money?tab=journal", label: "Journal entry", perm: "account.journal.create", also: "payment.create", icon: "book", group: "Money", desc: "Debit one account, credit another" },
  { href: "/reports/daily-money", label: "Start or close the day", perm: "account.day_count", icon: "calendar", group: "Money", desc: "Count the drawer and check the day's money" },
  { href: "/register", label: "Cash register", perm: "cash_register.view_own", icon: "cash", group: "Money", desc: "Open or close the drawer" },
  { href: "/purchases/new", label: "Buy stock", perm: "purchase.create", icon: "truck", group: "Buy and stock", desc: "From a supplier, paid now or later", home: true },
  { href: "/used-devices/buy", label: "Buy used device", perm: "used_devices.buy", icon: "layers", group: "Buy and stock", desc: "From a walk-in seller, with ID" },
  { href: "/purchases/returns", label: "Purchase return", perm: "purchase.return.view", icon: "returns", group: "Buy and stock", desc: "Send stock back to a supplier" },
  { href: "/products/new", label: "Add product", perm: "product.create", icon: "box", group: "Buy and stock", desc: "Name, price and tax" },
  { href: "/inventory/adjustments/new", label: "Stock adjustment", perm: "stock.adjust.create", icon: "adjust", group: "Buy and stock", desc: "Wastage, damage, count correction" },
  { href: "/inventory/transfers/new", label: "Stock transfer", perm: "stock.transfer.create", icon: "transfer", group: "Buy and stock", desc: "Move stock to another location" },
  { href: "/manufacturing/productions/new", label: "Production", perm: "manufacturing.production.create", icon: "layers", group: "Buy and stock", desc: "Turn raw materials into finished goods" },
  { href: "/contacts/new?kind=customer", label: "Add customer", perm: "contact.customer.create", icon: "users", group: "People and more", desc: "Name and phone are enough" },
  { href: "/contacts/new?kind=supplier", label: "Add supplier", perm: "contact.supplier.create", icon: "truck", group: "People and more", desc: "Who you buy from" },
  { href: "/lanes/new", label: "Lane", perm: "lanes.create", icon: "pin", group: "People and more", desc: "A van-sales or collection round" },
  { href: "/contacts/import", label: "Import contacts", perm: "contact.import", icon: "upload", group: "People and more", desc: "From an Excel or CSV file" },
  { href: "/reports", label: "Reports", perm: "report.*", icon: "chart", group: "People and more", desc: "Sales, stock, money, GST" },
  { href: "/my-hr", label: "My HR", perm: "hrm.self", icon: "users", group: "People and more", desc: "My payslips, leave and papers" },
];
