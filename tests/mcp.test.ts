import { readFileSync, readdirSync } from "node:fs";
import { describe, it, expect } from "vitest";
import { GUIDES, matchGuides } from "../src/lib/mcp/how-to";
import { MUST, SHOW } from "../src/lib/mcp/review";
import { ruled } from "../src/lib/mcp/prices";
import { periodFromArgs, PERIODS, resolvePeriod } from "../src/lib/mcp/periods";
import { handleBody, handleMessage, MAX_BATCH, MAX_RESULT_CHARS, textResult, type McpServer } from "../src/lib/mcp/protocol";
import { displayPrefix, looksLikeToken, newToken, sha256Hex, TOKEN_PREFIX } from "../src/lib/mcp/tokens";
import { CATALOG, gate, isForbiddenEntry } from "../src/lib/mcp/catalog";
import { MCP_REPORTS } from "../src/lib/mcp/reports";
import { RECORD_TYPES } from "../src/lib/mcp/records";
import { jsonSchema, shownSchema } from "../src/lib/mcp/tools";
import { PERMISSIONS, PERMISSION_KEYS } from "../src/lib/auth/permissions";
import { OPTIONAL_MODULES } from "../src/lib/modules/registry";
import type { Session } from "../src/lib/auth/session";

/** docs/26 — the AI connector's pure parts: dates, the wire protocol, tokens, and the allow-list itself. */

describe("named report periods", () => {
  it("works out calendar periods from the business's today", () => {
    expect(resolvePeriod("last_month", "2026-01-15")).toEqual({ from: "2025-12-01", to: "2025-12-31" });
    expect(resolvePeriod("last_month", "2026-03-31")).toEqual({ from: "2026-02-01", to: "2026-02-28" });
    expect(resolvePeriod("this_week", "2026-11-20")).toEqual({ from: "2026-11-16", to: "2026-11-20" }); // a Friday; weeks start Monday
    expect(resolvePeriod("this_week", "2026-11-16")).toEqual({ from: "2026-11-16", to: "2026-11-16" });
    expect(resolvePeriod("last_week", "2026-11-22")).toEqual({ from: "2026-11-09", to: "2026-11-15" }); // a Sunday
    expect(resolvePeriod("last_quarter", "2026-02-10")).toEqual({ from: "2025-10-01", to: "2025-12-31" });
    expect(resolvePeriod("this_quarter", "2026-11-20")).toEqual({ from: "2026-10-01", to: "2026-11-20" });
    expect(resolvePeriod("last_year", "2026-11-20")).toEqual({ from: "2025-01-01", to: "2025-12-31" });
    expect(resolvePeriod("last_7_days", "2026-03-02")).toEqual({ from: "2026-02-24", to: "2026-03-02" });
    expect(resolvePeriod("yesterday", "2026-01-01")).toEqual({ from: "2025-12-31", to: "2025-12-31" });
  });
  it("follows the financial-year start month", () => {
    expect(resolvePeriod("this_fy", "2026-11-20", 4)).toEqual({ from: "2026-04-01", to: "2026-11-20" });
    expect(resolvePeriod("this_fy", "2026-02-20", 4)).toEqual({ from: "2025-04-01", to: "2026-02-20" });
    expect(resolvePeriod("last_fy", "2026-11-20", 4)).toEqual({ from: "2025-04-01", to: "2026-03-31" });
    expect(resolvePeriod("this_fy", "2026-11-20", 1)).toEqual({ from: "2026-01-01", to: "2026-11-20" });
  });
  it("every named period gives from ≤ to", () => {
    for (const p of PERIODS) for (const today of ["2026-01-01", "2026-03-31", "2026-12-31", "2028-02-29"]) {
      const r = resolvePeriod(p, today, 4);
      expect(r.from <= r.to, `${p} @ ${today}`).toBe(true);
      expect(r.to <= today).toBe(true);
    }
  });
  it("explicit dates win, and bad input comes back as text the model can fix", () => {
    expect(periodFromArgs({ period: "today", start_date: "2026-01-01", end_date: "2026-01-31" }, "2026-11-20", 4)).toMatchObject({ from: "2026-01-01", to: "2026-01-31" });
    expect(periodFromArgs({}, "2026-11-20", 4)).toMatchObject({ from: "2026-10-22", to: "2026-11-20" });
    expect(periodFromArgs({ start_date: "2026-02-30", end_date: "2026-03-01" }, "2026-11-20", 4)).toHaveProperty("error");
    expect(periodFromArgs({ start_date: "2026-03-01", end_date: "2026-02-01" }, "2026-11-20", 4)).toHaveProperty("error");
    expect(periodFromArgs({ period: "fortnight" }, "2026-11-20", 4)).toHaveProperty("error");
  });
});

