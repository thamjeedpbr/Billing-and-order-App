/**
 * The built-in templates (docs/33 §2): what each is for, its paper, the document kinds it prints, its defaults over
 * the base settings, and the keys its country locks. A company picks one per document kind (print_assignments) and
 * may save its own settings over it (print_templates); `countryPack` is what a business prints with until it chooses.
 */
import type { ComponentType } from "react";
import type { DocKind, Paper } from "@/lib/print/doc";
import type { Lock, TemplateDefaults } from "@/lib/print/settings";
import type { TemplateProps } from "./page";
import { A4Standard } from "./a4-standard";
import { A4Saudi } from "./a4-saudi";
import { A4Uae } from "./a4-uae";
import { A4India } from "./a4-india";
import { A4Minimal } from "./a4-minimal";
import { T80Standard } from "./t80-standard";
import { T80Saudi } from "./t80-saudi";
import { T80India } from "./t80-india";

/** Kinds that carry lines and totals (invoices, notes, orders) — the templates here print these. */
export const COMMERCIAL_KINDS: DocKind[] = ["sale_invoice", "pos_bill", "credit_note", "debit_note", "quotation", "sales_order", "delivery_note", "purchase_order", "goods_received", "purchase_return"];
const SALES_TAX: DocKind[] = ["sale_invoice", "pos_bill", "credit_note", "debit_note"];

export type TemplateDef = {
  name: string;
  description: string;
  paper: Paper;
  /** the country this template is made for (a badge; any business may still pick it) */
  country?: "SA" | "AE" | "IN";
  kinds: DocKind[];
  defaults: TemplateDefaults;
  locks: Lock[];
  Component: ComponentType<TemplateProps>;
};

export const TEMPLATES = {
  "a4.standard": { name: "Standard", description: "Clean A4 for any country and document; QR bottom-left.", paper: "a4", kinds: COMMERCIAL_KINDS, defaults: {}, locks: [], Component: A4Standard },
  "a4.saudi": {
    name: "Saudi · boxed bilingual", description: "ZATCA tax and simplified invoice, credit and debit note; every field boxed in English and Arabic.", paper: "a4", country: "SA",
    kinds: [...SALES_TAX, "quotation"],
    defaults: { style: { language: "bilingual" }, totals: { words: "both" }, party: { nationalAddress: true } },
    locks: [
      { key: "party.showTaxNo", value: true, reason: "ZATCA: a tax invoice shows the buyer's VAT number" },
      { key: "header.showTaxNo", value: true, reason: "ZATCA: the seller's VAT number is on every invoice" },
      { key: "qr.kind", value: "auto", reason: "ZATCA: the QR is required on every invoice and note" },
    ],
    Component: A4Saudi,
  },
  "a4.uae": {
    name: "UAE · FTA tax invoice", description: "Supplier and customer TRN up front, VAT per line, VAT total in AED.", paper: "a4", country: "AE",
    kinds: COMMERCIAL_KINDS, defaults: {},
    locks: [
      { key: "header.showTaxNo", value: true, reason: "FTA: a tax invoice shows the supplier's TRN" },
      { key: "columns.taxPerLine", value: true, reason: "FTA: VAT rate and amount on every line" },
    ],
    Component: A4Uae,
  },
  "a4.india": {
    name: "India · GST tax invoice", description: "GSTIN and state, place of supply, HSN, CGST + SGST or IGST, HSN summary, IRN; original / duplicate copies.", paper: "a4", country: "IN",
    kinds: COMMERCIAL_KINDS, defaults: {},
    locks: [
      { key: "columns.hsn", value: true, reason: "GST: HSN / SAC is required on a tax invoice" },
      { key: "party.showTaxNo", value: true, reason: "GST: the recipient's GSTIN when registered" },
    ],
    Component: A4India,
  },
  "a4.minimal": { name: "Minimal · letterhead", description: "Your letterhead and light lines, for quotations, delivery notes and receipts.", paper: "a4", kinds: COMMERCIAL_KINDS, defaults: { columns: { taxPerLine: false }, totals: { taxSummary: false } }, locks: [], Component: A4Minimal },
  "t80.standard": { name: "Standard 80 / 58 mm", description: "The counter bill; QR bottom-centre. Pick 58 mm under Style.", paper: "thermal", kinds: COMMERCIAL_KINDS, defaults: {}, locks: [], Component: T80Standard },
  "t80.saudi": {
    name: "Saudi 80 mm · boxed", description: "Simplified tax invoice / credit note, bilingual boxes, large QR.", paper: "thermal", country: "SA",
    kinds: SALES_TAX, defaults: { style: { language: "bilingual" } },
    locks: [{ key: "qr.kind", value: "auto", reason: "ZATCA: the QR is required on every simplified invoice" }],
    Component: T80Saudi,
  },
  "t80.india": {
    name: "India GST 80 mm", description: "HSN per line, CGST / SGST summary, Bill of supply when no GST.", paper: "thermal", country: "IN",
    kinds: COMMERCIAL_KINDS, defaults: {}, locks: [{ key: "columns.hsn", value: true, reason: "GST: HSN / SAC on a tax invoice" }],
    Component: T80India,
  },
} as const satisfies Record<string, TemplateDef>;

export type TemplateKey = keyof typeof TEMPLATES;
export const TEMPLATE_KEYS = Object.keys(TEMPLATES) as TemplateKey[];
export const isTemplateKey = (k: unknown): k is TemplateKey => typeof k === "string" && k in TEMPLATES;
export const templateDef = (k: TemplateKey): TemplateDef => TEMPLATES[k];

/** Standard fallback for a paper. */
export const fallbackFor = (paper: Paper): TemplateKey => (paper === "a4" ? "a4.standard" : "t80.standard");

/** The country pack (docs/33 §4.4): the template a document kind prints with when the company chose none. */
export function countryPack(country: string, kind: DocKind, paper: Paper): TemplateKey {
  const tax = SALES_TAX.includes(kind);
  if (paper === "thermal") {
    if (country === "SA" && tax) return "t80.saudi";
    if (country === "IN" && tax) return "t80.india";
    return "t80.standard";
  }
  if (kind === "quotation" || kind === "delivery_note" || kind === "payment_receipt") return "a4.minimal";
  if (country === "SA" && tax) return "a4.saudi";
  if (country === "AE") return "a4.uae";
  if (country === "IN") return "a4.india";
  return "a4.standard";
}

/** A key that prints this kind on this paper, else the standard one. */
export function usable(key: TemplateKey | null | undefined, kind: DocKind, paper: Paper): TemplateKey {
  if (key) {
    const d = templateDef(key);
    if (d.paper === paper && d.kinds.includes(kind)) return key;
  }
  return fallbackFor(paper);
}
