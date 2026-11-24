import { describe, it, expect } from "vitest";
import { ASP_DEFAULTS, aspConfig, aspConfigProblems, extraHeaders, genericConnector, pick, readReply, sendRequest, type AspConfig } from "../src/lib/uae/asp";
import { ASP_PROVIDERS } from "../src/lib/uae/asp-providers";

/** UAE ASP connector (docs/modules/tax-and-invoice-templates.md §UAE ASP connector) against a fake ASP. */
const cfg = (o: Partial<AspConfig> = {}): AspConfig => ({ ...ASP_DEFAULTS, enabled: true, provider: "TronStride FZC", baseUrl: "https://asp.test/v1/", ...o });
const doc = { xml: "<Invoice>ü</Invoice>", docNo: "INV-1", kind: "invoice" as const, buyerTrn: "100000000000003" };
type Call = { url: string; init: { method: string; headers: Record<string, string>; body?: string } };
function fakeAsp(replies: Array<[number, unknown]>) {
  const calls: Call[] = [];
  const f = async (url: string, init: Call["init"]) => {
    calls.push({ url, init });
    const [status, body] = replies.shift() ?? [500, null];
    if (status === -1) throw new Error("ECONNRESET");
    return { status, text: async () => (body == null ? "" : typeof body === "string" ? body : JSON.stringify(body)) };
  };
  return { f, calls };
}

describe("UAE ASP connector", () => {
  it("has the Ministry's 88 providers", () => { expect(ASP_PROVIDERS).toHaveLength(88); expect(new Set(ASP_PROVIDERS).size).toBe(88); });

  it("reads its settings with defaults and says what is missing", () => {
    const c = aspConfig({ uae: { asp: { enabled: true, baseUrl: "https://x.ae", authType: "oauth2", secretSealed: "s" } } });
    expect(c).toMatchObject({ enabled: true, auto: true, sendPath: "/invoices", authType: "oauth2", body: "xml", secretSealed: "s" });
    expect(aspConfigProblems(c, true)).toEqual(["Choose your ASP", "The client ID", "The token URL (https://…)"]);
    expect(aspConfigProblems(cfg(), false)).toEqual(["The API key"]);
    expect(aspConfigProblems(cfg(), true)).toEqual([]);
  });

  it("sends the XML raw, or wrapped in JSON (base64 or text), with the sign-in and extra headers", () => {
    const h = { "X-API-Key": "k" };
    const raw = sendRequest(cfg({ extraHeaders: "X-Tenant: 42\nAuthorization: nope" }), doc, h);
    expect(raw.url).toBe("https://asp.test/v1/invoices");
    expect(raw.init.headers).toMatchObject({ "X-Tenant": "42", "X-API-Key": "k", "Content-Type": "application/xml" });
    expect(raw.init.headers.Authorization).toBeUndefined(); // never from the extra headers
    expect(raw.init.body).toBe(doc.xml);
    const b = JSON.parse(sendRequest(cfg({ body: "json_base64", jsonField: "invoice.content" }), doc, h).init.body!);
    expect(new TextDecoder().decode(Uint8Array.from(atob(b.invoice.content), (c) => c.charCodeAt(0)))).toBe(doc.xml);
    expect(JSON.parse(sendRequest(cfg({ body: "json_xml" }), doc, h).init.body!)).toEqual({ document: doc.xml });
    expect(extraHeaders("A: 1\n bad line\nHost: x")).toEqual({ A: "1" });
  });

  it("reads the ASP's answers", () => {
    const c = cfg({ idPath: "data.id", statusField: "data.state", errorsPath: "data.errors" });
    expect(pick({ a: [{ b: 3 }] }, "a[0].b")).toBe(3);
    expect(readReply(c, 202, JSON.stringify({ data: { id: 77, state: "Processing" } }))).toMatchObject({ state: "sent", aspId: "77", status: "Processing" });
    expect(readReply(c, 200, JSON.stringify({ data: { id: "a", state: "DELIVERED" } })).state).toBe("delivered");
    expect(readReply(c, 200, JSON.stringify({ data: { state: "Rejected", errors: [{ message: "BR-AE-01 TRN missing" }] } }))).toMatchObject({ state: "rejected", errors: ["BR-AE-01 TRN missing"] });
    expect(readReply(c, 422, JSON.stringify({ data: { errors: ["bad"] } }))).toMatchObject({ state: "rejected", errors: ["bad"] });
    expect(readReply(c, 401, "").errors[0]).toMatch(/sign-in/);
    expect(readReply(c, 503, "").state).toBe("retry");
    expect(readReply(c, 429, "").state).toBe("retry");
    expect(readReply(c, 0, "").state).toBe("retry");
    expect(readReply(c, 400, "plain text reason").errors).toEqual(["plain text reason"]);
  });

  it("basic and bearer sign-in", async () => {
    const a = fakeAsp([[201, { id: "1" }]]);
    await genericConnector(cfg({ authType: "basic", username: "shop" }), "pw", a.f).send(doc);
    expect(a.calls[0]!.init.headers.Authorization).toBe(`Basic ${btoa("shop:pw")}`);
    const b = fakeAsp([[201, { id: "1" }]]);
    await genericConnector(cfg({ authType: "bearer" }), "tok", b.f).send(doc);
    expect(b.calls[0]!.init.headers.Authorization).toBe("Bearer tok");
  });

  it("OAuth 2: token first, then the invoice; a failed token is a sign-in error", async () => {
    const c = cfg({ authType: "oauth2", username: "cid", tokenUrl: "https://auth.asp.test/token", scope: "einvoice" });
    const a = fakeAsp([[200, { access_token: "AT", expires_in: 3600 }], [202, { id: "X9", status: "queued" }]]);
    const o = await genericConnector(c, "sec", a.f).send(doc);
    expect(a.calls[0]!.url).toBe("https://auth.asp.test/token");
    expect(new URLSearchParams(a.calls[0]!.init.body)).toEqual(new URLSearchParams({ grant_type: "client_credentials", client_id: "cid", client_secret: "sec", scope: "einvoice" }));
    expect(a.calls[1]!.init.headers.Authorization).toBe("Bearer AT");
    expect(o).toMatchObject({ state: "sent", aspId: "X9" });
    const bad = await genericConnector(c, "sec", fakeAsp([[401, { error: "invalid_client" }]]).f).send(doc);
    expect(bad.state).toBe("rejected"); expect(bad.errors[0]).toMatch(/Sign-in to the ASP failed \(401\)/);
    expect((await genericConnector(c, "sec", fakeAsp([[503, null]]).f).send(doc)).state).toBe("retry");
  });

  it("status call and connection test", async () => {
    const a = fakeAsp([[200, { id: "X9", status: "Reported" }]]);
    const o = await genericConnector(cfg(), "k", a.f).status("X 9");
    expect(a.calls[0]!.url).toBe("https://asp.test/v1/invoices/X%209"); expect(a.calls[0]!.init.method).toBe("GET");
    expect(o.state).toBe("delivered");
    expect(await genericConnector(cfg(), "k", fakeAsp([[404, null]]).f).test()).toMatchObject({ ok: true });
    expect(await genericConnector(cfg(), "k", fakeAsp([[403, null]]).f).test()).toMatchObject({ ok: false });
    expect(await genericConnector(cfg(), "k", fakeAsp([[-1, null]]).f).test()).toMatchObject({ ok: false });
    expect((await genericConnector(cfg({ statusPath: "" }), "k", fakeAsp([]).f).status("1")).errors[0]).toMatch(/no status call/);
  });
});