const server: McpServer = {
  info: { name: "t", title: "T", version: "1" },
  instructions: () => "hello",
  listTools: () => [{ name: "echo", title: "Echo", description: "", inputSchema: { type: "object" } }],
  callTool: async (name, args) => (name === "echo" ? textResult(args) : null),
};

describe("MCP protocol", () => {
  it("negotiates the protocol version and returns the instructions", async () => {
    const r = await handleMessage(server, { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18" } });
    expect(r?.result).toMatchObject({ protocolVersion: "2025-06-18", instructions: "hello", capabilities: { tools: {} } });
    const old = await handleMessage(server, { jsonrpc: "2.0", id: 2, method: "initialize", params: { protocolVersion: "1999-01-01" } });
    expect((old?.result as { protocolVersion: string }).protocolVersion).toBe("2025-11-25");
  });
  it("answers notifications with 202 and nothing else", async () => {
    expect(await handleBody(server, { jsonrpc: "2.0", method: "notifications/initialized" })).toEqual({ status: 202, json: null });
  });
  it("uses the JSON-RPC error codes", async () => {
    expect((await handleMessage(server, { jsonrpc: "2.0", id: 1, method: "nope" }))?.error?.code).toBe(-32601);
    expect((await handleMessage(server, { id: 1, method: "ping" }))?.error?.code).toBe(-32600);
    expect((await handleMessage(server, { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "missing" } }))?.error?.code).toBe(-32602);
    expect((await handleMessage(server, { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "echo", arguments: [1] } }))?.error?.code).toBe(-32602);
    const boom: McpServer = { ...server, callTool: async () => { throw new Error("SELECT secret FROM x"); } };
    const r = await handleMessage(boom, { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "echo" } });
    expect(r?.error).toEqual({ code: -32603, message: "Internal error" }); // never the details
  });
  it("runs batches up to the limit and refuses bigger ones", async () => {
    const ping = (id: number) => ({ jsonrpc: "2.0", id, method: "ping" });
    const ok = await handleBody(server, Array.from({ length: MAX_BATCH }, (_, i) => ping(i)));
    expect(ok.status).toBe(200);
    expect((ok.json as unknown[]).length).toBe(MAX_BATCH);
    const big = await handleBody(server, Array.from({ length: MAX_BATCH + 1 }, (_, i) => ping(i)));
    expect(big.status).toBe(400);
  });
  it("cuts long results with a hint to narrow the query", () => {
    const t = textResult("x".repeat(MAX_RESULT_CHARS + 500)).content[0]!.text;
    expect(t.length).toBeLessThan(MAX_RESULT_CHARS + 300);
    expect(t).toMatch(/Narrow it/);
  });
});

