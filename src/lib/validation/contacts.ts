import { z } from "zod";
import { AE_ID_TYPES, uaeIdProblem, type AeIdType } from "@/lib/uae/legal-id";

const optStr = z.preprocess((v) => (v === "" || v == null ? null : String(v).trim()), z.string().nullable());
const optInt = z.preprocess((v) => (v === "" || v == null ? null : Number(v)), z.number().int().nullable());
const optNum = z.preprocess((v) => (v === "" || v == null ? null : Number(v)), z.number().nullable());

/**
 * A map pin half: absent (undefined) = the caller does not edit the pin, so the saved one is kept; "" = cleared.
 * Only the contact form sends it — imports and the AI connector leave it out and must not wipe a rep's pin.
 */
const pinHalf = (max: number) => z.preprocess(
  (v) => (v === undefined ? undefined : v === "" || v == null ? null : Number(v)),
  z.number().min(-max).max(max).nullable().optional(),
);

export const addressSchema = z.object({
  label: z.string().trim().default("Billing"),
  line1: optStr, line2: optStr, landmark: optStr, city: optStr, state: optStr, stateCode: optStr, country: optStr, zipCode: optStr,
  // Saudi national address (ZATCA, docs/36 C2) — the form sends them for a Saudi business only
  buildingNo: optStr.optional().refine((v) => !v || /^\d{4}$/.test(v), "Building number: 4 digits"),
  district: optStr.optional(),
  additionalNo: optStr.optional().refine((v) => !v || /^\d{4}$/.test(v), "Additional number: 4 digits"),
  latitude: pinHalf(90), longitude: pinHalf(180),
});

export const contactSchema = z.object({
  kind: z.enum(["customer", "supplier", "both"]),
  entityType: z.enum(["individual", "business"]),
  code: optStr,
  businessName: optStr,
  prefix: optStr, firstName: optStr, lastName: optStr,
  email: z.preprocess((v) => (v === "" || v == null ? null : v), z.string().email("Invalid email").nullable()),
  // checked against the business's country (length, leading digits) and normalised in the service — lib/phone.ts
  mobile: z.string().trim().min(1, "Mobile is required").max(24),
  alternateNumber: optStr, landline: optStr,
  taxNumber: optStr,
  gstType: z.enum(["regular", "composition", "unregistered", "export", "sez"]).default("unregistered"),
  dob: optStr,
  customerGroupId: optInt, priceGroupId: optInt,
  payTermNumber: optInt, payTermUnit: z.preprocess((v) => (v === "" || v == null ? null : v), z.enum(["days", "months"]).nullable()),
  creditLimit: optNum,
  openingBalance: z.preprocess((v) => (v === "" || v == null ? 0 : Number(v)), z.number().min(0)),
  openingBalanceType: z.enum(["receivable", "payable"]).default("receivable"),
  openingDate: optStr,
  whatsappOptOut: z.preprocess((v) => v === "on" || v === true, z.boolean()),
  notes: optStr,
  // Saudi (ZATCA, docs/36 C3): the buyer's other ID on a tax invoice. Absent = not edited (imports, the AI connector).
  buyerIdScheme: z.preprocess((v) => (v === "" ? null : v), z.enum(["CRN", "NAT", "IQA", "PAS", "GCC", "MOM", "MLS", "700", "SAG", "OTH", "TL", "EID", "CD"]).nullable().optional()),
  buyerId: optStr.optional(),
  // UAE only (docs/37 U1): who issued the trade licence, or the passport's country
  buyerIdAuthority: optStr.optional(),
  // UAE: same VAT tax group (no e-invoice). Absent = not edited (other countries, imports, the AI connector).
  einvExcluded: z.preprocess((v) => (v === undefined ? undefined : v === "on" || v === true), z.boolean().optional()),
  billing: addressSchema,
  shipping: addressSchema.extend({ sameAsBilling: z.preprocess((v) => v === "on" || v === true, z.boolean()) }),
}).superRefine((c, ctx) => {
  if (c.entityType === "business" && !c.businessName) ctx.addIssue({ code: "custom", path: ["businessName"], message: "Business name is required" });
  if (c.entityType === "individual" && !c.firstName) ctx.addIssue({ code: "custom", path: ["firstName"], message: "First name is required" });
  if (c.buyerIdScheme && !c.buyerId) ctx.addIssue({ code: "custom", path: ["buyerId"], message: "Give the ID number, or pick no ID" });
  if (c.buyerId && !c.buyerIdScheme) ctx.addIssue({ code: "custom", path: ["buyerIdScheme"], message: "Pick what kind of ID this is" });
  const idRule: Record<string, [RegExp, string]> = { CRN: [/^\d{10}$/, "CR number: 10 digits"], NAT: [/^1\d{9}$/, "National ID: 10 digits starting with 1"], IQA: [/^2\d{9}$/, "Iqama: 10 digits starting with 2"], "700": [/^7\d{9}$/, "700 number: 10 digits starting with 7"] };
  const r = c.buyerIdScheme && c.buyerId ? idRule[c.buyerIdScheme] : undefined;
  if (r && !r[0].test(c.buyerId!)) ctx.addIssue({ code: "custom", path: ["buyerId"], message: r[1] });
  // the UAE form always sends the authority field; the Saudi one never does (both have a passport)
  if (c.buyerIdAuthority !== undefined && c.buyerIdScheme && c.buyerId && c.buyerIdScheme in AE_ID_TYPES) {
    const p = uaeIdProblem({ type: c.buyerIdScheme as AeIdType, id: c.buyerId, authority: c.buyerIdAuthority });
    if (p) ctx.addIssue({ code: "custom", path: [p.field === "id" ? "buyerId" : "buyerIdAuthority"], message: p.message });
  }
  if (c.taxNumber && !/^[0-9]{2}[A-Z0-9]{10}[0-9A-Z]{3}$/i.test(c.taxNumber)) ctx.addIssue({ code: "custom", path: ["taxNumber"], message: "GSTIN should be 15 characters, e.g. 32ABCDE1234F1Z5" });
});
export type ContactInput = z.infer<typeof contactSchema>;
