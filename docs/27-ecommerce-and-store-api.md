# 27 — E-commerce module and Store API (plan)

Goal: sell the business's products online — a website shop or a mobile app built by the business's own developer (we ship the API only, §5a) — with
the stock, prices, customers and orders that already live in this app. An online order lands in the normal
**Sales › Orders** list, and staff confirm it and bill it as they do a phone order.

Status: **E1 (Online store set-up) and E2 (Store API catalogue) built** — see §10. Next: E3, then E4 with delivery options (§7a)
"As built". Decisions are in §9.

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
| **API keys** | one key per channel (Website, Android app, iOS app), **allowed web addresses** of the shop front (CORS, §5a), revoke, last used |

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
this one is customer-facing, so it needs a stable public contract (OpenAPI 3.1, `src/lib/store/openapi.ts`, served at
`/api/store/v1/openapi.json`). It still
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

## 5a. API only — what we hand to the shop-front developer (decided 2026-11-21)

We build no storefront. The shop front is a **separate repository** (any stack), hosted wherever its owner likes, on
its own domain (`shop.example.com`, `example.com`, a mobile app). This repo holds the API and all its documentation;
the shop-front repo only reads that documentation and calls the API.

**Connecting a shop front (CORS):**
1. In **Online store › API keys**, create a key for the channel (Website / Android / iOS) and enter the shop front's
   address(es) under **Allowed web addresses** — exact origins such as `https://shop.example.com` and
   `https://www.example.com`, up to 10 per key (staging addresses too). The address is checked and stored as an origin
   (scheme + host + port, no path, `https` only — `http://localhost:*` allowed on test keys only).
2. The API answers browser preflight (`OPTIONS`) and adds `Access-Control-Allow-Origin` with **that exact origin** only
   when the request's `Origin` is on the key's list; any other site's browser calls are refused. No `*`, no cookies
   (`Access-Control-Allow-Credentials` stays off — customers use the bearer token), allowed headers `X-Store-Key`,
   `Authorization`, `Content-Type`, `Idempotency-Key`, preflight cached 10 minutes.
3. A change to the list takes effect at once (keys are read per request, no restart).
4. **Mobile apps** send no `Origin`, so CORS does not apply to them; their key simply has no web addresses. CORS only
   stops other websites from using the key in a browser — the store key is public by design (it ships inside the
   front end). The real protection is the customer token for anything personal, the server re-pricing every cart,
   staff confirming every order, and rate limits per key and IP.
5. The first allowed address of the Website key is also the **shop front URL** the backend uses when it needs a link
   to the shop (e.g. "view your order" in WhatsApp messages, E5); `{url}/orders/{id}` by default, the path is a setting.

**Documentation for the other repo:** the OpenAPI file is also served live at `/api/store/v1/openapi.json` (public, no
key), so the shop-front repo can generate its types and client from it (`openapi-typescript` or similar) and stay in
step; the developer guide is in this repo at `docs/api/store-v1.md`.

Because someone else's code is the only client, the API has to be complete on its own:
- **Contract:** `src/lib/store/openapi.ts` (OpenAPI 3.1), served live at `/api/store/v1/openapi.json`, is the source of
  truth; a test fails if a route and the contract disagree. Breaking changes only in a new `/v2`.
- **Developer guide** (`docs/api/store-v1.md`): getting a key, CORS, sign-in flow, cart → quote → order, statuses,
  error codes, rate limits, idempotency, a worked example with `curl`.
- **Keys:** two kinds per channel — **test** keys (`bo_pk_test_…`: real catalogue, orders made as `draft` with
  `meta.test = true`, hidden from Orders by default, never billed, OTP code shown in the response instead of sent) and
  **live** keys (`bo_pk_live_…`). A developer can build the whole flow without real orders or WhatsApp costs.
- **Errors:** one shape `{ error: { code, message, field? } }` with stable codes (`OUT_OF_STOCK`, `PRICE_CHANGED`,
  `STORE_CLOSED`, `BELOW_MINIMUM`, `OTP_INVALID`, `NOT_ON_WHATSAPP`, `RATE_LIMITED` …), so their app can react without
  parsing text.
- **Images:** absolute, public, permanent URLs (one size — the shop front resizes), so an app needs nothing from us to
  show them.
