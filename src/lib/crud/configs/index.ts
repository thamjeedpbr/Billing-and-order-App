import { and, eq, isNull } from "drizzle-orm";
import { z } from "zod";
import type { PgColumn, PgTable } from "drizzle-orm/pg-core";
import * as s from "@/lib/db/schema";
import { getDb } from "@/lib/db/client";
import type { Session } from "@/lib/auth/session";
import { schemaFromFields, type SimpleCrudConfig, type FieldDef } from "../simple";

// ---- option loaders (tenant-scoped) ----
const opts = (table: PgTable & { id: PgColumn; businessId: PgColumn; deletedAt?: PgColumn }, labelKey = "name") => async (session: Session) => {
  const db = await getDb();
  const rows = await db.select().from(table).where(and(eq(table.businessId, session.business!.id), ...(table.deletedAt ? [isNull(table.deletedAt)] : [])));
  return (rows as Record<string, unknown>[]).map((r) => ({ value: String(r.id), label: String(r[labelKey] ?? r.id) }));
};
const nullableInt = z.preprocess((v) => (v === "" || v === null || v === undefined ? null : Number(v)), z.number().int().nullable());

const simple = (c: Omit<SimpleCrudConfig, "schema"> & { schema?: SimpleCrudConfig["schema"] }): SimpleCrudConfig => ({ ...c, schema: c.schema ?? schemaFromFields(c.fields) });

export const units = simple({
  key: "units", title: "Units", singular: "unit", table: s.units,
  permissions: { view: "product.view", create: "product.units.manage", update: "product.units.manage", delete: "product.units.manage" },
  fields: [
    { name: "name", label: "Name", type: "text", required: true, placeholder: "Kilogram" },
    { name: "shortName", label: "Short name", type: "text", required: true, placeholder: "kg" },
    { name: "allowDecimal", label: "Allow decimal quantities (e.g. 1.25 kg)", type: "checkbox" },
    { name: "baseUnitId", label: "Sub-unit of", type: "select", options: opts(s.units), hint: "e.g. Gram is a sub-unit of Kilogram" },
    { name: "baseUnitMultiplier", label: "1 base unit = how many of this?", type: "number", hint: "Kilogram → Gram: 1000" },
  ],
  schema: z.object({ name: z.string().trim().min(1), shortName: z.string().trim().min(1), allowDecimal: z.boolean(), baseUnitId: nullableInt, baseUnitMultiplier: z.preprocess((v) => (v === "" ? null : v), z.coerce.number().positive().nullable()) }),
  columns: [{ key: "name", label: "Name" }, { key: "shortName", label: "Short" }, { key: "allowDecimal", label: "Decimal" }],
  searchColumns: [s.units.name, s.units.shortName], orderBy: { column: s.units.name },
});

export const brands = simple({
  key: "brands", title: "Brands", singular: "brand", table: s.brands,
  permissions: { view: "product.view", create: "product.brands.manage", update: "product.brands.manage", delete: "product.brands.manage" },
  fields: [{ name: "name", label: "Name", type: "text", required: true }, { name: "description", label: "Description", type: "textarea" }],
  columns: [{ key: "name", label: "Name" }, { key: "description", label: "Description" }],
  searchColumns: [s.brands.name], orderBy: { column: s.brands.name },
});

export const categories = simple({
  key: "categories", title: "Categories", singular: "category", table: s.categories,
  permissions: { view: "product.view", create: "product.categories.manage", update: "product.categories.manage", delete: "product.categories.manage" },
  fields: [
    { name: "name", label: "Name", type: "text", required: true },
    { name: "code", label: "Code", type: "text", placeholder: "CHK" },
    { name: "parentId", label: "Parent category", type: "select", options: opts(s.categories) },
    { name: "requiresProcessing", label: "Products in this category go through a cutting/kitchen station by default", type: "checkbox" },
    { name: "processingType", label: "Processing type", type: "select", options: [{ value: "cutting", label: "Cutting" }, { value: "cooking", label: "Cooking" }, { value: "packing", label: "Packing" }] },
    { name: "sortOrder", label: "Sort order", type: "number" },
    { name: "description", label: "Description", type: "textarea" },
  ],
  schema: z.object({ name: z.string().trim().min(1), code: z.string().trim().nullable(), parentId: nullableInt, requiresProcessing: z.boolean(), processingType: z.preprocess((v) => (v === "" ? null : v), z.string().nullable()), sortOrder: z.preprocess((v) => (v === "" ? 0 : v), z.coerce.number().int()), description: z.string().nullable() }),
  columns: [{ key: "name", label: "Name" }, { key: "code", label: "Code" }, { key: "requiresProcessing", label: "Kitchen" }, { key: "sortOrder", label: "Order", align: "right" }],
  searchColumns: [s.categories.name, s.categories.code], orderBy: { column: s.categories.sortOrder },
});

