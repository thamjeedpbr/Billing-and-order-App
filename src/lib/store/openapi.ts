/**
 * docs/27 §5a — the Store API's contract (OpenAPI 3.1), served at `/api/store/v1/openapi.json`. The shop-front repo
 * generates its types from it. Every path here is a route in lib/store/routes.ts and back (tests/store-api.test.ts).
 * Pure data: safe at module scope.
 */

const ref = (name: string) => ({ $ref: `#/components/schemas/${name}` });
const money = { type: "string", pattern: "^\\d+(\\.\\d+)?$", description: "An amount with the store's currency decimals, e.g. \"120.00\". Never a float.", examples: ["120.00"] };
const nullable = (schema: Record<string, unknown>) => ({ anyOf: [schema, { type: "null" }] });
const errors = (...codes: number[]) => Object.fromEntries(codes.map((c) => [String(c), { $ref: `#/components/responses/E${c}` }]));
const ok = (schema: string, description: string) => ({ 200: { description, content: { "application/json": { schema: ref(schema) } } }, ...errors(400, 401, 403, 404, 429, 503) });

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
};

export function storeOpenApi(base: string) {
  return {
    openapi: "3.1.0",
    info: {
      title: "Billing & Order — Store API",
      version: "1.0.0",
      description: [
        "Catalogue for a shop front (website or app) of one business: the store, its banners, categories and products.",
        "Every call sends `X-Store-Key` (Online store › API keys). Browsers must call from an address on the key's allowed list (CORS); apps send no Origin.",
        "Test keys (`bo_pk_test_…`) work while the store is switched off and also accept http://localhost. Live keys (`bo_pk_live_…`) need the store switched on.",
        "Errors are `{ \"error\": { \"code\", \"message\", \"field\"? } }` with a stable `code`. Developer guide: docs/api/store-v1.md.",
      ].join("\n\n"),
    },
    servers: [{ url: `${base}/api/store/v1` }],
    security: [{ storeKey: [] }],
    paths: {
      "/store": { get: { operationId: "getStore", summary: "The store: name, colours, contact, hours, delivery / pickup, payment options", responses: ok("Store", "The store") } },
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
    },
    components: {
      securitySchemes: { storeKey: { type: "apiKey", in: "header", name: "X-Store-Key", description: "bo_pk_live_… or bo_pk_test_… from Online store › API keys. Public by design — it ships inside the shop front." } },
      responses: Object.fromEntries([400, 401, 403, 404, 429, 503].map((c) => [`E${c}`, { description: { 400: "Bad parameter", 401: "Missing / invalid / revoked key", 403: "Origin not allowed, store off or unavailable", 404: "Not found", 429: "Rate limited", 503: "Store unavailable for a moment" }[c], content: { "application/json": { schema: ref("Error") } } }])),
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
          required: ["name", "primaryColor", "contact", "currency", "timeZone", "hours", "openNow", "orderTypes", "payments", "showStock", "live", "mode"],
          properties: {
            name: { type: "string" }, tagline: nullable({ type: "string" }), logoUrl: nullable({ type: "string", format: "uri" }),
            primaryColor: { type: "string", pattern: "^#[0-9a-f]{6}$" }, notice: nullable({ type: "string" }),
            contact: { type: "object", properties: { phone: nullable({ type: "string" }), email: nullable({ type: "string" }), whatsapp: nullable({ type: "string" }), address: nullable({ type: "string" }) } },
            currency: { type: "object", required: ["code", "symbol", "decimals", "placement"], properties: { code: { type: "string", examples: ["INR"] }, symbol: { type: "string" }, decimals: { type: "integer" }, placement: { type: "string", enum: ["before", "after"] } } },
            timeZone: { type: "string", examples: ["Asia/Kolkata"] },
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
        ProductPage: { type: "object", required: ["items", "page", "pageSize", "total", "hasMore"], properties: {
          items: { type: "array", items: ref("ProductSummary") }, page: { type: "integer" }, pageSize: { type: "integer" }, total: { type: "integer" }, hasMore: { type: "boolean" },
        } },
      },
    },
  };
}
