/**
 * docs/37 §6.3 — Qvalia (MoF #62) built-in adapter (https://api.qvalia.io/).
 *
 * - Sign-in: the API key as is in `Authorization` (no "Bearer"). Test keys only work on api-test.qvalia.com.
 * - Two ways to hold the account:
 *     direct  — the company's own Qvalia account: paths under /transaction/{accountRegNo}/…
 *     partner — Quikpair's partner account, one Qvalia child account per company: paths under
 *               /partner/{partnerRegNo}/transaction/{childRegNo}/… (the child number is the company's
 *               "Company at the provider" on its E-invoicing tab).
 * - Send: our PINT AE UBL as XML — POST …/invoices/outgoing (credit notes: …/creditnotes/outgoing), with an
 *   Idempotency-Key made from the bill number and the file, so a retried send can never be delivered twice.
 *   200 → data.integrationId; 409 E_CONFLICT = already there (metadata.integrationId); 422 E_VALIDATION = refused.
 * - Status: GET /account/{reg}/action/invoice/outgoing/status/{integrationId} → data.status.status (free text:
 *   processed / processed_with_warning / error / pending / delayed / warning).
 * - Test: POST /token/{reg} with the key — 2xx means the key and number belong together.
 *
 * Not confirmed against Qvalia yet: the credit-note path and the status words (docs/37 §6.3, "to check in the sandbox").
 * Pure apart from the fetch handed in — tests/uae-adapters.test.ts.
 */
import { call, errorsOf, type AspConnector, type AspDoc, type AspOutcome, type Fetch } from "../asp";

export const QVALIA_HOSTS = { live: "https://api.qvalia.com", test: "https://api-test.qvalia.com" } as const;

export type QvaliaAccount = {
  env: "live" | "test"; apiKey: string;
  /** Qvalia account registration number — the company's own, or Quikpair's partner number on a partner account. */
  regNo: string;
  /** Partner accounts only: the company's child account number at Qvalia. */
  childRegNo?: string | null;
  partner?: boolean;
  baseUrl?: string;
};

const CN = "cn:";
const json = (text: string): Record<string, unknown> | null => { try { const v = JSON.parse(text); return v && typeof v === "object" ? v as Record<string, unknown> : null; } catch { return null; } };
const enc = encodeURIComponent;

/** The path prefix for documents of this account ("/transaction/123" or "/partner/9/transaction/123"). */
export function qvaliaPaths(a: QvaliaAccount): { tx: string; account: string; tokenFor: string } | { problem: string } {
  if (!a.regNo) return { problem: a.partner ? "Enter Quikpair's Qvalia partner number" : "Enter the Qvalia account number" };
  if (a.partner) {
    if (!a.childRegNo) return { problem: "Enter the company's Qvalia account number (Company at the provider, on its E-invoicing tab)" };
    return { tx: `/partner/${enc(a.regNo)}/transaction/${enc(a.childRegNo)}`, account: `/partner/${enc(a.regNo)}/account/${enc(a.childRegNo)}`, tokenFor: a.regNo };
  }
  return { tx: `/transaction/${enc(a.regNo)}`, account: `/account/${enc(a.regNo)}`, tokenFor: a.regNo };
}

/** Idempotency-Key: the bill number and a short hash of the file, in Qvalia's allowed characters (8–255). */
export async function qvaliaIdempotencyKey(doc: Pick<AspDoc, "docNo" | "xml" | "kind">): Promise<string> {
  const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(doc.xml)));
  const hex = Array.from(hash.slice(0, 12), (b) => b.toString(16).padStart(2, "0")).join("");
  return `qp-${doc.kind}-${doc.docNo.replace(/[^\w.:@+-]/g, "_").slice(0, 80)}-${hex}`;
}