export const taxComponents = simple({
  key: "tax-components", title: "Tax components", singular: "component", table: s.taxComponents,
  permissions: { view: "settings.taxes", create: "settings.taxes", update: "settings.taxes", delete: "settings.taxes" },
  fields: [{ name: "code", label: "Code", type: "text", required: true, placeholder: "CGST" }, { name: "name", label: "Name", type: "text", required: true }, { name: "isActive", label: "Active", type: "checkbox" }],
  columns: [{ key: "code", label: "Code" }, { key: "name", label: "Name" }, { key: "isActive", label: "Active" }],
  searchColumns: [s.taxComponents.code, s.taxComponents.name],
});

export const taxCategories = simple({
  key: "tax-categories", title: "Tax categories", singular: "tax category", table: s.taxCategories,
  permissions: { view: "settings.taxes", create: "settings.taxes", update: "settings.taxes", delete: "settings.taxes" },
  fields: [{ name: "name", label: "Name", type: "text", required: true, placeholder: "GST 18%" }, { name: "nominalRate", label: "Nominal rate %", type: "number", required: true, hint: "Display only — the actual split comes from rules" }, { name: "isActive", label: "Active", type: "checkbox" }],
  schema: z.object({ name: z.string().trim().min(1), nominalRate: z.coerce.number().min(0).max(100), isActive: z.boolean() }),
  columns: [{ key: "name", label: "Name" }, { key: "nominalRate", label: "Rate %", align: "right" }, { key: "isActive", label: "Active" }],
  searchColumns: [s.taxCategories.name], orderBy: { column: s.taxCategories.nominalRate },
});

export const priceGroups = simple({
  key: "price-groups", title: "Price groups", singular: "price group", table: s.priceGroups,
  permissions: { view: "pricing.price_groups.manage", create: "pricing.price_groups.manage", update: "pricing.price_groups.manage", delete: "pricing.price_groups.manage" },
  fields: [{ name: "name", label: "Name", type: "text", required: true, placeholder: "Wholesale" }, { name: "description", label: "Description", type: "textarea" }, { name: "isActive", label: "Active", type: "checkbox" }],
  columns: [{ key: "name", label: "Name" }, { key: "description", label: "Description" }, { key: "isActive", label: "Active" }],
  searchColumns: [s.priceGroups.name], orderBy: { column: s.priceGroups.name },
});

export const customerGroups = simple({
  key: "customer-groups", title: "Customer groups", singular: "customer group", table: s.customerGroups,
  permissions: { view: "contact.groups.manage", create: "contact.groups.manage", update: "contact.groups.manage", delete: "contact.groups.manage" },
  fields: [{ name: "name", label: "Name", type: "text", required: true }, { name: "discountPercent", label: "Discount %", type: "number" }, { name: "priceGroupId", label: "Default price group", type: "select", options: opts(s.priceGroups) }],
  schema: z.object({ name: z.string().trim().min(1), discountPercent: z.preprocess((v) => (v === "" ? 0 : v), z.coerce.number().min(0).max(100)), priceGroupId: nullableInt }),
  columns: [{ key: "name", label: "Name" }, { key: "discountPercent", label: "Discount %", align: "right" }],
  searchColumns: [s.customerGroups.name], orderBy: { column: s.customerGroups.name },
});

