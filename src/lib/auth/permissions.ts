/**
 * Permission registry — the single source of truth (modules/permissions-roles.md).
 * Seeded into `permissions` on deploy. Keys are `module.action`.
 * Phase 0 registers the core modules; later phases append to this file.
 */
export type PermissionDef = { key: string; label: string; group?: string; dangerous?: boolean };

const def = (module: string, actions: Array<string | [string, { dangerous?: boolean; group?: string; label?: string }]>): PermissionDef[] =>
  actions.map((a) => {
    const [action, opts] = typeof a === "string" ? [a, {}] : a;
    return { key: `${module}.${action}`, label: opts.label ?? `${module} ${action.replace(/[._]/g, " ")}`, group: opts.group, dangerous: opts.dangerous };
  });

export const PERMISSIONS: PermissionDef[] = [
  ...def("dashboard", ["view", "widget.kpis", "widget.revenue", "widget.credit", "widget.dues", "widget.stock", "widget.recent", "widget.top", "widget.system"]),
  ...def("location", [["access_all", { label: "See and work in every branch (main branch user)" }], "switch", ["overview", { label: "Branch reports: each module's figures by branch, for the branches this person is given" }], ["targets", { label: "Set the monthly targets of the branches this person is given" }]]),
  ...def("contact", [
    "customer.view_all", "customer.view_own", "customer.create", "customer.update", ["customer.delete", { dangerous: true }], "customer.deactivate",
    "supplier.view_all", "supplier.view_own", "supplier.create", "supplier.update", ["supplier.delete", { dangerous: true }],
    "groups.manage", "import", "export", "view_ledger", "share_statement", "send_reminder", "view_documents", "manage_documents",
    "wallet_view", "wallet_adjust", "set_credit_limit", "set_opening_balance", "assign_users", "rotate_public_link", "export_statement", "customer.merge",
    ["customer.set_price_group", { label: "Choose a customer's price group" }],
  ]),
  ...def("product", ["view", "create", "update", ["delete", { dangerous: true }], "deactivate", "view_purchase_price", "view_stock_value", "edit_prices", "opening_stock", "import", "export", "bulk_edit", "labels", "print_labels", "serials.view", "serials.manage", "attributes.manage", "brands.manage", "categories.manage", "units.manage", "warranties.manage", "merge"]),
  // serials / IMEIs (docs/25 M0 polish): fix a mistyped number (audit-logged)
  ...def("serial", [["edit", { label: "Rename a mistyped serial / IMEI" }]]),
  ...def("pricing", ["price_groups.manage", "price_groups.edit_prices", "price_groups.bulk_update", "price_groups.import_export", "access_default_price", "discounts.manage"]),
  ...def("purchase", ["view_all", "view_own", "create", "update", ["delete", { dangerous: true }], ["cancel", { dangerous: true }], "update_status", "receive", "receive_partial", ["revert_receipt", { dangerous: true }], "add_payment", "edit_payment", ["delete_payment", { dangerous: true }], "view_attachments", ["attach_bill", { label: "Attach and remove the supplier's bill (photos, PDF)" }], "import_lines", "return.view", "return.create", "return.update", ["return.delete", { dangerous: true }]]),
  ...def("sale", ["view_all", "view_own", "create", "update", ["delete", { dangerous: true }], ["cancel", { dangerous: true }], "merge", "duplicate", "edit_invoice_number", "edit_date", "edit_price", "edit_discount", "choose_batch", "sell_below_cost", "credit_sale", "credit_limit_override", "finalise_without_kitchen_confirmation", "add_payment", "edit_payment", ["delete_payment", { dangerous: true }], ["take_over", { dangerous: true, label: "sale take over a bill from another PC" }], "print", "download_pdf", "share", "view_profit_on_sale", "draft.view_all", "draft.view_own", "draft.create", "draft.update", "draft.delete", "quotation.view_all", "quotation.view_own", "quotation.create", "quotation.update", "quotation.delete", "quotation.convert", "return.view", "return.create", "return.update", ["return.delete", { dangerous: true }], "return.refund_cash", "import", "export", ["einvoice", { label: "sale e-invoice and e-way bill (India)" }]]),
  ...def("sales_order", ["view_all", "view_own", "create", "confirm", "update", ["cancel", { dangerous: true }], "edit_promised_time", "change_station", "reserve_override", "produce", "create_invoice"]),
  ...def("pos", ["access", "express_checkout", "card", "multi_pay", "credit", "draft", "suspend", "recall", "discount", "edit_price", "change_price_group", "change_customer", "void_line", "reprint", "recent_sales", "open_drawer", "customer_display"]),
  ...def("cash_register", ["open", "close", "view_own", "view_all", "edit_closing", "report"]),
  ...def("payment", ["view_all", "view_own", "create", "update", ["delete", { dangerous: true }], "pay_contact_due", ["pay_supplier", { label: "payment pay suppliers what we owe them (with pay contact due)" }], "apply_advance", "refund", "refund_override", "refund_other_method", "view_card_details", "attachments"]),
  ...def("account", ["view", "create", "update", "close", "deposit", "withdraw", "transfer", ["adjust", { label: "Correct an account balance that is wrong" }], ["share_profit", { label: "Pay owners and partners their profit share" }], ["day_view", { label: "See the Daily money report" }], ["day_count", { label: "Start and close the day (count the money)" }], ["day_verify", { label: "Verify a closed day, send it back or open it again" }], "edit_transaction", ["delete_transaction", { dangerous: true }], "link_payment", "methods.manage", "types.manage", "reports", "chart.manage", "journal.view", "journal.create", ["journal.cancel", { dangerous: true }], ["lock_books", { dangerous: true }]]),
  ...def("stock", ["view", "view_all_locations", "adjust.view", "adjust.create", "adjust.update", "adjust.finalise", "adjust.approve", ["adjust.cancel", { dangerous: true }], ["adjust.delete", { dangerous: true }], "adjust.edit_cost", "adjust.reasons.manage", "count.create", "count.post", "transfer.view", "transfer.create", "transfer.update", "transfer.send", "transfer.receive", ["transfer.cancel", { dangerous: true }], ["transfer.delete", { dangerous: true }], "transfer.view_in_transit", "opening.create", "opening.edit", "opening.import", "opening.view_value", "history", "batches.view", "expiry.manage", "recompute"]),
  ...def("expense", ["view_all", "view_own", "create", "create_own", "update", ["delete", { dangerous: true }], ["cancel", { dangerous: true }], "approve", "pay", "categories.manage", "recurring.manage", "import", "report"]),
  ...def("manufacturing", ["recipe.view", "recipe.create", "recipe.update", ["recipe.delete", { dangerous: true }], "recipe.view_cost", "recipe.update_product_price", "production.view_all", "production.view_own", "production.create", "production.update", "production.finalise", ["production.cancel", { dangerous: true }], ["production.delete", { dangerous: true }], "production.edit_ingredient_qty", "production.print", "report", "settings"]),
  // modules/production-planning.md — prefix = the optional module key, so enabled_modules.mfg_planning gates them
  ...def("mfg_planning", [["view", { label: "See production plans" }], ["create", { label: "Make production plans" }], ["update", { label: "Change draft production plans" }],
    ["approve", { label: "Approve production plans (holds their materials), reopen them" }], ["convert", { label: "Buy shortages and Make from a plan (draft purchases and productions)" }],
    ["cancel", { dangerous: true, label: "Cancel or close production plans" }], ["delete", { dangerous: true, label: "Delete draft production plans" }], ["report", { label: "Production planning reports" }]]),
  ...def("kitchen", ["send", "cancel_sent", "cancel_after_prep", "cancel_reasons.manage", "change_order_type", "edit_promised_time", "choose_station", "reassign_station", "reassign_in_progress", "void_after_send", "orders.view", "orders.mark_served", "orders.reprint", "kds.access", "kds.void", "edit_quantity", "confirm_from_counter", "reconfirm", "confirm_outside_tolerance", "use_scale", "manual_weight", "call_token", "queue_screen.access", "stations.manage", "tables.manage", "modifiers.manage", "report", "settings"]),
  // modules/lanes-field-sales.md. Keys live under `lanes.` so the optional-module gate (enabled_modules.lanes) covers
  // trips too. `view_assigned_only` narrows the lane list and every lane page to the rounds the user is a rep on.
  ...def("lanes", ["view", "view_assigned_only", "create", "edit", ["delete", { dangerous: true }], "assign_reps", "set_stop_location", "reports.own", "reports.all", "dashboard_widget", "trip.start", "trip.end", "trip.view_own", "trip.view_all", ["trip.cancel", { dangerous: true }]]),
  // docs/25 shop-type modules (modules/repair.md, used-devices.md, rental.md). Prefixes = module keys, so the gate covers them.
  ...def("repair", ["view_all", "view_own", "view_assigned_only", "create", "update", ["delete", { dangerous: true }], "change_status", "assign_technician", "add_parts", "remove_parts", "edit_price", "view_part_cost", "view_lock", "approve_estimate", "deliver", ["cancel", { dangerous: true }], "reopen", "print", "share", "board", "settings", "report.own", "report.all", "discount", "backdate", "edit_warranty", "set_priority", "qc", "qc_sign_off", "time_log", "pickup_drop", ["transfer", { label: "Transfer repair jobs to another branch" }],
    // Repairs › Repair prices (modules/repair.md §Repair prices): one key per action
    ["prices.open", { label: "Open the Repair prices page" }],
    ["models.add", { label: "Add brands and models" }], ["models.rename", { label: "Rename brands and models" }], ["models.remove", { label: "Remove brands and models" }],
    ["models.ready_list", { label: "Add devices from the online list" }],
    ["prices.see", { label: "See charge prices" }], ["prices.see_groups", { label: "See other price groups' charge prices" }], ["prices.change", { label: "Change charge prices" }],
    ["charge_types.manage", { label: "Add, rename or remove charges (Labour, Diagnosis…)" }],
    ["prices.download", { label: "Download repair prices to Excel" }], ["prices.upload", { label: "Upload repair prices from Excel (each row also needs the add, rename or price permission)" }]]),
  ...def("used_devices", ["view", "buy", "view_buy_price", "view_seller", "edit", "edit_buy_price", ["cancel_buy", { dangerous: true }], "refurbish", "sell_below_min", "return_to_seller", "settings", "report", "kyc_register"]),
  ...def("rental", ["view_all", "view_own", "create", "update", "confirm", "handover", "take_back", "extend", "swap", "edit_price", "waive_late_fee", "charge_damage", "deposit_collect", "deposit_refund", "deposit_apply", "refund", "bill", ["cancel", { dangerous: true }], ["delete", { dangerous: true }], "rates.manage", "addons.manage", "holds.manage", "calendar", "settings", "report.own", "report.all", "discount", "backdate"]),
  // docs/30 §3 — Feedback. `view` = ratings of the user's own work; `view_all_staff` = everyone's.
  ...def("feedback", [["view", { label: "See feedback on my own work" }], ["view_all_staff", { label: "See everyone's feedback and staff ratings" }],
    ["ask", { label: "Ask a customer for feedback (send the link)" }], ["follow_up", { label: "Call back and close low ratings" }], "report", "settings"]),
  // docs/30 §4 — Video evidence on repairs, used devices and rentals.
  ...def("video_evidence", [["view", { label: "Watch video evidence" }], ["record", { label: "Record and upload video evidence" }],
    ["share", { label: "Show a video to the customer (tracking page)" }], ["delete", { dangerous: true, label: "Delete a video" }], "settings"]),
  // modules/commissions.md — prefix = the optional module key, so enabled_modules.commissions gates them
  ...def("commissions", ["view_own", "view_all", "rules.manage", "payout", "report", "recalculate"]),
  // modules/loyalty.md §10 — prefix = the module key, so enabled_modules.loyalty gates them
  ...def("loyalty", [["view", { label: "See customers' points and their history" }], ["redeem", { label: "Let customers pay with points" }],
    ["adjust", { label: "Add or deduct points by hand" }], ["transfer", { label: "Move points to the customer's wallet" }],
    ["settings", { label: "Loyalty rates and category rules" }], ["reports", { label: "Loyalty reports" }]]),
  // modules/investments.md §Permissions — split so each part can be given on its own; only Admin has them by default
  ...def("investments", [
    ["view", { label: "See investors and their money" }],
    ["manage", { label: "Add and edit investors" }],
    ["lock", { label: "Lock an investor's money for investments" }],
    ["unlock", { label: "Unlock an investor's money" }],
    ["invest", { label: "Pay a purchase with investors' money" }],
    ["undo", { label: "Undo an investment", dangerous: true }],
    ["settle", { label: "Settle a deal (money back and profit paid)" }],
    ["deals.view", { label: "See investment deals (on purchases and investors)" }],
    ["profit.view", { label: "See investment profit and the shop's share" }],
    ["dashboard", { label: "Open the investments dashboard" }],
    ["reports", { label: "Investment reports" }],
    ["statement", { label: "See an investor's investment statement" }],
    ["statement.share", { label: "Share an investor's statement link" }],
  ]),
  // docs/32 — Staff & HR. Prefix = the optional module key, so enabled_modules.hrm gates them. Adding a person (with or
  // without a sign-in) stays `user.create`; these cover their HR side.
  ...def("hrm", [["view", { label: "See staff profiles, papers and reminders (without pay or bank details)" }],
    ["manage", { label: "Add and edit staff profiles, papers, photos and reminders" }],
    ["pay_details", { label: "See and edit pay, benefits, bank details and payslips" }],
    ["payroll.create", { label: "Make and edit draft payroll runs" }],
    ["payroll.approve", { label: "Approve a payroll run (posts the salaries as expenses) and cancel runs" }],
    ["payroll.pay", { label: "Pay salaries from a payroll run (also needs expense.pay)" }],
    ["attendance.manage", { label: "Mark attendance, book and approve leave, set week-offs" }],
    ["attendance.clock", { label: "Clock themselves in and out from the top bar" }],
    ["settings", { label: "HR lists: designations, departments, paper, benefit and leave types, holidays" }],
    ["reminders.notify", { label: "Gets the daily message about papers and dates coming up" }],
    ["self", { label: "My HR: see their own payslips, papers, attendance and leave, and ask for leave" }]]),
  // docs/26 — AI connector (MCP). Prefix = the optional module key, so enabled_modules.ai gates them.
  ...def("ai", [["connect", { label: "Connect an AI assistant to my account" }], ["manage", { label: "See and disconnect everyone's AI assistants" }]]),
  // docs/27 — Online store + Store API. Prefix = the optional module key, so enabled_modules.ecommerce gates them.
  // One key per option (docs/27 §7f); `ecommerce.manage` was split into these (PERMISSION_SPLITS below).
  ...def("ecommerce", [["view", { label: "See the online store (read only)" }],
    ["settings", { label: "Store settings: shop, hours, delivery, pickup, look & pages" }],
    ["catalog", { label: "Products online: which products and categories show, titles, pictures, offers" }],
    ["banners", { label: "Banners: add, change and order them" }],
    ["checkout", { label: "Checkout and customer account settings; unblock numbers" }],
    ["block_number", { label: "Block the number an online order came from" }],
    ["payments", { dangerous: true, label: "Online payments: connect or change Razorpay and the payment switches" }],
    ["refund", { dangerous: true, label: "Refund online payments through Razorpay" }],
    ["keys", { dangerous: true, label: "Create and revoke Store API keys for shop fronts" }]]),
  // docs/41 — QR menu. Prefix = the optional module key, so enabled_modules.qr_menu gates them.
  ...def("qr_menu", [["view", { label: "See the QR menu's screens (read only)" }],
    ["arrange", { label: "Choose and arrange what guests see: products, categories, page order, offers, sold out" }],
    ["design", { label: "Change the public menu's colours and design" }],
    ["tables", { label: "Tables and areas: add them, print their codes, make a new code" }],
    ["settings", { label: "QR menu settings" }],
    ["guests", { label: "Guests: see the names and numbers of those who ordered from the menu, and delete them" }],
    ["offers", { label: "Send offers to the phones of guests who agreed to get them" }]]),
  // docs/31 §B4 — WhatsApp inbox. Prefix = the optional module key (switched on by Super admin only).
  ...def("whatsapp", [["inbox.view", { label: "See chats assigned to them or to nobody" }],
    ["inbox.view_all", { label: "See every WhatsApp chat in the business" }],
    ["reply", { label: "Reply in chats (within 24 hours of the customer's message)" }],
    ["send_template", { label: "Send approved templates (paid messages)" }],
    ["assign", { label: "Assign chats to other staff" }],
    ["orders", { label: "Make an order from a chat" }],
    ["automations", { label: "Set automatic bill, receipt and order messages" }],
    ["bot", { label: "Set the WhatsApp bot and flows" }],
    ["templates", { label: "Sync and create message templates" }]]),
  // docs/35 — Weighing scales (module scales). Prefix = the optional module key, so enabled_modules.scales gates them.
  ...def("scales", [["view", { label: "See the weighing scales, their items and the send log" }],
    ["items", { label: "Choose which items go on the scales and set their scale codes" }],
    ["send", { label: "Send items and prices to the scales, download the export file" }],
    ["manage", { label: "Add and set up scales (connection, file layout), scale label settings" }]]),
  ...def("delivery", ["assign_rider", "update_status", "view_own", "view_all", "zones.manage", "collect_cod", "cancel_in_transit"]),
  ...def("printer", ["manage", "agents.manage", "test_print", "view_queue", "retry_jobs", "scales.manage", "scales.test"]),
  ...def("report", ["sales", "sales_items", "purchases", "stock", "stock_value", "contacts", "ledger", "ageing_receivable", "ageing_payable", "payments", "day_book", "cash_book", "bank_book", "cash_flow", "register", "tax", "gst_sales", "gst_purchase", "profit_loss", "trial_balance", "balance_sheet", "expenses", "production", "kitchen", "activity_log", "export", "view_all_locations"]),
  ...def("settings", ["business", "locations", "taxes", "numbering", "templates", "messages", "custom_fields", "modules", "labels", "payment_methods", "notifications", "whatsapp_api", ["backup", { dangerous: true, label: "Backups: download a copy of all the business's data; how long copies are kept" }], "import_export", "jobs.view", "jobs.retry", "audit_log.view", "approval_rules", "devices", "conflicts", ["storage", { dangerous: true, label: "Connect the business's own file storage (S3, R2…)" }],
    ["print_templates", { label: "Print templates: see them and choose which prints each document" }], ["print_templates.edit", { label: "Print templates: customise, save versions, reset" }],
    ["shop_pc", { label: "Shop PC: its health, the devices on its Wi-Fi (approve, turn off, turn back on) and network checks" }]]),
  // Saudi Arabia: see ZATCA e-invoicing status (devices, what ZATCA said about each bill) — read only, for the API / AI assistant
  ...def("zatca", [["view", { label: "ZATCA: see devices and each bill's ZATCA status (Saudi Arabia)" }]]),
  ...def("user", ["view", "create", "update", ["delete", { dangerous: true }], "deactivate", ["sign_out", { label: "Sign users out of every device" }], "reset_password", "assign_roles", "assign_locations", "assign_price_groups", "set_overrides", "set_commission", ["impersonate", { dangerous: true }]]),
  ...def("role", ["view", "create", "update", ["delete", { dangerous: true }], "clone"]),
];

