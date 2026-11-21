/**
 * docs/27 §5a — the Store API's contract (OpenAPI 3.1), served at `/api/store/v1/openapi.json`. The shop-front repo
 * generates its types from it. Every path here is a route in lib/store/routes.ts and back (tests/store-api.test.ts).
 * Pure data: safe at module scope.
 */

const ref = (name: string) => ({ $ref: `#/components/schemas/${name}` });
const money = { type: "string", pattern: "^\\d+(\\.\\d+)?$", description: "An amount with the store's currency decimals, e.g. \"120.00\". Never a float.", examples: ["120.00"] };
const nullable = (schema: Record<string, unknown>) => ({ anyOf: [schema, { type: "null" }] });
const errors = (...codes: number[]) => Object.fromEntries(codes.map((c) => [String(c), { $ref: `#/components/responses/E${c}` }]));
const ok = (schema: string, description: string, more: number[] = []) => ({ 200: { description, content: { "application/json": { schema: ref(schema) } } }, ...errors(400, 401, 403, 404, ...more, 429, 503) });
const body = (schema: string) => ({ required: true, content: { "application/json": { schema: ref(schema) } } });
/** endpoints for the signed-in customer: the store key and the customer's token */
const signedIn = [{ storeKey: [], customerToken: [] }];
const idParam = [{ name: "id", in: "path", required: true, schema: { type: "integer", minimum: 1 } }];

export const ERROR_CODES: Record<string, string> = {
  KEY_MISSING: "No X-Store-Key header.",
  KEY_INVALID: "Not a store key, or an unknown one.",
  KEY_REVOKED: "The key was revoked in Online store › API keys.",
  ORIGIN_NOT_ALLOWED: "The browser's Origin isn't on the key's allowed web addresses.",
  MODULE_OFF: "The business has the Online store module switched off.",
  STORE_OFFLINE: "The store is switched off (live keys only; test keys keep working).",
  STORE_UNAVAILABLE: "The business is switched off, its plan has lapsed, or its database is being updated.",
  RATE_LIMITED: "Too many requests; wait a minute (Retry-After).",
  BAD_PARAMETER: "A query parameter is out of range; `field` names it.",
  NOT_FOUND: "No such product / endpoint in this store.",
  METHOD_NOT_ALLOWED: "The endpoint exists but not for this method.",
  INTERNAL: "Our side failed; try again.",
  BAD_BODY: "The body isn't a JSON object (Content-Type: application/json, 16 KB at most).",
  BAD_FIELD: "A field in the body is wrong; `field` names it and `message` says why.",
  PHONE_INVALID: "The mobile number doesn't look right for the store's country (`field` = phone).",
  OTP_TOO_SOON: "A code was sent to this number less than 30 s ago.",
  OTP_LIMIT: "Too many codes: 3 per number per 15 minutes, 10 per connection per hour, or the store's daily limit.",
  OTP_INVALID: "The code is wrong (the message says how many tries are left) or isn't 6 digits.",
  OTP_EXPIRED: "No live code for this number: expired (5 minutes), used, or 5 wrong tries. Ask for a new one.",
  OTP_UNAVAILABLE: "Sign-in by WhatsApp isn't set up on the server (live keys); test keys always work.",
  OTP_SEND_FAILED: "WhatsApp didn't take the message just now; try again in a minute.",
  NOT_ON_WHATSAPP: "The number has no WhatsApp, so it can't get a code. The customer orders by phone.",
  NAME_REQUIRED: "The code is right and the number is new to the store: send the same code again with `name`.",
  CUSTOMER_BLOCKED: "The shop switched this customer off; they can't sign in.",
  SIGN_IN_REQUIRED: "This endpoint needs Authorization: Bearer <customer token>.",
  SESSION_INVALID: "The customer token is unknown, signed out, expired (90 days unused) or from the other key mode. Sign in again.",
  NAME_LOCKED: "The customer is a business; the shop keeps its name.",
  ADDRESS_LOCKED: "The shop saved this address (fromShop); it can't be changed or removed here.",
  ADDRESS_LIMIT: "A customer can save 10 addresses.",
};

