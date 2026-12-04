/**
 * UAE e-invoicing through an Accredited Service Provider (docs/modules/tax-and-invoice-templates.md §UAE ASP
 * connector). The FTA takes no invoices from businesses: each goes as PINT AE XML to the business's ASP, which
 * delivers it over Peppol and reports it. ASPs share the file format but not their API, so one configurable REST
 * connector covers them: where to send, how to sign in, how the XML is wrapped, and where the reply keeps the id,
 * status and errors. Pure (no I/O except the `fetch` handed in) — tests/uae-asp.test.ts.
 */

export type AspAuthType = "api_key" | "bearer" | "basic" | "oauth2";
export type AspBody = "xml" | "json_base64" | "json_xml";
export type AspConfig = {
  /** Send UAE B2B bills and their credit notes to the ASP at all. */
  enabled: boolean;
  /** Queue each bill as it is saved (else only with "Send to ASP" on the sale page). */
  auto: boolean;
  /** The ASP's name from the Ministry's list (asp-providers.ts) or the business's own words. */
  provider: string;
  env: "sandbox" | "production";
  /** e.g. https://api.example-asp.ae/v1 — the paths below are added to it. */
  baseUrl: string;
  sendPath: string;
  /** Path of one document's status; `{id}` is the ASP's id of it. Blank = the ASP has no status call. */
  statusPath: string;
  authType: AspAuthType;
  /** api_key: the header that carries the key (X-API-Key, Ocp-Apim-Subscription-Key, …). */
  apiKeyHeader: string;
  /** basic: user name; oauth2: client id. The secret (key / token / password / client secret) is sealed apart. */
  username: string;
  /** oauth2 client-credentials token URL and scope. */
  tokenUrl: string; scope: string;
  body: AspBody;
  /** json_*: the field the XML goes in, e.g. "document" or "invoice.content". */
  jsonField: string;
  /** Plain headers the ASP wants on every call, one "Name: value" per line (never secrets). */
  extraHeaders: string;
  /** Where the reply keeps the ASP's id of the document, its status word, and its errors (dot paths, a[0].b). */
  idPath: string; statusField: string; errorsPath: string;
  /** Status words meaning delivered / refused (comma lists, any case); anything else = sent, waiting. */
  deliveredWords: string; rejectedWords: string;
};

export const ASP_DEFAULTS: AspConfig = {
  enabled: false, auto: true, provider: "", env: "sandbox", baseUrl: "", sendPath: "/invoices", statusPath: "/invoices/{id}",
  authType: "api_key", apiKeyHeader: "X-API-Key", username: "", tokenUrl: "", scope: "",
  body: "xml", jsonField: "document", extraHeaders: "",
  idPath: "id", statusField: "status", errorsPath: "errors",
  deliveredWords: "delivered,accepted,reported,success,completed", rejectedWords: "rejected,failed,invalid,error",
};

/**
 * Known ASP set-ups, filled in once an ASP's API documentation is in hand — picking the ASP then fills the form.
 * Empty on purpose: an endpoint here must come from the ASP itself, never be guessed.
 */
export const ASP_PRESETS: Record<string, Partial<AspConfig>> = {};

const str = (v: unknown, d: string) => (typeof v === "string" ? v : d);
export function aspConfig(settings: unknown): AspConfig & { secretSealed: string } {
  const a = (((settings as Record<string, unknown> | null)?.uae as Record<string, unknown> | undefined)?.asp ?? {}) as Record<string, unknown>;
  const D = ASP_DEFAULTS;
  return {
    enabled: a.enabled === true, auto: a.auto !== false, provider: str(a.provider, ""), env: a.env === "production" ? "production" : "sandbox",
    baseUrl: str(a.baseUrl, ""), sendPath: str(a.sendPath, D.sendPath), statusPath: str(a.statusPath, D.statusPath),
    authType: (["api_key", "bearer", "basic", "oauth2"].includes(a.authType as string) ? a.authType : D.authType) as AspAuthType,
    apiKeyHeader: str(a.apiKeyHeader, D.apiKeyHeader), username: str(a.username, ""), tokenUrl: str(a.tokenUrl, ""), scope: str(a.scope, ""),
    body: (["xml", "json_base64", "json_xml"].includes(a.body as string) ? a.body : D.body) as AspBody, jsonField: str(a.jsonField, D.jsonField),
    extraHeaders: str(a.extraHeaders, ""), idPath: str(a.idPath, D.idPath), statusField: str(a.statusField, D.statusField), errorsPath: str(a.errorsPath, D.errorsPath),
    deliveredWords: str(a.deliveredWords, D.deliveredWords), rejectedWords: str(a.rejectedWords, D.rejectedWords),
    secretSealed: str(a.secretSealed, ""),
  };
}