export const PERMISSION_KEYS = new Set(PERMISSIONS.map((p) => p.key));

/**
 * Retired keys and what replaced them. On every registry seed (provision.ts seedPermissionRegistry) each role and user
 * override holding the old key gets the new ones, then the old key is removed — so nobody loses access. The
 * dangerous keys (payments, refund) are deliberately not in a split: they stay owner/admin until someone ticks them.
 */
export const PERMISSION_SPLITS: Record<string, string[]> = {
  "ecommerce.manage": ["ecommerce.settings", "ecommerce.catalog", "ecommerce.banners", "ecommerce.checkout", "ecommerce.block_number"],
};

/**
 * New keys that narrow an existing one. The first registry seed that adds the key gives it to every role and user
 * override holding `from` (except roles named in `exceptRoles`), so nobody loses access; after that it is the admin's to tick.
 * `from: "*"` gives it to every role. `payment.pay_supplier` (2026-11-28): paying suppliers was part of pay_contact_due; counter staff now take customer money only.
 */
export const PERMISSION_GRANTS_ON_ADD: Record<string, { from: string; exceptRoles: string[] }> = {
  "payment.pay_supplier": { from: "payment.pay_contact_due", exceptRoles: ["Cashier"] },
  // 2026-11-28: whoever could already make purchases can attach the supplier's bill to them
  "purchase.attach_bill": { from: "purchase.create", exceptRoles: [] },
  // 2026-11-29 (docs/32 H4): My HR shows only the person's own data — every existing role gets it ("*" = every role)
  "hrm.self": { from: "*", exceptRoles: [] },
  // 2026-12-07: whoever could open Settings › ZATCA can read its status through the API / an AI assistant
  "zatca.view": { from: "settings.business", exceptRoles: [] },
  // 2026-12-28: whoever already sees every branch gets the All branches screen
  "location.overview": { from: "location.access_all", exceptRoles: [] },
  // 2026-12-28: repair prices go to whoever sets repairs up (Manager, Repair manager), not to the counter or technicians
  ...Object.fromEntries(["prices.open", "models.add", "models.rename", "models.remove", "models.ready_list", "prices.see", "prices.see_groups", "prices.change", "charge_types.manage", "prices.download", "prices.upload"]
    .map((k) => [`repair.${k}`, { from: "repair.settings", exceptRoles: [] }])),
  // 2026-12-31: whoever edits jobs can send them to another branch
  "repair.transfer": { from: "repair.update", exceptRoles: [] },
  // 2026-12-31: whoever could move money between accounts (Manager, Accountant) can also give these two reasons
  "account.adjust": { from: "account.transfer", exceptRoles: [] },
  "account.share_profit": { from: "account.transfer", exceptRoles: [] },
  // 2026-12-31: the Daily money report — whoever closes a cash register counts the day, whoever sees or moves the accounts' money checks it
  "account.day_count": { from: "cash_register.close", exceptRoles: [] },
  "account.day_view": { from: "account.transfer", exceptRoles: [] },
  "account.day_verify": { from: "account.transfer", exceptRoles: [] },
  // a customer's price group was open to anyone who could edit a customer; the counter no longer gets it
  "contact.customer.set_price_group": { from: "contact.customer.update", exceptRoles: ["Cashier"] },
};

