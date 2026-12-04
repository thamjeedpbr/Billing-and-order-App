/**
 * docs/37 §6.2 / §12 — one way in to every UAE e-invoicing provider. A provider row (Super admin › E-invoicing ›
 * Provider list) names its adapter; an account (ours or a company's own) holds the keys. `connectorOf` joins the two
 * into the same three calls the app already uses (send / status / test, lib/uae/asp.ts).
 *
 * - generic: the configurable REST connector; the provider's set-up (addresses, sign-in, paths, status words) is data
 *   in `einv_providers.generic_config`, the account adds its own values (user name, header) and its sealed secret.
 * - sandbox: the practice provider — nothing leaves the app, every well-formed PINT AE bill is "delivered".
 * - acube / qvalia: built-in adapters (lib/uae/adapters/*) — the account holds only the sign-in (A-Cube: email +
 *   password; Qvalia: account or partner number + API key), the addresses are in the code.
 * - wafeq / flick: named, not written yet — an account on one of them refuses to send with a plain message.
 *
 * Pure apart from the `fetch` handed in — tests/uae-providers.test.ts.
 */
import { ASP_DEFAULTS, aspConfigProblems, genericConnector, type AspAuthType, type AspBody, type AspConfig, type AspConnector } from "./asp";
import { PINT_AE_CUSTOMIZATION } from "./pint-ae";
import { acubeConnector } from "./adapters/acube";
import { qvaliaConnector } from "./adapters/qvalia";
import type { TokenStore } from "./adapters/token";

export const EINV_SUPPORT = ["built_in", "setup", "not_supported", "unchecked", "test"] as const;
export type EinvSupport = (typeof EINV_SUPPORT)[number];
export const EINV_SUPPORT_LABEL: Record<EinvSupport, string> = {
  built_in: "Built in", setup: "Works with setup", not_supported: "Not supported", unchecked: "Not checked", test: "Test",
};
export const EINV_ADAPTERS = ["generic", "sandbox", "acube", "qvalia", "wafeq", "flick"] as const;
export type EinvAdapter = (typeof EINV_ADAPTERS)[number];
export const EINV_ADAPTER_LABEL: Record<EinvAdapter, string> = {
  generic: "Set up by form (generic)", sandbox: "Practice (no network)", acube: "A-Cube adapter", qvalia: "Qvalia adapter", wafeq: "Wafeq adapter", flick: "Flick adapter",
};
/** Adapters whose code exists today. */
export const EINV_ADAPTERS_READY: readonly EinvAdapter[] = ["generic", "sandbox", "acube", "qvalia"];

export const EINV_MODES = ["quikpair", "own", "off"] as const;
export type EinvMode = (typeof EINV_MODES)[number];
export const EINV_MODE_LABEL: Record<EinvMode, string> = { quikpair: "Quikpair's provider", own: "Its own provider", off: "Not yet" };

/** The generic set-up a provider row keeps: everything in AspConfig that is about the provider, not about one business. */
export type GenericSetup = Partial<Omit<AspConfig, "enabled" | "auto" | "provider" | "env">> & { testBaseUrl?: string };
export const GENERIC_SETUP_KEYS = [
  "baseUrl", "testBaseUrl", "sendPath", "statusPath", "authType", "apiKeyHeader", "tokenUrl", "scope", "body", "jsonField",
  "extraHeaders", "idPath", "statusField", "errorsPath", "deliveredWords", "rejectedWords",
] as const;

/** What a company (or we) type in for one account: values that are not secret, plus the secret apart. */
export type AccountSettings = { username?: string; apiKeyHeader?: string; participantId?: string; baseUrl?: string };

export type ProviderRow = { name: string; adapter: string; support: string; genericConfig: Record<string, unknown> | null };
export type AccountRow = { env: string; settings: Record<string, unknown> | null };

const str = (v: unknown) => (typeof v === "string" ? v : undefined);

/** The REST connector's config for a provider + account (live address, or the test address on a test account). */
export function genericConfigOf(p: ProviderRow, a: AccountRow): AspConfig {
  const g = (p.genericConfig ?? {}) as Record<string, unknown>;
  const s = (a.settings ?? {}) as Record<string, unknown>;
  const D = ASP_DEFAULTS;
  const live = str(g.baseUrl) ?? "";
  const test = str(g.testBaseUrl) || live;
  return {
    ...D,
    enabled: true, auto: true, provider: p.name, env: a.env === "live" ? "production" : "sandbox",
    baseUrl: str(s.baseUrl) || (a.env === "live" ? live : test),
    sendPath: str(g.sendPath) ?? D.sendPath, statusPath: str(g.statusPath) ?? D.statusPath,
    authType: (["api_key", "bearer", "basic", "oauth2"].includes(g.authType as string) ? g.authType : D.authType) as AspAuthType,
    apiKeyHeader: str(s.apiKeyHeader) || str(g.apiKeyHeader) || D.apiKeyHeader,
    username: str(s.username) ?? "", tokenUrl: str(g.tokenUrl) ?? "", scope: str(g.scope) ?? "",
    body: (["xml", "json_base64", "json_xml"].includes(g.body as string) ? g.body : D.body) as AspBody,
    jsonField: str(g.jsonField) ?? D.jsonField, extraHeaders: str(g.extraHeaders) ?? "",
    idPath: str(g.idPath) ?? D.idPath, statusField: str(g.statusField) ?? D.statusField, errorsPath: str(g.errorsPath) ?? D.errorsPath,
    deliveredWords: str(g.deliveredWords) || D.deliveredWords, rejectedWords: str(g.rejectedWords) || D.rejectedWords,
  };
}

