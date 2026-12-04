/**
 * docs/37 §6.3 — A-Cube (MoF #61) built-in adapter, UAE API ("gov-ae", https://docs.acubeapi.com/documentation/gov-ae/).
 *
 * - Sign-in: POST https://common.api.acubeapi.com/login { email, password, environment } → { token }, a JWT good for
 *   24 h, sent as `Authorization: Bearer`. The token is kept sealed on the account row with its expiry (TokenStore),
 *   never at module scope (Workers rule) — one login a day per account, not one per bill.
 * - Send: our PINT AE UBL as is — POST /invoices (credit notes: POST /credit-notes), 201 with `uuid` and `status`.
 *   The XSD and the UAE Schematron run at once: a broken file is refused in the same answer.
 * - Status: GET /invoices/{uuid} (or /credit-notes/{uuid}); `status`: processed → delivered → accepted (final),
 *   rejected (final, fix and send again); sending_failed / delivery_failed are retried by A-Cube.
 * - Test: sign in, then GET /legal-entities.
 *
 * Credit notes live under their own path, so their id is kept as "cn:<uuid>" to know where to ask for the status.
 * Pure apart from the fetch handed in — tests/uae-adapters.test.ts.
 */
import { call, errorsOf, type AspConnector, type AspDoc, type AspOutcome, type Fetch } from "../asp";
import type { TokenStore } from "./token";

export const ACUBE_HOSTS = {
  live: { api: "https://ae.api.acubeapi.com", login: "https://common.api.acubeapi.com/login", environment: "production" },
  test: { api: "https://ae-sandbox.api.acubeapi.com", login: "https://common.api.acubeapi.com/login", environment: "sandbox" },
} as const;

export type AcubeAccount = { env: "live" | "test"; email: string; password: string; baseUrl?: string };

const CN = "cn:";
const json = (text: string): Record<string, unknown> | null => { try { const v = JSON.parse(text); return v && typeof v === "object" ? v as Record<string, unknown> : null; } catch { return null; } };

/** A-Cube's answer to a document, in our words. */
export function readAcube(http: number, text: string, idPrefix = ""): AspOutcome {
  const b = json(text);
  const uuid = typeof b?.uuid === "string" && b.uuid ? `${idPrefix}${b.uuid}` : null;
  const status = typeof b?.status === "string" ? b.status : null;
  const errs = errorsOf(b?.violations ?? b?.errors ?? b?.detail ?? b?.message ?? b?.["hydra:description"] ?? null);
  const out = { http, aspId: uuid, status, errors: errs };
  if (http === 0 || http === 408 || http === 429 || http >= 500) return { ...out, state: "retry", errors: errs.length ? errs : [http ? `A-Cube answered ${http}` : "A-Cube could not be reached"] };
  if (http === 401 || http === 403) return { ...out, state: "rejected", errors: ["A-Cube refused the sign-in — check the email and password of the A-Cube account.", ...errs] };
  if (http >= 400) return { ...out, state: "rejected", errors: errs.length ? errs : [text ? text.slice(0, 300) : `A-Cube refused it (${http})`] };
  const w = (status ?? "").toLowerCase();
  if (w === "rejected") return { ...out, state: "rejected", errors: errs.length ? errs : ["The buyer's provider refused the bill — fix it and send again"] };
  if (w === "delivered" || w === "accepted") return { ...out, state: "delivered" };
  return { ...out, state: "sent" };
}

/** Seconds-since-epoch `exp` of a JWT, or null. */
export function jwtExpiry(token: string): Date | null {
  try {
    const part = token.split(".")[1];
    if (!part) return null;
    const p = JSON.parse(atob(part.replace(/-/g, "+").replace(/_/g, "/"))) as { exp?: number };
    return typeof p.exp === "number" ? new Date(p.exp * 1000) : null;
  } catch { return null; }
}

export function acubeConnector(a: AcubeAccount, f: Fetch, store?: TokenStore): AspConnector {
  const host = ACUBE_HOSTS[a.env];
  const api = (a.baseUrl || host.api).replace(/\/+$/, "");

  /** A token still good for 5 minutes, else a fresh login (saved for the next call). */
  const token = async (): Promise<{ value: string } | { fail: AspOutcome }> => {
    const kept = store?.get();
    if (kept && kept.expiresAt.getTime() > Date.now() + 5 * 60_000) return { value: kept.value };
    if (!a.email || !a.password) return { fail: { state: "rejected", http: 0, aspId: null, status: null, errors: ["Enter the A-Cube account's email and password"] } };
    const r = await call(f, { url: host.login, init: { method: "POST", headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify({ email: a.email, password: a.password, environment: host.environment }) } });
    const t = json(r.text)?.token;
    if (r.http >= 200 && r.http < 300 && typeof t === "string" && t) {
      await store?.save(t, jwtExpiry(t) ?? new Date(Date.now() + 23 * 3600_000));
      return { value: t };
    }
    const o = readAcube(r.http, r.text);
    return { fail: { ...o, aspId: null, state: o.state === "retry" ? "retry" : "rejected", errors: [`Sign-in to A-Cube failed (${r.http || "unreachable"})`, ...o.errors.filter((e) => !/refused the sign-in/.test(e))] } };
  };
  const headers = (t: string, extra: Record<string, string> = {}) => ({ Authorization: `Bearer ${t}`, Accept: "application/json", ...extra });
  /** One retry with a fresh login when A-Cube says the kept token is no longer good. */
  const withToken = async (run: (t: string) => Promise<{ http: number; text: string }>): Promise<{ http: number; text: string } | { fail: AspOutcome }> => {
    const t = await token(); if ("fail" in t) return t;
    const r = await run(t.value);
    if (r.http !== 401 || !store?.get()) return r;
    await store.clear();
    const t2 = await token(); if ("fail" in t2) return t2;
    return run(t2.value);
  };

  return {
    async send(doc: AspDoc) {
      const credit = doc.kind === "credit";
      const r = await withToken((t) => call(f, { url: `${api}${credit ? "/credit-notes" : "/invoices"}`, init: { method: "POST", headers: headers(t, { "Content-Type": "application/xml" }), body: doc.xml } }));
      if ("fail" in r) return r.fail;
      return readAcube(r.http, r.text, credit ? CN : "");
    },
    async status(aspId: string) {
      const credit = aspId.startsWith(CN), uuid = credit ? aspId.slice(CN.length) : aspId;
      const r = await withToken((t) => call(f, { url: `${api}${credit ? "/credit-notes" : "/invoices"}/${encodeURIComponent(uuid)}`, init: { method: "GET", headers: headers(t) } }));
      if ("fail" in r) return r.fail;
      const o = readAcube(r.http, r.text, credit ? CN : "");
      return { ...o, aspId: o.aspId ?? aspId };
    },
    async test() {
      const r = await withToken((t) => call(f, { url: `${api}/legal-entities`, init: { method: "GET", headers: headers(t) } }));
      if ("fail" in r) return { ok: false, message: r.fail.errors.join(" ") };
      if (r.http === 0) return { ok: false, message: `Could not reach A-Cube: ${r.text}` };
      if (r.http === 401 || r.http === 403) return { ok: false, message: `A-Cube refused the sign-in (${r.http}).` };
      if (r.http >= 500) return { ok: false, message: `A-Cube answered ${r.http} — try again later.` };
      return { ok: r.http < 400, message: r.http < 400 ? `Signed in to A-Cube (${a.env === "live" ? "live" : "sandbox"}).` : `A-Cube answered ${r.http}.` };
    },
  };
}
