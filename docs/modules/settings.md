# Module — Settings, Users, Roles

Reference: `BusinessController`, `BusinessLocationController`, `TaxRateController`, `InvoiceSchemeController`, `InvoiceLayoutController`, `ManageUserController`, `RoleController`.

## Business settings (tabs)
- **Business**: name, logo, currency & placement, precision, timezone, date/time format, FY start month, tax labels/numbers (GSTIN), default sales tax, default profit %, costing method, transaction edit days.
- **Products**: SKU prefix, enable brands/categories/sub-categories/price-tax/racks/rows/positions/lot numbers/sub-units/expiry (+ stop selling before N days), default unit, update price from purchase.
- **Sales**: default discount, round-off rule, allow overselling, enable credit sales, commission agent mode, min margin, invoice notes default, quotation/proforma enable, shipping statuses, order-level other charges labels.
- **POS**: express checkout, keyboard shortcuts map, disable pay/draft/quotation/suspend buttons per role, show recent transactions, customer display, print automatically, default payment accounts, denominations for register.
- **Purchases**: enable purchase status, foreign currency purchases, landed cost.
- **Notifications**: email/SMS/WhatsApp templates for new sale, payment received, payment reminder, quotation.
- **Custom fields**: per entity definitions.
- **Labels**: rename "Customer/Supplier/Invoice" etc. (reference `custom_labels`).
- **Data**: import/export, backup download, migrate from UltimatePOS.

## Locations
List/new: code, name, address, contact, invoice scheme, sale invoice layout, default price group, default payment accounts per method, printer settings, featured products for POS, active.

## Taxes (dynamic)
Components (CGST/SGST/IGST/CESS…), tax categories (GST 5/12/18/28, Exempt), **rules** by supply type / customer type / location / date with a scenario tester, rate-change wizard. Interstate IGST is handled by rules from v1. See modules/tax-and-invoice-templates.md.

## Invoice numbering
Sequences per doc type/location: prefix, pattern, padding, start, reset period; preview of next number.

## Document templates (dynamic)
Unlimited admin-editable Liquid/HTML templates per document type and output (A4/A5/thermal/label/ESC-POS), built-ins to duplicate, settings toggles, live preview, versions with rollback, assignment per location × doc type × output. See modules/tax-and-invoice-templates.md Part 2.

## Devices
**Token queue screens** (scope by station/order type, TTL, announce/TTS languages, names on/off, ticker), **POS terminals** (counter name, default station, receipt printer (built: "Printer for this counter", docs/modules/kitchen-orders.md §3a), scale, customer display on/off + PIN + idle media + UPI QR + rating prompt), printers, print agents, **weighing scales** (connection type, protocol profile, port settings, unit, decimals, station/counter assignment, test screen with raw frames), weighing-barcode format (aipos `weighing_scale_setting`), customer displays.

## Payment methods & accounts
See modules/payments.md — business-defined payment methods (cash/UPI/card/cheque/custom), account types, accounts, default account per location per method.

## Sales commission agents
Reference `sales_cmsn_agnt` modes: commission agent = logged-in user / any selected user / dedicated agents (`users.is_commission_agent`, `commission_percent`). Sale stores `commission_agent_id`; report "Sales representative" totals sales, commission (% of sale exc. tax, or per-product % in v1.5), expenses (`expense_for`), and payments collected.