export const paymentMethods = simple({
  key: "payment-methods", title: "Payment methods", singular: "payment method", table: s.paymentMethods,
  permissions: { view: "account.methods.manage", create: "account.methods.manage", update: "account.methods.manage", delete: "account.methods.manage" },
  fields: [
    { name: "name", label: "Name", type: "text", required: true },
    { name: "code", label: "Code", type: "text", required: true, hint: "Stable key, e.g. gpay_wallet" },
    { name: "kind", label: "Kind", type: "select", required: true, options: ["cash", "card", "upi", "bank", "cheque", "wallet", "credit", "other"].map((k) => ({ value: k, label: k })) },
    { name: "accountTypeId", label: "Account type", type: "select", options: opts(s.accountTypes), hint: "Accounts of this type can be used with this method" },
    { name: "defaultAccountId", label: "Default payment account", type: "select", options: opts(s.paymentAccounts), hint: "Payments with this method deposit into this account" },
    { name: "isCash", label: "Counts as cash in the register", type: "checkbox" },
    { name: "requiresReference", label: "Requires a reference number", type: "checkbox" },
    { name: "referenceLabel", label: "Reference label", type: "text", placeholder: "UTR" },
    { name: "allowedInPos", label: "Available at POS", type: "checkbox" },
    { name: "allowedInPurchase", label: "Available for supplier payments", type: "checkbox" },
    { name: "sortOrder", label: "Sort order", type: "number" },
    { name: "isActive", label: "Active", type: "checkbox" },
  ],
  schema: z.object({ name: z.string().trim().min(1), code: z.string().trim().min(1).regex(/^[a-z0-9_]+$/, "lowercase letters, digits, underscore"), kind: z.string().min(1), accountTypeId: nullableInt, defaultAccountId: nullableInt, isCash: z.boolean(), requiresReference: z.boolean(), referenceLabel: z.string().nullable(), allowedInPos: z.boolean(), allowedInPurchase: z.boolean(), sortOrder: z.preprocess((v) => (v === "" ? 0 : v), z.coerce.number().int()), isActive: z.boolean() }),
  columns: [{ key: "name", label: "Name" }, { key: "code", label: "Code" }, { key: "kind", label: "Kind" }, { key: "isCash", label: "Cash" }, { key: "allowedInPos", label: "POS" }, { key: "isActive", label: "Active" }],
  searchColumns: [s.paymentMethods.name, s.paymentMethods.code], orderBy: { column: s.paymentMethods.sortOrder },
});

export const accountTypes = simple({
  key: "account-types", title: "Account types", singular: "account type", table: s.accountTypes,
  permissions: { view: "account.view", create: "account.types.manage", update: "account.types.manage", delete: "account.types.manage" },
  fields: [{ name: "name", label: "Name", type: "text", required: true }, { name: "parentId", label: "Parent type", type: "select", options: opts(s.accountTypes) }],
  schema: z.object({ name: z.string().trim().min(1), parentId: nullableInt }),
  columns: [{ key: "name", label: "Name" }], searchColumns: [s.accountTypes.name],
});

export const paymentAccounts = simple({
  key: "payment-accounts", title: "Payment accounts", singular: "account", table: s.paymentAccounts,
  permissions: { view: "account.view", create: "account.create", update: "account.update", delete: "account.close" },
  fields: [
    { name: "name", label: "Name", type: "text", required: true, placeholder: "SBI current account" },
    { name: "accountTypeId", label: "Type", type: "select", options: opts(s.accountTypes) },
    { name: "locationId", label: "Location (blank = shared)", type: "select", options: opts(s.locations) },
    { name: "accountNumber", label: "Account number", type: "text" },
    { name: "bankName", label: "Bank", type: "text" }, { name: "ifsc", label: "IFSC", type: "text" }, { name: "upiId", label: "UPI ID", type: "text" },
    { name: "openingBalance", label: "Opening balance", type: "number" }, { name: "openingDate", label: "Opening date", type: "date" },
    { name: "note", label: "Note", type: "textarea" }, { name: "isClosed", label: "Closed", type: "checkbox" },
  ],
  schema: z.object({ name: z.string().trim().min(1), accountTypeId: nullableInt, locationId: nullableInt, accountNumber: z.string().nullable(), bankName: z.string().nullable(), ifsc: z.string().nullable(), upiId: z.string().nullable(), openingBalance: z.preprocess((v) => (v === "" ? 0 : v), z.coerce.number()), openingDate: z.preprocess((v) => (v === "" ? null : v), z.string().nullable()), note: z.string().nullable(), isClosed: z.boolean() }),
  columns: [{ key: "name", label: "Name" }, { key: "bankName", label: "Bank" }, { key: "accountNumber", label: "Number" }, { key: "openingBalance", label: "Opening", align: "right" }, { key: "isClosed", label: "Closed" }],
  searchColumns: [s.paymentAccounts.name, s.paymentAccounts.bankName],
});