export function storeOpenApi(base: string) {
  return {
    openapi: "3.1.0",
    info: {
      title: "Billing & Order — Store API",
      version: "1.0.0",
      description: [
        "Catalogue for a shop front (website or app) of one business: the store, its banners, categories and products; customer sign-in by a WhatsApp code, the customer's profile and addresses.",
        "Every call sends `X-Store-Key` (Online store › API keys). Browsers must call from an address on the key's allowed list (CORS); apps send no Origin.",
        "Test keys (`bo_pk_test_…`) work while the store is switched off and also accept http://localhost. Live keys (`bo_pk_live_…`) need the store switched on.",
        "Sign-in: `POST /auth/otp` sends a 6-digit code on WhatsApp (a test key returns it as `testCode` instead), `POST /auth/verify` checks it and returns a customer token. Send it as `Authorization: Bearer <token>` on the /me endpoints.",
        "Errors are `{ \"error\": { \"code\", \"message\", \"field\"? } }` with a stable `code`. Developer guide: docs/api/store-v1.md.",
      ].join("\n\n"),
    },
    servers: [{ url: `${base}/api/store/v1` }],
    security: [{ storeKey: [] }],
    paths: {
      "/store": { get: { operationId: "getStore", summary: "The store: name, logo, colours and look, contact, hours, delivery / pickup, payment options, SEO, footer pages", responses: ok("Store", "The store") } },
      "/pages/{slug}": {
        get: {
          operationId: "getPage", summary: "A footer page: About us, Delivery & returns, Privacy or Terms",
          description: "Only the pages listed in `GET /store` → `pages` exist; the others answer 404. `text` uses simple formatting: a line starting with `## ` is a heading, `- ` a list item, `[text](https://…)` a link, a blank line a new paragraph. Show it as text — never as HTML.",
          parameters: [{ name: "slug", in: "path", required: true, schema: { type: "string", enum: ["about", "delivery", "privacy", "terms"] } }],
          responses: ok("Page", "The page"),
        },
      },
      "/banners": { get: { operationId: "listBanners", summary: "Banners live today, in their order (at most 20)", responses: ok("BannerList", "Banners") } },
      "/categories": { get: { operationId: "listCategories", summary: "Categories shown online, as a tree", responses: ok("CategoryList", "Categories") } },
      "/products": {
        get: {
          operationId: "listProducts", summary: "Products shown online, a page at a time",
          parameters: [
            { name: "q", in: "query", schema: { type: "string", maxLength: 80 }, description: "Search in the name" },
            { name: "category", in: "query", schema: { type: "integer", minimum: 1 }, description: "A category id (its products and its sub-categories' products)" },
            { name: "featured", in: "query", schema: { type: "string", enum: ["1", "true"] }, description: "Only featured products" },
            { name: "inStock", in: "query", schema: { type: "string", enum: ["1", "true"] }, description: "Only products in stock" },
            { name: "sort", in: "query", schema: { type: "string", enum: ["default", "name", "price_asc", "price_desc", "newest"], default: "default" }, description: "default = featured first, then the store's order" },
            { name: "page", in: "query", schema: { type: "integer", minimum: 1, default: 1 } },
            { name: "pageSize", in: "query", schema: { type: "integer", minimum: 1, maximum: 50, default: 24 } },
          ],
          responses: ok("ProductPage", "A page of products"),
        },
      },
      "/products/{id}": {
        get: {
          operationId: "getProduct", summary: "One product with its variations",
          parameters: [{ name: "id", in: "path", required: true, schema: { type: "integer", minimum: 1 } }],
          responses: ok("Product", "The product"),
        },
      },
      "/auth/otp": {
        post: {
          operationId: "requestSignInCode", summary: "Send a sign-in code to a mobile number on WhatsApp",
          description: "The answer is the same whether or not the number is a customer. 30 s between codes for a number; 3 per number per 15 minutes. A test key sends nothing and returns the code as `testCode`.",
          requestBody: body("OtpRequest"), responses: ok("OtpSent", "The code is on its way", [422, 502]),
        },
      },
      "/auth/verify": {
        post: {
          operationId: "verifySignInCode", summary: "Check the code; signs the customer in",
          description: "Links the number to the store's customer with that mobile, or makes a new customer. For a new number the first call answers 422 NAME_REQUIRED (the code stays valid): ask for the name and send the same code again with `name`.",
          requestBody: body("OtpVerify"), responses: ok("SignedIn", "Signed in", [422]),
        },
      },
      "/auth/logout": { post: { operationId: "signOut", summary: "Sign this device out (the token stops working)", security: signedIn, responses: ok("SignedOut", "Signed out") } },
      "/me": {
        get: { operationId: "getMe", summary: "The signed-in customer", security: signedIn, responses: ok("Me", "The customer") },
        patch: { operationId: "updateMe", summary: "Change the customer's name or email", security: signedIn, requestBody: body("MePatch"), responses: ok("Me", "The customer", [409]) },
      },
      "/me/addresses": {
        get: { operationId: "listAddresses", summary: "The customer's addresses: theirs first (the default on top), then any the shop saved (read-only)", security: signedIn, responses: ok("AddressList", "Addresses") },
        post: { operationId: "addAddress", summary: "Save an address (10 at most). The first one is the default.", security: signedIn, requestBody: body("AddressInput"), responses: ok("Address", "The saved address", [409]) },
      },
      "/me/addresses/{id}": {
        patch: { operationId: "updateAddress", summary: "Change an address the customer saved; send only the fields that change", security: signedIn, parameters: idParam, requestBody: body("AddressPatch"), responses: ok("Address", "The address", [409]) },
        delete: { operationId: "deleteAddress", summary: "Remove an address the customer saved", security: signedIn, parameters: idParam, responses: ok("Deleted", "Removed", [409]) },
      },
    },
    components: {
      securitySchemes: {
        storeKey: { type: "apiKey", in: "header", name: "X-Store-Key", description: "bo_pk_live_… or bo_pk_test_… from Online store › API keys. Public by design — it ships inside the shop front." },
        customerToken: { type: "http", scheme: "bearer", description: "bo_ct_… from POST /auth/verify. Keep it on the device; it works for 90 days after its last use, and only with keys of the same mode (test / live)." },
      },
      responses: Object.fromEntries([400, 401, 403, 404, 409, 422, 429, 502, 503].map((c) => [`E${c}`, { description: {
        400: "Bad parameter, body or code", 401: "Missing / invalid / revoked key, or the customer isn't signed in", 403: "Origin not allowed, store off or unavailable, customer blocked", 404: "Not found",
        409: "Not allowed in this state (address saved by the shop, limit reached)", 422: "Needs something else first (the customer's name; a number with no WhatsApp)", 429: "Rate limited", 502: "WhatsApp didn't take the message", 503: "Store unavailable for a moment",
      }[c], content: { "application/json": { schema: ref("Error") } } }])),
      schemas: {
        Error: {
          type: "object", required: ["error"],
          properties: { error: { type: "object", required: ["code", "message"], properties: {
            code: { type: "string", enum: Object.keys(ERROR_CODES), description: Object.entries(ERROR_CODES).map(([k, v]) => `- \`${k}\`: ${v}`).join("\n") },
            message: { type: "string", description: "For the developer (English); show your own text to customers" },
            field: { type: "string", description: "The parameter at fault, when there is one" },
          } } },
        },
        Money: money,
        DayHours: { type: "object", required: ["day", "closed", "open", "close"], properties: {
          day: { type: "integer", minimum: 0, maximum: 6, description: "0 = Sunday" }, closed: { type: "boolean" },
          open: { type: "string", pattern: "^\\d{2}:\\d{2}$" }, close: { type: "string", pattern: "^\\d{2}:\\d{2}$", description: "Earlier than open = past midnight" },
        } },
        Store: {
          type: "object",
          required: ["name", "primaryColor", "look", "seo", "social", "pages", "contact", "currency", "timeZone", "country", "hours", "openNow", "orderTypes", "payments", "showStock", "live", "mode"],
          properties: {
            name: { type: "string" }, tagline: nullable({ type: "string" }), logoUrl: nullable({ type: "string", format: "uri" }),
            iconUrl: nullable({ type: "string", format: "uri", description: "Square app icon (the logo when the store has none) — for the home-screen icon and the favicon" }),
            primaryColor: { type: "string", pattern: "^#[0-9a-f]{6}$" }, notice: nullable({ type: "string" }),
            secondaryColor: nullable({ type: "string", pattern: "^#[0-9a-f]{6}$", description: "null = use a shade of primaryColor" }),
            look: { type: "object", required: ["corners", "font", "cards"], properties: {
              corners: { type: "string", enum: ["rounded", "square"] }, font: { type: "string", enum: ["inter", "poppins", "serif"] },
              cards: { type: "string", enum: ["grid", "list"], description: "Products on a phone: two a row, or a list" },
            } },
            seo: { type: "object", required: ["title", "description"], properties: { title: nullable({ type: "string", maxLength: 70 }), description: nullable({ type: "string", maxLength: 170 }) } },
            social: { type: "object", properties: Object.fromEntries(["instagram", "facebook", "youtube", "website"].map((k) => [k, nullable({ type: "string", format: "uri" })])) },
            pages: { type: "array", description: "Footer pages that have text, in their order; read one with GET /pages/{slug}", items: { type: "object", required: ["slug", "title"], properties: { slug: { type: "string", enum: ["about", "delivery", "privacy", "terms"] }, title: { type: "string" } } } },
            contact: { type: "object", properties: { phone: nullable({ type: "string" }), email: nullable({ type: "string" }), whatsapp: nullable({ type: "string" }), address: nullable({ type: "string" }) } },
            currency: { type: "object", required: ["code", "symbol", "decimals", "placement"], properties: { code: { type: "string", examples: ["INR"] }, symbol: { type: "string" }, decimals: { type: "integer" }, placement: { type: "string", enum: ["before", "after"] } } },
            timeZone: { type: "string", examples: ["Asia/Kolkata"] },
            country: { type: "object", required: ["code", "dialCode"], description: "A mobile number typed without + is taken as this country's", properties: { code: { type: "string", examples: ["IN"] }, dialCode: { type: "string", examples: ["91"] } } },
            hours: { type: "array", items: ref("DayHours"), minItems: 7, maxItems: 7 },
            openNow: { type: "boolean" },
            orderTypes: { type: "object", properties: {
              delivery: { type: "object", properties: { enabled: { type: "boolean" }, charge: money, freeAbove: nullable(money), minOrder: nullable(money) } },
              pickup: { type: "object", properties: { enabled: { type: "boolean" } } },
            } },
            payments: { type: "object", properties: { cashOnDelivery: { type: "boolean" }, payAtPickup: { type: "boolean" } } },
            showStock: { type: "boolean", description: "false = the store doesn't say what is in stock (inStock is null everywhere)" },
            live: { type: "boolean", description: "The store is switched on for customers" },
            mode: { type: "string", enum: ["test", "live"], description: "The key's mode" },
          },
        },
        Page: { type: "object", required: ["slug", "title", "text", "format"], properties: {
          slug: { type: "string", enum: ["about", "delivery", "privacy", "terms"] }, title: { type: "string" }, text: { type: "string", maxLength: 8000 }, format: { const: "simple" },
        } },
        Banner: { type: "object", required: ["id", "imageUrl"], properties: {
          id: { type: "integer" }, imageUrl: { type: "string", format: "uri" }, title: nullable({ type: "string" }), subtitle: nullable({ type: "string" }), endsOn: nullable({ type: "string", format: "date" }),
          link: nullable({ oneOf: [
            { type: "object", required: ["type", "id"], properties: { type: { type: "string", enum: ["category", "product"] }, id: { type: "integer" } } },
            { type: "object", required: ["type", "url"], properties: { type: { const: "url" }, url: { type: "string", format: "uri" } } },
          ] }),
        } },
        BannerList: { type: "object", required: ["items"], properties: { items: { type: "array", items: ref("Banner") } } },
        Category: { type: "object", required: ["id", "name", "productCount", "children"], properties: {
          id: { type: "integer" }, name: { type: "string" }, imageUrl: nullable({ type: "string", format: "uri" }), productCount: { type: "integer" }, children: { type: "array", items: ref("Category") },
        } },
        CategoryList: { type: "object", required: ["items"], properties: { items: { type: "array", items: ref("Category") } } },
        ProductSummary: {
          type: "object", required: ["id", "title", "images", "price", "soldByWeight", "featured", "variationCount"],
          properties: {
            id: { type: "integer" }, title: { type: "string" },
            category: nullable({ type: "object", properties: { id: { type: "integer" }, name: { type: "string" } } }),
            imageUrl: nullable({ type: "string", format: "uri" }), images: { type: "array", items: { type: "string", format: "uri" } },
            price: { ...money, description: "The lowest price (tax included); with maxPrice set, show it as \"from\"" },
            maxPrice: nullable(money), offerPrice: nullable({ ...money, description: "The lowest price after today's offer; show the price struck through" }),
            offerEndsOn: nullable({ type: "string", format: "date", description: "Last day of the offer (null = no end, or no offer)" }),
            unit: nullable({ type: "string", examples: ["kg", "pcs"] }), soldByWeight: { type: "boolean" },
            inStock: nullable({ type: "boolean", description: "null when the store doesn't show stock" }),
            featured: { type: "boolean" }, maxQty: nullable({ type: "string", description: "Most a customer may order at once" }), variationCount: { type: "integer", description: "1 = no choice to make" },
          },
        },
        Product: {
          allOf: [ref("ProductSummary"), { type: "object", required: ["variations"], properties: {
            description: nullable({ type: "string" }),
            variations: { type: "array", items: { type: "object", required: ["id", "price"], properties: {
              id: { type: "integer" }, name: nullable({ type: "string", description: "null on a product without variations" }),
              attributes: { type: "object", additionalProperties: { type: "string" }, examples: [{ Size: "L" }] },
              price: money, offerPrice: nullable(money), inStock: nullable({ type: "boolean" }),
            } } },
          } }],
        },
        OtpRequest: { type: "object", required: ["phone"], properties: { phone: { type: "string", description: "As the customer types it; without a country code it is the store's country", examples: ["98765 43210", "+971 50 123 4567"] } } },
        OtpSent: { type: "object", required: ["sent", "sentTo", "channel", "codeLength", "expiresIn", "resendIn"], properties: {
          sent: { type: "boolean", description: "false with a test key: nothing was sent, use testCode" },
          sentTo: { type: "string", description: "The number, masked, to show the customer", examples: ["+91 ••••••3210"] },
          channel: { const: "whatsapp" }, codeLength: { type: "integer", examples: [6] },
          expiresIn: { type: "integer", description: "Seconds the code works" }, resendIn: { type: "integer", description: "Seconds before a new code may be asked for" },
          testCode: { type: "string", description: "Test keys only: the code" },
        } },
        OtpVerify: { type: "object", required: ["phone", "code"], properties: {
          phone: { type: "string" }, code: { type: "string", pattern: "^\\d{6}$" },
          name: { type: "string", maxLength: 80, description: "Only for a new customer, after 422 NAME_REQUIRED" },
        } },
        SignedIn: { type: "object", required: ["token", "expiresAt", "isNew", "customer"], properties: {
          token: { type: "string", description: "bo_ct_… — send as Authorization: Bearer" }, expiresAt: { type: "string", format: "date-time", description: "Moves forward as the token is used" },
          isNew: { type: "boolean", description: "A customer made just now" }, customer: ref("Me"),
        } },
        SignedOut: { type: "object", required: ["signedOut"], properties: { signedOut: { const: true } } },
        Me: { type: "object", required: ["name", "phone"], properties: {
          name: { type: "string" }, phone: { type: "string", description: "E.164, e.g. +919876543210" }, email: nullable({ type: "string" }),
          onlineSince: nullable({ type: "string", format: "date-time", description: "First signed in to the store" }),
        } },
        MePatch: { type: "object", properties: { name: { type: "string", minLength: 1, maxLength: 80 }, email: nullable({ type: "string", maxLength: 120 }) } },
        Address: { type: "object", required: ["id", "label", "line1", "isDefault", "fromShop"], properties: {
          id: { type: "integer" }, label: { type: "string", examples: ["Home", "Work"] }, line1: nullable({ type: "string" }), line2: nullable({ type: "string" }), landmark: nullable({ type: "string" }),
          city: nullable({ type: "string" }), state: nullable({ type: "string" }), zipCode: nullable({ type: "string" }),
          latitude: nullable({ type: "number" }), longitude: nullable({ type: "number" }),
          isDefault: { type: "boolean", description: "The customer's default delivery address" },
          fromShop: { type: "boolean", description: "Saved by the shop: read-only here" },
        } },
        AddressList: { type: "object", required: ["items"], properties: { items: { type: "array", items: ref("Address") } } },
        AddressInput: { type: "object", required: ["line1"], properties: {
          label: { type: "string", maxLength: 30, default: "Home" }, line1: { type: "string", maxLength: 200, description: "House / building and street" }, line2: { type: "string", maxLength: 200 },
          landmark: { type: "string", maxLength: 120 }, city: { type: "string", maxLength: 80 }, state: { type: "string", maxLength: 80 }, zipCode: { type: "string", maxLength: 12 },
          latitude: nullable({ type: "number", minimum: -90, maximum: 90 }), longitude: nullable({ type: "number", minimum: -180, maximum: 180 }),
          isDefault: { type: "boolean", default: false },
        }, description: "The pin (latitude + longitude, both or neither) is what the rider drives to: send the phone's GPS or a pin the customer drops." },
        AddressPatch: { allOf: [{ $ref: "#/components/schemas/AddressInput" }], description: "Same fields, all optional; only the fields sent change." },
        Deleted: { type: "object", required: ["deleted"], properties: { deleted: { const: true } } },
        ProductPage: { type: "object", required: ["items", "page", "pageSize", "total", "hasMore"], properties: {
          items: { type: "array", items: ref("ProductSummary") }, page: { type: "integer" }, pageSize: { type: "integer" }, total: { type: "integer" }, hasMore: { type: "boolean" },
        } },
      },
    },
  };
}
