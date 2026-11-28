/**
 * docs/31 §B2 — one shape for every WhatsApp provider. Drivers (lib/whatsapp/drivers/*) turn a provider's webhook into
 * `WaInbound` items and send `WaOutgoing` messages; everything else (inbox, automations, bot) sees only these types.
 * The shapes follow Meta's Cloud API, which Quikpair passes through as is.
 */
export const WA_PROVIDERS = ["quikpair", "meta"] as const;
export type WaProvider = (typeof WA_PROVIDERS)[number];
export const WA_PROVIDER_LABEL: Record<WaProvider, string> = { quikpair: "Quikpair WhatsApp API", meta: "Meta (WhatsApp Cloud API)" };

/** A file in a message, as the provider names it (downloaded later by the `whatsapp_media` job). */
export type WaMedia = { ref: string; mime: string | null; filename: string | null };

export type WaInbound =
  /** A customer's message (`direction: in`), or one staff sent from the WhatsApp Business phone app (`out`, an echo). */
  | {
      kind: "message"; direction: "in" | "out"; providerId: string | null; wamid: string | null;
      /** the customer's number in digits (the sender, or for an echo the person it went to) */
      waId: string; name: string | null; type: string; body: string | null; media: WaMedia | null;
      payload: Record<string, unknown>; at: Date;
    }
  /** What became of a message we sent. Either id may be known. */
  | { kind: "status"; providerId: string | null; wamid: string | null; status: "sent" | "delivered" | "read" | "failed"; error: string | null; at: Date }
  /** The number's own standing changed (Quikpair `account.status`). */
  | { kind: "account"; status: string; note: string | null };

export type WaOutgoing =
  | { to: string; type: "text"; text: string; previewUrl?: boolean; replyTo?: string }
  | { to: string; type: "image" | "document" | "audio" | "video"; link: string; caption?: string; filename?: string; replyTo?: string }
  | { to: string; type: "template"; name: string; language: string; components?: unknown[] };

export type WaSendResult =
  | { ok: true; providerId: string; wamid: string | null }
  | { ok: false; error: string; code: string | null; retry: boolean };

export type WaAccount = { number: string; name: string | null; quality: string | null; phoneNumberId: string | null; wabaId: string | null; status: string | null };

export interface WaDriver {
  readonly provider: WaProvider;
  /** The number behind the keys; throws `WaError` when the keys are wrong. */
  checkAccount(): Promise<WaAccount>;
  /** Quikpair only: register our webhook URL and get its signing secret. Others show the URL to paste. */
  registerWebhook?(url: string): Promise<{ id: string; secret: string }>;
  removeWebhook?(id: string): Promise<void>;
  /** True when the request is signed by the provider with `secret`. */
  verifyWebhook(headers: Headers, raw: string, secret: string | null, now?: number): Promise<boolean>;
  parseWebhook(json: unknown): WaInbound[];
  /** Never throws: errors come back with `retry` set when worth another try. */
  send(msg: WaOutgoing, idempotencyKey?: string): Promise<WaSendResult>;
  markRead?(wamid: string): Promise<void>;
  fetchMedia(ref: string): Promise<{ bytes: Uint8Array; mime: string; filename: string | null }>;
}

/** A provider refused or couldn't be reached. `retry` = worth trying again later. */
export class WaError extends Error {
  constructor(message: string, readonly status: number | null = null, readonly retry = false, readonly code: string | null = null) { super(message); }
}

type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never;
/** An outgoing message before it has its `to` (the chat gives it). */
export type WaOutgoingBody = DistributiveOmit<WaOutgoing, "to">;
