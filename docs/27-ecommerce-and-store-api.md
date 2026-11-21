# 27 — E-commerce module and Store API (plan)

Goal: sell the business's products online — a website shop or a mobile app built by us or by someone else — with
the stock, prices, customers and orders that already live in this app. An online order lands in the normal
**Sales › Orders** list, and staff confirm it and bill it as they do a phone order.

Status: **plan, nothing built.** Open decisions are in §9.

## 1. How long things take to arrive today (the base this plan sits on)

| Setup (`businesses.settings.setup`) | Bill made on the Windows/Mac app reaches the website | Website change reaches the PC |
|---|---|---|
| `cloud` (app opens the website) | instant — same database | instant |
| `hub_sync` / `per_pc` (hybrid, online) | **~3 s** — the shell checks `/api/sync/pending` every 3 s and pushes at once (docs/18 §7c) | **~1 s** — Realtime "changed" ping, then a pull |
| hybrid, ping channel down | up to 1 min (fallback full run) | up to 1 min |
| hybrid, internet down | waits on the PC; pushed oldest-first on reconnect | waits on the website; pulled on reconnect |
| `offline_hub` (setup A, no cloud) | never | never |

An online order is just one more row written on the website (`origin_node = 'W'`), so it reaches a hybrid shop PC by the
same path: **about 1 second** while the PC is online, **at the next reconnect** while it is offline. For `cloud`
businesses there is no sync at all — the Store API writes into the database the staff screens read.
**Setup A (offline hub only) cannot take online orders**: nothing on the internet can reach it. The module is offered
only for `cloud`, `hub_sync` and `per_pc`.

## 2. What already exists (checked in the code)

- **Orders: yes.** `documents.type = 'sales_order'` with draft → confirmed → in_progress → ready → draft bill →
  invoiced → delivered → completed / cancelled (docs/modules/sales-orders.md, `services/sales-orders.ts`, `/sales/orders`).
  Delivery fields, delivery charge, promised time, advance payments, stock reservation, kitchen send are all there.
  `documents.source` exists and the doc already lists `web` as a source. `clientKey` already makes "same cart sent twice
  = one order".
- **Sales orders are not owner-locked between PCs** (`sync_guard_owner` covers sale / returns / expense only), so an
  order made on the website can be confirmed and billed on a shop PC. The bill made from it belongs to that PC.
- **Categories** (`categories`, nested, sort order) and **products** (`image_url`, `product_images`, `is_active`,
  `not_for_selling`) exist. **Price groups** exist (customer-level prices).
- **Customers**: `contacts.mobile` (indexed), phone normalising per country (`normalizePhone`), duplicate-by-mobile
  detection and Merge (docs/18 §7f), `public_token` for share pages.
- **Live alerts**: `notifyLocation` / live topics push changes to open screens.
- **Token auth pattern**: hashed tokens in the control database (`ai_connections`), per-business database routing
  (docs/20), rate limiting on `/mcp`.

**Missing:** an "online" choice on categories / products, an offer price, banners / sliders, store settings, a public
API with keys, customer sign-in (there is **no OTP / SMS sending** anywhere yet), an "e-commerce customer" mark, online
order alerts, and the customer-side order status. Files and images are not synced from PCs yet (docs/18 B4), so
e-commerce images must be uploaded on the website.

## 3. The module

Optional module `ecommerce` ("Online store") in `businesses.enabled_modules`. Permissions:
`ecommerce.view`, `ecommerce.manage` (store, banners, listings), `ecommerce.keys` (dangerous — API keys),
and the existing `sales_order.*` for the orders themselves. Menu **Online store**:

