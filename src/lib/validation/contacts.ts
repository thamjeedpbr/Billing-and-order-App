import { z } from "zod";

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
  billing: addressSchema,
  shipping: addressSchema.extend({ sameAsBilling: z.preprocess((v) => v === "on" || v === true, z.boolean()) }),
}).superRefine((c, ctx) => {
  if (c.entityType === "business" && !c.businessName) ctx.addIssue({ code: "custom", path: ["businessName"], message: "Business name is required" });
  if (c.entityType === "individual" && !c.firstName) ctx.addIssue({ code: "custom", path: ["firstName"], message: "First name is required" });
  if (c.taxNumber && !/^[0-9]{2}[A-Z0-9]{10}[0-9A-Z]{3}$/i.test(c.taxNumber)) ctx.addIssue({ code: "custom", path: ["taxNumber"], message: "GSTIN should be 15 characters, e.g. 32ABCDE1234F1Z5" });
});
export type ContactInput = z.infer<typeof contactSchema>;