/** The fields an account on this provider needs, in words (for the account form and the company's Settings card). */
export function accountFields(p: ProviderRow): Array<{ key: "secret" | "username" | "apiKeyHeader" | "participantId"; label: string; secret?: boolean }> {
  if (p.adapter === "sandbox") return [];
  if (p.adapter === "acube") return [{ key: "username", label: "A-Cube login email" }, { key: "secret", label: "A-Cube password", secret: true }];
  if (p.adapter === "qvalia") return [{ key: "username", label: "Qvalia account number (partner number on a partner account)" }, { key: "secret", label: "Qvalia API key", secret: true }];
  const g = (p.genericConfig ?? {}) as Record<string, unknown>;
  const auth = (g.authType as string) ?? "api_key";
  const out: ReturnType<typeof accountFields> = [];
  if (auth === "basic") out.push({ key: "username", label: "User name" });
  if (auth === "oauth2") out.push({ key: "username", label: "Client ID" });
  out.push({ key: "secret", label: auth === "basic" ? "Password" : auth === "oauth2" ? "Client secret" : auth === "bearer" ? "Access token" : "API key", secret: true });
  out.push({ key: "participantId", label: "Participant / company ID at the provider (if it gave one)" });
  return out;
}

/** What stops this provider + account from sending, in words; empty = ready. */
export function connectionProblems(p: ProviderRow, a: AccountRow, hasSecret: boolean): string[] {
  if (p.support === "not_supported") return [`${p.name} can't be used with Quikpair (it serves its own software only)`];
  if (p.adapter === "sandbox") return [];
  if (!EINV_ADAPTERS_READY.includes(p.adapter as EinvAdapter)) return [`The ${EINV_ADAPTER_LABEL[p.adapter as EinvAdapter] ?? p.adapter} is not built yet — use "Set up by form" or the practice provider for now`];
  if (p.adapter === "acube" || p.adapter === "qvalia") {
    const out: string[] = [];
    if (!str((a.settings ?? {}).username)) out.push(p.adapter === "acube" ? "The A-Cube login email" : "The Qvalia account number");
    if (!hasSecret) out.push(p.adapter === "acube" ? "The A-Cube password" : "The Qvalia API key");
    return out;
  }
  const probs = aspConfigProblems(genericConfigOf(p, a), hasSecret).filter((x) => x !== "Choose your ASP");
  return probs.map((x) => x.replace("The ASP's API address", "The provider's API address (Super admin › Provider list)"));
}

/** The practice provider: checks the file looks like PINT AE, then says "delivered". */
export function practiceConnector(): AspConnector {
  return {
    async send(doc) {
      const errors: string[] = [];
      if (!doc.xml.includes(PINT_AE_CUSTOMIZATION)) errors.push("Not a PINT AE file (CustomizationID missing)");
      if (doc.buyerTrn ? !/^100\d{12}$/.test(doc.buyerTrn) : !/^0235:\d{10}$/.test(doc.buyerEndpoint ?? "")) errors.push(doc.buyerTrn ? "The buyer's TRN is not 15 digits starting 100" : "The buyer has no TRN and no Peppol address");
      if (errors.length) return { state: "rejected", http: 422, aspId: null, status: "refused", errors };
      return { state: "delivered", http: 200, aspId: `PRACTICE-${doc.docNo}`, status: "delivered (practice)", errors: [] };
    },
    async status(aspId) { return { state: "delivered", http: 200, aspId, status: "delivered (practice)", errors: [] }; },
    async test() { return { ok: true, message: "Practice provider: nothing is sent anywhere — every correct bill is marked delivered." }; },
  };
}

type Fetch = Parameters<typeof genericConnector>[2];

/** What a connector may need beyond the account: the company's own id at the provider, and where to keep a sign-in token. */
export type ConnectorExtras = { companyRef?: string | null; tokens?: TokenStore };

/**
 * The connector for one provider + account. `secret` is the account's opened secret ("" when none).
 * Qvalia: with a `companyRef` (the company's child account at Qvalia) the account is used as a partner account.
 */
export function connectorOf(p: ProviderRow, a: AccountRow, secret: string, f: Fetch, x: ConnectorExtras = {}): AspConnector {
  if (p.adapter === "sandbox") return practiceConnector();
  const problems = connectionProblems(p, a, !!secret);
  if (problems.length) {
    const no = { state: "rejected" as const, http: 0, aspId: null, status: null, errors: problems };
    return { async send() { return no; }, async status() { return no; }, async test() { return { ok: false, message: problems.join(" · ") }; } };
  }
  const s = (a.settings ?? {}) as Record<string, unknown>;
  const env = a.env === "live" ? "live" as const : "test" as const;
  if (p.adapter === "acube") return acubeConnector({ env, email: str(s.username) ?? "", password: secret, baseUrl: str(s.baseUrl) }, f, x.tokens);
  if (p.adapter === "qvalia") return qvaliaConnector({ env, apiKey: secret, regNo: str(s.username) ?? "", childRegNo: x.companyRef ?? null, partner: !!x.companyRef, baseUrl: str(s.baseUrl) }, f);
  return genericConnector(genericConfigOf(p, a), secret, f);
}

/** Peppol participant ID of a UAE business: 0235 + the first 10 digits of its TRN (docs/37 §1.6). */
export const participantIdOf = (trn: string | null | undefined) => (trn && /^100\d{12}$/.test(trn) ? `0235:${trn.slice(0, 10)}` : null);

/** A fresh random id for an account's webhook URL (24 lower-case letters and digits). */
export function newPublicId(): string {
  const a = crypto.getRandomValues(new Uint8Array(24));
  return Array.from(a, (x) => "abcdefghijklmnopqrstuvwxyz0123456789"[x % 36]).join("");
}
