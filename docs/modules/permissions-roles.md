# Module — Permissions, Roles & Users (Access Control)

Reference: aipos (Spatie permissions: `permissions`, `roles`, `role_has_permissions`, `model_has_roles`; ~200 permission names incl. `location.N`, `selling_price_group.N`, `view_own` variants, POS `disable_*` flags) and Quikpair (`module.action` naming, module-gated permissions, role clone, `create-admin`, per-user permission overrides).

## Model
- **Permission** = one action in one module, key `module.action` (e.g. `sale.create`). Seeded from a registry in code; the app never lets users invent keys, only assign them.
- **Role** = named set of permissions, per business (Admin, Cashier, Sales rep, Store keeper, Accountant, Kitchen, Viewer… and any custom). Created/edited/cloned/deleted in the app.
- **User** → one or more roles (permissions union) + optional **per-user overrides** (grant/deny a single permission without making a new role) + **location scope** (which locations) + **data scope** modifiers (own-only).
- **Module gate**: a permission is effective only if its module is enabled for the business (`businesses.enabled_modules`).
- **Owner/Admin** role is system-created, has everything, cannot be deleted; at least one active admin must remain.
- Every server action calls `can(user, 'sale.create', { locationId, ownerId })`; the UI hides what the user can't do, but the **server is the authority**.

```sql
create table permissions (                -- seeded, global
  key text primary key,                   -- 'sale.create'
  module text not null,                   -- 'sale'
  action text not null,                   -- 'create'
  label text not null, description text,
  group_label text,                       -- UI grouping inside a module
  is_dangerous boolean not null default false,   -- delete/cancel/override → highlighted
  sort_order int not null default 0
);
create table roles (
  id bigint generated always as identity primary key,
  business_id bigint not null references businesses(id),
  name text not null, description text,
  is_system boolean not null default false,        -- Admin
  is_default_for_new_users boolean not null default false,
  home_screen text not null default 'auto',     -- start screen: auto | dashboard | pos | kds | queue | repairs | repair_new
  pos_ui_mode text,                              -- simple | classic; null = business default
  created_at timestamptz not null default now(), updated_at timestamptz, deleted_at timestamptz
);
create unique index roles_name_uq on roles (business_id, name) where deleted_at is null;
create table role_permissions (role_id bigint references roles(id) on delete cascade, permission_key text references permissions(key) on delete cascade, primary key (role_id, permission_key));
create table user_roles (user_id bigint references users(id) on delete cascade, role_id bigint references roles(id) on delete cascade, primary key (user_id, role_id));
create table user_permission_overrides (            -- Quikpair per-user permissions
  user_id bigint references users(id) on delete cascade,
  permission_key text references permissions(key) on delete cascade,
  effect text not null,                            -- allow | deny  (deny wins)
  primary key (user_id, permission_key)
);
create table user_locations (user_id bigint references users(id) on delete cascade, location_id bigint references locations(id) on delete cascade, primary key (user_id, location_id));
create table user_price_groups (user_id bigint references users(id) on delete cascade, price_group_id bigint references price_groups(id) on delete cascade, primary key (user_id, price_group_id));
-- users: is_active, allow_login, default_location_id, max_sales_discount_percent, is_commission_agent, service_pin (hashed)
create table auth_audit (id bigint generated always as identity primary key, user_id bigint, event text, ip text, user_agent text, at timestamptz default now());
```
Effective check: `deny override → false; allow override → true; else any role has key` **and** module enabled **and** (location scoped? user has location or `location.access_all`) **and** (own-only variant? record.created_by = user).

Claims for RLS/Realtime (KDS, print agent, mobile): `app_metadata = { business_id, role_ids, location_ids }`; permission keys are checked server-side, not put in the JWT (too many).

## Permission catalogue (seeded)

Naming: `module.action`; `*_own` = only records the user created / is assigned to; `*_all` = everyone's.