- **Change notices (E5):** optional webhook per key (`order.status_changed`, signed) for apps that want to push their own
  notifications instead of polling `GET /orders/:id`.
- **API keys screen** shows the base URL, the store key, a "Copy for developer" block and the last 50 **refused or
  failed** calls (method, path, status, code, origin — no bodies) to help debugging. Successful calls are only counted
  (last used + about how many), so a busy shop front adds no write per call.

## 6. Customers: phone sign-in and linking

1. The app asks for a phone number → `POST /auth/otp` sends a 6-digit code **on WhatsApp** (decided 2026-11-21, §6a).
   5 tries, 5 minutes, rate limited per phone and IP.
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

## 6a. WhatsApp OTP (decided 2026-11-21)

- **Sender:** Meta's WhatsApp Cloud API, called from the Worker (`lib/whatsapp/`), with an approved template in the
  **Authentication** category (Meta's fixed wording: "<code> is your verification code", plus the copy-code button).
  The first piece of WhatsApp Cloud API in the app (docs/17 lists it as not built), so it is written to be reused
  later for order-status messages (E5).
- **Whose number sends it:** one platform WhatsApp Business number for every store in v1 (one Meta account, one
  template, one approval). A business may connect its **own** WhatsApp Business number later (E5), so codes come from
  the shop's own name. Credentials are platform secrets (Worker env), never in a business database or a PC.
- **Cost:** Meta charges per authentication message (country-dependent rate). Each send is counted per business
  (`ecom_otp_requests`), shown on the Overview, and capped per business per day (setting) so a bot can't run up the bill.
- **Abuse:** limits per phone (3 codes / 15 min), per IP and per store key; codes stored hashed; resend after 30 s;
  numbers normalised with the business's country before sending.
- **Delivery check:** Meta's status webhook (`/api/store/whatsapp/webhook`, verified by the app secret signature) marks a
  code `failed` when the number has no WhatsApp; the API then answers "This number isn't on WhatsApp".
- **No WhatsApp:** no SMS fallback in v1 — that customer orders by phone as today. An SMS fallback can be added behind
  the same `sendOtp()` later.
- **Setup work outside the code:** Meta Business account verified, a WhatsApp Business number, the authentication
  template approved, a permanent system-user token, webhook subscribed.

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

## 7a. Delivery options: Express, slots, courier, pickup (planned 2026-11-21, part of E4)

The same module serves a fresh-cut stall ("at your door in 10–20 minutes"), a shop that delivers in a morning and an
evening round, and a shop that posts packed goods by courier. The customer picks **how** at checkout; the store and
each product decide **what may be offered**. Sales orders already carry a delivery address, delivery charge, rider and
`promised_at` (docs/modules/sales-orders.md), so this adds the choice and its rules, not a second order flow.

**Methods** (Store settings, each on / off with its own charge: amount, free above, minimum order):

| Method | For | Settings | On the order |
|---|---|---|---|
| **Express** | fresh cut, food | "in *from*–*to* minutes" (e.g. 10–20), surcharge, delivery areas, last order *n* min before closing, optional cap (orders per 15 min) | `promised_at` = placed + *to* minutes |
| **Slots** | planned rounds | slots per weekday (name, from–to, e.g. Morning 07:00–10:00), cap per slot, book up to *n* days ahead, stops *n* min before the slot starts | slot date + slot; `promised_at` = slot end |
| **Courier / parcel** | packed goods, far away | "ships in *a*–*b* days", flat charge or by weight, PIN codes served (or "anywhere") | courier name and tracking number, filled by staff when it ships |
| **Pickup** | exists today | may use the same slots ("pick up in the evening slot") | slot, or "as soon as ready" |

Shared rules: **delivery areas** as a list of PIN codes / area names, each with an optional extra charge (a map and
distance come later); **holiday dates** (no Express or slots on those days); everything in the business's time zone
and inside the opening hours (§10).

**Per product** (Online products side panel): *Delivery methods* = "Store default" or a pick of the store's methods
(fresh fish: Express + Slots; masala packs: everything; made-to-order cake: Slots only), and a **preparation time**
(e.g. 4 h) that pushes back the earliest Express time / slot. Stored on `ecom_product_listings`
(`delivery_methods text[]`, null = store default; `prep_minutes`).

**Checkout (Store API)** — `POST /cart/quote` also returns the methods the *whole cart* allows (the intersection of
its products' methods, inside the address's area), each with its charge and ETA, and for Slots the next days' slots
with places left (full ones marked full). A cart that mixes "Express only" and "courier only" items gets a clear
reason instead of a method. `POST /orders` sends the method (+ slot); the server checks it all again and counts the
slot's orders inside the order's transaction (row lock on the slot's day), so two customers can't take the last place.

**Staff side:**
- **Pause Express** on Sales › Orders (rush hour, rider out): Express disappears from the shop front until resumed or
  for 30 / 60 min; slots keep working.
- Express orders sit at the top of the orders board with the countdown and late colour the board already has.
- **Slot sheet**: one slot's orders together, the total of each product to cut / pack, a packing list, riders. Riders, runs and routes for a slot: docs/28.
- Courier orders: "Shipped" with courier name + tracking number, which the customer's order status shows.
- E5: WhatsApp updates ("Out for delivery, arriving 10:20").

**Data** (sketch): `settings.ecommerce.delivery` grows from one charge into `{ express, slots[], courier, pickup,
areas[], holidays[] }` — today's charge / free above / minimum become the slots' defaults, so saved settings keep
working; the order gets `delivery_method`, `slot_date`, `slot_id`, `courier_name`, `tracking_no`.

**Screens** — a mock-up first (Store settings › Delivery, the product panel's methods, Pause Express and the slot sheet
on Sales › Orders), as with E1.

## 8. Phases

| Phase | What | Done when |
|---|---|---|
| **E1** | Module, permissions, Store settings, Categories / Products listings with offer price, Banners; tables + sync lists | an admin can set up the store; listings sync to PCs |
| **E2** | Store API read side: test / live keys, CORS, rate limit, `/store`, `/banners`, `/categories`, `/products`; OpenAPI file + developer guide (§5a); API keys screen | a test page lists the catalogue with the right prices and stock |
| **E3** | WhatsApp OTP sign-in (§6a), phone linking, customer sessions, addresses, Online badge / filter / fields on customers | a known customer signs in by phone and is linked; a new one is created |
| **E4** | Delivery options (§7a: Express, slots with caps, courier, pickup; per-product methods and prep time; Pause Express; slot sheet), then `/cart/quote`, `/orders`, status, cancel; Online badge, filter, chime and "To confirm" on Sales › Orders | an order placed from the API with a slot is confirmed and billed on a hybrid PC; a full slot refuses the next order |
| **E5** | Online payment (advance on the order, gateway webhook), order-status messages on WhatsApp, `order.status_changed` webhooks to the shop-front app, a business's own WhatsApp number | paid online orders reconcile; customers get status updates |

After E4: the rider app, delivery runs, route planning and live tracking — docs/28 (phases R1–R3).

Tests: price re-check (tampered prices refused), offer dates in the business time zone, OTP limits, linking rules,
idempotent order placement, tenant isolation per key, and the sync round-trip (web order → PC confirm → bill → status).

## 9. Decisions

1. ~~**OTP sender**~~ — **decided 2026-11-21: WhatsApp OTP** through the WhatsApp Cloud API, one platform number in v1 (§6a).
2. ~~**Who builds the shop front**~~ — **decided 2026-11-21: only the API.** We ship the Store API, its OpenAPI file,
   the admin screens and a developer guide; the website / mobile app is built by the business or its developer (§5a).
3. ~~**Offers**~~ — **decided 2026-11-21: one offer per product** (fixed price or % off, with dates). Full promotions
   (buy X get Y, coupon codes, category-wide % off) can come later.
4. ~~**"To confirm" status**~~ — **decided 2026-11-21: reuse `draft` + `source = 'web'`** (no schema change).
5. ~~**Prices online**~~ — **decided 2026-11-21: the normal selling price.**
6. **Delivery options** (§7a) — planned 2026-11-21; open: Express cap per 15 min on by default or off, how far ahead
   slots can be booked by default (proposed: today + 2 days), courier charge by weight in v1 or flat only.

## 10. As built (2026-11-21)

**E2 — Store API catalogue: done.**
- Routes: `src/app/api/store/v1/[...path]/route.ts` → `lib/store/routes.ts` (`GET /store`, `/banners`, `/categories`,
  `/products`, `/products/{id}`), `images/[...key]` (public pictures, cached a year) and `openapi.json` (public).
  `src/proxy.ts` skips `/api/store/*` (no staff cookie).
- Pipeline (`lib/store/api.ts`): preflight answered for any origin; then rate limit per IP (300/min) → `X-Store-Key`
  by SHA-256 in the control database → Origin exactly on the key's list (test keys: any localhost port too) → rate
  limit per key (1,200/min) → business switched on, plan current (`subscriptionState`), module `ecommerce` on after
  the plan ceiling → store `live` (live keys only) → the handler inside `withBusiness()`. Refused / failed calls go to
  `store_api_errors`; last used is written at most once a minute per key and server instance.
- Catalogue (`lib/store/catalog.ts`): only visible listings of active, sellable, non-rental products with a sellable
  variation; prices tax-inclusive as strings with the currency's decimals; offers worked out on the server in the
  business's time zone (`lib/store/rules.ts`); stock = free stock (on hand − reserved) at the store's shop, following
  variants that sell from a core item and products that sell from another variation; `always_available` and
  non-stock products count as in stock; `showStock = hide` → `inStock: null`.
- Developer guide: `docs/api/store-v1.md`.

**E1 — Online store set-up: built** (screens as in the approved mock-up `docs/mockups/online-store.html`).
- Module `ecommerce` ("Online store"), permissions `ecommerce.view` / `manage` / `keys` (dangerous; not in Manager).
  Menu group "Online store" (`/store`, `/store/products`, `/store/categories`, `/store/banners`, `/store/settings`,
  `/store/keys`) and a Settings tile.
- Tables (migration 0043): `ecom_category_listings`, `ecom_product_listings` (offer = fixed price for single-variation
  products, or % off, with dates), `ecom_banners` — synced to PCs (same-category / same-product listings made on two
  nodes merge, `sync/clash.ts`); `store_api_keys`, `store_api_errors` in the control database (in `LOCAL_TABLES`, the
  sync SQL's local list and `tenant-move`'s control-only list).
- Settings in `businesses.settings.ecommerce` (`storeSettings()`): live switch, shop, name, tagline, colour, contact,
  notice, hours per weekday (past midnight allowed), delivery (charge, free above, minimum), pickup, COD / pay at
  pickup, show stock.
- Services `services/store.ts` and `services/store-keys.ts`, actions `app/(app)/store/actions.ts` (website only).
  Pictures: `products` bucket under `<business>/store/<kind>/<uuid>.<ext>`, ≤ 3 MB, JPG / PNG / WebP.
- Screens (`app/(app)/store/*`, components `components/store/*`; website only, each page says why when the module is
  off or the role can't open it, `store/gate.tsx`):
  - **Online store** (`/store`): the "Get ready" list, today's numbers (online, on offer, out of stock, categories,
    banners live, API calls), offers now, the API address; switch the store on / off.
  - **Online products**: tabs All / Shown / Hidden / On offer / Featured / Out of stock with counts, tick boxes for
    Show / Hide / Remove, a Shown switch per row; `?open=<id>` opens the side panel (pictures, online title and
    description, offer with a preview, featured, max per order, always available). "+ Add products" (F2) picks
    products not online yet, or a whole category.
  - **Online categories**: Shown, picture, order (↑ ↓, written as 10, 20, 30… per level), "New category".
  - **Banners**: cards in slider order (← →) with Live / Starts … / Ended / Off; `?new=1` / `?edit=<id>` editor.
  - **Store settings**: `EditorLayout`, Ctrl+S; phone and WhatsApp kept with their country code (docs/06 §17).
  - **Store API keys** (`ecommerce.keys`): Make a key (shown once, asks before closing uncopied), Edit addresses,
    Revoke; `?errors=<id>` shows the last 50 refused calls in words.
- "In stock" on the screens and in the API is one rule (`lib/store/availability.ts`).
- Tests: `tests/store-rules.test.ts`, `tests/store-api.test.ts` (through the route), `tests/store-services.test.ts`.