/** Qvalia's answer, in our words. */
export function readQvalia(http: number, text: string, idPrefix = ""): AspOutcome {
  const b = json(text);
  const data = b?.data;
  const d = data && typeof data === "object" ? data as Record<string, unknown> : null;
  const meta = b?.metadata && typeof b.metadata === "object" ? b.metadata as Record<string, unknown> : null;
  const rawId = d?.integrationId ?? meta?.integrationId;
  const aspId = typeof rawId === "string" && rawId ? `${idPrefix}${rawId}` : null;
  const st = d?.status && typeof d.status === "object" ? (d.status as Record<string, unknown>).status : null;
  const type = typeof b?.type === "string" ? b.type : null;
  const status = typeof st === "string" ? st : type;
  const errs = b?.status === "error" ? errorsOf(typeof data === "string" ? data : meta?.errors ?? meta?.validationErrors ?? type) : errorsOf(meta?.errors ?? null);
  const out = { http, aspId, status, errors: errs };
  if (http === 0 || http === 408 || http === 429 || http >= 500) return { ...out, state: "retry", errors: errs.length ? errs : [http ? `Qvalia answered ${http}` : "Qvalia could not be reached"] };
  if (http === 401 || http === 403) return { ...out, state: "rejected", errors: ["Qvalia refused the API key — check the key and the account number (a test key works only in Test mode).", ...errs] };
  if (http === 409 && aspId) return { ...out, state: "sent", errors: [] }; // the same bill is already at Qvalia
  if (http >= 400) return { ...out, state: "rejected", errors: errs.length ? errs : [text ? text.slice(0, 300) : `Qvalia refused it (${http})`] };
  const w = (status ?? "").toLowerCase();
  if (w === "error") return { ...out, state: "rejected", errors: errs.length ? errs : ["Qvalia could not deliver the bill — open it at Qvalia for the reason"] };
  if (w === "processed" || w === "processed_with_warning" || w === "delivered") return { ...out, state: "delivered" };
  return { ...out, state: "sent" };
}

export function qvaliaConnector(a: QvaliaAccount, f: Fetch): AspConnector {
  const base = (a.baseUrl || QVALIA_HOSTS[a.env]).replace(/\/+$/, "");
  const headers = (extra: Record<string, string> = {}) => ({ Authorization: a.apiKey, Accept: "application/json", ...extra });
  const blocked = (): AspOutcome | null => {
    if (!a.apiKey) return { state: "rejected", http: 0, aspId: null, status: null, errors: ["Enter the Qvalia API key"] };
    const p = qvaliaPaths(a);
    return "problem" in p ? { state: "rejected", http: 0, aspId: null, status: null, errors: [p.problem] } : null;
  };
  return {
    async send(doc: AspDoc) {
      const no = blocked(); if (no) return no;
      const p = qvaliaPaths(a) as Exclude<ReturnType<typeof qvaliaPaths>, { problem: string }>;
      const credit = doc.kind === "credit";
      const r = await call(f, { url: `${base}${p.tx}/${credit ? "creditnotes" : "invoices"}/outgoing`, init: { method: "POST",
        headers: headers({ "Content-Type": "application/xml", "Idempotency-Key": await qvaliaIdempotencyKey(doc) }), body: doc.xml } });
      return readQvalia(r.http, r.text, credit ? CN : "");
    },
    async status(aspId: string) {
      const no = blocked(); if (no) return no;
      const p = qvaliaPaths(a) as Exclude<ReturnType<typeof qvaliaPaths>, { problem: string }>;
      const credit = aspId.startsWith(CN), id = credit ? aspId.slice(CN.length) : aspId;
      const r = await call(f, { url: `${base}${p.account}/action/invoice/outgoing/status/${enc(id)}`, init: { method: "GET", headers: headers() } });
      if (r.http === 404) return { state: "sent", http: 404, aspId, status: "no status yet", errors: [] };
      const o = readQvalia(r.http, r.text, credit ? CN : "");
      return { ...o, aspId };
    },
    async test() {
      if (!a.apiKey) return { ok: false, message: "Enter the Qvalia API key." };
      if (!a.regNo) return { ok: false, message: a.partner ? "Enter Quikpair's Qvalia partner number." : "Enter the Qvalia account number." };
      const r = await call(f, { url: `${base}/token/${enc(a.regNo)}`, init: { method: "POST", headers: headers() } });
      if (r.http === 0) return { ok: false, message: `Could not reach Qvalia: ${r.text}` };
      if (r.http === 401 || r.http === 403) return { ok: false, message: `Qvalia refused the API key for account ${a.regNo} (${r.http}). A test key works only in Test mode.` };
      if (r.http >= 500) return { ok: false, message: `Qvalia answered ${r.http} — try again later.` };
      if (r.http >= 400) return { ok: false, message: `Qvalia answered ${r.http}: ${readQvalia(r.http, r.text).errors.join(" ")}` };
      return { ok: true, message: `Signed in to Qvalia (${a.env === "live" ? "live" : "test"}), account ${a.regNo}.` };
    },
  };
}
