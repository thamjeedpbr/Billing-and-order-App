import type { ZatcaEnv } from "./csr";
import { b64 } from "./der";

/**
 * ZATCA Fatoora API (e-invoicing Phase 2), version V2 — docs/modules/tax-and-invoice-templates.md §ZATCA.
 *   onboarding:  POST /compliance (OTP + CSR → compliance CSID) → POST /compliance/invoices (sample checks)
 *                → POST /production/csids (production CSID)
 *   renewal:     PATCH /production/csids (OTP + a new CSR, with the current production CSID → a new production CSID;
 *                the device keeps its counter and hash chain — docs/36 L1)
 *   every bill:  POST /invoices/reporting/single (simplified, within 24 h) · POST /invoices/clearance/single (standard,
 *                before it is given to the buyer; the response carries the cleared XML)
 * A CSID is { binarySecurityToken, secret } used as HTTP Basic credentials. `fetch` only — runs on Workers and Node.
 */
export const FATOORA_BASE: Record<ZatcaEnv, string> = {
  sandbox: "https://gw-fatoora.zatca.gov.sa/e-invoicing/developer-portal",
  simulation: "https://gw-fatoora.zatca.gov.sa/e-invoicing/simulation",
  production: "https://gw-fatoora.zatca.gov.sa/e-invoicing/core",
};
/** The developer portal accepts this fixed OTP; simulation and production take the one shown in the Fatoora portal. */
export const SANDBOX_OTP = "123345";
/**
 * The developer portal hands every device the same sample certificate, made out to this VAT number: a device set up
 * there with any other VAT fails ZATCA's compliance check ("User only allowed to use the vat number that exists in the
 * authorization certificate"). Simulation certificates carry the business's own VAT number.
 */
export const SANDBOX_VAT = "399999999900003";
/** Why a device can't be set up with this VAT number in this environment, or null. */
export const sandboxVatProblem = (env: ZatcaEnv, vatNumber: string) =>
  env === "sandbox" && vatNumber.trim() !== SANDBOX_VAT
    ? `The developer sandbox only accepts ZATCA's sample VAT number ${SANDBOX_VAT} — its certificate is made out to that number, so any other is refused. To set up with your own VAT number, choose Simulation and use the OTP from the Fatoora simulation portal. Nothing was sent to ZATCA.`
    : null;

export type Csid = { requestId?: string; token: string; secret: string };
export type ValidationResults = { status?: string; infoMessages?: Message[]; warningMessages?: Message[]; errorMessages?: Message[] };
type Message = { type?: string; code?: string; category?: string; message?: string; status?: string };
export type FatooraResult = {
  ok: boolean;
  /** HTTP status: 200 accepted, 202 accepted with warnings, 400 rejected, 401 bad credentials, 409 already submitted… */
  http: number;
  status: "REPORTED" | "CLEARED" | "NOT_REPORTED" | "NOT_CLEARED" | "PASS" | "WARNING" | "ERROR" | string;
  warnings: string[];
  errors: string[];
  clearedInvoice?: string;
  /** Network failure or a 5xx: try again later. */
  retry: boolean;
  /** How long ZATCA took to answer (docs/36 M4). */
  ms: number;
  raw: unknown;
};

const msgs = (m?: Message[]) => (m ?? []).map((x) => [x.code, x.message].filter(Boolean).join(": "));
const basic = (c: Csid) => `Basic ${btoa(`${c.token}:${c.secret}`)}`;

async function call(env: ZatcaEnv, path: string, init: { body: unknown; csid?: Csid; headers?: Record<string, string>; method?: string }) {
  const t0 = Date.now();
  try {
    const res = await fetch(`${FATOORA_BASE[env]}${path}`, {
      method: init.method ?? "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json", "Accept-Language": "en", "Accept-Version": "V2", ...(init.csid ? { Authorization: basic(init.csid) } : {}), ...init.headers },
      body: JSON.stringify(init.body),
      // 303 from clearance = "clearance is switched off, report instead" — read it, don't follow it (docs/36 C5)
      redirect: "manual",
    });
    const text = await res.text();
    let json: unknown = null; try { json = text ? JSON.parse(text) : null; } catch { json = { body: text.slice(0, 500) }; }
    return { http: res.status, json: (json ?? {}) as Record<string, unknown>, ms: Date.now() - t0 };
  } catch (e) {
    return { http: 0, json: { error: e instanceof Error ? e.message : String(e) } as Record<string, unknown>, ms: Date.now() - t0 };
  }
}