export const expenseCategories = simple({
  key: "expense-categories", title: "Expense categories", singular: "expense category", table: s.expenseCategories,
  permissions: { view: "expense.view_all", create: "expense.categories.manage", update: "expense.categories.manage", delete: "expense.categories.manage" },
  fields: [{ name: "name", label: "Name", type: "text", required: true }, { name: "code", label: "Code", type: "text" }, { name: "parentId", label: "Parent", type: "select", options: opts(s.expenseCategories) }, { name: "isActive", label: "Active", type: "checkbox" }],
  schema: z.object({ name: z.string().trim().min(1), code: z.string().nullable(), parentId: nullableInt, isActive: z.boolean() }),
  columns: [{ key: "name", label: "Name" }, { key: "code", label: "Code" }, { key: "isActive", label: "Active" }],
  searchColumns: [s.expenseCategories.name], orderBy: { column: s.expenseCategories.name },
});

export const warranties = simple({
  key: "warranties", title: "Warranties", singular: "warranty", table: s.warranties,
  permissions: { view: "product.view", create: "product.warranties.manage", update: "product.warranties.manage", delete: "product.warranties.manage" },
  fields: [{ name: "name", label: "Name", type: "text", required: true }, { name: "duration", label: "Duration", type: "number", required: true }, { name: "durationUnit", label: "Unit", type: "select", required: true, options: [{ value: "days", label: "Days" }, { value: "months", label: "Months" }, { value: "years", label: "Years" }] }, { name: "description", label: "Description", type: "textarea" }],
  schema: z.object({ name: z.string().trim().min(1), duration: z.coerce.number().int().positive(), durationUnit: z.string().min(1), description: z.string().nullable() }),
  columns: [{ key: "name", label: "Name" }, { key: "duration", label: "Duration", align: "right" }, { key: "durationUnit", label: "Unit" }],
  searchColumns: [s.warranties.name],
});

export const locations = simple({
  key: "locations", title: "Locations", singular: "location", table: s.locations,
  permissions: { view: "settings.locations", create: "settings.locations", update: "settings.locations", delete: "settings.locations" },
  fields: [
    { name: "name", label: "Name", type: "text", required: true, placeholder: "Kakkanad stall" }, { name: "code", label: "Code", type: "text", placeholder: "KKD" },
    { name: "addressLine1", label: "Address line 1", type: "text" }, { name: "addressLine2", label: "Address line 2", type: "text" },
    { name: "city", label: "City", type: "text" }, { name: "state", label: "State", type: "text", placeholder: "Kerala" }, { name: "stateCode", label: "GST state code", type: "text", placeholder: "32" },
    { name: "zipCode", label: "PIN code", type: "text" }, { name: "mobile", label: "Mobile", type: "text" }, { name: "email", label: "Email", type: "text" },
    { name: "isActive", label: "Active", type: "checkbox" },
  ],
  columns: [{ key: "name", label: "Name" }, { key: "code", label: "Code" }, { key: "city", label: "City" }, { key: "stateCode", label: "State code" }, { key: "isActive", label: "Active" }],
  searchColumns: [s.locations.name, s.locations.code, s.locations.city], orderBy: { column: s.locations.name },
});

export const attributeSets = simple({
  key: "attribute-sets", title: "Variation attributes", singular: "attribute", table: s.attributeSets as never,
  permissions: { view: "product.view", create: "product.attributes.manage", update: "product.attributes.manage", delete: "product.attributes.manage" },
  fields: [{ name: "name", label: "Attribute name", type: "text", required: true, placeholder: "Size", hint: "Values (S, M, L…) are added on the product form" }],
  columns: [{ key: "name", label: "Name" }], searchColumns: [s.attributeSets.name],
});

