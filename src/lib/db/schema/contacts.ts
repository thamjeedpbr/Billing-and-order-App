import { pgTable, text, boolean, integer, numeric, jsonb, date, timestamp, primaryKey, uniqueIndex, index } from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import { id, fk, timestamps, softDelete, money } from "./_shared";
import { businesses } from "./tenant";
import { users } from "./auth";
import { customerGroups, priceGroups } from "./master";

// modules/contacts.md
export const contacts = pgTable("contacts", {
  id: id(),
  businessId: fk("business_id").notNull().references(() => businesses.id),
  kind: text("kind").notNull(),                         // customer | supplier | both
  entityType: text("entity_type").notNull().default("individual"), // individual | business
  code: text("code"),
  businessName: text("business_name"),
  prefix: text("prefix"),
  firstName: text("first_name"),
  lastName: text("last_name"),
  displayName: text("display_name").notNull(),          // maintained by the service (business name or full name)
  email: text("email"),
  mobile: text("mobile").notNull(),
  alternateNumber: text("alternate_number"),
  landline: text("landline"),
  taxNumber: text("tax_number"),                        // GSTIN
  gstType: text("gst_type").notNull().default("unregistered"), // regular | composition | unregistered | export | sez
  dob: date("dob"),
  customerGroupId: fk("customer_group_id").references(() => customerGroups.id),
  priceGroupId: fk("price_group_id").references(() => priceGroups.id),
  payTermNumber: integer("pay_term_number"),
  payTermUnit: text("pay_term_unit"),                   // days | months
  creditLimit: numeric("credit_limit", money),
  openingBalance: numeric("opening_balance", money).notNull().default("0"),
  openingBalanceType: text("opening_balance_type").notNull().default("receivable"),
  openingDate: date("opening_date"),
  isDefault: boolean("is_default").notNull().default(false),  // walk-in customer
  /** modules/loyalty.md: enrolled in the loyalty programme (counts only when Settings › Loyalty says "members only") */
  loyaltyMember: boolean("loyalty_member").notNull().default(false),
  isActive: boolean("is_active").notNull().default(true),
  whatsappOptOut: boolean("whatsapp_opt_out").notNull().default(false),
  publicToken: text("public_token").unique(),
  notes: text("notes"),
  // identity document (rentals ask for it; used-phone sellers reuse it) — docs/modules/rental.md §Customer ID
  idType: text("id_type"),                              // aadhaar | pan | driving_licence | passport | voter_id | other
  idNumber: text("id_number"),
  idVerifiedAt: timestamp("id_verified_at", { withTimezone: true }),
  idVerifiedBy: fk("id_verified_by").references(() => users.id),
  // Saudi Arabia (ZATCA, docs/36 C3): the buyer's other ID on a tax invoice — scheme CRN | MOM | MLS | 700 | SAG | NAT | GCC | IQA | PAS | OTH
  buyerIdScheme: text("buyer_id_scheme"),
  buyerId: text("buyer_id"),
  // UAE (docs/37 U1): the same two hold TL | EID | PAS | CD and its number; this is who issued the licence, or the passport's country (2 letters)
  buyerIdAuthority: text("buyer_id_authority"),
  // UAE (docs/37 §1.4): in the seller's own VAT tax group — its bills are excluded from e-invoicing until 31 Dec 2028
  einvExcluded: boolean("einv_excluded").notNull().default(false),
  customFields: jsonb("custom_fields").notNull().default(sql`'{}'::jsonb`).$type<Record<string, unknown>>(),
  // docs/27 §6 — online store sign-in: first linked to a shop-front sign-in, last signed in; `ecom_test` = made by a
  // test store key (a developer's sign-in), never matched by a live sign-in and left out of duplicate checks
  ecomLinkedAt: timestamp("ecom_linked_at", { withTimezone: true }),
  ecomLastLoginAt: timestamp("ecom_last_login_at", { withTimezone: true }),
  ecomTest: boolean("ecom_test").notNull().default(false),
  createdBy: fk("created_by").references(() => users.id),
  ...timestamps, ...softDelete,
}, (t) => [
  uniqueIndex("contacts_code_uq").on(t.businessId, t.code).where(sql`deleted_at is null and code is not null`),
  index("contacts_business_kind_idx").on(t.businessId, t.kind),
  index("contacts_mobile_idx").on(t.businessId, t.mobile),
]);

export const contactAddresses = pgTable("contact_addresses", {
  id: id(),
  contactId: fk("contact_id").notNull().references(() => contacts.id, { onDelete: "cascade" }),
  label: text("label").notNull().default("Billing"),
  line1: text("line_1"), line2: text("line_2"), landmark: text("landmark"),
  // Saudi national address (ZATCA, docs/36 C2): 4-digit building number, district, 4-digit additional number
  buildingNo: text("building_no"), district: text("district"), additionalNo: text("additional_no"),
  city: text("city"), state: text("state"), stateCode: text("state_code"), country: text("country"), zipCode: text("zip_code"),
  latitude: numeric("latitude", { precision: 10, scale: 7 }), longitude: numeric("longitude", { precision: 10, scale: 7 }),
  isDefaultBilling: boolean("is_default_billing").notNull().default(false),
  isDefaultShipping: boolean("is_default_shipping").notNull().default(false),
  /** staff = the contact form's billing / shipping (it rewrites those); online = saved by the customer in the shop front (docs/27 §6) */
  source: text("source").notNull().default("staff").$type<"staff" | "online">(),
});

export const userContactAccess = pgTable("user_contact_access", {
  userId: fk("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  contactId: fk("contact_id").notNull().references(() => contacts.id, { onDelete: "cascade" }),
}, (t) => [primaryKey({ columns: [t.userId, t.contactId] })]);
