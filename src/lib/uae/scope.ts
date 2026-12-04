/**
 * docs/37 §1.4 / §6.4 — which UAE bills go as e-invoices, and to whom. Pure: tests/uae-scope.test.ts.
 *
 * In scope (MD 244/2025): business-to-business and business-to-government — also a business buyer that is **not
 * VAT-registered** and an **export** (both go to the Ministry's predefined Peppol addresses, reported to the FTA only).
 * Out: consumers (B2C "until a Minister's decision"), the walk-in customer, and sales inside the same VAT tax group
 * (excluded until 31 Dec 2028, MD 197/2026).
 */
import { tinOf, validTrn, UAE_EAS } from "./pint-ae";

/** Predefined Peppol addresses (Guidelines §1.6): buyer not subject to UAE e-invoicing / export, buyer not on Peppol. */
export const AE_NOT_SUBJECT = "9900000098";
export const AE_EXPORT = "9900000099";

export type EinvBuyer = {
  isDefault: boolean;
  entityType: string | null;           // individual | business
  taxNumber: string | null;
  gstType: string | null;              // regular (VAT-registered) | unregistered | export (abroad)
  einvExcluded?: boolean | null;       // same VAT tax group
};

export type EinvScope =
  | { send: false; why: "walk_in" | "consumer" | "excluded"; label: string }
  | { send: true; kind: "b2b" | "not_registered" | "export"; endpoint: string; trn: string | null; label: string };

export function einvScope(c: EinvBuyer | null | undefined): EinvScope {
  if (!c || c.isDefault) return { send: false, why: "walk_in", label: "Walk-in customer — no e-invoice" };
  if (c.einvExcluded) return { send: false, why: "excluded", label: "Same VAT tax group — no e-invoice until 2029" };
  const trn = (c.taxNumber ?? "").replace(/\s|-/g, "");
  // a business abroad: an export, sent; a person abroad is a consumer (B2C) — not sent
  if (c.gstType === "export") return c.entityType === "business"
    ? { send: true, kind: "export", endpoint: AE_EXPORT, trn: null, label: "Business abroad — sent as an export" }
    : { send: false, why: "consumer", label: "Consumer abroad — no e-invoice" };
  if (validTrn(trn)) return { send: true, kind: "b2b", endpoint: tinOf(trn), trn, label: "Business — sent to its provider" };
  if (c.entityType === "business") return { send: true, kind: "not_registered", endpoint: AE_NOT_SUBJECT, trn: null, label: "Business not VAT-registered — sent and reported" };
  return { send: false, why: "consumer", label: "Consumer — no e-invoice" };
}

/** "0235:1002233445" — the buyer's Peppol address for the scope. */
export const peppolIdOf = (sc: Extract<EinvScope, { send: true }>) => `${UAE_EAS}:${sc.endpoint}`;

/**
 * The customer form, UAE: a VAT-registered business must give its TRN; a TRN must be 15 digits starting 100.
 * Returns the field and message to show, or null. `gstType` "regular" with a TRN given stays; a TRN on a contact
 * marked "Not registered" makes it registered (see `uaeGstType`).
 */
export function uaeTaxProblem(c: Pick<EinvBuyer, "entityType" | "taxNumber" | "gstType">): { field: "taxNumber"; message: string } | null {
  const trn = (c.taxNumber ?? "").replace(/\s|-/g, "");
  if (trn && !validTrn(trn)) return { field: "taxNumber", message: "A UAE TRN is 15 digits starting with 100" };
  if (!trn && c.entityType === "business" && c.gstType === "regular") return { field: "taxNumber", message: "A VAT-registered business needs its TRN — or set VAT registration to “Not registered”" };
  return null;
}
export const uaeGstType = (c: Pick<EinvBuyer, "taxNumber" | "gstType">) => (validTrn(c.taxNumber) && c.gstType === "unregistered" ? "regular" : c.gstType);