describe("connector tokens", () => {
  it("are random, recognisable and only displayed by a short prefix", async () => {
    const a = newToken(TOKEN_PREFIX.personal), b = newToken(TOKEN_PREFIX.personal);
    expect(a).not.toBe(b);
    expect(looksLikeToken(a)).toBe(true);
    expect(looksLikeToken(`${a}x`)).toBe(false);
    expect(looksLikeToken("Bearer abc")).toBe(false);
    expect(displayPrefix(a)).toBe(`${a.slice(0, 11)}…`);
    expect(await sha256Hex("abc")).toBe("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
  });
});

const fakeSession = (perms: string[], modules: Record<string, boolean> = {}, denied: string[] = []) =>
  ({ permissions: new Set(perms), denied: new Set(denied), locationIds: [], business: { enabledModules: modules } }) as unknown as Session;

describe("the allow-list (action catalog)", () => {
  it("never offers an action behind a dangerous permission, and every key is registered", () => {
    const dangerous = new Set(PERMISSIONS.filter((p) => p.dangerous).map((p) => p.key));
    const names = new Set<string>();
    for (const e of CATALOG) {
      expect(names.has(e.name), e.name).toBe(false); names.add(e.name);
      expect(isForbiddenEntry(e), e.name).toBe(false);
      expect(e.permission.length, e.name).toBeGreaterThan(0);
      for (const p of e.permission) { expect(PERMISSION_KEYS.has(p), `${e.name}: ${p}`).toBe(true); expect(dangerous.has(p)).toBe(false); }
      if (e.module) expect(OPTIONAL_MODULES as readonly string[]).toContain(e.module);
      expect(jsonSchema(e.input)).toHaveProperty("type", "object");
    }
  });
  it("keeps sensitive areas out: users, roles, settings, platform, printing, sharing, lock codes", () => {
    for (const e of CATALOG) {
      expect(e.name).not.toMatch(/^(users?|roles?|settings|platform|print|labels|share|attachments|devices|whatsapp)\b/);
      for (const p of e.permission) expect(p).not.toMatch(/^(user|role|settings)\.|view_lock|kyc|impersonate|share|print|export|import/);
    }
  });
  it("writes reuse the action's own schema, and hide what the screens set themselves", () => {
    const writes = CATALOG.filter((e) => e.kind === "write");
    expect(writes.length).toBeGreaterThan(30);
    for (const e of writes) expect(e.raw, e.name).toBe(true); // the action parses its own input
    const shown = (name: string) => shownSchema(CATALOG.find((e) => e.name === name)!) as { properties: Record<string, { items?: { properties?: Record<string, unknown> } }>; required?: string[] };
    const sale = shown("sales.create");
    for (const k of ["subType", "clientKey", "stationId", "tableId", "advancePaid", "fromOrder", "walletPrefer", "id", "laneId", "tripId", "geoLatitude", "geoLongitude", "deliverNow"]) expect(sale.properties, k).not.toHaveProperty(k);
    expect(sale.properties).toHaveProperty("lines");
    expect(CATALOG.find((e) => e.name === "sales.create")!.prepare!({ subType: "pos", stationId: 3, status: "final" })).toEqual({ status: "final", subType: "invoice" });
    // lock codes never pass through an assistant
    expect(shown("repairs.create").properties.devices!.items!.properties).not.toHaveProperty("lockSecret");
    expect(shown("repairs.update").properties).not.toHaveProperty("lockSecret");
    // a patch update requires only the id
    expect(shown("contacts.update").required).toEqual(["contactId"]);
    expect(shown("contacts.update").properties).toHaveProperty("mobile");
    expect(shown("products.update").required).toEqual(["productId"]);
  });
  it("gates by module, then connection access, then permission (any of)", () => {
    const e = { kind: "read" as const, module: "repair", permission: ["repair.view_all", "repair.view_own"] };
    expect(gate(fakeSession(["repair.view_own"], { repair: true }), "read", e)).toBeNull();
    expect(gate(fakeSession(["repair.view_own"], { repair: false }), "read", e)).toMatch(/switched off/);
    expect(gate(fakeSession([], { repair: true }), "read", e)).toMatch(/Settings › Roles/);
    expect(gate(fakeSession(["repair.view_own"], { repair: true }, ["repair.view_own"]), "read", e)).toMatch(/lacks/);
    const w = { kind: "write" as const, permission: ["sale.create"] };
    expect(gate(fakeSession(["sale.create"]), "read", w)).toMatch(/read only/);
    expect(gate(fakeSession(["sale.create"]), "write", w)).toBeNull();
  });
});

describe("search / fetch types and reports", () => {
  it("every record type and report is gated by registered permissions", () => {
    for (const [k, t] of Object.entries(RECORD_TYPES)) for (const p of t.permission) expect(PERMISSION_KEYS.has(p), `${k}: ${p}`).toBe(true);
    const keys = new Set<string>();
    for (const r of MCP_REPORTS) {
      expect(keys.has(r.key), r.key).toBe(false); keys.add(r.key);
      for (const p of r.permission) expect(PERMISSION_KEYS.has(p), `${r.key}: ${p}`).toBe(true);
      expect(r.def?.run ?? r.custom, r.key).toBeTruthy();
    }
    expect(keys.has("activity-log")).toBe(false);
    for (const k of ["sales", "profit-loss", "stock-value", "receivables-ageing", "tax", "repair-profit", "rentals"]) expect(keys.has(k), k).toBe(true);
  });
});

import { clientDisplay, maxAccessFor, pkceMatches, redirectMatches, redirectUriProblem, webChatFor } from "../src/lib/mcp/oauth-rules";

describe("OAuth rules (docs/26 slice 2)", () => {
  it("accepts https, loopback http and app schemes as redirect addresses — nothing else", () => {
    expect(redirectUriProblem("https://claude.ai/api/mcp/auth_callback")).toBeNull();
    expect(redirectUriProblem("http://localhost:33418/callback")).toBeNull();
    expect(redirectUriProblem("http://127.0.0.1:5000/cb")).toBeNull();
    expect(redirectUriProblem("cursor://anysphere.cursor-retrieval/oauth/callback")).toBeNull();
    expect(redirectUriProblem("http://evil.example/cb")).toMatch(/https/);
    expect(redirectUriProblem("https://a.example/cb#x")).toMatch(/fragment/);
    expect(redirectUriProblem("javascript:alert(1)")).toMatch(/not allowed/);
    expect(redirectUriProblem("https://user:pw@a.example/cb")).toMatch(/password/);
    expect(redirectUriProblem("not a url")).toBeTruthy();
  });
  it("matches redirect addresses exactly, except a loopback port", () => {
    const reg = ["https://claude.ai/api/mcp/auth_callback", "http://localhost:33418/callback"];
    expect(redirectMatches(reg, "https://claude.ai/api/mcp/auth_callback")).toBe(true);
    expect(redirectMatches(reg, "https://claude.ai/api/mcp/auth_callback/")).toBe(false);
    expect(redirectMatches(reg, "https://claude.ai/api/mcp/auth_callback?x=1")).toBe(false);
    expect(redirectMatches(reg, "http://localhost:51000/callback")).toBe(true);
    expect(redirectMatches(reg, "http://localhost:51000/other")).toBe(false);
    expect(redirectMatches(reg, "http://127.0.0.1:33418/callback")).toBe(false);
  });
  it("checks PKCE S256 (RFC 7636 appendix B example)", async () => {
    expect(await pkceMatches("dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk", "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM")).toBe(true);
    expect(await pkceMatches("dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXx", "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM")).toBe(false);
    expect(await pkceMatches("short", "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM")).toBe(false);
  });
  it("a read-only request can never become write", () => {
    expect(maxAccessFor("read")).toBe("read");
    expect(maxAccessFor("read write")).toBe("write");
    expect(maxAccessFor("")).toBe("write");
    expect(maxAccessFor(undefined)).toBe("write");
  });
  it("names a client by what it can prove", () => {
    expect(clientDisplay("Claude", ["https://claude.ai/api/mcp/auth_callback"])).toMatchObject({ title: "Claude", verified: true });
    expect(clientDisplay("ChatGPT", ["https://chatgpt.com/connector_platform_oauth_redirect"])).toMatchObject({ title: "ChatGPT", verified: true });
    expect(clientDisplay("Claude", ["https://claude.ai.evil.example/cb"])).toMatchObject({ title: "Unverified app (claude.ai.evil.example)", claimed: "Claude", verified: false });
    expect(clientDisplay("Claude Code", ["http://localhost:4000/callback"])).toMatchObject({ title: "Unverified app (this computer)", local: true });
    expect(clientDisplay("My shop helper", ["https://helper.example/cb"])).toMatchObject({ title: "My shop helper", verified: false });
  });
  it("the AI button opens only a chat site the app proved it belongs to", () => {
    expect(webChatFor("Claude", ["https://claude.ai/api/mcp/auth_callback"])).toBe("claude");
    expect(webChatFor("ChatGPT", ["https://chatgpt.com/connector_platform_oauth_redirect"])).toBe("chatgpt");
    expect(webChatFor("Claude", ["https://claude.ai.evil.example/cb"])).toBeNull();
    expect(webChatFor("Claude Code", ["http://localhost:4000/callback"])).toBeNull();
    expect(webChatFor("My shop helper", ["https://helper.example/cb"])).toBeNull();
  });
});

describe("redaction keeps dates", () => {
  it("drops secrets but leaves Dates and other non-plain values as they are", async () => {
    const { dropSecrets } = await import("../src/lib/mcp/redact");
    const at = new Date("2026-11-20T10:00:00Z");
    const out = dropSecrets({ docDate: at, lines: [{ createdAt: at, lockSecret: "1234" }], tokenHash: "x" }) as Record<string, unknown>;
    expect(out.docDate).toBeInstanceOf(Date);
    expect(JSON.parse(JSON.stringify(out))).toEqual({ docDate: at.toISOString(), lines: [{ createdAt: at.toISOString() }] });
  });
});


describe("what an assistant never gets, on lists as on fetch (docs/26 review, 2026-11-25)", () => {
  it("drops share-link tokens and ID numbers, keeps the kitchen token and the ID type", async () => {
    const { dropSecrets } = await import("../src/lib/mcp/redact");
    const out = dropSecrets({ rows: [{ id: 1, displayName: "Asha", publicToken: "abc", idType: "aadhaar", idNumber: "1234 5678 9012", tokenNo: "A12" }, { id: 2, token: "share-me", seller: { idProofNumber: "P1", idProofType: "pan" } }] }) as { rows: Array<Record<string, unknown>> };
    expect(out.rows[0]).toEqual({ id: 1, displayName: "Asha", idType: "aadhaar", tokenNo: "A12" });
    expect(out.rows[1]).toEqual({ id: 2, seller: { idProofType: "pan" } });
  });

  it("hiding a used phone's buy price keeps its buyer and the link to its purchase bill", async () => {
    const { redactFor } = await import("../src/lib/mcp/redact");
    const row = { id: 5, buy_price: "9000", purchase_cost: "9000", buyer_id: 3, buyer_name: "Ravi", buyer_mobile: "+919000000001", purchase_id: 44, purchase_status: "received", purchaseId: 44, seller_name: "Meera" };
    const out = redactFor(fakeSession(["used_devices.view"]), "used_device", row) as Record<string, unknown>;
    expect(out).toEqual({ id: 5, buyer_id: 3, buyer_name: "Ravi", buyer_mobile: "+919000000001", purchase_id: 44, purchase_status: "received", purchaseId: 44 });
  });

  it("a used phone's purchase bill hides the seller without used_devices.view_seller", async () => {
    const { redactFor } = await import("../src/lib/mcp/redact");
    const bill = { id: 9, docNo: "PUR-9", grandTotal: "9000", meta: { usedDevice: { imei: "356", sellerName: "Meera", sellerMobile: "+919", idProofType: "aadhaar", idProofNumber: "1234" } }, supplier: { id: 7, displayName: "Meera" }, lines: [{ productName: "iPhone 12" }] };
    expect(redactFor(fakeSession(["purchase.view_all"]), "used_buy_purchase", bill)).toEqual({ id: 9, docNo: "PUR-9", grandTotal: "9000", meta: { usedDevice: { imei: "356" } }, lines: [{ productName: "iPhone 12" }] });
    expect(redactFor(fakeSession(["purchase.view_all", "used_devices.view_seller"], { used_devices: true }), "used_buy_purchase", bill)).toEqual(bill);
  });
});

describe("timestamps go out in the business's time", () => {
  it("writes the wall clock with its offset, so the day is the business's day", async () => {
    const { localIso } = await import("../src/lib/mcp/protocol");
    const at = new Date("2026-11-24T19:40:05.250Z"); // 01:10 on the 25th in India
    expect(localIso(at, "Asia/Kolkata")).toBe("2026-11-25T01:10:05+05:30");
    expect(localIso(at, "America/New_York")).toBe("2026-11-24T14:40:05-05:00");
    expect(localIso(at, "Asia/Riyadh")).toBe("2026-11-24T22:40:05+03:00");
    expect(localIso(at, "Not/AZone")).toBe(at.toISOString());
  });

  it("a tool result's dates follow the zone it is given; without one they stay as they were", () => {
    const value = { docDate: new Date("2026-11-24T19:40:00Z"), lines: [{ createdAt: new Date("2026-11-24T19:41:00Z"), day: "2026-11-25" }] };
    const local = JSON.parse(textResult(value, false, "Asia/Kolkata").content[0]!.text);
    expect(local).toEqual({ docDate: "2026-11-25T01:10:00+05:30", lines: [{ createdAt: "2026-11-25T01:11:00+05:30", day: "2026-11-25" }] });
    expect(JSON.parse(textResult(value).content[0]!.text).docDate).toBe("2026-11-24T19:40:00.000Z");
  });
});

describe("report redaction and the kitchen token", () => {
  const res = () => ({
    columns: [{ key: "product" }, { key: "qty" }, { key: "cost" }, { key: "profit" }, { key: "sale_value" }],
    rows: [{ product: "Tea", qty: 2, cost: 10, profit: 30, sale_value: 50 }],
    totals: { qty: 2, cost: 10, profit: 30, sale_value: 50 },
    kpis: [{ label: "Net sales" }, { label: "Gross profit" }, { label: "Cost of goods" }, { label: "Stock value" }],
  });
  it("drops cost / profit / stock value for roles that can't see them, like the lists", async () => {
    const { redactReport } = await import("../src/lib/mcp/redact");
    const out = redactReport(fakeSession(["report.sales"]), { perm: "report.sales", group: "sales" }, res());
    expect(out.columns.map((c) => c.key)).toEqual(["product", "qty", "sale_value"]); // "value" is a stock-report rule only
    expect(out.rows[0]).toEqual({ product: "Tea", qty: 2, sale_value: 50 });
    expect(out.totals).toEqual({ qty: 2, sale_value: 50 });
    expect(out.kpis!.map((k) => k.label)).toEqual(["Net sales", "Stock value"]);
    const stock = redactReport(fakeSession(["report.stock"]), { perm: "report.stock", group: "stock" }, res());
    expect(stock.columns.map((c) => c.key)).toEqual(["product", "qty"]);
  });
  it("keeps every column with the permissions, and on reports that are themselves the grant", async () => {
    const { redactReport } = await import("../src/lib/mcp/redact");
    const all = fakeSession(["report.sales", "product.view_purchase_price", "sale.view_profit_on_sale", "product.view_stock_value"]);
    expect(redactReport(all, { perm: "report.sales", group: "sales" }, res()).columns).toHaveLength(5);
    for (const def of [{ perm: "report.profit_loss", group: "profit" }, { perm: "report.stock_value", group: "stock" }, { perm: "report.purchases", group: "purchases" }, { perm: "repair.report.own", group: "sales" }])
      expect(redactReport(fakeSession([def.perm]), def, res()).columns).toHaveLength(5);
  });
  it("keeps an order's token number but drops real tokens", async () => {
    const { dropSecrets } = await import("../src/lib/mcp/redact");
    expect(dropSecrets({ tokenNo: "A12", token_no: "7", publicToken: "x", trackingToken: "y", tokenHash: "z" })).toEqual({ tokenNo: "A12", token_no: "7" });
  });
});

describe("ZATCA status (Saudi Arabia only)", () => {
  it("is offered only to a Saudi business, read only, behind zatca.view", () => {
    const z = CATALOG.filter((e) => e.name.startsWith("zatca."));
    expect(z.map((e) => e.name).sort()).toEqual(["zatca.bill", "zatca.bills", "zatca.status"]);
    for (const e of z) {
      expect(e.kind).toBe("read");
      expect(e.permission).toEqual(["zatca.view"]);
      expect(gate(fakeSession(["zatca.view"]), "read", e)).toMatch(/only for businesses in Saudi Arabia/);
    }
  });
});

describe("tool annotations", () => {
  it("every tool states its three hints and an object schema; each action is its own tool, changes destructive", async () => {
    const { buildServer } = await import("../src/lib/mcp/tools");
    // every permission and every module: the whole catalog becomes tools
    const s = { permissions: new Set(PERMISSION_KEYS), denied: new Set(), locationIds: [], business: { id: 1, enabledModules: Object.fromEntries(OPTIONAL_MODULES.map((m) => [m, true])), timeZone: "Asia/Kolkata" }, user: { id: 1 } } as unknown as Session;
    for (const access of ["read", "write"] as const) {
      const tools = buildServer({ session: s, access, connectionName: "t", connectionId: 1, baseUrl: "https://x" }, () => {}).listTools();
      const names = tools.map((t) => t.name);
      expect(new Set(names).size).toBe(names.length);
      for (const t of tools) {
        expect(t.name, t.name).toMatch(/^[a-zA-Z0-9_-]{1,64}$/);
        expect(t.inputSchema.type, t.name).toBe("object");
        for (const k of ["readOnlyHint", "destructiveHint", "openWorldHint"] as const) expect(typeof t.annotations?.[k], `${t.name}.${k}`).toBe("boolean");
      }
      expect(names).not.toContain("call_action");
      const allowed = CATALOG.filter((e) => !isForbiddenEntry(e) && !gate(s, access, e));
      for (const e of allowed) {
        const t = tools.find((x) => x.name === e.name.replace(/\./g, "_"));
        expect(t, e.name).toBeDefined();
        expect(t!.annotations, e.name).toMatchObject(e.kind === "write" ? { readOnlyHint: false, destructiveHint: true } : { readOnlyHint: true, destructiveHint: false });
        expect(t!.description, e.name).not.toMatch(/\b(sales|purchases|options|rentals|payments|stock)\.(list|create|receive|quote|pay|transfer_receive|take_back_preview)\b/); // names point at tools
      }
      expect(tools.some((t) => t.name === "sales_create")).toBe(access === "write");
      // docs/26: no tool asks for a government ID (seller ID proof, KYC, passport, Aadhaar, PAN …)
      const keys = (v: unknown): string[] => (v && typeof v === "object" ? Object.entries(v).flatMap(([k, x]) => [k, ...keys(x)]) : []);
      for (const t of tools) expect(keys(t.inputSchema).filter((k) => /id_?proof|kyc|passport|aadhaa?r|pan_?(no|number)|licen[cs]e_?(no|number)|^ssn$/i.test(k)), t.name).toEqual([]);
      if (access === "write") expect(tools.find((t) => t.name === "used_devices_buy")!.description).toMatch(/ID proof is never taken here/);
    }
  });
});

describe("how-to guides and forms (docs/26 slice 6)", () => {
  const routes = new Set<string>();
  const walk = (dir: string, at: string) => { for (const e of readdirSync(dir, { withFileTypes: true })) {
    if (e.isDirectory()) walk(`${dir}/${e.name}`, /^\(.*\)$/.test(e.name) ? at : `${at}/${e.name}`);
    else if (e.name === "page.tsx") routes.add(at);
  } };
  walk("src/app", "");
  it("every guide's link, permission and tool is real", () => {
    const wrong = GUIDES.flatMap((x) => [
      ...(routes.has(x.path.split("?")[0]!) ? [] : [`${x.title}: ${x.path}`]),
      ...(x.perm ?? []).filter((p) => p !== "report.*" && !PERMISSION_KEYS.has(p as never)).map((p) => `${x.title}: ${p}`),
      ...(x.tool && !CATALOG.some((e) => e.name === x.tool) ? [`${x.title}: ${x.tool}`] : []),
    ]);
    expect(wrong).toEqual([]);
  });
  it("finds the guide people mean", () => {
    const first = (q: string) => matchGuides(q)[0]?.title;
    expect(first("How do I add a repair?")).toBe("Add a repair job");
    expect(first("customer came back, how do I claim the repair warranty")).toBe("Claim warranty on a repair");
    expect(first("bulk update of prices")).toBe("Change many prices together");
    expect(first("how to close the register")).toBe("Open or close the cash register");
    expect(first("customer wants to return an item")).toBe("Take back sold goods (sales return)");
    expect(first("how to do a purchase")).toBe("Buy stock (purchase)");
    expect(first("give permission to a role")).toBe("Change what a role may do (permissions)");
    expect(first("how to pay salary")).toBe("Pay salaries (payroll)");
    expect(first("run a production batch")).toBe("Make a production batch");
    expect(matchGuides("what is the weather")).toEqual([]);
  });
  it("finds the guides for correcting a bill, the edit limit and the QR menu", () => {
    const first = (q: string) => matchGuides(q)[0]?.title;
    expect(first("how do I edit a delivered repair's bill")).toBe("Edit the bill of a delivered repair");
    expect(first("wrong labour charge on a repair that is already delivered")).toBe("Edit the bill of a delivered repair");
    expect(first("change the late fee after the rental is billed")).toBe("Edit the bill of a rental");
    expect(first("how to edit a sales bill")).toBe("Edit a sales bill");
    expect(first("edit bill")).toBe("Edit a sales bill");
    expect(first("payment was UPI but I entered cash")).toBe("Fix a wrong payment on a bill");
    expect(first("how many days can staff edit a bill")).toBe("Set how long staff can edit bills (edit limit)");
    expect(first("print the QR codes for my tables")).toBe("Set up the QR menu");
    expect(first("send an offer to guests")).toBe("Send an offer to QR menu guests");
    // the older guides still win their own questions
    expect(first("deliver a repair")).toBe("Deliver a repair and bill it");
    expect(first("take back a rental")).toBe("Take a rental back and settle it");
    expect(first("make a bill")).toBe("Make a sales bill");
    expect(first("give a discount on the pos")).toBe("Give a discount on the POS");
    expect(first("collect dues on the pos")).toBe("Collect dues on the POS");
  });
  it("those guides name buttons and fields that are on the screens", () => {
    const at: Record<string, [files: string[], names: string[]]> = {
      "Edit the bill of a delivered repair": [["repairs/EditBill", "repairs/JobView", "payments/OverPaid"], ["Edit bill", "Remove", "+ Part", "+ Outside part", "+ Labour", "Job discount", "New total", "Save bill", "Keep as advance", "Give back now"]],
      "Edit the bill of a rental": [["rentals/EditRentalBill", "rentals/RentalActions", "payments/OverPaid"], ["Edit bill", "Rent", "Late fee", "Damage / loss", "Discount on the rental", "Why", "New total", "Save bill", "Give back now", "Bill so far"]],
      "Fix a wrong payment on a bill": [["payments/FixPayment"], ["Fix", "Save"]],
      "Set how long staff can edit bills (edit limit)": [["settings/RoleForm", "../app/(app)/settings/business/BusinessForm"], ["Edit / delete bills for (days)", "Edit limit", "Same as company", "Own number of days", "Any time", "Save changes"]],
      "Set up the QR menu": [["qr-menu/ArrangeMenu", "qr-menu/ArrangeModals", "qr-menu/TablesCodes", "qr-menu/MenuSettings", "shell/nav"], ["Arrange menu", "Add products", "Tables & codes", "Add tables", "Print all codes", "QR menu settings", "Menu design", "Sold out today", "Save"]],
      "Send an offer to QR menu guests": [["qr-menu/Offers", "qr-menu/MenuSettings", "qr-menu/ArrangeMenu", "../app/(app)/qr-menu/offers/page"], ["+ New offer", "Now", "At a time", "Send now", "Set to send", "Ask to receive offers", "Add offer", "Add banner"]],
    };
    const wrong = Object.entries(at).flatMap(([title, [files, names]]) => {
      const steps = GUIDES.find((x) => x.title === title)?.steps.join(" ") ?? "";
      const screens = files.map((f) => readFileSync(`src/components/${f}${f.endsWith("nav") ? ".ts" : ".tsx"}`, "utf8")).join("\n");
      return names.flatMap((n) => [...(steps.includes(n) ? [] : [`${title}: the steps don't say ${n}`]), ...([`>${n}<`, `"${n}"`, `>${n} (`].some((x) => screens.includes(x)) ? [] : [`${title}: no ${n} on the screens`])]);
    });
    expect(wrong).toEqual([]);
  });
  it("the form's own field lists name real fields", () => {
    const has = (schema: unknown, path: string): boolean => {
      type J = { properties?: Record<string, unknown>; items?: unknown; anyOf?: unknown[] };
      let at = [schema as J];
      for (const k of path.split(".")) {
        at = at.flatMap((j) => (j.anyOf ? (j.anyOf as J[]) : [j])).flatMap((j) => (j.items ? [j.items as J] : [j])).flatMap((j) => (j.anyOf ? (j.anyOf as J[]) : [j]));
        at = at.flatMap((j) => (j.properties?.[k] ? [j.properties[k] as J] : []));
        if (!at.length) return false;
      }
      return true;
    };
    const paths = [...Object.entries(SHOW).flatMap(([e, ps]) => ps.map((p) => [e, p] as const)), ...[...MUST].map((m) => m.split(":") as [string, string])];
    const wrong = paths.filter(([e, p]) => { const entry = CATALOG.find((x) => x.name === e); return !entry || !has(shownSchema(entry), p); }).map((x) => x.join(": "));
    expect(wrong).toEqual([]);
  });
  it("price rules round the way a shop would, never below zero", () => {
    expect(ruled("100", { percent: 5 })).toBe("105");
    expect(ruled("99.99", { percent: 10 })).toBe("109.99");
    expect(ruled("103", { percent: 5, round_to: 5 })).toBe("110");
    expect(ruled("10", { amount: -20 })).toBe("0");
  });
  it("never shows a seller's ID proof, and marks only real musts as required", () => {
    const shown = (n: string) => shownSchema(CATALOG.find((e) => e.name === n)!) as { properties: Record<string, unknown>; required?: string[] };
    expect(shown("used_devices.update").properties).not.toHaveProperty("sellerId");
    expect(shown("contacts.create").required ?? []).not.toContain("creditLimit");
  });
});
