# Store API v1 — developer guide

For whoever builds a shop front (website or mobile app) for a business that uses Billing & Order. The shop front is
your own repository, on your own domain; this API gives it the store's catalogue. Plan and background: docs/27.

- **Contract (source of truth):** `GET https://<app address>/api/store/v1/openapi.json` (OpenAPI 3.1, public). Generate
  your types from it, e.g. `npx openapi-typescript https://<app address>/api/store/v1/openapi.json -o src/store-api.d.ts`.
- **Base URL:** `https://<app address>/api/store/v1`
- **Status:** v1 = the catalogue (store, banners, categories, products). Customer sign-in (WhatsApp OTP), cart and
  orders come next (docs/27 phases E3–E4) and will be added to v1 without breaking what is here.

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
| 400 | `BAD_PARAMETER` (`field` names the parameter) |
| 401 | `KEY_MISSING`, `KEY_INVALID`, `KEY_REVOKED` |
| 403 | `ORIGIN_NOT_ALLOWED`, `MODULE_OFF`, `STORE_OFFLINE`, `STORE_UNAVAILABLE` |
| 404 | `NOT_FOUND` |
| 405 | `METHOD_NOT_ALLOWED` |
| 429 | `RATE_LIMITED` — wait for `Retry-After` seconds |
| 503 | `STORE_UNAVAILABLE` — try again shortly |

The last 50 refused or failed calls of a key show on its row in Online store › API keys (method, path, status, code,
origin — never bodies).

## 5. Endpoints (v1)

| Endpoint | Use |
|---|---|
| `GET /store` | name, logo, colour, notice, contact, currency, opening hours + `openNow`, delivery / pickup rules, payment options, whether stock is shown |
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
