# NextPOS — Product & Technical Documentation

A ground-up rebuild of a POS / inventory / billing application in **Next.js + PostgreSQL**, using the existing Laravel application at `~/Herd/aipos` (UltimatePOS) as the functional reference.

The goal is **not** to clone UltimatePOS. The goal is to keep the proven business model (contacts, products, purchases, sales, returns, pricing groups, reports) while fixing its structural problems (one 150-column `transactions` table, `custom_field1..20` columns, mutable stock counters, jQuery-era UI) and delivering a fast, keyboard-first, modern UI.

## Document index

| # | File | What it covers |
|---|------|----------------|
| 00 | [00-feature-overview.md](00-feature-overview.md) | **Start here** — plain-language list of every feature and how it works |
| 01 | [01-product-vision.md](01-product-vision.md) | Who it's for, scope, module list, what we keep / drop / add vs the reference |
| 02 | [02-architecture-tech-stack.md](02-architecture-tech-stack.md) | Next.js App Router architecture, ORM, auth, folder layout, hosting |
| 03 | [03-database-schema.md](03-database-schema.md) | Full PostgreSQL DDL with rationale, mapped from the reference DB |
| 04 | [04-ui-ux-guidelines.md](04-ui-ux-guidelines.md) | *(Deferred — UI will be designed separately. Kept as notes only.)* |
| 05 | [05-api-and-server-actions.md](05-api-and-server-actions.md) | Route map, server actions, validation, error model, pagination |
| 06 | [06-business-rules.md](06-business-rules.md) | Pricing resolution, tax, stock/FIFO, payment status, numbering, returns |
| 07 | [07-improvements-over-reference.md](07-improvements-over-reference.md) | Every suggested change vs UltimatePOS, with reasons |
| 08 | [08-roadmap.md](08-roadmap.md) | Phased build plan (MVP → v1 → v2) |
| 09 | [09-reference-mapping.md](09-reference-mapping.md) | UltimatePOS table/route → NextPOS table/route map |
| 10 | [10-hosting-cloudflare-supabase.md](10-hosting-cloudflare-supabase.md) | Deployment on Cloudflare Workers (OpenNext) + Supabase: DB via Hyperdrive, Auth, RLS, Realtime, R2, Queues, pg_cron, PDF, CI, costs |
| 11 | [11-free-tier-deployment.md](11-free-tier-deployment.md) | Running on Cloudflare Free + Supabase Free: limits, workarounds (bundle size, 10 ms CPU, no Queues, PDFs, pausing), when to upgrade |
| 12 | [12-job-runner-supabase-edge-functions.md](12-job-runner-supabase-edge-functions.md) | Laravel-style `jobs` table with two runners: Cloudflare Cron (light) + Supabase Edge Function (heavy), pg_cron/webhook triggers, chunking, retries, upgrade path to Queues |
| 13 | [13-business-readiness-gaps.md](13-business-readiness-gaps.md) | What still blocks a live business: India GST gaps, offline POS, print agent, migration, backups, tests — with recommended phase and a go-live minimum |
| 14 | [14-ideas-from-quikpair.md](14-ideas-from-quikpair.md) | Everything adopted from Quikpair (lanes, sharing, commissions, wallets, account books, serials, dashboard, module toggles…) and design lessons |
| 15 | [15-example-chicken-stall.md](15-example-chicken-stall.md) | Worked example: one day in a chicken stall — how orders, kitchen, scale, delivery, credit, cancellations and closing fit together with minimum taps; industry presets |
| 16 | [16-pos-tablet-flow-and-ui.md](16-pos-tablet-flow-and-ui.md) | Sales/sales-order flow cross-check (5 gaps fixed), the simplified rules, and the **tablet POS UI plan** (orders board, sell screen, bill sheet, cancel sheet, design rules) |
| 17 | [17-implementation-status.md](17-implementation-status.md) | **What is built** (by phase), where code lives, ops facts, known gaps — updated with every phase commit |
| 18 | [18-desktop-offline.md](18-desktop-offline.md) | Desktop app (Windows / Mac), offline mode, LAN hub, cloud sync — design and as built |
| 19 | [19-licensing-and-plans.md](19-licensing-and-plans.md) | Plans, subscriptions, desktop licences and activation, deployment licence (company limit) |
| 20 | [20-database-per-business.md](20-database-per-business.md) | Control database + one database per company, login directory, subdomains |
| 21 | [21-dedicated-server.md](21-dedicated-server.md) | **Runbook:** deploy a separate server for one customer — Supabase, secrets, Vercel, Super admin, company limit, desktop installers |
| 23 | [23-android-app.md](23-android-app.md) | Android tablet app (APK): the website full-screen + shop PC fallback, building, signing, releasing |
| 24 | [24-android-offline-mobile-ui-direct-db.md](24-android-offline-mobile-ui-direct-db.md) | **Plan:** Android offline node, phone screens, setup D (app straight to the business's own database), plan / expiry changes |
| 25 | [25-repair-rental-used-devices.md](25-repair-rental-used-devices.md) | **Plan (full):** Repair, Used devices and Rental as optional modules; serial/IMEI foundation; shop types and plan templates (Mobile shop, Mobile shop Pro, Repair centre, Rental shop, Used-phone dealer); phases M0–M4 with task lists |
| 26 | [26-ai-connector.md](26-ai-connector.md) | **AI connector (MCP):** Claude, ChatGPT and other assistants work in the app as one signed-in user — `/mcp`, action catalog (allow-list), permission gate, reports with named periods, personal tokens; OAuth next |
| 27 | [27-ecommerce-and-store-api.md](27-ecommerce-and-store-api.md) | **Plan:** Online store module (banners, online categories / products, offer price), public Store API, phone-OTP customer sign-in linked to existing customers, online orders into Sales › Orders; sync timing; phases E1–E5 |
| 28 | [28-rider-app-and-delivery-tracking.md](28-rider-app-and-delivery-tracking.md) | **Plan:** Rider app and Rider API — assign orders or a whole slot to riders as delivery runs, route planning (self-hosted OSRM + VROOM on the VPS), proof of delivery and COD, live rider location for the shop and the customer; phases R1–R3 |
| 29 | [29-log-database.md](29-log-database.md) | **Plan (L1 built):** a separate log database per company and for the platform, written right after each save (outbox when it's down), monthly partitions, size limits with auto-trim, main-database size warnings and safe cleanup, grouped Super admin menu |
| 31 | [31-storage-backup-whatsapp.md](31-storage-backup-whatsapp.md) | **Plan:** Super admin sets each business's file store and backup destination (second copy, encryption, schedule, test restore); **WhatsApp module** — Quikpair / Meta / MSG91 / Gupshup / Infobip drivers, inbox, automatic bill & receipt messages, bot and flows, AI order from chat → sales order → bill |
| 32 | [32-hrm-payroll.md](32-hrm-payroll.md) | **Plan:** Staff & payroll (HRM) module — staff with or without sign-in, profile, photo and papers with expiry (iqama, passport, visa, insurance), benefits (allowances, tickets every N months, insurance cover), reminders + dashboard alerts + daily digest, pay by hour / day / week / month / year, payroll runs posted as salary expenses through the staff ledger, attendance & leave, end of service; phases H0–H4 |
| 33 | [33-print-templates.md](33-print-templates.md) | **Plan:** print template library chosen per company / branch / document — Standard, Saudi boxed bilingual (ZATCA), UAE FTA, India GST, Minimal letterhead, thermal 80/58 mm; settings JSON (header, headings, columns, footer, QR, style) with versions; country packs; missing prints (credit/debit note, quotation); thermal raster for Arabic; phases P0–P6 |
| 34 | [34-adding-a-print-template.md](34-adding-a-print-template.md) | **How-to:** add a new built-in print template from a design (what to give Claude, the steps, registry, tests, preview) |
| 35 | [35-weighing-scales.md](35-weighing-scales.md) | **Built:** Weighing scales module (label scales) — items on the scale with scale codes (PLU), scales by section and price group, export file (CSV / ; / tab / fixed width), folder on the shop PC, network send from a template copied from the scale's manual, send changes only, automatic sending, send log; counter scan matches the scale code first |
| 37 | [37-uae-einvoicing-plan.md](37-uae-einvoicing-plan.md) | **Plan:** UAE e-invoicing — the 5-corner Peppol model (ASP sends and reports, nothing signed by the business), who / when, PINT AE mandatory fields, gaps vs. what is built, provider adapters (A-Cube, Qvalia, Flick, generic, sandbox), data model, phases U0–U5; mock-ups `mockups/uae-einvoicing.html`, `mockups/super-admin-einvoicing.html`; §12 super admin: provider per company, through us or own provider |
| — | [mockups/](mockups/) | Clickable HTML mock-ups (open in a browser): counter tablet + cutting station, Super admin storage & backup, WhatsApp inbox |
| — | [modules/](modules/) | One spec per module: contacts, products, pricing, purchases, sales, returns, inventory, payments, **expenses**, **manufacturing**, **production-planning (optional, needs manufacturing)**, **kitchen-orders (KDS / auto-print)**, **tax-and-invoice-templates (dynamic tax rules, admin-editable templates)**, **lanes-field-sales (van sales / collection routes)**, **sales-orders (order → fulfil → invoice, reservation)**, **commissions**, **loyalty (customer points, plan)**, **dashboard**, **permissions-roles (authoritative permission catalogue, roles, users, scopes)**, **repair**, **used-devices**, **rental** (doc 25), reports, settings — WhatsApp statement/document sharing and message templates live inside **contacts.md** |

## Reference application facts (from `~/Herd/aipos`)

Second reference: **Quikpair** (`~/Herd/Quikpair/Quikpair-Frontend`, Vue 3 SPA for repair shops) — source of the **Lanes** (van-sales routes) and **WhatsApp statement sharing / message templates** ideas.

- Laravel 9, PHP 8, MySQL DB `aipos` (127.0.0.1:3306), nWidart modules.
- Core tables in use: `contacts`, `products`, `variations`, `product_variations`, `variation_location_details` (stock), `variation_group_prices` + `selling_price_groups` (pricing groups), `customer_groups`, `transactions` (one table for sell / purchase / returns / expenses / stock adjustment / opening stock …), `purchase_lines`, `transaction_sell_lines`, `transaction_sell_lines_purchase_lines` (FIFO mapping), `transaction_payments`, `tax_rates`, `units`, `brands`, `categories`, `invoice_schemes`, `business`, `business_locations`, `users`/`roles`/`permissions`.
- Transaction types found in live data: `sell`, `purchase`, `sell_return`, `purchase_return` (via `return_parent_id`), `purchase_order`, `opening_stock`, `stock_adjustment`, `expense`, `opening_balance`, `ledger_discount`, `production_purchase` + `production_sell` (Manufacturing module — **rebuilt** as `production`), restaurant kitchen flow (`is_kitchen_order`, `res_order_status`, `printers`) — **rebuilt partially** as the Kitchen Orders module; repair/HRM/etc. not rebuilt.
- Sale statuses: `draft`, `final`; sub-status `quotation`, `proforma`. Purchase statuses: `ordered`, `pending`, `received`. Payment statuses: `paid`, `partial`, `due`.
