import { WaError, type WaAccount, type WaDriver, type WaInbound, type WaOutgoing, type WaSendResult } from "../types";
import { asObj, asStr, bodyOf, hmacHex, mediaOf, outgoingBody, sameText, timeOf } from "../shape";

/**
 * Quikpair's public WhatsApp API (Quikpair-Backend docs/WHATSAPP_PUBLIC_API.md), the default provider. The number is
 * connected in Quikpair; here we hold the company's API key (`qp_wa_…`), register our webhook endpoint (its `whsec_`
 * secret signs every event) and send Meta-shaped messages.
 *
 * Events: `message.received`, `message.echo` (staff wrote from the WhatsApp Business app), `message.status`,
 * `account.status`. Signature: `X-QuikPair-Signature: t=<unix>,v1=<hex>`, v1 = HMAC-SHA256(secret, "<t>.<raw body>"),
 * at most 5 minutes old. `fetch` is looked up at call time so tests can stub it.
 */
export const QUIKPAIR_EVENTS = ["message.received", "message.status", "message.echo", "account.status"] as const;
const TEMPORARY = new Set(["rate_limited", "meta_error", "meta_unavailable"]);

export type QuikpairCredentials = { apiKey: string };

export const quikpairBase = () => (process.env.QUIKPAIR_WA_API_URL || "https://backend.quikpair.com/api/v1/whatsapp").replace(/\/+$/, "");

export function quikpairDriver(c: QuikpairCredentials): WaDriver {
  async function call(method: string, path: string, body?: unknown, headers: Record<string, string> = {}): Promise<Response> {
    let res: Response;
    try {
      res = await globalThis.fetch(`${quikpairBase()}/${path}`, {
        method,
        headers: { Authorization: `Bearer ${c.apiKey}`, Accept: "application/json", ...(body !== undefined ? { "Content-Type": "application/json" } : {}), ...headers },
        body: body !== undefined ? JSON.stringify(body) : undefined,
        signal: AbortSignal.timeout(15_000),
      });
    } catch (e) {
      throw new WaError(`Could not reach Quikpair: ${e instanceof Error ? e.message : String(e)}`, null, true);
    }
    if (res.ok) return res;
    const json = asObj(await res.json().catch(() => null));
    const err = asObj(json.error);
    const code = asStr(err.code);
    let msg = asStr(err.message) ?? asStr(json.message) ?? `Quikpair answered ${res.status}`;
    if (res.status === 401) msg = "Quikpair refused the API key — check it in Quikpair › WhatsApp › API & Webhooks";
    const retry = (code !== null && TEMPORARY.has(code)) || res.status === 429 || res.status >= 500;
    throw new WaError(msg.slice(0, 400), res.status, retry, code);
  }
  const json = async (r: Response) => asObj(await r.json().catch(() => null));

  return {
    provider: "quikpair",

    async checkAccount(): Promise<WaAccount> {
      const a = await json(await call("GET", "account"));
      const number = asStr(a.display_phone_number);
      if (!number) throw new WaError("This key has no WhatsApp number connected in Quikpair yet");
      return { number, name: asStr(a.verified_name), quality: asStr(a.quality_rating), phoneNumberId: asStr(a.phone_number_id), wabaId: asStr(a.waba_id), status: asStr(a.status) };
    },

    async registerWebhook(url: string) {
      // a reconnect: replace the endpoint an earlier connect left at the same URL
      const list = await json(await call("GET", "webhook-endpoints"));
      for (const e of Array.isArray(list.data) ? list.data : []) {
        const ep = asObj(e);
        if (ep.url === url && asStr(ep.id)) await call("DELETE", `webhook-endpoints/${encodeURIComponent(asStr(ep.id)!)}`).catch(() => {});
      }
      const r = await json(await call("POST", "webhook-endpoints", { url, events: QUIKPAIR_EVENTS }));
      const id = asStr(r.id), secret = asStr(r.secret);
      if (!id || !secret) throw new WaError("Quikpair didn't return the webhook secret");
      return { id, secret };
    },

    async removeWebhook(id: string) {
      try { await call("DELETE", `webhook-endpoints/${encodeURIComponent(id)}`); }
      catch (e) { if (!(e instanceof WaError && e.status === 404)) throw e; }
    },

    async verifyWebhook(headers, raw, secret, now = Date.now()) {
      if (!secret) return false;
      const parts = Object.fromEntries((headers.get("x-quikpair-signature") ?? "").split(",").map((p) => { const i = p.indexOf("="); return [p.slice(0, i).trim(), p.slice(i + 1).trim()]; }));
      const t = parts.t ?? "";
      if (!/^\d+$/.test(t) || Math.abs(now / 1000 - Number(t)) > 300) return false;
      return sameText(await hmacHex(secret, `${t}.${raw}`), String(parts.v1 ?? "").toLowerCase());
    },

    parseWebhook(body: unknown): WaInbound[] {
      const b = asObj(body), data = asObj(b.data), event = asStr(b.event);
      if (event === "account.status") {
        const a = asObj(data.account);
        return [{ kind: "account", status: asStr(a.status) ?? "unknown", note: [asStr(a.event), asStr(a.compliance_status)].filter(Boolean).join(" · ") || null }];
      }
      const m = asObj(data.message);
      if (event === "message.status") {
        const status = asStr(m.status);
        if (status !== "sent" && status !== "delivered" && status !== "read" && status !== "failed") return [];
        const err = asObj(m.error);
        return [{ kind: "status", providerId: asStr(m.id), wamid: asStr(m.wamid), status, error: status === "failed" ? (asStr(err.message) ?? asStr(err.code) ?? "Not delivered") : null, at: timeOf(b.created_at) }];
      }
      if (event === "message.received" || event === "message.echo") {
        const echo = event === "message.echo";
        const waId = asStr(echo ? m.to : m.from);
        if (!waId) return [];
        return [{
          kind: "message", direction: echo ? "out" : "in", providerId: asStr(m.id), wamid: asStr(m.wamid), waId: waId.replace(/\D/g, ""),
          name: echo ? null : asStr(m.name), type: asStr(m.type) ?? "unsupported", body: bodyOf(m), media: mediaOf(m),
          payload: m, at: timeOf(m.timestamp ?? m.sent_at ?? m.created_at ?? b.created_at),
        }];
      }
      return [];
    },

    async send(msg: WaOutgoing, idempotencyKey?: string): Promise<WaSendResult> {
      try {
        const r = await json(await call("POST", "messages", { to: msg.to, ...outgoingBody(msg) }, idempotencyKey ? { "Idempotency-Key": idempotencyKey } : {}));
        const id = asStr(r.id);
        return id ? { ok: true, providerId: id, wamid: asStr(r.wamid) } : { ok: false, error: "Quikpair didn't return a message id", code: null, retry: true };
      } catch (e) {
        if (e instanceof WaError) return { ok: false, error: e.message, code: e.code, retry: e.retry };
        throw e;
      }
    },

    async markRead(wamid: string) {
      await call("POST", `messages/${encodeURIComponent(wamid)}/read`, { typing_indicator: false });
    },

    async fetchMedia(ref: string) {
      const r = await call("GET", `media/${encodeURIComponent(ref)}`);
      const cd = r.headers.get("content-disposition") ?? "";
      const filename = /filename\*?=(?:UTF-8'')?"?([^";]+)"?/i.exec(cd)?.[1] ?? null;
      return { bytes: new Uint8Array(await r.arrayBuffer()), mime: (r.headers.get("content-type") ?? "application/octet-stream").split(";")[0]!.trim(), filename: filename ? decodeURIComponent(filename) : null };
    },
  };
}