/** Module gate: a permission is effective only when its module is enabled for the business. Core modules are always on. */
export const CORE_MODULES = new Set(["dashboard", "location", "contact", "product", "serial", "pricing", "purchase", "sale", "sales_order", "pos", "cash_register", "payment", "account", "stock", "expense", "report", "settings", "user", "role", "zatca"]);
/** The optional modules live in one registry (lib/modules/registry.ts); re-exported here for existing imports. */
export { OPTIONAL_MODULES } from "@/lib/modules/registry";

/**
 * Default roles (modules/permissions-roles.md). Admin gets everything (handled in code).
 * docs/32 H4: every role gets My HR (`hrm.self`) — it only ever shows the person's own data.
 * docs/26: every role may connect an AI assistant to its own login (`ai.connect`) — the assistant can only do what the
 * person can, and they see and disconnect only their own. Seeing and disconnecting everyone's (`ai.manage`) stays Admin.
 */
const BASE_ROLES: Record<string, (k: string) => boolean> = {
  Admin: () => true,
  Manager: (k) => !k.startsWith("user.") && !k.startsWith("role.") && k !== "settings.business" && k !== "settings.storage" && k !== "settings.backup" && k !== "lanes.view_assigned_only" && k !== "repair.view_assigned_only" && !["ecommerce.keys", "ecommerce.payments", "ecommerce.refund", "ai.manage", "hrm.pay_details", "hrm.payroll.create", "hrm.payroll.approve", "hrm.payroll.pay"].includes(k) && !/\.(delete|cancel)$/.test(k),
  Cashier: (k) =>
    k.startsWith("pos.") || k.startsWith("sales_order.") || k.startsWith("cash_register.") ||
    // A counter hand who also runs a round: their own lanes, their own trips, their own figures.
    ["lanes.view", "lanes.view_assigned_only", "lanes.set_stop_location", "lanes.reports.own", "lanes.dashboard_widget", "lanes.trip.start", "lanes.trip.end", "lanes.trip.view_own"].includes(k) ||
    ["account.day_count", "sale.create", "sale.view_own", "sale.print", "sale.share", "sale.draft.create", "sale.draft.view_own", "sale.add_payment",
     "kitchen.send", "kitchen.cancel_sent", "kitchen.cancel_after_prep", "kitchen.confirm_from_counter", "kitchen.choose_station", "kitchen.edit_promised_time",
     "payment.create", "payment.view_own", "payment.refund", "payment.pay_contact_due", "contact.customer.view_all", "contact.customer.create", "product.view", "dashboard.view",
     // docs/25: counter staff take repair jobs in and hand them back, buy used phones, and run rentals
     "repair.create", "repair.view_own", "repair.deliver", "repair.print", "repair.share",
     "used_devices.view", "used_devices.buy", "used_devices.edit",
     "feedback.ask", "video_evidence.view", "video_evidence.record", "repair.pickup_drop",
     "rental.view_own", "rental.create", "rental.confirm", "rental.handover", "rental.take_back", "rental.extend", "rental.deposit_collect", "rental.bill", "rental.calendar",
     "commissions.view_own", "hrm.attendance.clock", "loyalty.view", "loyalty.redeem"].includes(k),
  // modules/repair.md: sees only the jobs assigned to them
  Technician: (k) => ["repair.view_assigned_only", "repair.change_status", "repair.add_parts", "repair.remove_parts", "repair.view_lock", "repair.print", "repair.board", "repair.report.own", "repair.qc", "repair.time_log", "feedback.view", "video_evidence.view", "video_evidence.record", "commissions.view_own", "product.view", "dashboard.view"].includes(k),
  // modules/repair.md: runs the repair work and the CRM of their shops; no sales, purchases, accounts, users or roles
  "Repair manager": (k) => (k.startsWith("repair.") && !["repair.view_assigned_only", "repair.delete"].includes(k)) || (k.startsWith("video_evidence.") && k !== "video_evidence.delete") ||
    (k.startsWith("feedback.") && k !== "feedback.settings") ||
    ["contact.customer.view_all", "contact.customer.create", "contact.customer.update", "contact.customer.set_price_group", "product.view", "product.brands.manage", "product.serials.view", "stock.view", "sale.add_payment", "sale.credit_sale", "payment.create", "payment.view_own", "payment.refund", "commissions.view_own", "hrm.attendance.clock", "dashboard.view", "loyalty.view", "loyalty.redeem"].includes(k),
  Cutter: (k) => ["hrm.attendance.clock", "kitchen.kds.access", "kitchen.kds.void", "kitchen.edit_quantity", "kitchen.use_scale", "kitchen.manual_weight", "kitchen.call_token", "kitchen.orders.view"].includes(k),
  // paying the supplier is not the store's job (review H4): it raises and receives purchases, the accounts pay them
  "Store keeper": (k) => (k.startsWith("purchase.") && !["purchase.add_payment", "purchase.edit_payment", "purchase.delete_payment"].includes(k)) || k.startsWith("stock.") || k.startsWith("product.") || k.startsWith("contact.supplier.") || ["report.stock", "report.purchases", "dashboard.view", "scales.view", "scales.items", "scales.send"].includes(k),
  Accountant: (k) => k.startsWith("payment.") || k.startsWith("account.") || k.startsWith("expense.") || k.startsWith("report.") || ["hrm.view", "hrm.pay_details", "hrm.payroll.create", "hrm.payroll.approve", "hrm.payroll.pay", "contact.view_ledger", "contact.share_statement", "contact.export_statement", "dashboard.view"].includes(k),
  Viewer: (k) => /\.view(_all|_own)?$/.test(k) || k.startsWith("report."),
};
/** Every branch at once: working in all of them, the Branch reports, and reports over every branch. Everyone else sees the branches ticked on their user. */
export const ALL_BRANCH_KEYS = ["location.access_all", "location.overview", "report.view_all_locations"];
/**
 * No built-in role but Admin gets any of these: investors' money (modules/investments.md §Permissions), branch targets
 * (modules/branches.md §Targets) and every branch at once (2026-12-29, modules/permissions-roles.md §Branch access; migration 0114 took them off the existing roles).
 */
const ADMIN_ONLY = (k: string) => k.startsWith("investments.") || ALL_BRANCH_KEYS.includes(k) || k === "location.targets";
export const DEFAULT_ROLES: Record<string, (k: string) => boolean> = Object.fromEntries(
  Object.entries(BASE_ROLES).map(([name, pick]) => [name, (k: string) => k === "ai.connect" || k === "hrm.self" || (name === "Admin" ? pick(k) : !ADMIN_ONLY(k) && pick(k))]),
);

/** What the ready-made roles are for: Settings › Roles › New role can start from any of them (shops made before a role existed don't have it). */
export const READY_ROLES: Array<{ name: string; hint: string; module?: string }> = [
  { name: "Manager", hint: "Runs the shop: no users, roles or business settings" },
  { name: "Cashier", hint: "Counter: sells and takes money" },
  { name: "Repair manager", hint: "Runs repairs and the repair CRM, no sales or accounts", module: "repair" },
  { name: "Technician", hint: "Repair technician: only the jobs given to them", module: "repair" },
  { name: "Store keeper", hint: "Stock and purchases" },
  { name: "Accountant", hint: "Payments, expenses and reports" },
  { name: "Viewer", hint: "Looks, changes nothing" },
];
