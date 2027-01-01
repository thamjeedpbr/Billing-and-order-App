# 27 — E-commerce module and Store API (plan)

Goal: sell the business's products online — a website shop or a mobile app built by the business's own developer (we ship the API only, §5a) — with
the stock, prices, customers and orders that already live in this app. An online order lands in the normal
**Sales › Orders** list, and staff confirm it and bill it as they do a phone order.

Status: **E1 (Online store set-up), E2 (Store API catalogue), E3 back end (customer sign-in, profile, addresses) and E4 ordering with guest checkout (§7b) and E4b the customer's account (§7c) built** — see §10. Next: E4's delivery options (§7a)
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
- `ecom_customer_sessions (contact_id, token_hash, mode, key_id, channel, device, ip, created_at, last_used_at, expires_at, revoked_at)`
- `ecom_otp_requests (business_id, mode, phone_hash, code_hash, attempts, status, failed_reason, wa_message_id, ip, expires_at, used_at)`
  — in the **control database** (built 2026-11-21): Meta's delivery webhook carries only the message id, before any
  business database is known. Pruned by the daily `store_prune` job.
- `store_api_keys` in the **control database** (like `ai_connections`): `bo_pk_…` hash → business, channel, allowed
  origins, revoked

On `contacts`: `ecom_linked_at`, `ecom_last_login_at` (the badge = `ecom_linked_at is not null`) and `ecom_test`
(a customer made by a test key's sign-in; never matched by a live one). On `contact_addresses`: `source` (staff /
online), so the staff contact form no longer rewrites addresses a customer saved.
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
| `GET /orders` | the signed-in customer's own orders (not guest orders on the same number) |
| `GET /orders/{id}` | one order by its id — the order link (`/o/{id}`): status (placed → confirmed → ready → billed → delivered, or cancelled "by you" / "by the shop", never the staff's reason), items, totals; the address only to the signed-in customer who placed it |
| `POST /orders/{id}/cancel` | only while still unconfirmed (`TOO_LATE` after) |
| `GET /me/account`, `/me/bills`, `/me/bills/{id}`, `/me/payments`, `/me/statement` | signed in only: what is due, bills (online and at the counter), payments, the statement (§7c) |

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

## 5b. Our own shop front: `quikpair-erp-customer` (decided 2026-11-21, mock-up first)

> **Built 2026-11-21 (first version, not deployed):** home, categories, product, search, cart (on the device; "Send
> this order on WhatsApp" until E4), WhatsApp sign-in, account with addresses and a GPS pin, footer pages, sitemap,
> robots, manifest, icon, service worker. ERP side: the **Look & pages** card (`components/store/StoreLook.tsx`;
> `setStoreBrandImageAction` uploads the logo and icon on their own), `GET /store` gained `iconUrl`, `secondaryColor`,
> `look`, `seo`, `social`, `pages` and `country`, and `GET /pages/{slug}` is new. As built, two things differ from the
> plan below: the PWA uses SvelteKit's own service worker and a manifest route instead of `@vite-pwa/sveltekit` (the
> manifest has to be per shop at run time anyway), and the store key is a public setting rather than a secret,
> because the browser sends it for sign-in (it is publishable and tied to the key's web addresses). Checked against a
> local ERP with the demo meat & fish shop and a test key. The repo's README covers setting up and deploying a shop.

The user's own customer website + installable app, in a separate private repo
(`github.com/thamjeedpbr/quikpair-erp-customer`), built only against this API (§5a). One code base for every
business: a shop's name, logo, colours, banners, categories, products and pages come from **Online store** in the
ERP, so nothing is designed per shop in code.

- **Framework: SvelteKit** on **Cloudflare Workers** (`@sveltejs/adapter-cloudflare`). Server-rendered for search
  engines (each product at `/p/{id}-{slug}`, categories at `/c/{id}-{slug}`, `<title>` / description / Open Graph per
  page, JSON-LD `Product` + `Offer`, `sitemap.xml` and `robots.txt` built from the API), very little JavaScript per
  page, and app-like pages (cart, sign-in, account) without a second framework. Chosen over Astro (best for content
  sites, but the cart and account would be islands bolted on) and Next.js (heavier on Workers).
- **PWA** with `@vite-pwa/sveltekit`: the manifest is made per shop from `GET /store` (name, colour, app icon),
  the shell and pictures cached, pages seen before open offline, "Add to home screen" on Android and iPhone.
- **Calls:** catalogue pages load on the server (the store key as a Worker secret, answers cached at the edge for a
  minute or two); a customer's own calls (`/auth/*`, `/me…`, later cart and orders) go from the browser straight to
  the API with the public store key (CORS) and the customer token, so the per-IP sign-in limits count each customer,
  not the Worker.
- **One deployment per shop** in v1 (`STORE_API_URL`, `STORE_KEY`, the shop's domain on Cloudflare). Many shops from
  one deployment (domain → key) can come later without changing the pages.
- **ERP side it needs (new "Look & pages" card in Store settings, mock-up screen 9):** a store logo and a square app
  icon (uploaded; the business logo has no upload screen), a second colour, rounded / square, font (from a short
  list), product cards per row, the search title and description, social links, and short footer pages (About,
  Delivery & returns, Privacy, Terms). `GET /store` returns them; a `GET /pages/{slug}` endpoint serves the pages.
- **Order of work:** the shop front's catalogue, sign-in and account now (E1–E3 are in the API); cart → order after
  E4 (until then the cart lives on the phone and the button says "Ordering opens soon").
- Mock-up: `docs/mockups/shop-front.html` (phone: home, category, product, cart, sign-in, account; desktop; another
  shop's colour; the ERP card).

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
   (= "Online, to accept"), the linked customer, order type, address, delivery charge, notes. It runs as a system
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

## 7b. Guest checkout (decided 2026-11-21, part of E4)

A shop may let customers order **without the WhatsApp code**. Store settings › **Checkout**:

| Setting | Shop front |
|---|---|
| **Sign-in only** | "Sign in to order" (§6) |
| **Guest only** | no sign-in; every order asks for the phone number, name and address |
| **Both** (default) | "Sign in for faster checkout" or "Continue as guest" |

**The rule that does not move (§6.3): saved details only after a code.** Typing a number never shows anyone's name,
addresses or orders, because anyone can type anyone's number. Under the mobile field, **every** number gets the same
two ways on:

- **"Send me a code to use my saved details"** — the WhatsApp code (§6a). Once it is verified this is a normal
  sign-in: name, saved addresses and past orders appear, and checkout goes on as below.
- **"Continue without a code"** — the guest types their details, and the ERP links the order quietly:

1. **The guest types:** mobile (normalised with the business's country), name, optional email, and for delivery the
   full address: house / building / street, area, landmark, city, PIN, and a **pin** on the map ("I'm here now" or drag
   the map). The pin is required for Express and slot delivery and optional for courier; pickup needs no address.
2. **The answer is the same for every number**: no "welcome back", no name filled in. Whether the number is a customer
   is only ever known on the ERP side.
3. **Linking, on the server, inside the order's transaction:**
   - **The number matches an active customer** (the same match as §6.2): the order goes on that customer, so staff see
     one customer with all their orders. The contact's name and saved addresses **are not changed**. The typed name and
     address live only on the order ("Name given: Asha", the order's delivery address).
   - **No match:** a new customer is made with the typed name and number (not "linked": `ecom_linked_at` stays empty
     until they verify a code), with the address on the order only.
   - **Only an inactive customer matches** (the shop switched them off): the same refusal as any other order the shop
     won't take ("We can't take this order online — please call the shop"), without saying why.
4. **What a guest types is never added to the customer's saved addresses**, or the real owner of the number would see
   a stranger's address in their account. Staff can **Save to customer** from the order once they have spoken to them.
5. **Signed-in customers' order history shows only the orders they placed signed in.** Guest orders on the same number
   aren't listed there (they may hold someone else's address); staff see them all.

**Every order confirms where it goes.** At checkout the delivery box shows one address, with **Change**:
- **Signed in (or verified with a code):** the customer's addresses come in two kinds.
  - **Saved by the shop** (staff made it on the customer, `source = staff`). It is shown with a "Saved by the shop"
    mark and **is never changed or removed from the shop front** (the API answers `ADDRESS_LOCKED`, as built in E3).
    The shop's **default address stays the default**: it is chosen first at checkout whenever there is one. (Change in E4: today `/me/addresses`
    lists the customer's own first and marks only those as default; it will list the shop's default first.)
  - **Added online** — the customer can add as many as they like (Home, Office, Mum's…), each with a pin, and edit or
    remove their own. If the shop has no address on file, the customer's own default is chosen first.
  - The customer picks one for **every order** ("Deliver here"), so a stale default can't slip through. Picking
    another one does not change the default. **Add an address** at checkout saves it to their account.
- **Guest:** the address they typed, shown back with its pin before "Place order". The shop front may remember it **on
  that phone only** (localStorage, "Remember on this phone"), never on the server.

**Following a guest order:** `POST /orders` answers with the order's id, which is its link (`/o/{id}`, the
document's `public_id`, a random secret like the statement links). It opens the order's status, items and total,
without the address. It is shown after ordering and
later sent on WhatsApp (E5).

**Abuse** (no code proves the number): every online order is already confirmed by staff (§7), so a fake order costs a
call, not a trip. On top of that there are limits per phone (3 guest orders an hour), per connection (10 a day) and
per store (a daily cap, setting). Staff get **Block this number** on the order, which adds the number to the store's blocked list
(`settings.ecommerce.blockedPhones`, Store settings › Checkout, with Unblock): that number can't order or sign in
(`ORDER_REFUSED` / `CUSTOMER_BLOCKED`); the customer record itself is untouched. A shop that sees abuse switches to Sign-in only.

**API** (with E4's `/cart/quote` and `/orders`): send either `Authorization: Bearer <customer token>` or a `guest`
object `{ phone, name, email?, address? }` (the address with `latitude` / `longitude`). New error codes:
`GUEST_CHECKOUT_OFF` (the shop is Sign-in only), `SIGN_IN_OFF` (Guest only: `/auth/*` answers this),
`ORDER_LIMIT`, `ORDER_REFUSED`, `PIN_REQUIRED`. `GET /store` gains `checkout: { mode: "signin" | "guest" | "both", guestPin }`,
and `GET /orders/{id}` serves the order link.

**Staff side:** the order shows a **Guest** badge ("not verified by a code"), the name given when it differs from the
customer's, the address "from this order" with **Save to customer**, and **Block this number**.

**Data** (as built, no migration): `settings.ecommerce.checkout` / `guestPin` / `guestDailyLimit` / `blockedPhones`;
on the order `meta.online` (`guest`, `phone`, `name`, `email`, `channel`, `test`, `payment`, a hash of the IP,
`cancelledBy`), the delivery address snapshot in `delivery_address` (lines + `lat` / `lng`), and `public_id` as the link.

Mock-up: `docs/mockups/guest-checkout.html`.

## 7c. The customer's account: bills, dues, payments, statement (decided and built 2026-11-21)

A regular customer who signs in with the WhatsApp code sees their whole account with the shop. **Only after the code**:
a guest, and anyone holding an order link, sees that one order's status, items and total, and a "Send me a code"
box — never bills, dues, payments or other orders (as §7b).

| Tab | What | From |
|---|---|---|
| **To pay** card (top of the account) | what they owe the shop now, how many bills are open, the oldest, the last payment; **Pay by UPI**, **See bills** | `customerBalanceSql` (= the statement's closing balance) |
| **Orders** | online orders placed signed in; a billed one shows its bill number and what is still due on it | `documents` `source = 'web'`; the bill via the order's `parent_id` |
| An order | status; once billed: ordered (about) vs billed (weighed), paid, still to pay, **View bill** | as above |
| **Bills** | every final bill and return on the customer — online and at the counter — with Paid / Part paid / ₹ due; filter "To pay" | `documents` `sale` / `sale_return`, `status = 'final'`, `paid_total` |
| A bill | lines, round-off, total, tax included, payments on it; **Pay by UPI**, **Download the bill (PDF)** (opens the shop's printable bill `/i/{publicId}`) | `documents` + `payment_allocations` |
| **Payments** | money received (method, reference, which bill) and paid back | `payments` + `payment_allocations` |
| **Statement** | This month / Last 3 months / This year / dates: opening, bills, payments, running balance, closing; **Print or save as PDF** from the shop front (no statement link is made) | `contactLedger` (ledger.ts), the same as Customers › Statement |

Rules:
- The customer is the contact the code linked (§6); test keys see test customers only, so a test shop never shows a
  real customer's money.
- Never shown: drafts and quotations, staff notes, cancel reasons, costs and margins, the credit limit, other
  contacts. Dates in the business's time zone; amounts as strings with the currency's decimals.
- **Pay by UPI** opens the customer's UPI app (`upi://pay`) with the shop's UPI ID (`publicUpi`), the amount and the
  bill number as the note. It marks nothing paid: staff record the payment when it arrives, as today. Payments that
  settle themselves come with the gateway (E5).
- An advance the shop holds shows as a negative balance on the statement; "₹ 300 with the shop" on the account only
  when the shop turns that on.
- Store settings › **Customer account** card: Bills and what's due · Payments and statement · Pay by UPI (on by
  default; Pay by UPI only when the shop has a UPI ID) · Show the advance (off). Off → the API answers `404` for those
  endpoints and `GET /store` says which are on (`account: { bills, statement, payByUpi, showAdvance }`). Stored as
  `settings.ecommerce.accountBills` / `accountStatement` / `accountUpi` / `accountAdvance`.

API (signed in only, `Authorization: Bearer`): `GET /me/account` (the To pay card), `GET /me/bills?status=due&page=`,
`GET /me/bills/{id}` (the bill's `publicId` as id, with `printUrl` and `payByUpi`), `GET /me/payments?page=`,
`GET /me/statement?from=&to=&page=` (rows + opening / closing / billed / paid; 100 rows a page, page 1 = the latest, `hasMore` = older ones). `GET /orders` and `GET /orders/{id}` gain `bill`
(`{ id, number, total, paid, due }`) for the signed-in owner only. No migration.

Mock-up: `docs/mockups/customer-account.html`.

## 7d. Online payment with Razorpay (decided and built 2026-11-21)

A shop connects **its own Razorpay account**; only then does the shop front offer **Pay online** (UPI, cards,
netbanking, wallets). The money goes straight to the shop's Razorpay account — we never hold it. Without a connected
account the shop front shows what it does today (cash on delivery / pay at pickup, the UPI link).

**Connecting (ERP › Online store › Payments, permission `ecommerce.payments`):**
- Key ID, Key secret and Webhook secret from the shop's Razorpay dashboard, **Test** or **Live** (a test store key
  only ever uses the test Razorpay keys). The secrets are stored encrypted (`lib/db/secret-box.ts`, as the shop's own
  WhatsApp token already is), shown afterwards only as `••••4f2a` with **Replace**; they never reach a browser or a PC.
- **Check the keys** calls Razorpay once (a read of recent payments) and says "The keys work" or what Razorpay said;
  saving new keys checks them too. Razorpay has no API for the account's name, so none is shown.
- The webhook address to paste into Razorpay is shown with a Copy button (`/api/store/razorpay/<business token>`).
- Switches: **Pay online at checkout** · **Pay bills online** (the account's bills and To pay card) · **Only online
  payment** (no cash on delivery). Fees are the shop's (no convenience fee in v1).

**At checkout:**
1. The review screen lists the shop's payment ways: Pay online · Cash on delivery / Pay at pickup.
2. **Place order** with Pay online (`payment: "online"`; without `payment`, in person when the store takes it, else
   online): `POST /orders` makes the draft order as today plus a Razorpay order for the server's own total
   (`meta.online.payment = "online"`, `paymentStatus = "pending"`) and answers the order with
   `pay: { provider, keyId, orderId, amount (paise), currency, name, description, prefill }`. If Razorpay doesn't
   answer, the order is still placed and `payError` says why.
3. The shop front opens Razorpay's own payment window (checkout.js) with `pay`. On success it sends `POST /pay/verify`
   `{ razorpayOrderId, razorpayPaymentId, razorpaySignature }`; the server checks the signature (HMAC with the key
   secret), asks Razorpay for the payment (capturing it if only authorized), records it and answers
   `{ status, purpose, amount, orderId | billId }`. The **webhook** (`payment.authorized`, `payment.captured`,
   `payment.failed`, `refund.processed`, `refund.failed`), checked with the webhook secret, records it too if the
   phone lost the connection — whichever comes first, once (`ecom_online_payments`, one row per Razorpay order, locked
   while recording).
4. Not paid (closed the window, declined) → the order stays "to confirm" with **Payment not done**, for as long as it
   is open (no time limit). The order page offers **Try again** (`POST /orders/{id}/pay`, the same Razorpay order
   for a day) and **Pay on delivery / at the shop instead** (`POST /orders/{id}/pay-in-person`, hidden when the store
   takes online payment only). Staff see Payment pending / not done, and may confirm it anyway.
- The payment is an advance on the order (`payments`, method "Razorpay", allocated to the order); when the order is
  billed it settles the bill like any advance. Weighed items: the customer pays the server's total ("about"); at
  billing a shortfall is collected on delivery; extra is refunded automatically or kept as an advance, as the shop's **When the bill is less** switch says (default Refund) — the bill shows which.

**Paying bills (signed in, §7c):** the bill page and the To pay card get **Pay online** (`POST /me/bills/{id}/pay`,
`POST /me/account/pay` for the whole amount due → a Razorpay order → the same window and check). The payment is
allocated to that bill (or the oldest bills first) and shows in Payments at once — unlike the UPI link, nothing waits
for staff.

**Staff side:** the online order card shows **Paid online ₹642 · UPI · 9:42 am** with the Razorpay reference and each
refund's state (or Payment pending / not done). **Refund…** (permission `ecommerce.refund`, full or part, a reason)
records the refund and asks Razorpay at once (a `razorpay_refund` job retries if Razorpay doesn't answer; refused for
good, the refund is taken back off the books and the card says why). Cancelling a paid order refunds what is left
automatically — the customer's Cancel on the shop front, and staff's **Cancel and refund ₹X** (needs
`ecommerce.refund`). Online payments are in the day book under the Razorpay method; Razorpay's settlement to the
bank is a normal transfer entry later (v1: by hand).

**The QR menu** (docs/41) takes payments with the same account, books and refunds, by its own switch. Money of the shared
"Walk-in customer" that no order or bill took is always refunded, never kept as an advance.

**Data (migration 0045):** `ecom_payment_accounts` (business database, local-only, not synced: provider, mode, key id,
sealed secrets with their last four, webhook token, checked at / error, the switches, **When the bill is less**) and
`ecom_online_payments` (local-only: purpose order / bill / account, the Razorpay order and payment, amount, status,
the `payments` row it made, its refunds). Payments use the existing `payments` / `payment_allocations` with the
"Razorpay" payment method and account made on first connect (`reference_no = pay_…`).

## 7e. Server settings from the ERP, not the deploy (decided and built 2026-11-21)

Settings that are now Worker secrets move to screens:
- **Super admin › Integrations** (platform-wide): the WhatsApp sign-in number (phone number id, token, template,
  language, with **Send a test code**), the WhatsApp app secret and verify token for the delivery webhook, and later
  the platform's own Razorpay account for subscriptions (docs/19 L4). Stored in the control-database table
  `platform_settings` (key → value, secrets sealed, shown by their last four; `lib/platform-settings.ts`), read per
  request. Each row shows where its value comes from (Set here / From the server / Not set); the Worker secret stays
  the fallback, so nothing breaks before an admin fills the screen. *Built 2026-11-21.* Firebase, for messages to the
  Android app, is there too (docs/23 §New orders with the app closed, 2027-01-01).
- The map routing server (`NEXT_PUBLIC_OSRM_URL`) stays a build setting: it is read in the browser bundle, which is
  built before any database can be asked.
- **Each business** keeps its own integrations in its own screens (Razorpay above; its WhatsApp number is already in
  Settings › WhatsApp).
- **Stays in the server** (needed before the database can be read, or protects everything else): database addresses,
  Supabase keys, `DB_CRED_KEY` (the key that seals the others), the licence signing key, `APP_SECRET`, `CRON_SECRET`,
  `JOB_RUNNER_SECRET`, `APP_URL`.

## 7f. Permissions for each Online store option (decided and built 2026-11-21)

Today: `ecommerce.view`, `ecommerce.manage` (everything) and `ecommerce.keys`. Split `manage` so a role gets only what
it needs:

| Key | Lets them |
|---|---|
| `ecommerce.view` | open the Online store screens (read only) |
| `ecommerce.settings` | Store settings: shop, hours, delivery, pickup, look & pages |
| `ecommerce.catalog` | which products and categories are online, titles, pictures, offers |
| `ecommerce.banners` | banners |
| `ecommerce.checkout` | the Checkout and Customer account cards; unblock numbers |
| `ecommerce.block_number` | Block this number on an online order |
| `ecommerce.payments` ⚠ | connect / change Razorpay, the payment switches |
| `ecommerce.refund` ⚠ | refund an online payment |
| `ecommerce.keys` ⚠ | Store API keys (as today) |

Confirming and billing online orders stay on the sales-order permissions; Save to customer stays
`contact.customer.update`. ⚠ = dangerous: not in the Manager template. A one-off data step gives every role that has
`ecommerce.manage` today the new non-dangerous keys, so no one loses access; `manage` is then retired. Each card and
button hides (or is read-only) without its key, and every action checks it on the server.

Mock-up: `docs/mockups/razorpay-and-permissions.html`.

## 8. Phases

| Phase | What | Done when |
|---|---|---|
| **E1** | Module, permissions, Store settings, Categories / Products listings with offer price, Banners; tables + sync lists | an admin can set up the store; listings sync to PCs |
| **E2** | Store API read side: test / live keys, CORS, rate limit, `/store`, `/banners`, `/categories`, `/products`; OpenAPI file + developer guide (§5a); API keys screen | a test page lists the catalogue with the right prices and stock |
| **E3** | WhatsApp OTP sign-in (§6a), phone linking, customer sessions, addresses, Online badge / filter / fields on customers — *back end built 2026-11-21* | a known customer signs in by phone and is linked; a new one is created |
| **E4** | Delivery options (§7a: Express, slots with caps, courier, pickup; per-product methods and prep time; Pause Express; slot sheet), then `/cart/quote`, `/orders` (signed in or as a guest, §7b; the address confirmed on every order), status, order link, cancel; Online badge, filter, chime and "To confirm" on Sales › Orders | an order placed from the API with a slot is confirmed and billed on a hybrid PC; a full slot refuses the next order |
| **E4b** | The customer's account (§7c): To pay card, Orders → bills, Bills, Payments, Statement with PDF, Pay by UPI; the Customer account settings card | a signed-in customer sees the same balance as Customers › Statement; a guest sees one order only |
| **E5a** | Permissions per option (§7f), server settings from the ERP (§7e), Razorpay online payment at checkout and for bills with refunds (§7d) — *built 2026-11-21* | a customer pays online and the order shows Paid; a refund reaches Razorpay; a role without `ecommerce.payments` can't see the keys |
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
6. ~~**Guest checkout**~~ — **decided 2026-11-21:** a shop chooses Sign-in only / Guest only / Both. A guest always
   types their details, the ERP links the order to the customer with that number quietly, and nothing typed by a
   guest changes the customer's record or saved addresses. Saved details (name, addresses, orders) show only after
   the WhatsApp code; the shop's own default address is never changed online (§7b).
7. **Delivery options** (§7a) — planned 2026-11-21; open: Express cap per 15 min on by default or off, how far ahead
   slots can be booked by default (proposed: today + 2 days), courier charge by weight in v1 or flat only.

## 10. As built (2026-11-21)

**E5a — Permissions per option, server settings, Razorpay (§7d–7f): built** (mock-up
`docs/mockups/razorpay-and-permissions.html`).
- Permissions: `ecommerce.manage` split into `settings`, `catalog`, `banners`, `checkout`, `block_number`; new
  dangerous `payments` and `refund` (not in Manager). `PERMISSION_SPLITS` in `lib/auth/permissions.ts`;
  `seedPermissionRegistry` gives each role / user override that had `manage` the new keys, then drops `manage`.
  Store settings saves only the cards the role may change (the rest keep their stored values).
- Super admin › **Integrations** (`/admin/integrations`): `platform_settings`, read by `platformSettings()` with the
  Worker secret as fallback; the WhatsApp OTP sender and the WhatsApp webhook read it.
- Online store › **Online payments** (`/store/payments`): Test / Live keys, the webhook address, the switches, When the
  bill is less; read-only status without `ecommerce.payments`.
- Store API: `POST /orders` → `pay`, `POST /orders/{id}/pay`, `/orders/{id}/pay-in-person`, `/me/bills/{id}/pay`,
  `/me/account/pay`, `/pay/verify`; `GET /store` → `payments.online`, `account.payOnline`; orders → `paymentStatus`,
  `paidOnline`, `canPay`; bills and the account → `payOnline`. Webhook `/api/store/razorpay/{business}.{token}`.
  Services: `lib/razorpay.ts` (REST + signatures), `lib/services/online-pay.ts` (recording, refunds, the job),
  `lib/store/pay.ts`.
- Billing a paid order for less: the extra is refunded through Razorpay, or kept as the customer's advance (the
  switch). Cancelling refunds what is left.
- Shop front: the payment choice at checkout (Pay ₹X, checkout.js), Payment not done / Try again / Pay in person
  instead, Paid online on the order, Pay online on the To pay card and each bill (`src/lib/razorpay.ts`).
- Tests: `tests/store-pay.test.ts` (a fake Razorpay answers `fetch`).
- Not tried against Razorpay itself yet: needs the shop's own Test keys.

**Online orders in the shop's screens, and categories with products (mock-up `docs/mockups/online-orders-in-sales.html`): built.**
- Sales orders: an **Online** tag after the number (blue row edge; delivery / pickup · guest / signed in under the
  date), **From: All / Online / In shop** (`from` in the address), an **Online, to accept** tile (count, oldest,
  how many paid online; only with the module), and the payment column says Paid online ₹X · UPI / Online · not paid /
  Cash on delivery. The POS pending-orders list shows the tag too (online orders reach it once confirmed).
- Adding products online switches their categories (and parent categories) on in Online categories; one the shop
  had hidden stays hidden and the message names it (`categoriesOn` / `categoriesHidden`).

**E4b — The customer's account (§7c): built** (mock-up `docs/mockups/customer-account.html`).
- Endpoints (`lib/store/account.ts`), signed in only: `GET /me/account` (to pay = `customerBalanceSql` clamped at 0,
  the advance when shown, open bills, the oldest, the last payment, a `upi://pay` link), `GET /me/bills`
  (`status=due`, 20 a page; final `sale` / `sale_return`, with the online order a bill came from), `GET /me/bills/{id}`
  (lines, discount, delivery, round-off, tax included, payments, `printUrl` = `/i/{publicId}`), `GET /me/payments`
  (received / paid back / change, which bills; payments that settled an expense left out, as on the statement),
  `GET /me/statement` (`contactLedger`; journal rows as "adjustment" without their narration). Notes, cancel
  reasons, costs and the credit limit are never sent.
- `GET /orders` / `GET /orders/{id}`: `bill` for the signed-in owner (the order's `parent_id`); the order list shows
  "Cancelled by you / by the shop" too.
- Pay by UPI: the first open payment account with a UPI ID (`publicUpi`), INR only, the bill number as the note.
- ERP: Store settings › **Customer account** card (Bills and what's due · Payments and statement · Pay by UPI ·
  Show the advance you hold); `GET /store` → `account`.
- Shop front: the To pay card and the Bills / Payments / Statement tabs on `/account` (the tab in the address),
  `/account/bills/{id}`, the bill on `/o/{id}` for its owner, "Send me a code" there for everyone else; the
  statement prints as a clean page.
- Tests: `tests/store-account.test.ts`.

**E4 — Ordering with guest checkout (§7b): built; delivery options (§7a) not yet.**
- Endpoints (`lib/store/orders.ts`, pure rules in `lib/store/order-rules.ts`): `POST /cart/quote`, `POST /orders`
  (`Idempotency-Key` header → `clientKey` `web:<key>:<idempotency key>`), `GET /orders`, `GET /orders/{id}`,
  `POST /orders/{id}/cancel`; in the OpenAPI file.
- The cart is priced again on the server (`computeLine` / `computeTotals`, tax-inclusive, offers today); a line that
  changed answers `CART_CHANGED` with the line as `field`; minimum order `MIN_ORDER`; delivery charge / free above.
  Payment: cash on delivery or pay at pickup.
- The order is a draft `sales_order`, `source = 'web'`, made by the business's first active user, the location told
  after the transaction. Staff confirm it as any order ("Online, to accept", **Accept**).
- Guests: `guest { phone, name, email?, address? }`, the pin required for delivery unless `guestPin` is off; linked
  quietly to the active customer with that number (advisory lock), else a new customer; an inactive one or a blocked
  number → `ORDER_REFUSED`. Nothing a guest types changes the customer. Limits: 3 an hour per number, 10 a day per
  connection, the store's daily cap (`guestDailyLimit`, 50), test and live counted apart.
- Signed in: `addressId` from `/me/addresses`, listed the shop's default first (then the shop's others, then the
  customer's own); `/auth/*` answers `SIGN_IN_OFF` on a Guest-only store.
- ERP: Store settings › **Checkout** card (mode, guest daily limit, pin, blocked numbers with Unblock); the sales
  order shows an **Online order** card (Guest / Signed in with a code / Test, payment, the number and name given,
  "Deliver to" with the pin, **Save to customer**, **Block this number**) and the customer's note.
- Shop front: `/checkout` (who → details with "I'm here now" pin → review with the server's quote → Place order),
  `/o/{id}`, the account's Orders tab.
- Tests: `tests/store-orders.test.ts`.

**E3 — Customer sign-in: back end done; the staff screens (Online badge, filter, fields) wait for their mock-up.**
- Migration 0044: `ecom_customer_sessions` (business database, local-only), `ecom_otp_requests` (control database:
  `LOCAL_TABLES`, the sync SQL's local list, `tenant-move`'s control-only list), `contacts.ecom_linked_at` /
  `ecom_last_login_at` / `ecom_test`, `contact_addresses.source`.
- Endpoints (`lib/store/customers.ts`, rules in `lib/store/signin.ts`): `POST /auth/otp`, `/auth/verify`,
  `/auth/logout`, `GET` / `PATCH /me`, `GET` / `POST /me/addresses`, `PATCH` / `DELETE /me/addresses/{id}`; in the
  OpenAPI file with their error codes; developer guide §7.
- Codes: 6 digits, hashed with the number, 5 minutes, 5 tries (counted atomically), one per number per 30 s, 3 per
  number per 15 minutes, 10 per IP per hour, a daily cap per business (300 unless `settings.ecommerce.otpDailyLimit`);
  limits per key mode, so a test key can't hold up a real customer's codes. `/auth/otp` answers the same for every
  number.
- WhatsApp (`lib/store/otp-sender.ts`): the platform number's authentication template (body + copy-code button)
  through the existing `sendTemplate` (services/whatsapp.ts); Worker secrets `WHATSAPP_OTP_PHONE_NUMBER_ID`,
  `WHATSAPP_OTP_TOKEN`, `WHATSAPP_OTP_TEMPLATE` (default `verification_code`), `WHATSAPP_OTP_LANGUAGE` (default `en`).
  Not set → live keys get `503 OTP_UNAVAILABLE`. Delivery webhook `/api/store/whatsapp/webhook` (GET checks
  `WHATSAPP_VERIFY_TOKEN`; POST signed with `WHATSAPP_APP_SECRET`) marks undeliverable codes, so the API answers
  `NOT_ON_WHATSAPP` and doesn't try that number again for an hour.
- Linking (after the code is right, never before): active customers / both with that mobile (E.164, or a digits-only
  number saved before 0037), never the walk-in; several → the one already linked, then the latest bill, then the
  newest; only inactive ones → `403 CUSTOMER_BLOCKED`; none → `422 NAME_REQUIRED`, then a new customer (`CU…` code,
  audit `created_online`). An advisory lock per number stops two first sign-ins making two customers.
- Test keys: the code comes back as `testCode`, nothing is sent; their sign-ins find or make **test customers**
  (`ecom_test`), never the shop's real ones, and test customers are left out of Possible duplicates. A token works only
  with keys of its own mode and business.
- Tokens `bo_ct_…` (SHA-256 stored), 90 days from the last use (touched at most hourly), 10 devices per customer.
  `/me` shows name, phone, email, online since — never dues, credit, wallet or notes. A business customer's name stays
  the shop's (`409 NAME_LOCKED`).
- Addresses: the customer's own (`source = online`, 10 at most, one default, pin = both coordinates or neither) and the
  shop's (read-only, `fromShop`). The contact form now rewrites only its own billing / shipping rows.
- Daily `store_prune` job (control database and each own database): codes older than 7 days, sessions signed out or
  expired over 30 days ago.
- Tests: `tests/store-customers.test.ts` (through the route, WhatsApp stubbed), `tests/store-signin.test.ts`.
- **Setup outside the code** (§6a): Meta Business verified, the platform WhatsApp number, the authentication template
  approved, a system-user token, the webhook subscribed to `messages` → the secrets above.
- **Not yet:** the Online badge / "Online customers" filter / Online since · Last online order · Online orders on the
  customer page, and the codes-sent count on the Overview (mock-up first).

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