/** What is missing before the connector can be used, in words. */
export function aspConfigProblems(c: AspConfig, hasSecret: boolean): string[] {
  const out: string[] = [];
  if (!c.provider) out.push("Choose your ASP");
  if (!/^https:\/\/[^\s/]+/.test(c.baseUrl)) out.push("The ASP's API address (https://…)");
  if (!c.sendPath.startsWith("/")) out.push("The send path, starting with /");
  if (c.statusPath && !c.statusPath.startsWith("/")) out.push("The status path, starting with /");
  if (!hasSecret) out.push(c.authType === "basic" ? "The password" : c.authType === "oauth2" ? "The client secret" : c.authType === "bearer" ? "The token" : "The API key");
  if (c.authType === "api_key" && !/^[A-Za-z0-9-]+$/.test(c.apiKeyHeader)) out.push("The API key header name");
  if ((c.authType === "basic" || c.authType === "oauth2") && !c.username) out.push(c.authType === "basic" ? "The user name" : "The client ID");
  if (c.authType === "oauth2" && !/^https:\/\//.test(c.tokenUrl)) out.push("The token URL (https://…)");
  if (c.body !== "xml" && !c.jsonField) out.push("The JSON field the invoice goes in");
  return out;
}

/** Read `a.b[0].c` out of a parsed JSON reply. */
export function pick(obj: unknown, path: string): unknown {
  if (!path) return undefined;
  let cur: unknown = obj;
  for (const part of path.replace(/\[(\d+)\]/g, ".$1").split(".").filter(Boolean)) {
    if (cur == null || typeof cur !== "object") return undefined;
    cur = (cur as Record<string, unknown>)[part];
  }
  return cur;
}
/** Put `value` at `a.b.c` in a new object. */
function place(path: string, value: unknown): Record<string, unknown> {
  const parts = path.split(".").filter(Boolean);
  const root: Record<string, unknown> = {};
  let cur = root;
  parts.forEach((p, i) => { if (i === parts.length - 1) cur[p] = value; else { cur[p] = {}; cur = cur[p] as Record<string, unknown>; } });
  return root;
}
const b64 = (s: string) => { const bytes = new TextEncoder().encode(s); let bin = ""; for (const b of bytes) bin += String.fromCharCode(b); return btoa(bin); };
const words = (s: string) => s.split(",").map((w) => w.trim().toLowerCase()).filter(Boolean);
const join = (base: string, path: string) => `${base.replace(/\/+$/, "")}${path}`;

export function extraHeaders(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const line of text.split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Za-z0-9-]+)\s*:\s*(.*?)\s*$/);
    if (m && !/^(authorization|content-type|content-length|host)$/i.test(m[1]!)) out[m[1]!] = m[2]!;
  }
  return out;
}

/** The headers that sign a call in (an OAuth access token is fetched first by the connector). */
export function authHeaders(c: AspConfig, secret: string, accessToken?: string): Record<string, string> {
  if (c.authType === "api_key") return { [c.apiKeyHeader]: secret };
  if (c.authType === "bearer") return { Authorization: `Bearer ${secret}` };
  if (c.authType === "basic") return { Authorization: `Basic ${b64(`${c.username}:${secret}`)}` };
  return { Authorization: `Bearer ${accessToken ?? ""}` };
}

/** buyerTrn: "" when the buyer has none (not VAT-registered, export); buyerEndpoint: its Peppol address, e.g. 0235:9900000098 */
export type AspDoc = { xml: string; docNo: string; kind: "invoice" | "credit"; buyerTrn: string; buyerEndpoint?: string };
export type Req = { url: string; init: { method: string; headers: Record<string, string>; body?: string } };