## Message templates (2026-12-31)
Settings › Message templates (`settings.messages`): one page with the words WhatsApp opens with, for the 29 messages staff send. Repair 9, Feedback 3, Sales 5, Customers 3, Rental 7, Purchases 1, Staff 1. Mock-up: `docs/mockups/message-templates.html`. It replaced Settings › Share messages (the old address redirects) and the WhatsApp messages part of Settings › Repair.
- **Screen:** list with search on the left; the message, "Tap to insert" words and a live preview on the right. Phones show the list first. The picked message is in the address (`?m=repair.ready`). Each message is saved on its own.
- **A module's messages** show only while it is on (`messagesFor`).
- **Checks** (screen and server, `messageProblem`): not empty, at most 1,000 characters, only words that message can fill in, and the word it can't do without (a bill's link, a reminder's balance).
- **"If any" words** (`{due_line}`, `{statement_line}`, `{order_line}`…) bring their own punctuation and disappear when there is nothing to say.
- **Kept in** `businesses.settings`: `repair.messages`, `shareTemplates` (both as before, so older wording stays) and `messageTemplates` for the rest. The standard text is not stored. No migration.
- **Senders** take the text from `useMessages()` (`components/messages/MessageTemplates.tsx`, filled by the app layout). A new message: add it to `lib/message-templates.ts` and send with `fill("key", {...})`; never write the words in the component.
- **Copy for AI** (2026-12-31): copies one message, its group or all of them as a prompt for ChatGPT or any AI agent: name, when it is used, who gets it, the current wording (also when not saved yet), each `{word}` with its meaning and an example, and the rules. Built by `lib/message-ai-prompt.ts` from `lib/message-templates.ts`, so a new message is in it by itself; add a line to `EXTRA` there when an AI needs a warning. Nothing is sent anywhere.
- **Automatic WhatsApp messages** don't use these: they go out with the template approved in Meta (Settings › WhatsApp messaging). "Phone details to a customer" on a used device is built from the device and is not editable.
- Tests: `tests/message-templates.test.ts`, `tests/message-ai-prompt.test.ts`.

## Notification templates
Email / SMS / WhatsApp templates for: new sale, payment received, payment reminder, new quotation, purchase order to supplier, payment paid to supplier — same `message_templates` table (modules/contacts.md §Sharing) with `channel` column; auto-send toggles per event per location.

## Industry presets (onboarding)
"Meat / fish counter", "Grocery / retail", "Wholesale distributor", "Manufacturer", "Restaurant counter": each preset = module toggles + default settings + default roles + sample products; chosen at business creation, changeable later. See 15-example-chicken-stall.md.

## Shop type
`businesses.shop_type` (general, restaurant, mobile_shop, repair_centre, rental, used_phones), chosen at creation and editable here. Changing it only offers to switch on that type's modules and seed its missing defaults; it never removes anything (doc 25 §3.1).

## Module settings pages (doc 25)
Settings › Repair (chips, checklist, status labels, warranty days, estimate-overrun %, inspection charge, terms, auto messages) · Settings › Used devices (product style, condition questions + weights, grades, ID proof rule, margin %, warranty days, margin scheme default, declaration) · Settings › Rental (fleet location, grace minutes, business-hours preset, early-return rule, ID proof rule, terms, reminders, rental tax/SAC, cancellation fee). Each needs its module's `*.settings` key.

## Order alerts
Settings › Order alerts, › Accepting orders and › This device: modules/sales-orders.md §Order alerts and §Accepting orders.

## Modules (enable/disable per business)
Settings › Modules lists every optional module from `src/lib/modules/registry.ts` (kitchen, printer, delivery, manufacturing, lanes, commissions, **repair, used_devices, rental**) with a description; modules outside the plan are greyed "Not in your plan"; switching one on also switches on what it requires and seeds its defaults (number series, chips, roles). `businesses.enabled_modules jsonb` — e.g. `{manufacturing: true, kitchen: false, lanes: true, commissions: true}`. Disabled module → its menu, routes and **permissions** are hidden/denied (Quikpair: permission check = module enabled AND role has permission). Adding a module = registry entry + permissions seed + default-role grant (checklist in doc 14).

## Login & security
Email/password (Supabase Auth); optional **phone OTP** login and **forgot password via WhatsApp OTP** (Quikpair) using the Cloud API — v1.5; session/device list; rate limiting.

## Users & roles
See **modules/permissions-roles.md** for the full model, permission catalogue, default roles, scopes and screens.
- Users: name, username, email, mobile, password, roles, locations allowed, default location, commission %, max discount %, allow login, active, service PIN (POS quick switch, v1.5).
- Roles: permission matrix grouped by module with "select all" per group; defaults: Admin, Cashier, Sales, Purchase, Accountant, Viewer.
- Own-data restrictions: `*.view_own` variants.

## Audit
Every settings change logged to `audit_logs`.

## POS settings (2027-01-01)
Settings › POS settings (`/settings/pos`, `settings.business`): the ORDER button, order bill and heading, QR to pay, kitchen slip, print after payment, Weigh button, cash register before billing, the day starts at. How to use them: docs/43 §2.
