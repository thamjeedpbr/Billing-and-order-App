import { describe, it, expect } from "vitest";
import { acubeConnector, jwtExpiry, readAcube } from "../src/lib/uae/adapters/acube";
import { qvaliaConnector, qvaliaIdempotencyKey, qvaliaPaths, readQvalia } from "../src/lib/uae/adapters/qvalia";
import { memoryTokenStore } from "../src/lib/uae/adapters/token";
import { CONNECT_GUIDES, connectGuideOf } from "../src/lib/uae/adapters/guides";
import { connectorOf } from "../src/lib/uae/providers";

/** docs/37 §6.3 — the A-Cube and Qvalia built-in adapters, against a fake provider (no network). */
const doc = { xml: "<Invoice>INV-9</Invoice>", docNo: "INV/9", kind: "invoice" as const, buyerTrn: "100765432100003" };
type Call = { url: string; init: { method: string; headers: Record<string, string>; body?: string } };
function fake(replies: Array<[number, unknown]>) {
  const calls: Call[] = [];
  const f = async (url: string, init: Call["init"]) => {
    calls.push({ url, init });
    const [status, body] = replies.shift() ?? [500, null];
    if (status === -1) throw new Error("ECONNRESET");
    return { status, text: async () => (body == null ? "" : typeof body === "string" ? body : JSON.stringify(body)) };
  };
  return { f: f as never, calls };
}
const b64 = (o: object) => btoa(JSON.stringify(o)).replace(/=+$/, "").replace(/\+/g, "-").replace(/\//g, "_");
const jwt = (expSec: number) => `${b64({ alg: "HS256" })}.${b64({ exp: expSec })}.sig`;
const inADay = () => Math.floor(Date.now() / 1000) + 86_400;

describe("A-Cube adapter", () => {
  const acct = { env: "test" as const, email: "ops@quikpair.test", password: "pw" };

  it("signs in, keeps the token, and sends the bill as XML", async () => {
    const t = jwt(inADay());
    const { f, calls } = fake([[200, { token: t }], [201, { uuid: "u-1", status: "processed" }], [201, { uuid: "u-2", status: "processed" }]]);
    const store = memoryTokenStore();
    const c = acubeConnector(acct, f, store);
    expect(await c.send(doc)).toMatchObject({ state: "sent", aspId: "u-1", http: 201 });
    expect(calls[0]!).toMatchObject({ url: "https://common.api.acubeapi.com/login", init: { method: "POST" } });
    expect(JSON.parse(calls[0]!.init.body!)).toEqual({ email: "ops@quikpair.test", password: "pw", environment: "sandbox" });
    expect(calls[1]!).toMatchObject({ url: "https://ae-sandbox.api.acubeapi.com/invoices", init: { headers: { Authorization: `Bearer ${t}`, "Content-Type": "application/xml" }, body: doc.xml } });
    expect(store.current?.value).toBe(t);
    expect(store.current?.expiresAt.getTime()).toBe(jwtExpiry(t)!.getTime());
    await c.send(doc); // the kept token — no second login
    expect(calls.map((c) => c.url)).toEqual(["https://common.api.acubeapi.com/login", "https://ae-sandbox.api.acubeapi.com/invoices", "https://ae-sandbox.api.acubeapi.com/invoices"]);
  });

  it("signs in again when the kept token is near its end or refused", async () => {
    const old = memoryTokenStore({ value: "old", expiresAt: new Date(Date.now() + 60_000) });
    const a = fake([[200, { token: jwt(inADay()) }], [201, { uuid: "u-3" }]]);
    await acubeConnector(acct, a.f, old).send(doc);
    expect(a.calls[0]!.url).toMatch(/login$/);

    const kept = memoryTokenStore({ value: "stale", expiresAt: new Date(Date.now() + 3_600_000) });
    const b = fake([[401, { message: "Expired JWT" }], [200, { token: "fresh" }], [201, { uuid: "u-4", status: "delivered" }]]);
    expect(await acubeConnector(acct, b.f, kept).send(doc)).toMatchObject({ state: "delivered", aspId: "u-4" });
    expect(b.calls.map((c) => c.init.headers.Authorization ?? "login")).toEqual(["Bearer stale", "login", "Bearer fresh"]);
    expect(kept.current?.value).toBe("fresh");
  });

  it("says a wrong password plainly and never sends", async () => {
    const { f, calls } = fake([[401, { message: "Invalid credentials." }]]);
    const o = await acubeConnector(acct, f, memoryTokenStore()).send(doc);
    expect(o).toMatchObject({ state: "rejected", aspId: null });
    expect(o.errors[0]).toMatch(/Sign-in to A-Cube failed \(401\)/);
    expect(calls).toHaveLength(1);
    expect(await acubeConnector({ ...acct, password: "" }, f).send(doc)).toMatchObject({ state: "rejected", errors: [expect.stringMatching(/email and password/)] });
  });

  it("sends credit notes to their own path and asks their status there", async () => {
    const { f, calls } = fake([[200, { token: "t" }], [201, { uuid: "c-1", status: "processed" }], [200, { uuid: "c-1", status: "accepted" }]]);
    const c = acubeConnector(acct, f, memoryTokenStore());
    const sent = await c.send({ ...doc, kind: "credit" });
    expect(sent).toMatchObject({ state: "sent", aspId: "cn:c-1" });
    expect(await c.status(sent.aspId!)).toMatchObject({ state: "delivered", aspId: "cn:c-1" });
    expect(calls.slice(1).map((c) => c.url)).toEqual(["https://ae-sandbox.api.acubeapi.com/credit-notes", "https://ae-sandbox.api.acubeapi.com/credit-notes/c-1"]);
  });

  it("reads A-Cube's answers in our words", () => {
    expect(readAcube(400, JSON.stringify({ violations: [{ propertyPath: "cbc:ID", message: "BR-02 missing" }] }))).toMatchObject({ state: "rejected" });
    expect(readAcube(422, "").errors[0]).toMatch(/refused it \(422\)/);
    expect(readAcube(503, "")).toMatchObject({ state: "retry" });
    expect(readAcube(0, "")).toMatchObject({ state: "retry" });
    expect(readAcube(200, JSON.stringify({ uuid: "x", status: "rejected" }))).toMatchObject({ state: "rejected", aspId: "x" });
    expect(readAcube(200, JSON.stringify({ uuid: "x", status: "delivery_failed" }))).toMatchObject({ state: "sent" });
  });

  it("tests the connection by listing legal entities; live uses the live hosts", async () => {
    const { f, calls } = fake([[200, { token: "t" }], [200, []]]);
    expect(await acubeConnector({ ...acct, env: "live" }, f, memoryTokenStore()).test()).toMatchObject({ ok: true, message: expect.stringMatching(/live/) });
    expect(JSON.parse(calls[0]!.init.body!).environment).toBe("production");
    expect(calls[1]!.url).toBe("https://ae.api.acubeapi.com/legal-entities");
  });

  it("is reached through connectorOf with the account's email and the token store", async () => {
    const { f, calls } = fake([[200, { token: "t" }], [201, { uuid: "u-9" }]]);
    const store = memoryTokenStore();
    const c = connectorOf({ name: "A-Cube", adapter: "acube", support: "built_in", genericConfig: null }, { env: "test", settings: { username: "ops@quikpair.test" } }, "pw", f, { tokens: store });
    expect(await c.send(doc)).toMatchObject({ state: "sent", aspId: "u-9" });
    expect(JSON.parse(calls[0]!.init.body!).email).toBe("ops@quikpair.test");
    expect(store.current?.value).toBe("t");
  });
});

describe("Qvalia adapter", () => {
  const direct = { env: "test" as const, apiKey: "qk-1", regNo: "5560000001" };
  const partner = { ...direct, regNo: "P-77", partner: true, childRegNo: "C-12" };

  it("builds direct and partner paths, and says what is missing", () => {
    expect(qvaliaPaths(direct)).toEqual({ tx: "/transaction/5560000001", account: "/account/5560000001", tokenFor: "5560000001" });
    expect(qvaliaPaths(partner)).toEqual({ tx: "/partner/P-77/transaction/C-12", account: "/partner/P-77/account/C-12", tokenFor: "P-77" });
    expect(qvaliaPaths({ ...partner, childRegNo: null })).toMatchObject({ problem: expect.stringMatching(/Company at the provider/) });
    expect(qvaliaPaths({ ...direct, regNo: "" })).toMatchObject({ problem: expect.stringMatching(/account number/) });
  });

  it("makes the same Idempotency-Key for the same bill, in Qvalia's characters", async () => {
    const k = await qvaliaIdempotencyKey(doc);
    expect(k).toMatch(/^qp-invoice-INV_9-[0-9a-f]{24}$/);
    expect(k).toMatch(/^[\w.:@+-]{8,255}$/);
    expect(await qvaliaIdempotencyKey(doc)).toBe(k);
    expect(await qvaliaIdempotencyKey({ ...doc, xml: "<Invoice>other</Invoice>" })).not.toBe(k);
  });

  it("sends with the key as is (no Bearer) and reads the integration id", async () => {
    const { f, calls } = fake([[200, { status: "success", data: { integrationId: "int-1" } }]]);
    expect(await qvaliaConnector(direct, f).send(doc)).toMatchObject({ state: "sent", aspId: "int-1" });
    expect(calls[0]!).toMatchObject({ url: "https://api-test.qvalia.com/transaction/5560000001/invoices/outgoing", init: { method: "POST", body: doc.xml,
      headers: { Authorization: "qk-1", "Content-Type": "application/xml", "Idempotency-Key": await qvaliaIdempotencyKey(doc) } } });
  });

  it("sends a partner company's bill under its child account; credit notes to their own path", async () => {
    const { f, calls } = fake([[200, { status: "success", data: { integrationId: "int-2" } }]]);
    expect(await qvaliaConnector({ ...partner, env: "live" }, f).send({ ...doc, kind: "credit" })).toMatchObject({ aspId: "cn:int-2" });
    expect(calls[0]!.url).toBe("https://api.qvalia.com/partner/P-77/transaction/C-12/creditnotes/outgoing");
  });

  it("treats a repeat as already there, and a validation error as refused", async () => {
    expect(readQvalia(409, JSON.stringify({ status: "error", type: "E_CONFLICT", data: "Duplicate", metadata: { integrationId: "int-1" } }))).toMatchObject({ state: "sent", aspId: "int-1", errors: [] });
    expect(readQvalia(422, JSON.stringify({ status: "error", type: "E_VALIDATION", data: "BuyerReference missing" }))).toMatchObject({ state: "rejected", errors: ["BuyerReference missing"] });
    expect(readQvalia(401, "")).toMatchObject({ state: "rejected", errors: [expect.stringMatching(/API key/)] });
    expect(readQvalia(429, "")).toMatchObject({ state: "retry" });
  });

  it("reads the status words", async () => {
    const { f, calls } = fake([
      [200, { status: "success", data: { status: { status: "processed" } } }],
      [200, { status: "success", data: { status: { status: "pending" } } }],
      [200, { status: "success", data: { status: { status: "error" } } }],
      [404, null],
    ]);
    const c = qvaliaConnector(direct, f);
    expect(await c.status("int-1")).toMatchObject({ state: "delivered", aspId: "int-1" });
    expect(await c.status("int-1")).toMatchObject({ state: "sent" });
    expect(await c.status("cn:int-2")).toMatchObject({ state: "rejected", aspId: "cn:int-2" });
    expect(await c.status("int-3")).toMatchObject({ state: "sent", status: "no status yet" });
    expect(calls[0]!.url).toBe("https://api-test.qvalia.com/account/5560000001/action/invoice/outgoing/status/int-1");
    expect(calls[2]!.url).toMatch(/status\/int-2$/);
  });

  it("tests the key against the account number", async () => {
    const ok = fake([[200, { status: "success" }]]);
    expect(await qvaliaConnector(direct, ok.f).test()).toMatchObject({ ok: true });
    expect(ok.calls[0]!).toMatchObject({ url: "https://api-test.qvalia.com/token/5560000001", init: { method: "POST" } });
    const no = fake([[401, null]]);
    expect(await qvaliaConnector(direct, no.f).test()).toMatchObject({ ok: false, message: expect.stringMatching(/Test mode/) });
    expect(await qvaliaConnector({ ...direct, apiKey: "" }, no.f).test()).toMatchObject({ ok: false });
  });

  it("is reached through connectorOf; a company ref makes it a partner account", async () => {
    const { f, calls } = fake([[200, { status: "success", data: { integrationId: "int-5" } }]]);
    const p = { name: "Qvalia", adapter: "qvalia", support: "built_in", genericConfig: null };
    await connectorOf(p, { env: "test", settings: { username: "P-77" } }, "qk", f, { companyRef: "C-12" }).send(doc);
    expect(calls[0]!.url).toBe("https://api-test.qvalia.com/partner/P-77/transaction/C-12/invoices/outgoing");
  });
});

describe("connect guides", () => {
  it("has plans, sign-up, docs and steps for each built-in provider", () => {
    for (const g of Object.values(CONNECT_GUIDES)) {
      for (const u of [g.plans.url, g.signup.url, g.docsUrl]) expect(u).toMatch(/^https:\/\//);
      expect(g.steps.length).toBeGreaterThanOrEqual(3);
    }
    expect(connectGuideOf("qvalia")?.name).toBe("Qvalia");
    expect(connectGuideOf("generic")).toBeNull();
  });
});