| Screen | What |
|---|---|
| **Overview** | today's online orders (new / to confirm / ready), online customers, top products, store on/off switch |
| **Store settings** | store name, logo, colours, contact, which shop (location) takes online orders, opening hours, order types allowed (delivery / pickup), delivery charge (flat or by zone), minimum order, free-delivery above, COD / pay at pickup, "show stock" (in stock / out of stock / hide), order note to the customer |
| **Banners** | top sliders: image, title, sub-title, link (category / product / offer page / URL), start–end dates, order, on/off |
| **Categories** | the existing categories with an **Online** switch, online image, online order; **+ New category** creates a normal category already switched on |
| **Products** | pick products for the store (bulk add by category), online title / description / images, **offer price** with from–to dates (shown struck-through against the normal price), featured, max qty per order, "always available" (made-to-order items that show no stock) |
| **Customers** | the customers list filtered to online customers — the same records, not a second list |
| **API keys** | one key per channel (Website, Android app, iOS app), allowed web origins, revoke, last used |

Online orders are **not** a separate screen: Sales › Orders gets an **Online** badge, a Source filter, a chime + toast
when one arrives (live topic), and a "To confirm" count.

## 4. Data

New tables (all with `business_id`, cloud-owned, synced down so PCs can show them read-only):
- `ecom_category_listings (category_id, is_visible, image_url, sort_order)`
- `ecom_product_listings (product_id, is_visible, title, description, offer_price, offer_from, offer_to, is_featured,
  max_qty, always_available, sort_order)` — offer price is per product (all its variations), numeric(18,4)
- `ecom_banners (image_url, title, subtitle, link_type, link_ref, starts_at, ends_at, sort_order, is_active)`
- store settings in `businesses.settings.ecommerce`

Cloud-only (in `LOCAL_TABLES`, never synced):
- `ecom_customer_sessions (contact_id, token_hash, channel, device, created_at, last_used_at, expires_at, revoked_at)`
- `ecom_otp_requests (phone_hash, code_hash, attempts, expires_at, ip)` — pruned by a light job
- `store_api_keys` in the **control database** (like `ai_connections`): `bo_pk_…` hash → business, channel, allowed
  origins, revoked

On `contacts`: `ecom_linked_at`, `ecom_last_login_at` (two columns; the badge = `ecom_linked_at is not null`).
**Last online order date and online order count are derived** (from `documents` where `source = 'web'`), never stored —
the repo's rule for running totals (docs/18 §8a).

## 5. Store API

A small, versioned REST API at `/api/store/v1/…` — unlike the AI connector, which reuses the staff screens' functions,
this one is customer-facing, so it needs a stable public contract (OpenAPI file in `docs/api/store-v1.yaml`). It still
calls the same services; no business rule lives in the route.

- **Every call:** `X-Store-Key: bo_pk_…` (finds the business and its database; CORS from the key's allowed origins;
  rate limit per key + IP). Customer calls also carry `Authorization: Bearer <customer token>`.

| Endpoint | What |
|---|---|
| `GET /store` | name, logo, colours, hours, open/closed now, order types, delivery rules, payment options |
| `GET /banners` | active banners |
| `GET /categories` | online categories (tree) |
| `GET /products?category=&q=&featured=&page=` | online products: price, offer price (if live today), images, in stock |
| `GET /products/:id` | one product with variations |
| `POST /auth/otp` → `POST /auth/verify` | phone + OTP → customer token (see §6) |
| `GET /me`, `PATCH /me`, `GET/POST/PATCH/DELETE /me/addresses` | the customer's profile and addresses (`contact_addresses`) |
| `POST /cart/quote` | the server prices the cart: line prices, offers, tax, delivery charge, total, items no longer available. **Client prices are never trusted.** |
| `POST /orders` | places the order (idempotency key → `clientKey`) |
| `GET /orders`, `GET /orders/:id` | the customer's orders with a customer-facing status (Placed → Confirmed → Preparing → Ready / Out for delivery → Delivered, or Cancelled with the reason) |
| `POST /orders/:id/cancel` | only while still unconfirmed |

## 6. Customers: phone sign-in and linking

1. The app asks for a phone number → `POST /auth/otp` sends a 6-digit code (provider: §9). 5 tries, 5 minutes, rate
   limited per phone and IP.
