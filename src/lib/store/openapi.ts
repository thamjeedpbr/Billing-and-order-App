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
const orderIdParam = [{ name: "id", in: "path", required: true, schema: { type: "string", pattern: "^[0-9]+-[0-9A-Za-z]{20,32}$" }, description: "The order's id from POST /orders — also its link: anyone holding it can see the status" }];
const billIdParam = [{ name: "id", in: "path", required: true, schema: { type: "string", pattern: "^[0-9]+-[0-9A-Za-z]{20,32}$" }, description: "The bill's id from GET /me/bills" }];
const pageParam = { name: "page", in: "query", schema: { type: "integer", minimum: 1, default: 1 } };
/** a guest or a signed-in customer: the token is optional */
const guestOrSignedIn = [{ storeKey: [] }, { storeKey: [], customerToken: [] }];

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
  PAYMENT_UNAVAILABLE: "The store doesn't take this way of paying (online, cash on delivery, pay at pickup), or Razorpay can't be reached just now.",
  NOT_PAYABLE: "The order can't be paid now (confirmed and billed, cancelled, or paid in person).",
  ALREADY_PAID: "Nothing is left to pay.",
  NOTHING_TO_PAY: "Less than 1.00 to pay — too little for an online payment.",
  BAD_SIGNATURE: "POST /pay/verify: the signature isn't Razorpay's for this order and payment.",
  PAYMENT_CHECK_FAILED: "Razorpay couldn't be asked about the payment; it shows as paid within minutes when it went through.",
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
  SIGN_IN_OFF: "The store is Guest only: no sign-in codes. Send orders with the guest's details.",
  GUEST_CHECKOUT_OFF: "The store is Sign-in only: a guest can't order. Sign the customer in first.",
  ORDER_TYPE_OFF: "The store doesn't take this order type (delivery / pickup) — `field` = orderType.",
  PIN_REQUIRED: "The guest's delivery address needs a pin (latitude + longitude) — the store asks for one.",
  CART_CHANGED: "A line can't be ordered any more (out of stock, hidden, too many); `field` = items.<n>. Quote the cart again.",
  MIN_ORDER: "Below the store's minimum order for delivery.",
  ORDER_LIMIT: "Too many guest orders: 3 per number an hour, 10 per connection a day, or the store's daily limit.",
  ORDER_REFUSED: "The store won't take orders from this number online (blocked, or the customer is switched off).",
  ORDER_FAILED: "The order couldn't be saved (the message says why).",
  TOO_LATE: "The shop has confirmed the order; it can't be cancelled online.",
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
        "Ordering: `POST /cart/quote` prices the cart (the shop front never sets prices), `POST /orders` places it — signed in (token + `addressId`) or as a guest (`guest` with phone, name and address) when `GET /store` → `checkout.mode` allows. Saved details are only ever shown after the code: a guest's number is never looked up for the shop front. Send an `Idempotency-Key` with every order so a retry can't place it twice.",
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
        get: { operationId: "listAddresses", summary: "The customer's addresses: the default on top (the shop's, when it saved one), then the shop's others (read-only), then the customer's own", security: signedIn, responses: ok("AddressList", "Addresses") },
        post: { operationId: "addAddress", summary: "Save an address (10 at most). The first one is the default.", security: signedIn, requestBody: body("AddressInput"), responses: ok("Address", "The saved address", [409]) },
      },
      "/me/addresses/{id}": {
        patch: { operationId: "updateAddress", summary: "Change an address the customer saved; send only the fields that change", security: signedIn, parameters: idParam, requestBody: body("AddressPatch"), responses: ok("Address", "The address", [409]) },
        delete: { operationId: "deleteAddress", summary: "Remove an address the customer saved", security: signedIn, parameters: idParam, responses: ok("Deleted", "Removed", [409]) },
      },
      "/me/account": {
        get: {
          operationId: "getAccount", summary: "What the customer owes the shop now, open bills and the last payment (the To pay card)",
          description: "Signed in only — never shown to guests or on an order link. 404 when the store doesn't show bills online (`GET /store` → `account.bills`).",
          security: signedIn, responses: ok("Account", "The account"),
        },
      },
      "/me/bills": {
        get: {
          operationId: "listBills", summary: "Every final bill and return on the customer — online and at the counter — newest first (20 a page)",
          security: signedIn,
          parameters: [{ name: "status", in: "query", schema: { type: "string", enum: ["all", "due"], default: "all" }, description: "due = bills with something still to pay" }, pageParam],
          responses: ok("BillList", "Bills"),
        },
      },
      "/me/bills/{id}": {
        get: { operationId: "getBill", summary: "One bill or return: lines, totals, payments on it, the printable bill and a UPI pay link", security: signedIn, parameters: billIdParam, responses: ok("Bill", "The bill") },
      },
      "/me/payments": {
        get: {
          operationId: "listPayments", summary: "Money the shop received from the customer and paid back, newest first (20 a page)",
          description: "404 when the store doesn't show payments online (`GET /store` → `account.statement`).",
          security: signedIn, parameters: [pageParam], responses: ok("PaymentList", "Payments"),
        },
      },
      "/me/bills/{id}/pay": {
        post: {
          operationId: "payBill", summary: "Pay what is due on a bill online: a Razorpay order to open checkout with",
          description: "Only when `GET /store` → `account.payOnline`. Open Razorpay's checkout with `pay`, then send what it returns to POST /pay/verify.",
          security: signedIn, parameters: billIdParam, responses: ok("PayStart", "Open Razorpay's checkout with this", [409, 422, 502]),
        },
      },
      "/me/account/pay": {
        post: {
          operationId: "payAccount", summary: "Pay everything due (the account's toPay) online; it clears the oldest bills first",
          security: signedIn, responses: ok("PayStart", "Open Razorpay's checkout with this", [409, 422, 502]),
        },
      },
      "/me/statement": {
        get: {
          operationId: "getStatement", summary: "The customer's statement for a period: opening, bills, returns, payments, running balance, closing",
          description: "The same figures as the shop's own statement. Without `from` / `to`: from the 1st of the month two months back to today (the store's time zone). 100 entries a page: page 1 is the latest 100, page 2 the 100 before them…; within a page the rows run oldest first with the balance after each. `opening`, `closing`, `billed` and `paid` are always the whole period's.",
          security: signedIn,
          parameters: [
            { name: "from", in: "query", schema: { type: "string", format: "date" } },
            { name: "to", in: "query", schema: { type: "string", format: "date" } },
            { ...pageParam, description: "1 = the latest 100 entries; higher pages go back in time" },
          ],
          responses: ok("Statement", "The statement"),
        },
      },
      "/cart/quote": {
        post: {
          operationId: "quoteCart", summary: "Price the cart: today's prices and offers, the delivery charge, the total, and what stops it being ordered",
          description: "Priced exactly as POST /orders will price it. Lines that can't be ordered come back with `problem` (and count as 0); `canOrder` is false with `reasons` until they are fixed and the minimum order is met.",
          security: guestOrSignedIn, requestBody: body("CartRequest"), responses: ok("Quote", "The priced cart", [422]),
        },
      },
      "/orders": {
        post: {
          operationId: "placeOrder", summary: "Place the order — signed in, or as a guest",
          description: [
            "Signed in: send the token and, for delivery, `addressId` (one of GET /me/addresses). As a guest: send `guest` { phone, name, email?, address? } — the address with a pin when `checkout.guestPin`.",
            "A guest order on a number the store already has goes on that customer, quietly: nothing about them is returned and nothing typed changes their record. The order is a draft for the shop to confirm; follow it with GET /orders/{id}.",
            "Send `Idempotency-Key` (8–64 letters, digits, - or _): the same key within a day returns the same order.",
          ].join("\n\n"),
          security: guestOrSignedIn,
          parameters: [{ name: "Idempotency-Key", in: "header", schema: { type: "string", pattern: "^[A-Za-z0-9_-]{8,64}$" } }],
          requestBody: body("OrderRequest"), responses: ok("PlacedOrder", "The order; with `pay` when it is paid online", [409, 422]),
        },
        get: {
          operationId: "listOrders", summary: "The signed-in customer's orders, newest first (orders placed signed in; 20 a page)", security: signedIn,
          parameters: [{ name: "page", in: "query", schema: { type: "integer", minimum: 1, default: 1 } }],
          responses: ok("OrderList", "Orders"),
        },
      },
      "/orders/{id}": {
        get: {
          operationId: "getOrder", summary: "An order's status, items and total — by its id (the order link)",
          description: "No sign-in needed: the id is the secret. `address` is filled only for the signed-in customer who placed it.",
          security: guestOrSignedIn, parameters: orderIdParam, responses: ok("Order", "The order"),
        },
      },
      "/orders/{id}/cancel": {
        post: {
          operationId: "cancelOrder", summary: "Cancel the order, while the shop hasn't confirmed it",
          security: guestOrSignedIn, parameters: orderIdParam,
          requestBody: { required: false, content: { "application/json": { schema: { type: "object", properties: { reason: { type: "string", maxLength: 200 } } } } } },
          responses: ok("Order", "The order (cancelled)", [409]),
        },
      },
      "/orders/{id}/pay": {
        post: {
          operationId: "payOrder", summary: "Try again: a Razorpay order for what is unpaid on an online order",
          description: "While `canPay` is true on the order. A second call for the same amount gives the same Razorpay order.",
          security: guestOrSignedIn, parameters: orderIdParam, responses: ok("PayStart", "Open Razorpay's checkout with this", [409, 422, 502]),
        },
      },
      "/orders/{id}/pay-in-person": {
        post: {
          operationId: "payInPerson", summary: "Pay on delivery / at pickup instead of online (when the store takes it, and nothing is paid online yet)",
          security: guestOrSignedIn, parameters: orderIdParam, responses: ok("Order", "The order", [409, 422]),
        },
      },
      "/pay/verify": {
        post: {
          operationId: "verifyPayment", summary: "After Razorpay's checkout succeeds: confirm and record the payment",
          description: "Send the three values Razorpay's checkout handler gives you. The payment is read back from Razorpay and recorded once (Razorpay's webhook may have done it already — that's fine). `pending`: Razorpay hasn't settled it yet; it shows as paid within minutes.",
          security: guestOrSignedIn, requestBody: body("PayVerify"), responses: ok("PayResult", "What happened", [502]),
        },
      },
    },
    components: {
      securitySchemes: {
        storeKey: { type: "apiKey", in: "header", name: "X-Store-Key", description: "bo_pk_live_… or bo_pk_test_… from Online store › API keys. Public by design — it ships inside the shop front." },
        customerToken: { type: "http", scheme: "bearer", description: "bo_ct_… from POST /auth/verify. Keep it on the device; it works for 90 days after its last use, and only with keys of the same mode (test / live)." },
      },
      responses: Object.fromEntries([400, 401, 403, 404, 409, 422, 429, 502, 503].map((c) => [`E${c}`, { description: {
        400: "Bad parameter, body or code", 401: "Missing / invalid / revoked key, or the customer isn't signed in", 403: "Origin not allowed, store off or unavailable, customer blocked", 404: "Not found",
        409: "Not allowed in this state (address saved by the shop, limit reached)", 422: "Needs something else first (the customer's name; a number with no WhatsApp)", 429: "Rate limited", 502: "WhatsApp or Razorpay didn't answer", 503: "Store unavailable for a moment",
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
          required: ["name", "primaryColor", "look", "seo", "social", "pages", "contact", "currency", "timeZone", "country", "hours", "openNow", "orderTypes", "payments", "showStock", "checkout", "account", "live", "mode"],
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
            payments: { type: "object", required: ["cashOnDelivery", "payAtPickup", "online"], properties: {
              cashOnDelivery: { type: "boolean" }, payAtPickup: { type: "boolean" },
              online: nullable({ type: "object", required: ["provider", "keyId", "only"], description: "Paying online at checkout, with the shop's own Razorpay (this key's mode). null = not offered", properties: {
                provider: { type: "string", enum: ["razorpay"] }, keyId: { type: "string", description: "Razorpay's public key id (for checkout.js)" },
                only: { type: "boolean", description: "The store takes online payment only: no cash on delivery / pay at pickup" },
              } }),
            } },
            showStock: { type: "boolean", description: "false = the store doesn't say what is in stock (inStock is null everywhere)" },
            checkout: { type: "object", required: ["mode", "guestPin"], properties: {
              mode: { type: "string", enum: ["signin", "guest", "both"], description: "signin = a WhatsApp code before ordering; guest = no sign-in (the /auth endpoints answer SIGN_IN_OFF); both = the customer chooses" },
              guestPin: { type: "boolean", description: "A guest's delivery address needs a pin" },
            } },
            account: { type: "object", required: ["bills", "statement", "payByUpi", "payOnline", "showAdvance"], description: "What a signed-in customer's account shows (never guests or order links)", properties: {
              payOnline: { type: "boolean", description: "Bills and the account can be paid online (POST /me/bills/{id}/pay, /me/account/pay)" },
              bills: { type: "boolean", description: "GET /me/account and /me/bills work" },
              statement: { type: "boolean", description: "GET /me/payments and /me/statement work" },
              payByUpi: { type: "boolean", description: "The account and bills carry a UPI pay link while something is due" },
              showAdvance: { type: "boolean", description: "GET /me/account says how much the shop holds as an advance" },
            } },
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
          isDefault: { type: "boolean", description: "The default delivery address (at most one): the shop's default when it has one, else the customer's own — choose it first at checkout" },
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
        CartItem: { type: "object", required: ["variationId", "quantity"], properties: {
          variationId: { type: "integer", description: "A variation's id (a product without variations has one)" },
          quantity: { oneOf: [{ type: "number", exclusiveMinimum: 0 }, { type: "string" }], description: "Whole numbers, or up to 3 decimals for items sold by weight", examples: [2, "1.5"] },
        } },
        CartRequest: { type: "object", required: ["items"], properties: {
          items: { type: "array", minItems: 1, maxItems: 50, items: ref("CartItem") },
          orderType: { type: "string", enum: ["delivery", "pickup"], description: "Default: delivery when the store delivers" },
        } },
        QuoteLine: { type: "object", required: ["variationId", "title", "quantity", "price", "unitPrice", "offer", "lineTotal", "problem"], properties: {
          variationId: { type: "integer" }, productId: { type: "integer" }, title: { type: "string" }, variation: nullable({ type: "string" }), unit: nullable({ type: "string" }),
          quantity: { type: "string" }, price: money, unitPrice: { ...money, description: "What is charged: the offer price when one is live" }, offer: { type: "boolean" }, lineTotal: money,
          problem: nullable({ type: "string", description: "Why this line can't be ordered (show it on the line)" }),
        } },
        Quote: { type: "object", required: ["orderType", "items", "subtotal", "deliveryCharge", "roundOff", "total", "canOrder", "reasons"], properties: {
          orderType: { type: "string", enum: ["delivery", "pickup"] }, items: { type: "array", items: ref("QuoteLine") },
          subtotal: money, deliveryCharge: money, roundOff: money, total: money, minOrder: nullable(money), freeDeliveryAbove: nullable(money),
          canOrder: { type: "boolean" }, reasons: { type: "array", items: { type: "string" } },
        } },
        GuestDetails: { type: "object", required: ["phone", "name"], properties: {
          phone: { type: "string", description: "As typed; without a country code it is the store's country" }, name: { type: "string", maxLength: 80 }, email: nullable({ type: "string", maxLength: 120 }),
          address: { ...ref("AddressInput"), description: "Delivery only. Never saved to the customer's addresses." },
        } },
        OrderRequest: { type: "object", required: ["items"], properties: {
          items: { type: "array", minItems: 1, maxItems: 50, items: ref("CartItem") },
          orderType: { type: "string", enum: ["delivery", "pickup"] },
          addressId: { type: "integer", description: "Signed in, delivery: one of GET /me/addresses (picked for this order)" },
          guest: ref("GuestDetails"),
          payment: { type: "string", enum: ["online", "in_person"], description: "online = Razorpay (when `payments.online`); in_person = cash on delivery / pay at pickup. Not sent: in person when the store takes it, else online" },
          note: nullable({ type: "string", maxLength: 300, description: "For the shop (\"ring the bell twice\")" }),
        } },
        OrderLine: { type: "object", required: ["title", "quantity", "unitPrice", "lineTotal"], properties: {
          title: { type: "string" }, variation: nullable({ type: "string" }), unit: nullable({ type: "string" }), quantity: { type: "string" }, unitPrice: money, lineTotal: money,
        } },
        Order: { type: "object", required: ["id", "status", "statusText", "placedAt", "orderType", "items", "subtotal", "deliveryCharge", "total", "canCancel", "guest"], properties: {
          id: { type: "string", description: "Keep it: it is also the order's link (GET /orders/{id})" }, number: nullable({ type: "string", description: "The shop's order number" }),
          status: { type: "string", enum: ["placed", "confirmed", "ready", "billed", "delivered", "cancelled"] }, statusText: { type: "string" },
          placedAt: { type: "string", format: "date-time" }, orderType: { type: "string", enum: ["delivery", "pickup"] },
          payment: nullable({ type: "string", enum: ["cod", "pay_at_pickup", "online"] }),
          paymentStatus: nullable({ type: "string", enum: ["pending", "paid", "failed", "refunded"], description: "Paying online only; null otherwise" }),
          paidOnline: nullable({ type: "object", required: ["amount", "at"], properties: {
            amount: money, refunded: nullable(money), method: nullable({ type: "string", description: "upi, card, netbanking, wallet…" }), at: { type: "string", format: "date-time" }, reference: nullable({ type: "string", description: "Razorpay's payment id" }),
          } }),
          canPay: { type: "boolean", description: "Paying online and still unpaid: POST /orders/{id}/pay opens it again" },
          items: { type: "array", items: ref("OrderLine") }, subtotal: money, deliveryCharge: money, total: money,
          note: nullable({ type: "string" }), canCancel: { type: "boolean" }, guest: { type: "boolean", description: "Placed without a code" },
          bill: nullable(ref("OrderBill")),
          address: nullable({ type: "object", description: "Only for the signed-in customer who placed it", properties: {
            line1: nullable({ type: "string" }), line2: nullable({ type: "string" }), landmark: nullable({ type: "string" }), city: nullable({ type: "string" }), zipCode: nullable({ type: "string" }),
            latitude: nullable({ type: "number" }), longitude: nullable({ type: "number" }),
          } }),
        } },
        PlacedOrder: { allOf: [ref("Order"), { type: "object", properties: {
          pay: nullable(ref("PayOptions")), payError: nullable({ type: "string", description: "Paying online, but Razorpay couldn't be reached: the order stands; offer Try again (POST /orders/{id}/pay) or pay in person" }),
        } }] },
        PayOptions: { type: "object", description: "Pass to Razorpay's checkout.js: key = keyId, order_id = orderId, amount, currency, name, description, prefill", required: ["provider", "keyId", "orderId", "amount", "currency", "name", "description", "prefill"], properties: {
          provider: { type: "string", enum: ["razorpay"] }, keyId: { type: "string" }, orderId: { type: "string", examples: ["order_N8xP2a1bC3dE4f"] },
          amount: { type: "integer", description: "In the currency's smallest unit (paise), as Razorpay wants it" }, currency: { type: "string" },
          name: { type: "string" }, description: { type: "string" },
          prefill: { type: "object", required: ["name", "contact", "email"], properties: { name: nullable({ type: "string" }), contact: nullable({ type: "string" }), email: nullable({ type: "string" }) } },
        } },
        PayStart: { type: "object", required: ["pay"], properties: { pay: ref("PayOptions") } },
        PayVerify: { type: "object", required: ["razorpayOrderId", "razorpayPaymentId", "razorpaySignature"], properties: {
          razorpayOrderId: { type: "string" }, razorpayPaymentId: { type: "string" }, razorpaySignature: { type: "string" },
        } },
        PayResult: { type: "object", required: ["status", "purpose", "amount"], properties: {
          status: { type: "string", enum: ["paid", "pending", "failed"] }, purpose: { type: "string", enum: ["order", "bill", "account"] }, amount: money,
          orderId: nullable({ type: "string" }), billId: nullable({ type: "string" }), error: nullable({ type: "string" }),
        } },
        OrderList: { type: "object", required: ["items", "page", "hasMore"], properties: {
          items: { type: "array", items: { type: "object", required: ["id", "status", "statusText", "placedAt", "total", "orderType", "itemCount"], properties: {
            id: { type: "string" }, number: nullable({ type: "string" }), status: { type: "string", enum: ["placed", "confirmed", "ready", "billed", "delivered", "cancelled"] }, statusText: { type: "string" },
            placedAt: { type: "string", format: "date-time" }, total: money, orderType: { type: "string", enum: ["delivery", "pickup"] }, itemCount: { type: "integer" },
            bill: nullable(ref("OrderBill")),
          } } },
          page: { type: "integer" }, hasMore: { type: "boolean" },
        } },
        OrderBill: { type: "object", description: "The bill the order became — only for the signed-in customer who placed it, while the store shows bills", required: ["id", "total", "paid", "due"], properties: {
          id: { type: "string", description: "GET /me/bills/{id}" }, number: nullable({ type: "string" }), total: money, paid: money, due: money,
        } },
        Account: { type: "object", required: ["toPay", "openBills"], properties: {
          toPay: { ...money, description: "What the customer owes the shop now (0 when nothing, or when the shop holds an advance)" },
          advance: nullable({ ...money, description: "Money the shop holds for the customer — only when the store shows it" }),
          openBills: { type: "integer" }, oldestOpenOn: nullable({ type: "string", format: "date" }),
          lastPayment: nullable({ type: "object", required: ["amount", "at"], properties: { amount: money, at: { type: "string", format: "date-time" }, method: nullable({ type: "string" }) } }),
          payByUpi: nullable({ type: "string", description: "upi://pay link for toPay. Paying marks nothing paid: the shop records it when it arrives" }),
          payOnline: { type: "boolean", description: "POST /me/account/pay works (Razorpay, paid at once)" },
        } },
        BillSummary: { type: "object", required: ["id", "kind", "date", "total", "status"], properties: {
          id: { type: "string" }, number: nullable({ type: "string" }), kind: { type: "string", enum: ["bill", "return"] },
          date: { type: "string", format: "date-time" }, total: money, paid: nullable(money), due: nullable(money),
          status: { type: "string", enum: ["paid", "part_paid", "due", "return"] },
          onlineOrder: nullable({ type: "string", description: "The online order it came from; null = made at the counter" }),
          against: nullable({ type: "string", description: "A return: the bill it was against" }),
        } },
        BillList: { type: "object", required: ["items", "page", "hasMore"], properties: { items: { type: "array", items: ref("BillSummary") }, page: { type: "integer" }, hasMore: { type: "boolean" } } },
        Bill: { allOf: [ref("BillSummary"), { type: "object", required: ["items", "taxIncluded", "payments"], properties: {
          items: { type: "array", items: ref("OrderLine") },
          discount: nullable(money), deliveryCharge: nullable(money), roundOff: nullable({ type: "string" }), taxIncluded: money,
          payments: { type: "array", items: { type: "object", required: ["amount", "at"], properties: { amount: money, at: { type: "string", format: "date-time" }, method: nullable({ type: "string" }) } } },
          printUrl: nullable({ type: "string", format: "uri", description: "The shop's printable bill (a public page by this id)" }),
          payByUpi: nullable({ type: "string", description: "upi://pay link for what is due on this bill" }),
          payOnline: { type: "boolean", description: "POST /me/bills/{id}/pay works" },
        } }] },
        PaymentList: { type: "object", required: ["items", "page", "hasMore"], properties: {
          items: { type: "array", items: { type: "object", required: ["id", "kind", "amount", "at", "bills"], properties: {
            id: { type: "integer" }, kind: { type: "string", enum: ["received", "paid_back", "change"], description: "change = cash change given back with a payment" },
            amount: money, at: { type: "string", format: "date-time" }, method: nullable({ type: "string" }), reference: nullable({ type: "string" }),
            bills: { type: "array", items: { type: "string" }, description: "The bill / return numbers it settled" },
          } } },
          page: { type: "integer" }, hasMore: { type: "boolean" },
        } },
        Statement: { type: "object", required: ["from", "to", "opening", "closing", "billed", "paid", "page", "pageSize", "total", "hasMore", "rows"], properties: {
          from: { type: "string", format: "date" }, to: { type: "string", format: "date" },
          opening: { type: "string", description: "Balance before `from`: positive = the customer owes the shop" }, closing: { type: "string" },
          billed: { type: "string", description: "Bills in the period, all pages" }, paid: { type: "string", description: "Payments and returns in the period, all pages" },
          page: { type: "integer" }, pageSize: { type: "integer" }, total: { type: "integer", description: "Entries in the period" },
          hasMore: { type: "boolean", description: "Older entries are on the next page" },
          rows: { type: "array", items: { type: "object", required: ["at", "kind", "balance"], properties: {
            at: { type: "string", format: "date-time" }, kind: { type: "string", enum: ["bill", "return", "payment", "refund", "adjustment"] },
            ref: nullable({ type: "string" }), method: nullable({ type: "string" }), billed: nullable(money), paid: nullable(money), balance: { type: "string" },
          } } },
        } },
        ProductPage: { type: "object", required: ["items", "page", "pageSize", "total", "hasMore"], properties: {
          items: { type: "array", items: ref("ProductSummary") }, page: { type: "integer" }, pageSize: { type: "integer" }, total: { type: "integer" }, hasMore: { type: "boolean" },
        } },
      },
    },
  };
}