/** The OAuth 2 client-credentials request. */
export function tokenRequest(c: AspConfig, secret: string): Req {
  const form = new URLSearchParams({ grant_type: "client_credentials", client_id: c.username, client_secret: secret, ...(c.scope ? { scope: c.scope } : {}) });
  return { url: c.tokenUrl, init: { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" }, body: form.toString() } };
}

/** The request that hands one PINT AE document to the ASP. */
export function sendRequest(c: AspConfig, doc: AspDoc, auth: Record<string, string>): Req {
  const headers = { ...extraHeaders(c.extraHeaders), ...auth, Accept: "application/json" };
  if (c.body === "xml") return { url: join(c.baseUrl, c.sendPath), init: { method: "POST", headers: { ...headers, "Content-Type": "application/xml" }, body: doc.xml } };
  const payload = place(c.jsonField, c.body === "json_base64" ? b64(doc.xml) : doc.xml);
  return { url: join(c.baseUrl, c.sendPath), init: { method: "POST", headers: { ...headers, "Content-Type": "application/json" }, body: JSON.stringify(payload) } };
}
export function statusRequest(c: AspConfig, aspId: string, auth: Record<string, string>): Req {
  return { url: join(c.baseUrl, c.statusPath.replace("{id}", encodeURIComponent(aspId))), init: { method: "GET", headers: { ...extraHeaders(c.extraHeaders), ...auth, Accept: "application/json" } } };
}

export type AspOutcome = {
  /** sent = the ASP has it and is working on it; delivered = delivered / reported; rejected = refused (fix and send again); retry = try later. */
  state: "sent" | "delivered" | "rejected" | "retry";
  http: number; aspId: string | null; status: string | null; errors: string[];
};

export function errorsOf(v: unknown): string[] {
  if (v == null) return [];
  const one = (e: unknown): string => typeof e === "string" ? e
    : e && typeof e === "object" ? String((e as Record<string, unknown>).message ?? (e as Record<string, unknown>).description ?? (e as Record<string, unknown>).detail ?? (e as Record<string, unknown>).code ?? JSON.stringify(e)) : String(e);
  return (Array.isArray(v) ? v.map(one) : [one(v)]).filter(Boolean).map((e) => e.slice(0, 300)).slice(0, 20);
}

/** What the ASP's answer means. Network trouble, 408, 429 and 5xx retry; other 4xx are refusals with the ASP's reasons. */
export function readReply(c: AspConfig, http: number, text: string): AspOutcome {
  let body: unknown = null;
  try { body = text ? JSON.parse(text) : null; } catch { body = null; }
  const status = pick(body, c.statusField);
  const id = pick(body, c.idPath);
  const errs = errorsOf(pick(body, c.errorsPath));
  const out = { http, aspId: id == null || id === "" ? null : String(id), status: status == null ? null : String(status), errors: errs };
  if (http === 0 || http === 408 || http === 429 || http >= 500) return { ...out, state: "retry", errors: errs.length ? errs : [http ? `The ASP answered ${http}` : "The ASP could not be reached"] };
  if (http === 401 || http === 403) return { ...out, state: "rejected", errors: ["The ASP refused the sign-in — check the API key / credentials in Settings › UAE VAT & e-invoicing.", ...errs] };
  if (http >= 400) return { ...out, state: "rejected", errors: errs.length ? errs : [text ? text.slice(0, 300) : `The ASP refused it (${http})`] };
  const w = (out.status ?? "").toLowerCase();
  if (w && words(c.rejectedWords).some((x) => w.includes(x))) return { ...out, state: "rejected" };
  if (w && words(c.deliveredWords).some((x) => w.includes(x))) return { ...out, state: "delivered" };
  return { ...out, state: "sent" };
}

export type Fetch = (url: string, init: Req["init"]) => Promise<{ status: number; text: () => Promise<string> }>;

/** One ASP behind the same three calls, whatever its API looks like. */
export type AspConnector = {
  send(doc: AspDoc): Promise<AspOutcome>;
  status(aspId: string): Promise<AspOutcome>;
  /** Signs in and calls the status path with a made-up id: 2xx / 404 = reachable and signed in. */
  test(): Promise<{ ok: boolean; message: string }>;
};

export async function call(f: Fetch, r: Req): Promise<{ http: number; text: string }> {
  try { const res = await f(r.url, r.init); return { http: res.status, text: await res.text() }; } catch (e) { return { http: 0, text: e instanceof Error ? e.message : String(e) }; }
}

/** The configurable REST connector (every ASP until it needs one of its own). */
export function genericConnector(c: AspConfig, secret: string, f: Fetch): AspConnector {
  const auth = async (): Promise<{ headers: Record<string, string> } | { fail: AspOutcome }> => {
    if (c.authType !== "oauth2") return { headers: authHeaders(c, secret) };
    const t = await call(f, tokenRequest(c, secret));
    let token: unknown = null;
    try { token = (JSON.parse(t.text) as Record<string, unknown>).access_token; } catch { token = null; }
    if (t.http >= 200 && t.http < 300 && typeof token === "string" && token) return { headers: authHeaders(c, secret, token) };
    const r = readReply(c, t.http, t.text);
    return { fail: { ...r, state: r.state === "retry" ? "retry" : "rejected", errors: [`Sign-in to the ASP failed (${t.http || "unreachable"})`, ...r.errors.filter((e) => !/refused the sign-in/.test(e))] } };
  };
  return {
    async send(doc) {
      const a = await auth(); if ("fail" in a) return a.fail;
      const r = await call(f, sendRequest(c, doc, a.headers));
      return readReply(c, r.http, r.text);
    },
    async status(aspId) {
      if (!c.statusPath) return { state: "sent", http: 0, aspId, status: null, errors: ["This ASP has no status call set up"] };
      const a = await auth(); if ("fail" in a) return a.fail;
      const r = await call(f, statusRequest(c, aspId, a.headers));
      return readReply(c, r.http, r.text);
    },
    async test() {
      const a = await auth();
      if ("fail" in a) return { ok: false, message: a.fail.errors.join(" ") };
      if (!c.statusPath) return { ok: true, message: "Signed in (no status path to try)." };
      const r = await call(f, statusRequest(c, "connection-test", a.headers));
      if (r.http === 0) return { ok: false, message: `Could not reach ${c.baseUrl}: ${r.text}` };
      if (r.http === 401 || r.http === 403) return { ok: false, message: `The ASP refused the sign-in (${r.http}).` };
      if (r.http >= 500) return { ok: false, message: `The ASP answered ${r.http} — try again later.` };
      return { ok: true, message: `Reached the ASP and signed in (answer ${r.http}).` };
    },
  };
}