export const kitchenStations = simple({
  key: "kitchen-stations", title: "Kitchen stations", singular: "station", table: s.kitchenStations,
  permissions: { view: "kitchen.stations.manage", create: "kitchen.stations.manage", update: "kitchen.stations.manage", delete: "kitchen.stations.manage" },
  fields: [
    { name: "name", label: "Station name", type: "text", required: true, placeholder: "Cutting station 1" },
    { name: "code", label: "Code", type: "text", placeholder: "CUT1" },
    { name: "locationId", label: "Location", type: "select", required: true, options: opts(s.locations) },
    { name: "color", label: "Badge colour", type: "text", placeholder: "#e11d48" },
    { name: "hasDisplay", label: "Has KDS screen display", type: "checkbox" },
    { name: "displayPin", label: "Device PIN (for KDS login)", type: "text", placeholder: "1234" },
    { name: "capacityOpenTickets", label: "Capacity hint (open tickets)", type: "number", hint: "Used for auto-balancing orders" },
    { name: "sortOrder", label: "Sort order", type: "number" },
    { name: "isActive", label: "Active", type: "checkbox" },
  ],
  schema: z.object({
    name: z.string().trim().min(1),
    code: z.string().trim().nullable().default(null),
    locationId: z.coerce.number().int(),
    color: z.string().trim().nullable().default(null),
    hasDisplay: z.boolean().default(true),
    displayPin: z.string().trim().nullable().default(null),
    capacityOpenTickets: nullableInt,
    sortOrder: z.preprocess((v) => (v === "" ? 0 : v), z.coerce.number().int()),
    isActive: z.boolean().default(true),
  }),
  columns: [
    { key: "name", label: "Name" },
    { key: "code", label: "Code" },
    { key: "hasDisplay", label: "Display" },
    { key: "status", label: "Status" },
    { key: "sortOrder", label: "Order", align: "right" },
    { key: "isActive", label: "Active" },
  ],
  searchColumns: [s.kitchenStations.name, s.kitchenStations.code],
  orderBy: { column: s.kitchenStations.sortOrder },
});

export const printers = simple({
  key: "printers", title: "Printers", singular: "printer", table: s.printers,
  permissions: { view: "printer.manage", create: "printer.manage", update: "printer.manage", delete: "printer.manage" },
  fields: [
    { name: "name", label: "Printer name", type: "text", required: true, placeholder: "Kitchen printer 1" },
    { name: "locationId", label: "Location", type: "select", options: opts(s.locations) },
    { name: "connection", label: "Connection type", type: "select", options: [{ value: "network", label: "Network (Ethernet / WiFi)" }, { value: "agent_usb", label: "USB via Print Agent" }, { value: "browser", label: "Browser dialog" }] },
    { name: "ipAddress", label: "IP address", type: "text", placeholder: "192.168.1.100", hint: "For network printers (port 9100 default)" },
    { name: "port", label: "Port", type: "number", placeholder: "9100" },
    { name: "paperWidthMm", label: "Paper width (mm)", type: "number", placeholder: "80" },
    { name: "charsPerLine", label: "Characters per line", type: "number", placeholder: "48" },
    { name: "profile", label: "Command profile", type: "select", options: [{ value: "escpos", label: "ESC/POS (Standard thermal)" }, { value: "star", label: "Star Line mode" }, { value: "text", label: "Plain text" }] },
    { name: "cut", label: "Auto cut paper", type: "checkbox" },
    { name: "buzzer", label: "Beep / buzzer on print", type: "checkbox" },
    { name: "isActive", label: "Active", type: "checkbox" },
  ],
  schema: z.object({
    name: z.string().trim().min(1),
    locationId: nullableInt,
    connection: z.enum(["network", "agent_usb", "browser"]).default("network"),
    ipAddress: z.string().trim().nullable().default(null),
    port: z.preprocess((v) => (v === "" ? 9100 : v), z.coerce.number().int()),
    paperWidthMm: z.preprocess((v) => (v === "" ? 80 : v), z.coerce.number().int()),
    charsPerLine: z.preprocess((v) => (v === "" ? 48 : v), z.coerce.number().int()),
    profile: z.enum(["escpos", "star", "text"]).default("escpos"),
    cut: z.boolean().default(true),
    buzzer: z.boolean().default(false),
    isActive: z.boolean().default(true),
  }),
  columns: [
    { key: "name", label: "Name" },
    { key: "connection", label: "Connection" },
    { key: "ipAddress", label: "IP / Target" },
    { key: "paperWidthMm", label: "Paper", render: (r) => `${r.paperWidthMm ?? 80}mm` },
    { key: "isActive", label: "Active" },
  ],
  searchColumns: [s.printers.name, s.printers.ipAddress],
  orderBy: { column: s.printers.name },
});

// keep FieldDef type referenced for consumers
export type { FieldDef };
