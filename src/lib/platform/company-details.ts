import { z } from "zod";

/**
 * docs/39 §12.6 (V2) — an offline company's **registered details**, kept in Super admin and sent to its PCs inside
 * the signed licence (`company`). Part of them is on the control record (name, country, tax number, shop type), the
 * rest in `businesses.settings.registered` with the version `v`, raised on every change. The PC builds its business
 * from them at "Confirm and start" and applies a newer version later; on the PC they are read-only.
 */
export type CompanyDetails = {
  v: number;
  name: string;
  /** ISO country code (IN, SA, AE …) */
  country: string;
  taxNumber: string | null;
  shopType: string;
  shopName: string;
  address: string | null;
  phone: string | null;
  /** GST state of the first shop (India only) */
  state: string | null;
  stateCode: string | null;
  ownerName: string;
  ownerEmail: string;
};

/** What settings.registered holds (the rest comes from the control record's own columns). */
export type Registered = {
  v: number; shopName: string; address: string | null; phone: string | null; state: string | null; stateCode: string | null;
  ownerName: string; ownerEmail: string;
};

export const registeredOf = (settings: unknown): Registered | null => {
  const r = (settings as { registered?: Registered } | null)?.registered;
  return r && typeof r.v === "number" && typeof r.shopName === "string" ? r : null;
};

/** The details as the licence carries them, from the control record. Null when nothing is registered yet. */
export function companyDetailsOf(b: { name: string; taxNumber1: string | null; shopType: string; settings: unknown }, countryCode: string): CompanyDetails | null {
  const r = registeredOf(b.settings);
  if (!r) return null;
  return { v: r.v, name: b.name, country: countryCode, taxNumber: b.taxNumber1 ?? null, shopType: b.shopType, shopName: r.shopName, address: r.address, phone: r.phone,
    state: r.state, stateCode: r.stateCode, ownerName: r.ownerName, ownerEmail: r.ownerEmail };
}

const opt = z.string().trim().max(200).transform((v) => v || null).nullable().default(null);
/** Super admin › business › Company details › Edit. */
export const companyDetailsSchema = z.object({
  businessId: z.coerce.number().int().positive(),
  name: z.string().trim().min(2, "Enter the business name").max(120),
  countryId: z.coerce.number().int().positive(),
  taxNumber: opt,
  shopName: z.string().trim().min(2, "Enter the shop name").max(80),
  address: opt,
  phone: opt,
  state: opt,
  stateCode: z.string().trim().regex(/^\d{2}$/, "2 digits").or(z.literal("")).transform((v) => v || null).nullable().default(null),
  ownerName: z.string().trim().min(1, "Enter the owner's name").max(80),
  ownerEmail: z.string().trim().toLowerCase().email("Enter a valid email"),
});
export type CompanyDetailsInput = z.infer<typeof companyDetailsSchema>;

/** The fields on the PC that come from the registered details (read-only there). */
export const LOCKED_BUSINESS_FIELDS = ["name", "countryId", "taxNumber1"] as const;
export const LOCKED_SHOP_FIELDS = ["name", "addressLine1", "mobile", "state", "stateCode"] as const;
