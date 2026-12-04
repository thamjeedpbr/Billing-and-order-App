import { describe, it, expect } from "vitest";
import { EINV_CATALOGUE, PRACTICE_PROVIDER } from "../src/lib/uae/provider-catalogue";
import { accountFields, connectionProblems, connectorOf, genericConfigOf, participantIdOf, practiceConnector } from "../src/lib/uae/providers";
import { PINT_AE_CUSTOMIZATION } from "../src/lib/uae/pint-ae";

/** docs/37 §12 — the provider list and the adapters behind Super admin's per-company choice. */
const flick = { name: "Flick Network", adapter: "generic", support: "setup", genericConfig: { baseUrl: "https://api.flick.test/v3", testBaseUrl: "https://sandbox.flick.test/v3", sendPath: "/documents", authType: "api_key", apiKeyHeader: "x-flick-auth-key", statusField: "exchange_status" } };
const doc = { xml: `<Invoice><cbc:CustomizationID>${PINT_AE_CUSTOMIZATION}</cbc:CustomizationID></Invoice>`, docNo: "INV-7", kind: "invoice" as const, buyerTrn: "100765432100003" };

describe("UAE e-invoicing providers", () => {
  it("lists all 91 on the Ministry's list once, numbered 1–91", () => {
    expect(EINV_CATALOGUE).toHaveLength(91);
    expect(new Set(EINV_CATALOGUE.map((e) => e.code)).size).toBe(91);
    expect(EINV_CATALOGUE.map((e) => e.mofNo)).toEqual(Array.from({ length: 91 }, (_, i) => i + 1));
    expect(EINV_CATALOGUE.find((e) => e.mofNo === 61)).toMatchObject({ code: "acube" });
    expect(EINV_CATALOGUE.find((e) => e.mofNo === 91)).toMatchObject({ code: "zoho", support: "not_supported" }); // own software only
    expect(EINV_CATALOGUE.some((e) => e.code === PRACTICE_PROVIDER.code)).toBe(false);
  });

  it("builds the generic set-up from the provider + account: test address for a test account, live for live", () => {
    expect(genericConfigOf(flick, { env: "test", settings: null })).toMatchObject({ baseUrl: "https://sandbox.flick.test/v3", apiKeyHeader: "x-flick-auth-key", statusField: "exchange_status", provider: "Flick Network" });
    expect(genericConfigOf(flick, { env: "live", settings: { apiKeyHeader: "X-Other" } })).toMatchObject({ baseUrl: "https://api.flick.test/v3", apiKeyHeader: "X-Other" });
  });

  it("says what stops an account from sending", () => {
    expect(connectionProblems(flick, { env: "live", settings: null }, true)).toEqual([]);
    expect(connectionProblems(flick, { env: "live", settings: null }, false)).toEqual(["The API key"]);
    expect(connectionProblems({ ...flick, genericConfig: {} }, { env: "live", settings: null }, true)[0]).toMatch(/provider's API address/);
    expect(connectionProblems({ ...flick, adapter: "wafeq" }, { env: "live", settings: null }, true)[0]).toMatch(/not built yet/);
    expect(connectionProblems({ ...flick, adapter: "acube" }, { env: "live", settings: null }, false)).toEqual(["The A-Cube login email", "The A-Cube password"]);
    expect(connectionProblems({ ...flick, adapter: "qvalia" }, { env: "live", settings: { username: "5560000001" } }, true)).toEqual([]);
    expect(connectionProblems({ ...flick, support: "not_supported" }, { env: "live", settings: null }, true)[0]).toMatch(/can't be used/);
    expect(connectionProblems({ name: "Practice", adapter: "sandbox", support: "test", genericConfig: null }, { env: "test", settings: null }, false)).toEqual([]);
  });

  it("asks only for the fields the provider's sign-in needs", () => {
    expect(accountFields(flick).map((f) => f.key)).toEqual(["secret", "participantId"]);
    expect(accountFields({ ...flick, genericConfig: { authType: "oauth2" } }).map((f) => f.label)).toEqual(["Client ID", "Client secret", expect.any(String)]);
    expect(accountFields({ ...flick, adapter: "sandbox" })).toEqual([]);
  });

  it("the practice provider delivers a correct bill and refuses a wrong one, with no network", async () => {
    const c = practiceConnector();
    expect(await c.send(doc)).toMatchObject({ state: "delivered", aspId: "PRACTICE-INV-7" });
    expect(await c.send({ ...doc, xml: "<Invoice/>", buyerTrn: "123" })).toMatchObject({ state: "rejected", errors: [expect.stringMatching(/PINT AE/), expect.stringMatching(/TRN/)] });
  });

  it("sends through the generic adapter with the account's key; an unbuilt adapter refuses without calling out", async () => {
    const calls: Array<{ url: string; headers: Record<string, string> }> = [];
    const f = async (url: string, init: { headers: Record<string, string> }) => { calls.push({ url, headers: init.headers }); return { status: 201, text: async () => JSON.stringify({ id: "F-1", exchange_status: "sent" }) }; };
    expect(await connectorOf(flick, { env: "test", settings: null }, "k-1", f as never).send(doc)).toMatchObject({ state: "sent", aspId: "F-1" });
    expect(calls[0]).toMatchObject({ url: "https://sandbox.flick.test/v3/documents", headers: { "x-flick-auth-key": "k-1" } });
    expect(await connectorOf({ ...flick, adapter: "wafeq" }, { env: "live", settings: null }, "k", f as never).send(doc)).toMatchObject({ state: "rejected" });
    expect(await connectorOf({ ...flick, adapter: "qvalia" }, { env: "live", settings: null }, "k", f as never).send(doc)).toMatchObject({ state: "rejected", errors: [expect.stringMatching(/account number/)] });
    expect(calls).toHaveLength(1);
  });

  it("makes the Peppol ID from the TRN", () => {
    expect(participantIdOf("100223344500003")).toBe("0235:1002233445");
    expect(participantIdOf("12345")).toBeNull();
  });
});