2. `POST /auth/verify`: the number is normalised with the business's country (`normalizePhone`) and matched against
   `contacts.mobile` (customers / both, active, not deleted):
   - **one match** → that customer is linked: `ecom_linked_at` set (first time), `ecom_last_login_at` updated.
   - **several** (the duplicate-by-mobile case) → the most recently used one is linked, and the group shows on
     Settings › Conflicts › Possible duplicates for staff to merge.
   - **none** → a new customer is created (name asked in the app), linked.
3. Linking happens **only after the code is verified** — typing a number alone never shows anyone's name, addresses or
   orders. The walk-in customer (`is_default`) is never linked.
4. The customer's dues, credit limit, wallet and staff notes are **not** exposed by the API in v1.
5. In the app: an **Online** badge on the customer (list + record header), "Online since", "Last online order",
   "Online orders" on the customer page, and a "Online customers" filter.

## 7. An order, end to end

1. `POST /orders` → a store service (`services/store-orders.ts`) re-prices the cart (as `/cart/quote`), then creates a
   `sales_order` through the same `insertDocument` path as `createSalesOrder`: `source = 'web'`, status **`draft`**
   (= "Online — to confirm"), the linked customer, order type, address, delivery charge, notes. It runs as a system
   actor "Online store" (no staff session), and calls `notifyLocation` for the store's shop.
2. **Website / cloud counters:** appears instantly. **Hybrid shop PC:** ~1 s (online) or on reconnect (offline).
   Staff hear the chime, open it, check stock / weight, and **Confirm** (existing button: reserves stock, sends kitchen
   lines) — or **Cancel** with a reason the customer sees.
3. From there it is the normal order: ready → draft bill → **Bill** (payment: cash on delivery, UPI at pickup, or the
   online advance in E5). The bill gets its number on the node that makes it.
4. The customer's status endpoint reads the order's status back (cloud copy; from a hybrid PC it is up to date within
   ~3 s).
- **Stock shown online** is the cloud's view (on hand − reserved). PC sales reach it in ~3 s, so the store can lag by
  seconds — and by the whole outage if the shop PC is offline. Because every online order is confirmed by staff, an
  oversold item is caught at Confirm, not at the door.
- **One place confirms.** If staff on the website and on an offline shop PC both act on the same order, it lands on
  Conflicts › To decide (docs/18 §7g). Store setting: "confirm online orders at: this shop's PC / anywhere".

## 8. Phases

| Phase | What | Done when |
|---|---|---|
| **E1** | Module, permissions, Store settings, Categories / Products listings with offer price, Banners; tables + sync lists | an admin can set up the store; listings sync to PCs |
| **E2** | Store API read side: keys, CORS, rate limit, `/store`, `/banners`, `/categories`, `/products`; OpenAPI file; API keys screen | a test page lists the catalogue with the right prices and stock |
| **E3** | OTP sign-in, phone linking, customer sessions, addresses, Online badge / filter / fields on customers | a known customer signs in by phone and is linked; a new one is created |
| **E4** | `/cart/quote`, `/orders`, status, cancel; Online badge, filter, chime and "To confirm" on Sales › Orders | an order placed from the API is confirmed and billed on a hybrid PC |
| **E5** | Online payment (advance on the order, gateway webhook), order-status messages (WhatsApp / SMS / push), a ready-made storefront (Next.js template and/or the Android app reusing the API) | paid online orders reconcile; customers get status updates |

Tests: price re-check (tampered prices refused), offer dates in the business time zone, OTP limits, linking rules,
idempotent order placement, tenant isolation per key, and the sync round-trip (web order → PC confirm → bill → status).

## 9. Decisions needed before E1

1. **OTP sender** — SMS (MSG91 / Twilio …), WhatsApp OTP, or Supabase Auth phone sign-in. Needs an account and costs
   per message.
2. **Who builds the shop front** — only the API (others build the site / app), or also our own storefront template.
3. **Offers** — one offer price per product with dates (this plan), or full promotions (buy X get Y, coupon codes,
   category-wide % off).
4. **"To confirm" status** — reuse `draft` + `source = 'web'` (this plan, no schema change), or a new `pending` status
   on sales orders.
5. **Prices online** — the normal selling price, or a separate "Online" price group.
