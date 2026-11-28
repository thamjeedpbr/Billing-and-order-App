import { afterEach, describe, expect, it, vi } from "vitest";
import { quikpairDriver } from "../src/lib/whatsapp/drivers/quikpair";
import { metaDriver } from "../src/lib/whatsapp/drivers/meta";
import { hmacHex } from "../src/lib/whatsapp/shape";
import { previewOf } from "../src/lib/services/whatsapp-inbox";

vi.mock("server-only", () => ({}));

/**
 * docs/31 §B2 — the driver contract: signatures, webhook parsing into one shape, the bodies sent, error handling.
 * `fetch` is stubbed; no network.
 */
afterEach(() => vi.unstubAllGlobals());

type Call = { url: string; method: string; headers: Record<string, string>; body: unknown };
function stub(answer: (c: Call) => Response) {
  const calls: Call[] = [];
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const headers = Object.fromEntries(new Headers(init?.headers).entries());
    const c: Call = { url: String(input), method: init?.method ?? "GET", headers, body: init?.body ? JSON.parse(String(init.body)) : undefined };
    calls.push(c);
    return answer(c);
  });
  return calls;
}
const ok = (j: unknown, status = 200) => new Response(JSON.stringify(j), { status, headers: { "content-type": "application/json" } });

describe("Quikpair driver", () => {
  const qp = quikpairDriver({ apiKey: "qp_wa_test_abc" });

  it("accepts its signature and refuses a wrong or stale one", async () => {
    const raw = JSON.stringify({ id: "evt_1", event: "message.received" });
    const t = Math.floor(Date.now() / 1000);
    const good = new Headers({ "x-quikpair-signature": `t=${t},v1=${await hmacHex("whsec_x", `${t}.${raw}`)}` });
    expect(await qp.verifyWebhook(good, raw, "whsec_x")).toBe(true);
    expect(await qp.verifyWebhook(good, raw + " ", "whsec_x")).toBe(false);
    expect(await qp.verifyWebhook(good, raw, "whsec_other")).toBe(false);
    expect(await qp.verifyWebhook(good, raw, "whsec_x", (t + 301) * 1000)).toBe(false);
    expect(await qp.verifyWebhook(new Headers(), raw, "whsec_x")).toBe(false);
    expect(await qp.verifyWebhook(good, raw, null)).toBe(false);
  });

  it("reads messages, photos, echoes and statuses", () => {
    const [text] = qp.parseWebhook({ event: "message.received", created_at: "2026-11-28T10:00:00Z", data: { message: { id: "msg_1", wamid: "wamid.A", from: "919446088633", name: "Rahul", type: "text", text: { body: "2 kg onion" }, timestamp: "2026-11-28T09:59:58Z" } } });
    expect(text).toMatchObject({ kind: "message", direction: "in", providerId: "msg_1", wamid: "wamid.A", waId: "919446088633", name: "Rahul", type: "text", body: "2 kg onion", media: null });
    expect(text!.kind === "message" && text!.at.toISOString()).toBe("2026-11-28T09:59:58.000Z");

    const [img] = qp.parseWebhook({ event: "message.received", data: { message: { id: "msg_2", from: "919446088633", type: "image", image: { id: "1234567", mime_type: "image/jpeg", caption: "my list" } } } });
    expect(img).toMatchObject({ type: "image", body: "my list", media: { ref: "1234567", mime: "image/jpeg" } });

    const [echo] = qp.parseWebhook({ event: "message.echo", data: { message: { id: "msg_3", to: "919446088633", type: "text", text: { body: "Ready by 5" } } } });
    expect(echo).toMatchObject({ kind: "message", direction: "out", waId: "919446088633", body: "Ready by 5" });

    const [st] = qp.parseWebhook({ event: "message.status", created_at: "2026-11-28T10:01:00Z", data: { message: { id: "msg_9", wamid: "wamid.Z", status: "failed", error: { code: "recipient_unavailable", message: "Not on WhatsApp" } } } });
    expect(st).toMatchObject({ kind: "status", providerId: "msg_9", wamid: "wamid.Z", status: "failed", error: "Not on WhatsApp" });

    expect(qp.parseWebhook({ event: "message.status", data: { message: { id: "msg_9", status: "skipped" } } })).toEqual([]);
    expect(qp.parseWebhook({ event: "template.status", data: {} })).toEqual([]);
    expect(qp.parseWebhook({ event: "account.status", data: { account: { status: "connected", event: "quality", compliance_status: "flagged" } } })).toEqual([{ kind: "account", status: "connected", note: "quality · flagged" }]);
  });

  it("sends Meta-shaped messages with an idempotency key, and says when to retry", async () => {
    const calls = stub((c) => (c.url.endsWith("/messages") ? ok({ id: "msg_10", status: "queued" }, 202) : ok({}, 404)));
    const r = await qp.send({ to: "919446088633", type: "text", text: "Hello" }, "bo-1-5");
    expect(r).toEqual({ ok: true, providerId: "msg_10", wamid: null });
    expect(calls[0]).toMatchObject({ method: "POST", url: "https://backend.quikpair.com/api/v1/whatsapp/messages", body: { to: "919446088633", type: "text", text: { body: "Hello", preview_url: false } } });
    expect(calls[0]!.headers["idempotency-key"]).toBe("bo-1-5");
    expect(calls[0]!.headers.authorization).toBe("Bearer qp_wa_test_abc");

    stub(() => ok({ error: { code: "outside_customer_window", message: "More than 24 hours" } }, 422));
    expect(await qp.send({ to: "1", type: "text", text: "x" })).toEqual({ ok: false, error: "More than 24 hours", code: "outside_customer_window", retry: false });
    stub(() => ok({ error: { code: "rate_limited", message: "slow down" } }, 429));
    expect(await qp.send({ to: "1", type: "text", text: "x" })).toMatchObject({ ok: false, retry: true });
    stub(() => ok({ error: { code: "invalid_api_key" } }, 401));
    await expect(qp.checkAccount()).rejects.toThrow(/refused the API key/);
  });

  it("registers its webhook, replacing one left at the same URL", async () => {
    const calls = stub((c) => {
      if (c.method === "GET") return ok({ data: [{ id: "we_old", url: "https://app.example/api/whatsapp/hook/abc" }, { id: "we_other", url: "https://elsewhere" }] });
      if (c.method === "DELETE") return new Response(null, { status: 204 });
      return ok({ id: "we_new", secret: "whsec_new" }, 201);
    });
    expect(await qp.registerWebhook!("https://app.example/api/whatsapp/hook/abc")).toEqual({ id: "we_new", secret: "whsec_new" });
    expect(calls.map((c) => `${c.method} ${c.url.split("/whatsapp/")[1]}`)).toEqual(["GET webhook-endpoints", "DELETE webhook-endpoints/we_old", "POST webhook-endpoints"]);
    expect(calls[2]!.body).toMatchObject({ url: "https://app.example/api/whatsapp/hook/abc", events: expect.arrayContaining(["message.received", "message.status", "message.echo"]) });
  });
});