function csidOf(r: { http: number; json: Record<string, unknown> }): Csid | { error: string } {
  const j = r.json;
  if (r.http >= 200 && r.http < 300 && typeof j.binarySecurityToken === "string" && typeof j.secret === "string") {
    return { requestId: j.requestID != null ? String(j.requestID) : undefined, token: j.binarySecurityToken, secret: j.secret };
  }
  const errs = Array.isArray(j.errors) ? (j.errors as Array<{ code?: string; message?: string } | string>).map((e) => (typeof e === "string" ? e : [e.code, e.message].filter(Boolean).join(": "))) : [];
  return { error: `ZATCA ${r.http || "unreachable"}: ${errs.join("; ") || String(j.message ?? j.dispositionMessage ?? j.error ?? "no details")}` };
}

/** Step 1: the compliance CSID for a CSR (base64 of the PEM) and the OTP from the Fatoora portal. */
export async function complianceCsid(env: ZatcaEnv, csrForApi: string, otp: string) {
  return csidOf(await call(env, "/compliance", { body: { csr: csrForApi }, headers: { OTP: otp } }));
}

/** Step 3: the production CSID, once the compliance checks passed. */
export async function productionCsid(env: ZatcaEnv, compliance: Csid) {
  return csidOf(await call(env, "/production/csids", { body: { compliance_request_id: compliance.requestId }, csid: compliance }));
}

/** Renew a device's certificate: a new CSR and the OTP from the Fatoora portal, sent with the current production CSID. */
export async function renewProductionCsid(env: ZatcaEnv, production: Csid, csrForApi: string, otp: string) {
  return csidOf(await call(env, "/production/csids", { method: "PATCH", body: { csr: csrForApi }, csid: production, headers: { OTP: otp } }));
}

function result(r: { http: number; json: Record<string, unknown>; ms?: number }): FatooraResult {
  const j = r.json;
  const v = (j.validationResults ?? {}) as ValidationResults;
  const status = String(j.reportingStatus ?? j.clearanceStatus ?? v.status ?? (r.http ? "ERROR" : "UNREACHABLE"));
  const errors = msgs(v.errorMessages);
  if (!errors.length && r.http >= 400 && r.http !== 409) errors.push(String(j.message ?? j.error ?? (Array.isArray(j.errors) ? JSON.stringify(j.errors) : `HTTP ${r.http}`)));
  return {
    ok: r.http === 200 || r.http === 202, http: r.http, status, warnings: msgs(v.warningMessages), errors,
    clearedInvoice: typeof j.clearedInvoice === "string" ? j.clearedInvoice : undefined,
    retry: r.http === 0 || r.http === 429 || r.http >= 500, raw: j, ms: r.ms ?? 0,
  };
}

const body = (xml: string, hash: string, uuid: string) => ({ invoiceHash: hash, uuid, invoice: b64(new TextEncoder().encode(xml)) });

/** Step 2: one sample document checked with the compliance CSID. */
export async function complianceCheck(env: ZatcaEnv, compliance: Csid, xml: string, hash: string, uuid: string) {
  return result(await call(env, "/compliance/invoices", { body: body(xml, hash, uuid), csid: compliance }));
}

/** A simplified invoice / note: report it (ZATCA keeps it; the buyer already has it). */
export async function reportInvoice(env: ZatcaEnv, production: Csid, xml: string, hash: string, uuid: string) {
  return result(await call(env, "/invoices/reporting/single", { body: body(xml, hash, uuid), csid: production, headers: { "Clearance-Status": "0" } }));
}

/** HTTP 303 from clearance: ZATCA has switched clearance off — the standard invoice is reported instead. */
export const CLEARANCE_OFF = 303;

/** A standard invoice / note: clear it — ZATCA stamps it and returns the cleared XML for the buyer. */
export async function clearInvoice(env: ZatcaEnv, production: Csid, xml: string, hash: string, uuid: string) {
  return result(await call(env, "/invoices/clearance/single", { body: body(xml, hash, uuid), csid: production, headers: { "Clearance-Status": "1" } }));
}
