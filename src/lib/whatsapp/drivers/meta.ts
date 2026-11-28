import { WaError, type WaAccount, type WaDriver, type WaInbound, type WaOutgoing, type WaSendResult } from "../types";
import { asObj, asStr, bodyOf, hmacHex, mediaOf, outgoingBody, sameText, timeOf } from "../shape";

/**
 * Meta's WhatsApp Cloud API, connected directly with the business's own Meta app: phone number id, WhatsApp account id,
 * a permanent (system user) token and the app secret. Meta's webhook is set up in the Meta app by hand — Super admin
 * copies our URL and verify token there; events are signed with the app secret (`X-Hub-Signature-256`).
 *
 * Messages and statuses come in `entry[].changes[].value`; `smb_message_echoes` carries what staff sent from the
 * WhatsApp Business app on a coexistence number.
 */
export const META_GRAPH = "https://graph.facebook.com/v21.0";

export type MetaCredentials = { token: string; phoneNumberId: string; wabaId?: string | null };

export function metaDriver(c: MetaCredentials): WaDriver {
  async function call(method: string, url: string, body?: unknown): Promise<Response> {
    let res: Response;
    try {
      res = await globalThis.fetch(url.startsWith("http") ? url : `${META_GRAPH}/${url}`, {
        method, headers: { Authorization: `Bearer ${c.token}`, ...(body !== undefined ? { "Content-Type": "application/json" } : {}) },
        body: body !== undefined ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(15_000),
      });
    } catch (e) {
      throw new WaError(`Could not reach WhatsApp: ${e instanceof Error ? e.message : String(e)}`, null, true);
    }
    if (res.ok) return res;
    const err = asObj(asObj(await res.json().catch(() => null)).error);
    const code = typeof err.code === "number" ? err.code : null;
    const msg = [asStr(err.message), asStr(asObj(err.error_data).details)].filter(Boolean).join(" — ") || `WhatsApp answered ${res.status}`;
    // 429 / 5xx and Meta's throttling codes are worth another try; a bad token, template or number is not
    const retry = res.status === 429 || res.status >= 500 || code === 4 || code === 80007 || code === 130429 || code === 131048 || code === 131056;
    throw new WaError(code ? `${msg} (code ${code})`.slice(0, 400) : msg.slice(0, 400), res.status, retry, code ? String(code) : null);
  }
  const json = async (r: Response) => asObj(await r.json().catch(() => null));

  return {
    provider: "meta",

    async checkAccount(): Promise<WaAccount> {
      const a = await json(await call("GET", `${encodeURIComponent(c.phoneNumberId)}?fields=display_phone_number,verified_name,quality_rating,status`));
      const number = asStr(a.display_phone_number);
      if (!number) throw new WaError("Meta didn't return the number for this phone number id");
      return { number, name: asStr(a.verified_name), quality: asStr(a.quality_rating), phoneNumberId: c.phoneNumberId, wabaId: c.wabaId ?? null, status: asStr(a.status) };
    },

    async verifyWebhook(headers, raw, secret) {
      const sig = headers.get("x-hub-signature-256") ?? "";
      if (!secret || !sig.startsWith("sha256=")) return false;
      return sameText(await hmacHex(secret, raw), sig.slice(7).toLowerCase());
    },

    parseWebhook(body: unknown): WaInbound[] {
      const out: WaInbound[] = [];
      for (const e of Array.isArray(asObj(body).entry) ? (asObj(body).entry as unknown[]) : []) {
        for (const ch of Array.isArray(asObj(e).changes) ? (asObj(e).changes as unknown[]) : []) {
          const field = asStr(asObj(ch).field), v = asObj(asObj(ch).value);
          // a hook shared by several numbers: only this one's events
          const pnid = asStr(asObj(v.metadata).phone_number_id);
          if (pnid && pnid !== c.phoneNumberId) continue;
          const names = new Map<string, string>();
          for (const ct of Array.isArray(v.contacts) ? v.contacts : []) {
            const wa = asStr(asObj(ct).wa_id), nm = asStr(asObj(asObj(ct).profile).name);
            if (wa && nm) names.set(wa, nm);
          }
          const echo = field === "smb_message_echoes";
          for (const raw of Array.isArray(echo ? v.message_echoes : v.messages) ? ((echo ? v.message_echoes : v.messages) as unknown[]) : []) {
            const m = asObj(raw);
            const waId = asStr(echo ? m.to : m.from);
            if (!waId) continue;
            const wamid = asStr(m.id);
            out.push({
              kind: "message", direction: echo ? "out" : "in", providerId: wamid, wamid, waId: waId.replace(/\D/g, ""),
              name: echo ? null : names.get(waId) ?? null, type: asStr(m.type) ?? "unsupported", body: bodyOf(m), media: mediaOf(m), payload: m, at: timeOf(m.timestamp),
            });
          }
          for (const raw of Array.isArray(v.statuses) ? (v.statuses as unknown[]) : []) {
            const st = asObj(raw), status = asStr(st.status);
            if (status !== "sent" && status !== "delivered" && status !== "read" && status !== "failed") continue;
            const err = asObj(Array.isArray(st.errors) ? st.errors[0] : null);
            out.push({ kind: "status", providerId: asStr(st.id), wamid: asStr(st.id), status, error: status === "failed" ? (asStr(asObj(err.error_data).details) ?? asStr(err.title) ?? asStr(err.message) ?? "Not delivered") : null, at: timeOf(st.timestamp) });
          }
        }
      }
      return out;
    },

    async send(msg: WaOutgoing): Promise<WaSendResult> {
      try {
        const r = await json(await call("POST", `${encodeURIComponent(c.phoneNumberId)}/messages`, { messaging_product: "whatsapp", recipient_type: "individual", to: msg.to, ...outgoingBody(msg) }));
        const id = asStr(asObj(Array.isArray(r.messages) ? r.messages[0] : null).id);
        return id ? { ok: true, providerId: id, wamid: id } : { ok: false, error: "WhatsApp didn't return a message id", code: null, retry: true };
      } catch (e) {
        if (e instanceof WaError) return { ok: false, error: e.message, code: e.code, retry: e.retry };
        throw e;
      }
    },

    async markRead(wamid: string) {
      await call("POST", `${encodeURIComponent(c.phoneNumberId)}/messages`, { messaging_product: "whatsapp", status: "read", message_id: wamid });
    },

    async fetchMedia(ref: string) {
      // the media id gives a short-lived URL, which is downloaded with the same token
      const meta = await json(await call("GET", encodeURIComponent(ref)));
      const url = asStr(meta.url);
      if (!url) throw new WaError("WhatsApp has no file for this message (it may have expired)", 404);
      const r = await call("GET", url);
      return { bytes: new Uint8Array(await r.arrayBuffer()), mime: asStr(meta.mime_type) ?? (r.headers.get("content-type") ?? "application/octet-stream").split(";")[0]!.trim(), filename: null };
    },
  };
}
