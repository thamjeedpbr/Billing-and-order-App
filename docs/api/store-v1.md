# Store API v1 — developer guide

For whoever builds a shop front (website or mobile app) for a business that uses Billing & Order. The shop front is
your own repository, on your own domain; this API gives it the store's catalogue and signs its customers in. Plan and
background: docs/27.

- **Contract (source of truth):** `GET https://<app address>/api/store/v1/openapi.json` (OpenAPI 3.1, public). Generate
  your types from it, e.g. `npx openapi-typescript https://<app address>/api/store/v1/openapi.json -o src/store-api.d.ts`.
- **Base URL:** `https://<app address>/api/store/v1`
- **Status:** v1 = the catalogue (store, banners, categories, products) and customers (sign-in by a WhatsApp code,
  profile, addresses — §7). Cart and orders come next (docs/27 phase E4) and will be added to v1 without breaking
  what is here.

## 1. Get a key

The business (or you, with their login) opens **Online store › API keys** and makes a key per shop front:

| | Test key `bo_pk_test_…` | Live key `bo_pk_live_…` |
|---|---|---|
| Works while the store is switched off | yes | no — `403 STORE_OFFLINE` |
| Browser addresses | the listed ones **and any `http://localhost` port** | only the listed ones, `https://` |
| Use for | building and testing | the real shop |

The key is shown **once** — copy it then. It is not a secret: it ships inside your front end, so anyone can read it.
It only reads the public catalogue. A key can be revoked at any time (`401 KEY_REVOKED`); make a new one.

## 2. Calling it

Every call sends the key in a header:

```bash
curl -s https://<app address>/api/store/v1/products?pageSize=5 -H "X-Store-Key: bo_pk_test_…"
```

```ts
const res = await fetch(`${BASE}/products?category=12&page=1`, { headers: { "X-Store-Key": STORE_KEY } });
const body = await res.json();
if (!res.ok) throw new Error(body.error.code); // see §4
```

Do not send cookies (`credentials: "omit"`, the default for cross-site `fetch`).

## 3. CORS — calling from a browser

Browsers only let your site read the answers if your site's address is on the key's **Allowed web addresses**
(Online store › API keys › the key). Add every address your site is served from, exactly as the browser shows it:
`https://shop.example.com`, `https://www.example.com`, a staging address… (up to 10 per key; no paths, no `*`).
Changes take effect on the next call.

- From an address not on the list, every call answers `403 ORIGIN_NOT_ALLOWED` (readable by your page, so you see why).
- Preflight (`OPTIONS`) is answered for any address; the check happens on the real call, before anything runs.
- Allowed request headers: `X-Store-Key`, `Authorization`, `Content-Type`, `Idempotency-Key`.
- Mobile apps send no `Origin`, so none of this applies to them — give their key no web addresses.

## 4. Errors

Always `{ "error": { "code": "…", "message": "…", "field": "…"? } }`. Switch on `code`, never on `message` (it is
English, for you, and may change). Codes are listed in the OpenAPI file (`components.schemas.Error`):

| Status | Codes |
|---|---|
| 400 | `BAD_PARAMETER` (`field` names the parameter), `BAD_BODY`, `BAD_FIELD` (`field` names it), `PHONE_INVALID`, `OTP_INVALID`, `OTP_EXPIRED` |
| 401 | `KEY_MISSING`, `KEY_INVALID`, `KEY_REVOKED`, `SIGN_IN_REQUIRED`, `SESSION_INVALID` (sign the customer in again) |
| 403 | `ORIGIN_NOT_ALLOWED`, `MODULE_OFF`, `STORE_OFFLINE`, `STORE_UNAVAILABLE`, `CUSTOMER_BLOCKED` |
| 404 | `NOT_FOUND` |
| 405 | `METHOD_NOT_ALLOWED` |
| 409 | `NAME_LOCKED`, `ADDRESS_LOCKED`, `ADDRESS_LIMIT` |
| 422 | `NAME_REQUIRED`, `NOT_ON_WHATSAPP` |
| 429 | `RATE_LIMITED` — wait for `Retry-After` seconds; `OTP_TOO_SOON`, `OTP_LIMIT` |
| 502 | `OTP_SEND_FAILED` — WhatsApp didn't take the message; try again in a minute |
| 503 | `STORE_UNAVAILABLE` — try again shortly; `OTP_UNAVAILABLE` — WhatsApp sign-in isn't set up on the server (use a test key) |

The last 50 refused or failed calls of a key show on its row in Online store › API keys (method, path, status, code,
origin — never bodies).

## 5. Endpoints (v1)

| Endpoint | Use |
|---|---|
| `GET /store` | name, logo + `iconUrl` (square app icon), colours, `look` (corners, font, cards), `seo` (title, description), `social` links, `pages` (the footer pages that have text), notice, contact, currency, `country` (code + dialling code), opening hours + `openNow`, delivery / pickup rules, payment options, whether stock is shown |
| `GET /pages/{slug}` | a footer page: `about`, `delivery`, `privacy` or `terms` → `{ slug, title, text, format: "simple" }`; only the ones listed in `GET /store` → `pages` exist. `text` uses simple formatting — a line starting with `## ` is a heading, `- ` a list item, `[text](https://…)` a link, a blank line a new paragraph. Show it as text, never as HTML |
| `GET /banners` | the sliders live today, in order; `link` → a category, a product or a URL |
| `GET /categories` | the categories shown online, as a tree, with `productCount` |
| `GET /products` | `q`, `category`, `featured=1`, `inStock=1`, `sort` (default · name · price_asc · price_desc · newest), `page`, `pageSize` (≤ 50) → `{ items, page, pageSize, total, hasMore }` |
| `GET /products/{id}` | one product with `description` and `variations` (each with its own price, offer price and stock) |