| Module | Permissions |
|---|---|
| **dashboard** | `view`, `widget.kpis`, `widget.revenue`, `widget.credit`, `widget.dues`, `widget.stock`, `widget.recent`, `widget.top`, `widget.production`, `widget.kitchen`, `widget.lanes`, `widget.register`, `widget.system` |
| **location** | `access_all` (else limited to `user_locations`), `switch`, `overview` (the All branches figures; limited to the user's own branches; given on deploy to every role that had `access_all`) |
| **contact** | `customer.view_all`, `customer.view_own`, `customer.create`, `customer.update`, `customer.delete`, `customer.deactivate`, `customer.set_price_group`, `supplier.view_all`, `supplier.view_own`, `supplier.create`, `supplier.update`, `supplier.delete`, `groups.manage`, `import`, `export`, `view_ledger`, `share_statement`, `send_reminder`, `view_documents`, `manage_documents`, `wallet_view`, `wallet_adjust`, `set_credit_limit`, `set_opening_balance`, `assign_users` |
| **product** | `view`, `create`, `update`, `delete`, `deactivate`, `view_purchase_price`, `view_stock_value`, `edit_prices`, `opening_stock`, `import`, `export`, `bulk_edit`, `labels`, `serials.view`, `serials.manage`, `attributes.manage`, `brands.manage`, `categories.manage`, `units.manage`, `warranties.manage` |
| **pricing** | `price_groups.manage`, `price_groups.edit_prices`, `price_groups.bulk_update`, `price_groups.import_export`, `price_group.access.{id}` (dynamic; POS/sale may use this group), `access_default_price`, `discounts.manage` |
| **purchase** | `view_all`, `view_own`, `create`, `update`, `delete`, `cancel`, `update_status`, `receive` (approve goods receipt → stock), `receive_partial`, `revert_receipt`, `add_payment`, `edit_payment`, `delete_payment`, `view_attachments`, `import_lines`, `order.view_all`, `order.view_own`, `order.create`, `order.update`, `order.delete`, `order.convert`, `return.view`, `return.create`, `return.update`, `return.delete`, `requisition.view_own_location`, `requisition.view_all`, `requisition.create`, `requisition.submit`, `requisition.approve`, `requisition.reject`, `requisition.convert_to_po`, `requisition.cancel` |
| **sale** | `view_all`, `view_own`, `create`, `update`, `delete`, `cancel`, `duplicate`, `edit_invoice_number`, `edit_date`, `edit_price`, `edit_discount`, `choose_batch`, `max_discount_percent` (value on user), `sell_below_cost`, `credit_sale`, `credit_limit_override`, `finalise_without_kitchen_confirmation`, `add_payment`, `edit_payment`, `delete_payment`, `print`, `download_pdf`, `share`, `view_profit_on_sale`, `draft.view_all`, `draft.view_own`, `draft.create`, `draft.update`, `draft.delete`, `quotation.view_all`, `quotation.view_own`, `quotation.create`, `quotation.update`, `quotation.delete`, `quotation.convert`, `order.*` (sales orders), `return.view`, `return.create`, `return.update`, `return.delete`, `return.refund_cash`, `order.view_all`, `order.view_own`, `order.create`, `order.confirm`, `order.update`, `order.cancel`, `order.edit_promised_time`, `order.change_station`, `order.reserve_override`, `order.produce`, `order.create_invoice`, `shipments.view`, `shipments.update`, `import`, `export`, `view_commission_agent_sales`, `filter.paid_only`, `filter.due_only`, `filter.partial_only`, `filter.overdue_only` (aipos view_*_sells_only) |
| **pos** | `access`, `express_checkout`, `card`, `multi_pay`, `credit`, `draft`, `quotation`, `suspend`, `recall`, `discount`, `edit_price`, `edit_quantity_below_stock` (if overselling allowed), `change_price_group`, `change_customer`, `void_line`, `reprint`, `recent_sales`, `open_drawer`, `customer_display` (open/pair the counter-facing screen), `disable_pay_checkout` (aipos negative flags become positive permissions) |
| **cash_register** | `open`, `close`, `view_own`, `view_all`, `edit_closing`, `report` |
| **payment** | `view_all`, `view_own`, `create`, `update`, `delete`, `pay_contact_due`, `apply_advance`, `refund` (up to user's max_refund_amount), `refund_override`, `refund_other_method`, `view_card_details`, `attachments` |
| **account** | `view`, `create`, `update`, `close`, `deposit`, `withdraw`, `transfer`, `adjust` (correct a balance), `share_profit` (pay owners and partners), `day_view` / `day_count` / `day_verify` (Daily money report: see, start and close, verify), `edit_transaction`, `delete_transaction`, `link_payment`, `methods.manage`, `types.manage`, `reports` (cash flow, books, balance sheet, trial balance) |
| **stock** | `view`, `view_all_locations`, `adjust.view`, `adjust.create`, `adjust.update`, `adjust.finalise`, `adjust.approve`, `adjust.cancel`, `adjust.delete`, `adjust.edit_cost`, `adjust.reasons.manage`, `count.create`, `count.post`, `transfer.view`, `transfer.create`, `transfer.update`, `transfer.send`, `transfer.receive`, `transfer.cancel`, `transfer.delete`, `transfer.view_in_transit`, `transfer_request.view_own_location`, `transfer_request.view_all`, `transfer_request.create`, `transfer_request.submit`, `transfer_request.approve`, `transfer_request.reject`, `transfer_request.fulfil`, `transfer_request.cancel`, `opening.create`, `opening.edit`, `opening.import`, `opening.view_value`, `history`, `batches.view`, `expiry.manage`, `recompute` |
| **expense** | `view_all`, `view_own`, `create`, `create_own`, `update`, `delete`, `cancel`, `approve`, `pay`, `categories.manage`, `recurring.manage`, `import`, `report` |
| **manufacturing** | `recipe.view`, `recipe.create`, `recipe.update`, `recipe.delete`, `recipe.view_cost`, `recipe.update_product_price`, `production.view_all`, `production.view_own`, `production.create`, `production.update`, `production.finalise`, `production.cancel`, `production.delete`, `production.edit_ingredient_qty`, `production.print`, `report`, `settings` |
| **kitchen** | `send`, `cancel_sent`, `cancel_after_prep`, `cancel_reasons.manage`, `change_order_type`, `edit_promised_time`, `choose_station`, `reassign_station`, `reassign_in_progress`, `void_after_send`, `orders.view`, `orders.mark_served`, `orders.reprint`, `kds.access` (device), `kds.void`, `edit_quantity`, `confirm_from_counter`, `reconfirm`, `confirm_outside_tolerance`, `use_scale`, `manual_weight`, `call_token`, `queue_screen.access`, `stations.manage`, `tables.manage`, `modifiers.manage`, `report`, `settings` |
| **delivery** | `assign_rider`, `update_status`, `view_own`, `view_all`, `zones.manage`, `collect_cod`, `cancel_in_transit` |
| **printer / devices** | `manage`, `agents.manage`, `test_print`, `view_queue`, `retry_jobs`, `scales.manage`, `scales.test` |
| **lane** | `view`, `view_assigned_only`, `manage`, `assign_reps`, `set_default`, `trip.start`, `trip.end`, `trip.view_own`, `trip.view_all`, `trip.edit`, `nearby_customers`, `reports.own`, `reports.all`, `dashboard_widget` |
| **whatsapp** (module; Super admin switches it on — docs/31 §B4) | `inbox.view` (chats assigned to them or to nobody), `inbox.view_all`, `reply` (within 24 h of the customer's message), `send_template` (paid), `assign`, `orders`, `automations`, `bot`, `templates` |
| **commission** | `rules.manage`, `view_own`, `view_all`, `payout`, `recalculate` |
| **report** | one key per report: `sales`, `sales_items`, `sales_grouped`, `trending`, `customer_groups`, `sales_rep`, `purchases`, `purchase_items`, `purchase_sale`, `stock`, `stock_details`, `stock_value`, `stock_adjustment`, `stock_expiry`, `lots`, `stock_history`, `stock_ageing`, `low_stock`, `contacts`, `ledger`, `ageing_receivable`, `ageing_payable`, `sell_payments`, `purchase_payments`, `payment_account`, `day_book`, `cash_book`, `bank_book`, `cash_flow`, `balance_sheet`, `trial_balance`, `register`, `tax`, `gst_sales`, `gst_purchase`, `gstr1`, `gstr3b`, `profit_loss`, `profit_by`, `expenses`, `production`, `ingredient_consumption`, `yield`, `kitchen`, `lanes`, `commission`, `activity_log`, `export` (Excel/PDF buttons), `view_all_locations` |
| **settings** | `approval_rules`, `business`, `locations`, `taxes`, `numbering`, `templates`, `messages`, `custom_fields`, `modules`, `labels`, `payment_methods`, `notifications`, `whatsapp_api`, `backup`, `import_export`, `jobs.view`, `jobs.retry`, `audit_log.view` |
| **user** | `view`, `create`, `update`, `delete`, `deactivate`, `sign_out` (Sign out everywhere — one user or everyone but you), `reset_password`, `assign_roles`, `assign_locations`, `assign_price_groups`, `set_overrides`, `set_commission`, `impersonate` (admin support, logged) |
| **role** | `view`, `create`, `update`, `delete`, `clone` |
| **tax** | `manage_components`, `manage_categories`, `manage_rules`, `rate_change` |

Dynamic keys (`price_group.access.{id}`) are generated when the entity is created and removed when it is deleted (aipos pattern), shown under their module.

## Default roles (seeded per business, editable)
Every default role also gets **`ai.connect`** (docs/26): anyone may connect an AI assistant to their own login, and it can only do what they can. Migration 0050 gave it once to the roles businesses already had (not re-added if an owner unticks it). Seeing and disconnecting everyone's assistants (`ai.manage`) and signing people out (`user.sign_out`) are Admin's unless granted.

| Role | Gets |
|---|---|
| **Admin** (system) | everything |
| **Manager** | in the branches ticked on them: everything except every-branch access (below), user/role management, settings.business, delete/cancel finalised docs, `ai.manage` |
| **Cashier** | pos.*, sale.create/view_own/print/share/draft/suspend, sales_order.*, kitchen.send/cancel_sent/**cancel_after_prep**/confirm_from_counter, payment.create (own), payment.refund (≤ limit), cash_register.open/close/view_own, contact.customer.view_all/create, product.view (no purchase price), dashboard.view |
| **Sales rep** | sale.* (own), quotation.*, contact.customer.view_own/create/update, share_statement, lane.trip.*, lane.reports.own, commission.view_own, report.ledger (own contacts) |
| **Purchase / Store keeper** | purchase.*, stock.*, product.* (incl. purchase price), contact.supplier.*, report.stock*, report.purchases |
| **Production** | manufacturing.* except settings, stock.view, product.view |
| **Cutter** (seeded as "Cutter") | kitchen.kds.access, kitchen.kds.void, kitchen.edit_quantity, kitchen.use_scale, kitchen.manual_weight, kitchen.call_token, kitchen.orders.view — **no** dashboard.view, so sign-in lands on their station's KDS (`users.default_station_id`, else first station at their location); multi-location cutters switch location from the KDS header |
| **Accountant** | payment.view_all, account.*, expense.*, report.* (all finance/tax), contact.view_ledger, share_statement, export |
| **Viewer / Auditor** | view_* everything, report.* , no create/update/delete |
| **Technician** (seeded when `repair` is on) | repair.view_assigned_only, repair.change_status, repair.add_parts, repair.remove_parts, repair.view_lock, repair.board, repair.print, repair.report.own, product.view — lands on the technician board |
| **Repair manager** (2026-12-28) | repair.* except delete and view_assigned_only, feedback.* except settings, video_evidence.* except delete, customers (view, add, edit, price group), product.view, product brands, stock.view, take and refund repair payments, see and use loyalty points (2027-01-01). No sales list, purchases, accounts, users or roles. Only their own branches. Lands on the Repair jobs list |

New businesses get these roles when they are made. An older business adds a missing one with Settings › Roles › New role › **Start from** (`READY_ROLES`, `?from=`): the role comes filled in, to look over and save.

Shop-type modules (doc 25) add their catalogues under their own prefixes so the module gate covers them: **`repair.*`** (modules/repair.md §Permissions), **`used_devices.*`** (modules/used-devices.md), **`rental.*`** (modules/rental.md), plus `dashboard.widget.repair`, `dashboard.widget.rental`. Manager gets all of them except the dangerous delete/cancel keys and the `view_assigned_only` restriction; Cashier's grants are listed in each module doc.

## Landing screen by role (built)
`landingPath(session)` (`lib/auth/landing.ts`): first the **Start screen** (Automatic / Dashboard / POS / Kitchen display / Queue screen / Repair jobs list / New repair job — the last two only where the repair module is on) when their permissions allow it — the user's own (Settings › Users, `users.home_screen`, blank = **Same as role**), else their roles' (Settings › Roles, `roles.home_screen`; with several roles the most particular wins: POS › Kitchen display › Queue screen › Dashboard › Automatic; `resolveStart` in `lib/auth/landing-screens.ts`, resolved once into `session.start`). New businesses start with **Cashier → POS** and **Cutter → Kitchen display** (migration 0026 sets the same on existing businesses' roles of those names); otherwise `dashboard.view` → `/dashboard`; else `kitchen.kds.access` → `/kds/<default station>` (the user's **Kitchen station**, `users.default_station_id`); else `kitchen.queue_screen.access` → `/queue/<location>`; else `pos.access` → `/pos`; else the first menu item the role can open. A user whose landing is the POS / kitchen / queue screen gets **Back to POS** (or Kitchen / Queue screen) in the top band of every other screen, and the logo leads there when they can't see the dashboard. **POS screen** (Simple / Classic: the user's `users.pos_ui_mode`, else the role's `roles.pos_ui_mode` — the role that set the start screen first — else the business default, switchable per device) fixes their sell screen and hides the switch once set on the user or the role. From the POS, the other screens their roles allow are listed under **MORE › Other screens** (Simple) or **Screens** (Classic), with Sign out (`allowedScreens`). `/`, `/login` (honours `?next=`) and `/dashboard` all route through it. Dashboard widgets are gated by `dashboard.widget.*` plus the underlying module permission. KDS actions accept a signed-in `kitchen.kds.access` user of the same business **or** a device that unlocked the station with its display PIN (httpOnly cookie).

## Scopes & modifiers
- **Location**: user sees/creates only in `user_locations` unless `location.access_all`; `report.view_all_locations` for cross-location reports. Both, and `location.overview` (Branch reports), are the Admin's only by default (§Branch access).
- **Own-only**: `*.view_own` restricts lists and detail pages to `created_by = user` (sales, purchases, expenses, contacts via `user_contact_access`, trips via `lane_reps`).
- **Value limits** on the user: `max_sales_discount_percent`, `max_credit_sale_amount` (new), `max_refund_amount`, `price_groups` allowed.
- **Time**: `allow_login`, `is_active`, optional login hours/days (v1.5), **edit limit** `roles.edit_days` (Settings › Roles › Edit limit): days to edit / delete bills and correct payments — empty = the company's `transaction_edit_days`, 0 = never, -1 = any time. With several roles the longest counts. Admin has no limit, even when the company's is 0 (`lib/sale-rules.ts resolveEditDays`, in the session as `editDays`, read with `editDaysOf`).
- **Service PIN** (aipos `service_staff_pin`): quick user switch on a shared POS/KDS terminal without full login — PIN → short-lived session.

## In-app screens (feature level)
- **Roles**: list; create/edit with the permission matrix grouped by module → group, "select all" per module/group, dangerous permissions highlighted, search; **clone role**; show users in role; delete blocked if users assigned.
- **Users**: create (name, username, email, mobile, password/invite link, roles, locations, default location, price groups, limits, commission flag, PIN), activate/deactivate, **Sign out** (`user.sign_out`: the user's website sign-ins on every device end on their next click — `users.signed_out_at` against the sign-in time in the token, `lib/auth/signin-time.ts`; **Sign out all users** does everyone but you; only an Admin signs out an Admin; AI assistants stay connected), reset password, **per-user overrides** tab (allow/deny single keys with reason), login history (`auth_audit`), sessions.
- **Permission audit**: "who can do X" search; changes to roles/overrides written to `audit_logs`.
- **Module toggles** hide whole modules (and their permissions) from the matrix.

## Enforcement rules for developers
1. Every server action/route: `requirePermission(key, ctx)` before any DB work; throws `FORBIDDEN` with the key (shown in UI as "You need permission: sale.cancel").
2. Lists apply scope filters in SQL (location, own-only), never post-filter.
3. Permission registry is code (`lib/auth/permissions.ts`), seeded to `permissions` on deploy; tests assert every registered key is referenced by at least one action and every action references a registered key.
4. Cache the user's effective permission set per request (and in KV for 60 s) — checked hundreds of times per page.

## Explicitly not included
ZATCA (KSA e-invoicing), WooCommerce sync, Repair module, HRM/Essentials (attendance, leave, payroll), Projects, CRM, Asset management, Restaurant floor/bookings (kitchen flow kept), Rent, Used devices. Their permissions are not seeded.

## Branch access (built 2026-11-28)

`src/lib/auth/locations.ts` is the one place for "is this record in one of my shops". Without `location.access_all` a user works only in the shops in `user_locations`:
- **By id:** every service that loads a document, rental, production, transfer, adjustment, register, video or feedback by id checks its `location_id` (`assertMyLocation` / `inMyLocations`); a record of another shop answers "Not found". Business-wide rows (no location) stay open.
- **Lists and pickers:** `myLocationsWhere(session, col)` / `myLocationsSql(session, "x.location_id")` add `(location is null or in my shops)`.
- **Money:** `assertAccountsMine` runs before every payment insert — a payment account with a `location_id` belongs to that shop; shared accounts (no location) are open to all. Account pickers use `myAccountsWhere`.
- **Main branch user:** on the user form, *Branches they can open* = Same as role / Main branch user: all branches / Main branch user: ticked locations / Branch staff: ticked locations (`lib/auth/branch-access.ts`). It is kept as overrides on `location.access_all`, `location.overview` and `report.view_all_locations`, so it follows the override rules (needs `user.set_overrides`, nobody changes their own).
- **Every branch is the Admin's only (2026-12-29):** `ALL_BRANCH_KEYS` (`location.access_all`, `location.overview`, `report.view_all_locations`) are in no ready-made role but Admin, and neither is `location.targets` (branch targets). Migration 0114 took them off the existing Manager, Accountant and Viewer roles; roles a business made itself and what was allowed on one user were left. In a one-shop business it ticked that shop for those people. `pnpm branch:report` (reads only) lists who has no branch ticked, who goes from every branch to the ticked ones, and the businesses' own roles that still open every branch.
- **Every branch ticked = every branch:** `session.everyLocation` (all of the business's shops, switched-off ones too, are ticked on the user) counts as `access_all` in `allLocations` / `seesAllBranches`, so such a user also gets the books and the rows with no branch. It ends by itself when a new shop is added.
- **Whole-business figures:** Accounts, Ledger, P&L, Balance Sheet, Fixed assets and the Activity log (`ReportDef.everyBranch`) need `seesAllBranches`: every branch ticked, `location.access_all` or `report.view_all_locations`, since they are not split by shop. A customer's or supplier's balance (Held balances, the due columns of the contact summary) is one figure for the business and shows as on the contact's page.
- Changing one's own shops needs an admin; without `access_all` a user can add or remove only shops they hold. A shop can't be deleted while it is the only one, holds stock, has open documents or assigned users.

The screens hide what the server refuses: menu items use the page's own keys (`perm: "a|b"` = any of them), buttons and tabs are computed on the server and passed as booleans, and costs the user may not see are blanked in the service, not only in the component.


**Paying suppliers (2026-11-28):** `payment.pay_contact_due` settles customers' dues; paying a supplier also needs `payment.pay_supplier` (`canPayDues`). Cashier has the first only. A key that narrows an existing one goes in `PERMISSION_GRANTS_ON_ADD`: the first seed that adds it copies it to the holders of the old key (minus the roles named), so nobody loses access on deploy.