describe("Meta driver", () => {
  const meta = metaDriver({ token: "EAAG", phoneNumberId: "1098765432" });

  it("checks the app secret signature", async () => {
    const raw = '{"entry":[]}';
    expect(await meta.verifyWebhook(new Headers({ "x-hub-signature-256": `sha256=${await hmacHex("appsecret", raw)}` }), raw, "appsecret")).toBe(true);
    expect(await meta.verifyWebhook(new Headers({ "x-hub-signature-256": `sha256=${await hmacHex("other", raw)}` }), raw, "appsecret")).toBe(false);
  });

  it("reads messages with the sender's name, statuses and app echoes; ignores another number's events", () => {
    const body = {
      entry: [{ changes: [
        { field: "messages", value: { metadata: { phone_number_id: "1098765432" }, contacts: [{ wa_id: "919446088633", profile: { name: "Asha" } }],
          messages: [{ id: "wamid.1", from: "919446088633", timestamp: "1764324000", type: "audio", audio: { id: "555", mime_type: "audio/ogg; codecs=opus" } }],
          statuses: [{ id: "wamid.out", status: "read", timestamp: "1764324010" }] } },
        { field: "smb_message_echoes", value: { metadata: { phone_number_id: "1098765432" }, message_echoes: [{ id: "wamid.2", from: "1098765432", to: "919446088633", type: "text", text: { body: "Coming" } }] } },
        { field: "messages", value: { metadata: { phone_number_id: "999" }, messages: [{ id: "wamid.x", from: "1", type: "text", text: { body: "not ours" } }] } },
      ] }],
    };
    const out = meta.parseWebhook(body);
    expect(out).toHaveLength(3);
    expect(out[0]).toMatchObject({ kind: "message", direction: "in", wamid: "wamid.1", name: "Asha", type: "audio", media: { ref: "555", mime: "audio/ogg; codecs=opus" } });
    expect(out[0]!.kind === "message" && out[0]!.at.getTime()).toBe(1764324000_000);
    expect(out[1]).toMatchObject({ kind: "status", wamid: "wamid.out", status: "read" });
    expect(out[2]).toMatchObject({ kind: "message", direction: "out", waId: "919446088633", body: "Coming" });
  });

  it("sends through the phone number, and downloads a file in two steps", async () => {
    const calls = stub((c) => {
      if (c.url.endsWith("/1098765432/messages")) return ok({ messages: [{ id: "wamid.sent" }] });
      if (c.url.endsWith("/555")) return ok({ url: "https://lookaside.fbsbx.com/x", mime_type: "audio/ogg" });
      if (c.url.startsWith("https://lookaside")) return new Response(new Uint8Array([1, 2, 3]), { headers: { "content-type": "audio/ogg" } });
      return ok({ error: { message: "Invalid OAuth access token", code: 190 } }, 401);
    });
    expect(await meta.send({ to: "919446088633", type: "document", link: "https://app.example/i/1.pdf", filename: "Bill-1.pdf", caption: "Your bill" })).toEqual({ ok: true, providerId: "wamid.sent", wamid: "wamid.sent" });
    expect(calls[0]!.body).toEqual({ messaging_product: "whatsapp", recipient_type: "individual", to: "919446088633", type: "document", document: { link: "https://app.example/i/1.pdf", caption: "Your bill", filename: "Bill-1.pdf" } });
    const f = await meta.fetchMedia("555");
    expect([...f.bytes]).toEqual([1, 2, 3]);
    expect(f.mime).toBe("audio/ogg");
    expect(calls.at(-1)!.headers.authorization).toBe("Bearer EAAG");
    await expect(metaDriver({ token: "bad", phoneNumberId: "1" }).checkAccount()).rejects.toThrow(/Invalid OAuth access token \(code 190\)/);
  });
});

describe("chat list lines", () => {
  it("names the kind of message", () => {
    expect(previewOf({ type: "image", body: "my list", direction: "in" })).toBe("📷 Photo: my list");
    expect(previewOf({ type: "audio", body: null, direction: "in" })).toBe("🎤 Voice message");
    expect(previewOf({ type: "text", body: "2 kg\n onion", direction: "in" })).toBe("2 kg onion");
  });
});