### Money, prices and offers
- Amounts are **strings** with the store's decimals (`"120.00"`) — parse them with a decimal library, not floats.
  `GET /store` gives `currency.symbol`, `decimals` and `placement`.
- Prices include tax. `price` is the lowest price of the product's variations; when `maxPrice` is set, show
  "from ₹120".
- `offerPrice` is set while an offer is live today (the business's time zone); show `price` struck through. It is
  already worked out — never compute offers yourself. `offerEndsOn` is its last day (null = no end).
- The server re-prices every cart when orders arrive (E4), so a stale page can't sell at an old price.

### Stock
- `inStock` is `true` / `false`, or `null` when the business chose not to show stock. You never get quantities.
- It reflects the shop that takes online orders, a few seconds behind the counters (their sales sync up within ~3 s;
  longer if the shop PC is offline). Staff confirm every order, so treat it as a guide.
- `maxQty` (when set) is the most a customer may order of that product at once.

### Images
- Every `imageUrl` / `images[]` is an absolute, public, permanent URL (`…/api/store/v1/images/…`), cached for a year —
  a changed picture gets a new URL. Use them in `<img>` as they are (no key needed). One size; resize on your side.
- `images[0]` is the main picture.

### Ids
- Category and product `id`s are stable for the store. Use them in your URLs (`/p/{id}-{slug}`), not the titles.

## 6. Limits
- About 300 calls a minute per IP and 1,200 per key (per server instance). Cache `GET /store`, `/banners` and
  `/categories` for a few minutes on your side.
- `pageSize` at most 50.
- Sign-in codes: one per number every 30 s, 3 per number per 15 minutes, 10 per connection (IP) per hour, and a daily
  cap per store. Call `/auth/otp` from the customer's own device (browser or app), not through your server: from a
  server every customer shares its IP and the hourly limit is reached quickly.

## 7. Customers: sign-in, profile, addresses

A customer signs in with their mobile number and a 6-digit code sent **on WhatsApp**. There is no password and no
SMS. The number is matched to the shop's own customer with that mobile — so someone who has bought at the counter
sees their name straight away — or a new customer is made.

```
POST /auth/otp     { "phone": "98765 43210" }
→ 200 { "sent": true, "sentTo": "+91 ••••••3210", "channel": "whatsapp", "codeLength": 6, "expiresIn": 300, "resendIn": 30 }

POST /auth/verify  { "phone": "98765 43210", "code": "482913" }
→ 200 { "token": "bo_ct_…", "expiresAt": "…", "isNew": false, "customer": { "name": "Asha Menon", "phone": "+919876543210", "email": null, "onlineSince": "…" } }
→ 422 NAME_REQUIRED   a number new to the store: ask for the name, then send the same code again with "name": "…"
```

- Type the number as the customer does; without a country code it is the store's country. `sentTo` is masked for
  showing ("We sent a code to +91 ••••••3210 on WhatsApp").
- `/auth/otp` answers the same for every number: nothing about a customer is shown until the code is right.
- Wrong code → `400 OTP_INVALID` (the message says how many tries are left); after 5, or after 5 minutes, or once
  used → `OTP_EXPIRED`: ask for a new code. Show a "Send again" button after `resendIn` seconds.
- `422 NOT_ON_WHATSAPP`: the number has no WhatsApp. Tell the customer to call the shop to order (no SMS in v1).
- `403 CUSTOMER_BLOCKED`: the shop switched this customer off.
- **Test keys** send nothing: the answer carries `"sent": false, "testCode": "482913"`. They also never see the shop's
  real customers — a test sign-in makes or finds a *test* customer for that number, so you can try every path
  (new / known / addresses) without WhatsApp costs or touching real records.

**The token.** Keep `token` on the device (secure storage in an app, `localStorage` on a website) and send it on the
customer's calls:

```ts
fetch(`${BASE}/me`, { headers: { "X-Store-Key": STORE_KEY, Authorization: `Bearer ${token}` } });
```

It works for 90 days after its last use, only with keys of the same mode (a test token with test keys), and only for
this store. `401 SESSION_INVALID` = signed out (by `POST /auth/logout`, after 90 days unused, on a newer device beyond
10, or the shop removed the customer): forget the token and sign in again. `401 SIGN_IN_REQUIRED` = no token sent.

| Endpoint | Use |
|---|---|
| `POST /auth/logout` | sign this device out |
| `GET /me` | `{ name, phone, email, onlineSince }` — never dues, credit or the shop's notes |
| `PATCH /me` | `{ "name"?, "email"? }` (`email: null` clears it). A business customer's name is the shop's: `409 NAME_LOCKED` |
| `GET /me/addresses` | the customer's own addresses first (the default on top), then any the shop saved (`fromShop: true`, read-only) |
| `POST /me/addresses` | `{ label?, line1, line2?, landmark?, city?, state?, zipCode?, latitude?, longitude?, isDefault? }` — 10 at most (`409 ADDRESS_LIMIT`); the first is the default |
| `PATCH /me/addresses/{id}` | only the fields sent change; `isDefault: true` moves the default here |
| `DELETE /me/addresses/{id}` | removes it; if it was the default, the newest one left takes over |

- **The pin matters.** `latitude` + `longitude` (both or neither) is where the rider goes. Send the phone's GPS or a
  pin the customer drops on a map, not a geocoded guess. `null` for both removes the pin.
- An address the shop saved (`fromShop: true`) can't be changed here (`409 ADDRESS_LOCKED`); the customer adds their
  own instead.
