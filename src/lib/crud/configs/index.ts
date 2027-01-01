import { and, eq, isNull, sql } from "drizzle-orm";
import { LOCKED_SHOP_FIELDS } from "@/lib/platform/company-details";
import { z } from "zod";
import { createElement } from "react";
import Link from "next/link";
import type { PgColumn, PgTable } from "drizzle-orm/pg-core";
import * as s from "@/lib/db/schema";
import { getDb } from "@/lib/db/client";
import { can, type Session } from "@/lib/auth/session";
import { limitReached, schemaFromFields, type SimpleCrudConfig, type FieldDef } from "../simple";
import { AppError } from "@/lib/errors";
import { locationLimit } from "@/lib/platform/subscription";
import { assertOpeningOpen, signedOpening } from "@/lib/services/period-lock";
import { myAccountsWhere } from "@/lib/auth/locations";
import { normalizePhone } from "@/lib/phone";
import { businessCountry } from "@/lib/countries";
import { TARGET_INFO, TARGET_METRICS, targetMetricsOn } from "@/lib/branch-targets";
import { targetField, targetsFromForm, targetsToForm } from "@/lib/services/branch-targets";
import { taxWords } from "@/lib/tax-system";
import { assertNotBranchAccount } from "@/lib/services/branch-accounts";
import { accountCell, balanceCell, statusCell, typeCell } from "./payment-account-cells";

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
  columns: [{ key: "name", label: "Unit", sub: ["shortName"] }, { key: "allowDecimal", label: "Quantities", badge: { yes: "decimals allowed", no: "whole numbers", yesTone: "blue" } }],
  searchColumns: [s.units.name, s.units.shortName],
});

export const brands = simple({
  key: "brands", title: "Brands", singular: "brand", table: s.brands,
  permissions: { view: "product.view", create: "product.brands.manage", update: "product.brands.manage", delete: "product.brands.manage" },
  fields: [{ name: "name", label: "Name", type: "text", required: true }, { name: "description", label: "Description", type: "textarea" }],
  columns: [{ key: "name", label: "Brand", sub: ["description"] }],
  searchColumns: [s.brands.name],
});

export const categories = simple({
  key: "categories", title: "Categories", singular: "category", table: s.categories,
  permissions: { view: "product.view", create: "product.categories.manage", update: "product.categories.manage", delete: "product.categories.manage" },
  fields: [
    { name: "name", label: "Name", type: "text", required: true },
    { name: "code", label: "Code", type: "text", placeholder: "CHK" },
    { name: "parentId", label: "Parent category", type: "select", options: opts(s.categories) },
    { name: "requiresProcessing", label: "Products in this category go through a kitchen or preparation station by default", type: "checkbox" },
    { name: "processingType", label: "Processing type", type: "select", options: [{ value: "cutting", label: "Cutting" }, { value: "cooking", label: "Cooking" }, { value: "packing", label: "Packing" }] },
    { name: "sortOrder", label: "Sort order", type: "number" },
    { name: "description", label: "Description", type: "textarea" },
  ],
  schema: z.object({ name: z.string().trim().min(1), code: z.string().trim().nullable(), parentId: nullableInt, requiresProcessing: z.boolean(), processingType: z.preprocess((v) => (v === "" ? null : v), z.string().nullable()), sortOrder: z.preprocess((v) => (v === "" ? 0 : v), z.coerce.number().int()), description: z.string().nullable() }),
  columns: [{ key: "name", label: "Category", sub: ["code"] }, { key: "productCount", label: "Products", align: "right", render: (r) => {
    // active products in the category → its product list; inactive ones noted beside
    const n = Number(r.productCount ?? 0), off = Number(r.inactiveCount ?? 0);
    return createElement("span", { className: "whitespace-nowrap" },
      createElement(Link, { href: `/products?category=${r.id}`, prefetch: false, className: "font-semibold text-brand hover:underline" }, n.toLocaleString()),
      off ? createElement("span", { className: "ml-1.5 text-[12px] text-ink-soft" }, `+${off} inactive`) : null);
  } }, { key: "requiresProcessing", label: "Kitchen", badge: { yes: "goes to kitchen", yesTone: "amber" } }, { key: "sortOrder", label: "Order", align: "right" }],
  extraColumns: {
    productCount: sql`(select count(*)::int from products p where p.category_id = categories.id and p.business_id = categories.business_id and p.deleted_at is null and p.is_active)`,
    inactiveCount: sql`(select count(*)::int from products p where p.category_id = categories.id and p.business_id = categories.business_id and p.deleted_at is null and not p.is_active)`,
  },
  searchColumns: [s.categories.name, s.categories.code], orderBy: { column: s.categories.sortOrder },
});

export const taxComponents = simple({
  key: "tax-components", title: "Tax components", singular: "component", table: s.taxComponents,
  permissions: { view: "settings.taxes", create: "settings.taxes", update: "settings.taxes", delete: "settings.taxes" },
  fields: [{ name: "code", label: "Code", type: "text", required: true, placeholder: "CGST" }, { name: "name", label: "Name", type: "text", required: true }, { name: "isActive", label: "Active", type: "checkbox" }],
  columns: [{ key: "name", label: "Tax component", sub: ["code"] }, { key: "isActive", label: "Status", badge: { yes: "active", no: "inactive", noTone: "red" } }],
  searchColumns: [s.taxComponents.code, s.taxComponents.name],
});

export const taxCategories = simple({
  key: "tax-categories", title: "Tax categories", singular: "tax category", table: s.taxCategories,
  permissions: { view: "settings.taxes", create: "settings.taxes", update: "settings.taxes", delete: "settings.taxes" },
  fields: [{ name: "name", label: "Name", type: "text", required: true, placeholder: "GST 18%" }, { name: "nominalRate", label: "Nominal rate %", type: "number", required: true, hint: "Display only — the actual split comes from rules" }, { name: "isActive", label: "Active", type: "checkbox" }],
  schema: z.object({ name: z.string().trim().min(1), nominalRate: z.coerce.number().min(0).max(100), isActive: z.boolean() }),
  columns: [{ key: "name", label: "Tax category" }, { key: "nominalRate", label: "Rate", align: "right", render: (r) => r.nominalRate == null ? "—" : `${Number(r.nominalRate)}%` }, { key: "isActive", label: "Status", badge: { yes: "active", no: "inactive", noTone: "red" } }],
  searchColumns: [s.taxCategories.name],
});

export const priceGroups = simple({
  key: "price-groups", title: "Price groups", singular: "price group", table: s.priceGroups,
  permissions: { view: "pricing.price_groups.manage", create: "pricing.price_groups.manage", update: "pricing.price_groups.manage", delete: "pricing.price_groups.manage" },
  fields: [{ name: "name", label: "Name", type: "text", required: true, placeholder: "Wholesale" }, { name: "description", label: "Description", type: "textarea" }, { name: "isActive", label: "Active", type: "checkbox" }],
  columns: [{ key: "name", label: "Price group", sub: ["description"] }, { key: "isActive", label: "Status", badge: { yes: "active", no: "inactive", noTone: "red" } }],
  searchColumns: [s.priceGroups.name],
});

export const customerGroups = simple({
  key: "customer-groups", title: "Customer groups", singular: "customer group", table: s.customerGroups,
  permissions: { view: "contact.groups.manage", create: "contact.groups.manage", update: "contact.groups.manage", delete: "contact.groups.manage" },
  fields: [{ name: "name", label: "Name", type: "text", required: true }, { name: "discountPercent", label: "Discount %", type: "number" }, { name: "priceGroupId", label: "Default price group", type: "select", options: opts(s.priceGroups) }],
  schema: z.object({ name: z.string().trim().min(1), discountPercent: z.preprocess((v) => (v === "" ? 0 : v), z.coerce.number().min(0).max(100)), priceGroupId: nullableInt }),
  columns: [{ key: "name", label: "Customer group" }, { key: "discountPercent", label: "Discount", align: "right", render: (r) => Number(r.discountPercent ?? 0) ? `${Number(r.discountPercent)}%` : "—" }],
  searchColumns: [s.customerGroups.name],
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
  columns: [{ key: "name", label: "Payment method", sub: ["code", "kind"] }, { key: "isCash", label: "Cash drawer", badge: { yes: "counts as cash", yesTone: "green" } }, { key: "allowedInPos", label: "POS", badge: { yes: "shown at POS", no: "back office only", yesTone: "blue" } }, { key: "isActive", label: "Status", badge: { yes: "active", no: "inactive", noTone: "red" } }],
  // Points is the app's own (services/loyalty-pay.ts): not listed, so it can't be renamed, switched on or removed
  scope: () => sql`${s.paymentMethods.kind} <> 'loyalty'`,
  searchColumns: [s.paymentMethods.name, s.paymentMethods.code], orderBy: { column: s.paymentMethods.sortOrder },
});

export const accountTypes = simple({
  key: "account-types", title: "Account types", singular: "account type", table: s.accountTypes,
  permissions: { view: "account.view", create: "account.types.manage", update: "account.types.manage", delete: "account.types.manage" },
  fields: [{ name: "name", label: "Name", type: "text", required: true }, { name: "parentId", label: "Parent type", type: "select", options: opts(s.accountTypes) }],
  schema: z.object({ name: z.string().trim().min(1), parentId: nullableInt }),
  columns: [{ key: "name", label: "Account type" }], searchColumns: [s.accountTypes.name],
});

export const paymentAccounts = simple({
  key: "payment-accounts", title: "Payment accounts", singular: "account", table: s.paymentAccounts,
  permissions: { view: "account.view", create: "account.create", update: "account.update", delete: "account.close" },
  // a branch user sees and changes shared accounts and their own shops' (another branch's cash drawer isn't theirs)
  scope: (session) => myAccountsWhere(session),
  // an opening balance is part of every closed period (period-lock.ts)
  guardInsert: (tx, session, v) => assertOpeningOpen(tx, session.business!.id, signedOpening(0), signedOpening(v.openingBalance as number)),
  guardUpdate: async (tx, session, id, v) => {
    const [cur] = await tx.select({ opening: s.paymentAccounts.openingBalance }).from(s.paymentAccounts).where(and(eq(s.paymentAccounts.id, id), eq(s.paymentAccounts.businessId, session.business!.id))).for("update");
    if (cur) await assertOpeningOpen(tx, session.business!.id, signedOpening(cur.opening), signedOpening(v.openingBalance as number));
    await assertNotBranchAccount(tx, session.business!.id, id, v.isClosed ? undefined : (v.locationId as number | null) ?? null);
  },
  beforeDelete: async (id, session) => assertNotBranchAccount(await getDb(), session.business!.id, id),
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
  columns: [{ key: "name", label: "Account", render: accountCell }, { key: "typeName", label: "Type", render: typeCell }, { key: "balance", label: "Balance", align: "right", render: balanceCell }, { key: "isClosed", label: "Status", render: statusCell }],
  // Current balance = opening + money in − money out on this account (the same sum the account statement runs).
  extraColumns: {
    balance: sql`${s.paymentAccounts.openingBalance} + coalesce((select sum(case when p.direction = 'in' then p.amount else -p.amount end) from payments p where p.account_id = payment_accounts.id and p.deleted_at is null), 0)`,
    typeName: sql`(select name from account_types t where t.id = ${s.paymentAccounts.accountTypeId})`,
    locationName: sql`(select name from locations l where l.id = ${s.paymentAccounts.locationId})`,
    currencySymbol: sql`(select currency_symbol from businesses b where b.id = ${s.paymentAccounts.businessId})`,
  },
  searchColumns: [s.paymentAccounts.name, s.paymentAccounts.bankName, s.paymentAccounts.accountNumber],
});

export const expenseCategories = simple({
  key: "expense-categories", title: "Expense categories", singular: "expense category", table: s.expenseCategories,
  permissions: { view: "expense.view_all", create: "expense.categories.manage", update: "expense.categories.manage", delete: "expense.categories.manage" },
  fields: [{ name: "name", label: "Name", type: "text", required: true }, { name: "code", label: "Code", type: "text" }, { name: "parentId", label: "Parent", type: "select", options: opts(s.expenseCategories) }, { name: "isFavourite", label: "Show as a button on Add expense", type: "checkbox" }, { name: "isActive", label: "Active", type: "checkbox" }],
  schema: z.object({ name: z.string().trim().min(1), code: z.string().nullable(), parentId: nullableInt, isFavourite: z.boolean(), isActive: z.boolean() }),
  columns: [{ key: "name", label: "Expense category", sub: ["code"] }, { key: "isFavourite", label: "On Add expense", badge: { yes: "button" } }, { key: "isActive", label: "Status", badge: { yes: "active", no: "inactive", noTone: "red" } }],
  searchColumns: [s.expenseCategories.name],
});

export const warranties = simple({
  key: "warranties", title: "Warranties", singular: "warranty", table: s.warranties,
  permissions: { view: "product.view", create: "product.warranties.manage", update: "product.warranties.manage", delete: "product.warranties.manage" },
  fields: [{ name: "name", label: "Name", type: "text", required: true }, { name: "duration", label: "Duration", type: "number", required: true }, { name: "durationUnit", label: "Unit", type: "select", required: true, options: [{ value: "days", label: "Days" }, { value: "months", label: "Months" }, { value: "years", label: "Years" }] }, { name: "description", label: "Description", type: "textarea" }],
  schema: z.object({ name: z.string().trim().min(1), duration: z.coerce.number().int().positive(), durationUnit: z.string().min(1), description: z.string().nullable() }),
  columns: [{ key: "name", label: "Warranty" }, { key: "duration", label: "Duration", align: "right", render: (r) => r.duration == null ? "—" : `${r.duration} ${r.durationUnit ?? ""}`.trim() }],
  searchColumns: [s.warranties.name],
});

const locationsFull = (max: number) => `You can have ${max} location${max === 1 ? "" : "s"}. To add more, contact us.`;

export const locations = simple({
  key: "locations", title: "Locations", singular: "location", table: s.locations,
  // how many locations the company may have (2 unless its plan or Super admin allows more, docs/19 §14), counted inside the insert's transaction one create at a time per business (two at once
  // would otherwise both pass)
  guardInsert: async (tx, session, values) => {
    const max = locationLimit(session.sub);
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext('plan_shops'), ${session.business!.id}::int)`);
    const [c] = await tx.select({ n: sql<number>`count(*)::int` }).from(s.locations).where(and(eq(s.locations.businessId, session.business!.id), isNull(s.locations.deletedAt)));
    if (Number(c?.n ?? 0) >= max) throw limitReached(locationsFull(max));
    await targetsFromForm(tx, session, null, values);
  },
  guardUpdate: (tx, session, id, values) => targetsFromForm(tx, session, id, values),
  toForm: targetsToForm,
  createLimit: async (session) => {
    const max = locationLimit(session.sub);
    const [c] = await (await getDb()).select({ n: sql<number>`count(*)::int` }).from(s.locations).where(and(eq(s.locations.businessId, session.business!.id), isNull(s.locations.deletedAt)));
    const used = Number(c?.n ?? 0);
    return { used, max, full: used >= max ? locationsFull(max) : null };
  },
  // a shop still in use can't be deleted: its stock, open bills / transfers and staff would be stranded (and the plan
  // slot freed). Close it with "Active" off instead once it is empty.
  beforeDelete: async (id, session) => {
    const db = await getDb(); const bid = session.business!.id;
    const [r] = await db.execute<{ others: number; stock: number; open: number; staff: number }>(sql`
      select (select count(*)::int from locations where business_id = ${bid} and deleted_at is null and id <> ${id}) as others,
             (select count(*)::int from stock_levels where location_id = ${id} and qty_on_hand <> 0) as stock,
             (select count(*)::int from documents where business_id = ${bid} and status in ('draft', 'ordered', 'in_transit', 'partially_received')
                 and (location_id = ${id} or (type = 'stock_transfer' and (meta->>'toLocationId')::bigint = ${id}))) as open,
             (select count(*)::int from user_locations where location_id = ${id}) as staff`);
    if (!r || Number(r.others) === 0) throw limitReached("This is the only shop — add another before deleting it");
    if (Number(r.stock) > 0) throw limitReached(`This shop still holds stock of ${r.stock} item${Number(r.stock) === 1 ? "" : "s"} — transfer or adjust it to zero first`);
    if (Number(r.open) > 0) throw limitReached(`This shop has ${r.open} open bill${Number(r.open) === 1 ? "" : "s"}, order${Number(r.open) === 1 ? "" : "s"} or transfer${Number(r.open) === 1 ? "" : "s"} — finish or cancel them first`);
    if (Number(r.staff) > 0) throw limitReached(`${r.staff} user${Number(r.staff) === 1 ? " is" : "s are"} assigned to this shop — move them in Settings › Users first`);
  },
  permissions: { view: "settings.locations", create: "settings.locations", update: "settings.locations", delete: "settings.locations" },
  // the shop's mobile is stored like every other number: with its country code (docs/06 §17)
  beforeSave: (input, session, id) => {
    const m = normalizePhone(input.mobile as string | null, businessCountry(session.business));
    if (!m.ok) throw new AppError(m.message, "mobile");
    // docs/39 §12.6 (V2): the shop registered in Super admin keeps Quikpair's name, address, phone and state
    const reg = (session.business?.settings as { registeredLocationId?: number } | null)?.registeredLocationId;
    if (id != null && reg === id) {
      const kept: Record<string, unknown> = { ...input, mobile: m.value };
      for (const k of LOCKED_SHOP_FIELDS) delete kept[k];
      return kept;
    }
    return { ...input, mobile: m.value };
  },
  fields: [
    { name: "name", label: "Name", type: "text", required: true, placeholder: "Kakkanad stall", wordsFor: (s) => taxWords(s.business).india ? {} : { placeholder: taxWords(s.business).uae ? "Deira shop" : "Main shop" } },
    { name: "code", label: "Code", type: "text", placeholder: "KKD", wordsFor: (s) => taxWords(s.business).india ? {} : { placeholder: taxWords(s.business).uae ? "DRA" : "MAIN" } },
    { name: "addressLine1", label: "Address line 1", type: "text" }, { name: "addressLine2", label: "Address line 2", type: "text" },
    { name: "city", label: "City", type: "text" }, { name: "state", label: "State", type: "text", placeholder: "Kerala", wordsFor: (s) => { const w = taxWords(s.business); return w.india ? {} : w.uae ? { label: "Emirate", placeholder: "Dubai", hint: "Puts this shop's sales in the right VAT 201 box" } : { label: "State / region", placeholder: "" }; } },
    { name: "stateCode", label: "GST state code", type: "text", placeholder: "32", wordsFor: (s) => taxWords(s.business).india ? {} : { label: "State code", placeholder: "", hint: "Only for India's GST — leave empty" } },
    { name: "zipCode", label: "PIN code", type: "text", wordsFor: (s) => taxWords(s.business).india ? {} : { label: "Postcode" } }, { name: "mobile", label: "Mobile", type: "text" }, { name: "email", label: "Email", type: "text" },
    { name: "isActive", label: "Active", type: "checkbox" },
    // monthly targets (modules/branches.md §Targets): saved by targetsFromForm into locations.targets
    ...TARGET_METRICS.map((m, i): FieldDef => ({
      name: targetField(m), label: TARGET_INFO[m].count ? `${TARGET_INFO[m].label} (jobs)` : TARGET_INFO[m].label, type: "number", placeholder: "No target",
      when: (s) => can(s, "location.targets") && targetMetricsOn(s.business?.enabledModules).includes(m),
      wordsFor: (s) => (TARGET_INFO[m].count ? {} : { label: `${TARGET_INFO[m].label} (${s.business?.currencySymbol ?? ""})` }),
      ...(i === 0 ? { section: { title: "Monthly targets", hint: "Optional. Used every month until you change them. Leave a box empty for no target." } } : {}),
    })),
  ],
  columns: [{ key: "name", label: "Location", sub: ["code", "city", "state"], render: (r) => r.switchedOff ? `${r.name} (turned off by us — contact us)` : String(r.name) }, { key: "mobile", label: "Contact", sub: ["email"] }, { key: "stateCode", label: "GST state", render: (r) => r.stateCode ? `code ${r.stateCode}` : "—", when: (s) => taxWords(s.business).india }, { key: "isActive", label: "Status", badge: { yes: "active", no: "inactive", noTone: "red" } }],
  searchColumns: [s.locations.name, s.locations.code, s.locations.city],
});

export const attributeSets = simple({
  key: "attribute-sets", title: "Variation attributes", singular: "attribute", table: s.attributeSets as never,
  permissions: { view: "product.view", create: "product.attributes.manage", update: "product.attributes.manage", delete: "product.attributes.manage" },
  fields: [{ name: "name", label: "Attribute name", type: "text", required: true, placeholder: "Size", hint: "Values (S, M, L…) are added on the product form" }],
  columns: [{ key: "name", label: "Attribute" }], searchColumns: [s.attributeSets.name],
});

export const kitchenStations = simple({
  key: "kitchen-stations", title: "Kitchen stations", singular: "station", table: s.kitchenStations,
  permissions: { view: "kitchen.stations.manage", create: "kitchen.stations.manage", update: "kitchen.stations.manage", delete: "kitchen.stations.manage" },
  fields: [
    { name: "name", label: "Station name", type: "text", required: true, placeholder: "Main kitchen" },
    { name: "code", label: "Code", type: "text", placeholder: "CUT1" },
    { name: "locationId", label: "Location", type: "select", required: true, options: opts(s.locations) },
    { name: "color", label: "Badge colour", type: "text", placeholder: "#e11d48" },
    { name: "hasDisplay", label: "Show orders on the kitchen screen", type: "checkbox" },
    { name: "printerId", label: "Kitchen printer", type: "select", options: opts(s.printers), hint: "Prints a ticket for every order sent here (and ADDED / CANCEL slips). Empty = screen only. Add printers in Settings › Printers." },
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
    printerId: nullableInt,
    displayPin: z.string().trim().nullable().default(null),
    capacityOpenTickets: nullableInt,
    sortOrder: z.preprocess((v) => (v === "" ? 0 : v), z.coerce.number().int()),
    isActive: z.boolean().default(true),
  }).refine((v) => v.hasDisplay || v.printerId != null, { message: "Choose the kitchen screen, a printer, or both", path: ["printerId"] }),
  columns: [
    { key: "name", label: "Station", sub: ["code", "status"] },
    { key: "hasDisplay", label: "Output", render: (r) => (r.printerId ? (r.hasDisplay ? "Screen + printer" : "Printer only") : "Screen") },
    { key: "sortOrder", label: "Order", align: "right" },
    { key: "isActive", label: "Status", badge: { yes: "active", no: "inactive", noTone: "red" } },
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
    { name: "connection", label: "Connection type", type: "select", options: [{ value: "network", label: "Network (Ethernet / WiFi)" }, { value: "bluetooth", label: "Bluetooth (paired with a tablet or PC — that device prints)" }, { value: "agent_usb", label: "USB via Print Agent" }, { value: "browser", label: "Browser dialog" }, { value: "usb_local", label: "USB on this computer (label printers — Chrome / Edge)" }] },
    { name: "ipAddress", label: "IP address", type: "text", placeholder: "192.168.1.100", hint: "For network printers (port 9100 default)" },
    { name: "port", label: "Port", type: "number", placeholder: "9100" },
    { name: "paperWidthMm", label: "Paper width (mm)", type: "number", placeholder: "80" },
    { name: "charsPerLine", label: "Characters per line", type: "number", placeholder: "48" },
    { name: "profile", label: "Command profile", type: "select", options: [{ value: "escpos", label: "ESC/POS (Standard thermal)" }, { value: "star", label: "Star Line mode" }, { value: "text", label: "Plain text" }, { value: "tspl", label: "Label printer — TSPL (TSC, Xprinter, Gprinter…)" }, { value: "zpl", label: "Label printer — ZPL (Zebra)" }] },
    { name: "cut", label: "Auto cut paper", type: "checkbox" },
    { name: "buzzer", label: "Beep / buzzer on print", type: "checkbox" },
    { name: "dpi", label: "Label printer: dots per inch", type: "select", options: [{ value: "203", label: "203 dpi (most)" }, { value: "300", label: "300 dpi" }], hint: "Label printers only (TSPL / ZPL). On the printer's sticker or self-test page." },
    { name: "darkness", label: "Label printer: darkness (0–15)", type: "number", placeholder: "8" },
    { name: "speed", label: "Label printer: speed (inches a second)", type: "number", placeholder: "4" },
    { name: "offsetXMm", label: "Label printer: move right (mm)", type: "number", placeholder: "0", hint: "Nudges every label; minus moves left" },
    { name: "offsetYMm", label: "Label printer: move down (mm)", type: "number", placeholder: "0" },
    { name: "labelGapMm", label: "Label printer: gap between labels (mm)", type: "number", placeholder: "from the label template" },
    { name: "isActive", label: "Active", type: "checkbox" },
  ],
  schema: z.object({
    name: z.string().trim().min(1),
    locationId: nullableInt,
    connection: z.enum(["network", "bluetooth", "agent_usb", "browser", "usb_local"]).default("network"),
    ipAddress: z.string().trim().nullable().default(null),
    port: z.preprocess((v) => (v === "" ? 9100 : v), z.coerce.number().int()),
    paperWidthMm: z.preprocess((v) => (v === "" ? 80 : v), z.coerce.number().int()),
    charsPerLine: z.preprocess((v) => (v === "" ? 48 : v), z.coerce.number().int()),
    profile: z.enum(["escpos", "star", "text", "tspl", "zpl"]).default("escpos"),
    cut: z.boolean().default(true),
    buzzer: z.boolean().default(false),
    dpi: z.preprocess((v) => (v === "" || v == null ? 203 : Number(v)), z.union([z.literal(203), z.literal(300)])),
    darkness: z.preprocess((v) => (v === "" || v == null ? 8 : v), z.coerce.number().int().min(0, "0 to 15").max(15, "0 to 15")),
    speed: z.preprocess((v) => (v === "" || v == null ? 4 : v), z.coerce.number().int().min(1, "1 to 14").max(14, "1 to 14")),
    offsetXMm: z.preprocess((v) => (v === "" || v == null ? 0 : v), z.coerce.number().min(-20).max(20)).transform(String),
    offsetYMm: z.preprocess((v) => (v === "" || v == null ? 0 : v), z.coerce.number().min(-20).max(20)).transform(String),
    labelGapMm: z.preprocess((v) => (v === "" || v == null ? null : v), z.coerce.number().min(0).max(20).nullable()).transform((v) => (v == null ? null : String(v))),
    isActive: z.boolean().default(true),
  // the browser sends a label printer's own commands (TSPL / ZPL) to a USB device; receipts / KOTs can't go that way
  }).refine((v) => v.connection !== "usb_local" || v.profile === "tspl" || v.profile === "zpl", { message: "USB on this computer is for label printers — pick the TSPL or ZPL profile", path: ["connection"] }),
  columns: [
    { key: "name", label: "Printer", sub: ["connection", "ipAddress"] },
    { key: "paperWidthMm", label: "Paper", render: (r) => (r.profile === "tspl" || r.profile === "zpl" ? `Labels · ${String(r.profile).toUpperCase()} · ${r.dpi ?? 203} dpi` : `${r.paperWidthMm ?? 80} mm`) },
    { key: "isActive", label: "Status", badge: { yes: "active", no: "inactive", noTone: "red" } },
  ],
  searchColumns: [s.printers.name, s.printers.ipAddress],
});

// keep FieldDef type referenced for consumers
export type { FieldDef };

// ---- docs/32 — Staff & HR lists (Staff › HR settings). Deleting hides an entry; people keep the one they had. ----
const sortOrder = z.preprocess((v) => (v === "" || v == null ? 0 : v), z.coerce.number().int());
const hrList = (key: string, title: string, singular: string, table: typeof s.hrDesignations | typeof s.hrDepartments, placeholder: string) => simple({
  key, title, singular, table,
  permissions: { view: "hrm.view", create: "hrm.settings", update: "hrm.settings", delete: "hrm.settings" },
  fields: [{ name: "name", label: "Name", type: "text", required: true, placeholder }, { name: "sortOrder", label: "Sort order", type: "number" }],
  schema: z.object({ name: z.string().trim().min(1).max(60), sortOrder }),
  columns: [{ key: "name", label: singular[0]!.toUpperCase() + singular.slice(1) }, { key: "sortOrder", label: "Order", align: "right" }],
  searchColumns: [table.name], orderBy: { column: table.sortOrder },
});
export const hrDesignations = hrList("hr-designations", "Designations", "designation", s.hrDesignations, "Cashier");
export const hrDepartments = hrList("hr-departments", "Departments", "department", s.hrDepartments, "Kitchen");

export const hrDocumentTypes = simple({
  key: "hr-document-types", title: "Paper types", singular: "paper type", table: s.hrDocumentTypes,
  permissions: { view: "hrm.view", create: "hrm.settings", update: "hrm.settings", delete: "hrm.settings" },
  fields: [
    { name: "name", label: "Name", type: "text", required: true, placeholder: "Iqama" },
    { name: "hasExpiry", label: "Has an expiry date", type: "checkbox" },
    { name: "remindDays", label: "Remind days before expiry", type: "number", hint: "The alert shows this many days before it expires (0–365)" },
    { name: "isRequired", label: "Every staff member must have one (shows as Missing)", type: "checkbox" },
    { name: "sortOrder", label: "Sort order", type: "number" },
  ],
  schema: z.object({ name: z.string().trim().min(1).max(60), hasExpiry: z.boolean(), remindDays: z.preprocess((v) => (v === "" || v == null ? 30 : v), z.coerce.number().int().min(0).max(365)), isRequired: z.boolean(), sortOrder }),
  columns: [
    { key: "name", label: "Paper" },
    { key: "hasExpiry", label: "Expiry", badge: { yes: "has expiry", no: "no expiry", noTone: "neutral" } },
    { key: "remindDays", label: "Remind", align: "right", render: (r) => (r.hasExpiry ? `${r.remindDays} days before` : "—") },
    { key: "isRequired", label: "Required", badge: { yes: "required", yesTone: "amber" } },
  ],
  searchColumns: [s.hrDocumentTypes.name], orderBy: { column: s.hrDocumentTypes.sortOrder },
});

const BENEFIT_KIND_SHORT: Record<string, string> = { allowance: "Allowance", entitlement: "Every few months", cover: "Cover / insurance" };
export const hrBenefitTypes = simple({
  key: "hr-benefit-types", title: "Benefit types", singular: "benefit type", table: s.hrBenefitTypes,
  permissions: { view: "hrm.view", create: "hrm.settings", update: "hrm.settings", delete: "hrm.settings" },
  fields: [
    { name: "name", label: "Name", type: "text", required: true, placeholder: "Air ticket home" },
    { name: "kind", label: "Kind", type: "select", required: true, options: [
      { value: "allowance", label: "Allowance — paid with the salary" },
      { value: "entitlement", label: "Every few months — a ticket, uniform, bonus" },
      { value: "cover", label: "Cover with an expiry — insurance" },
    ] },
    { name: "calc", label: "Allowance is", type: "select", options: [{ value: "fixed", label: "A fixed amount a month" }, { value: "percent_of_basic", label: "A percent of basic pay" }], hint: "Allowances only" },
    { name: "everyMonths", label: "Once every … months", type: "number", hint: "Every few months only, e.g. 24 for a ticket every two years" },
    { name: "remindDays", label: "Remind days before", type: "number", hint: "When it is due or the cover ends" },
    { name: "expenseCategoryId", label: "Expense category", type: "select", options: opts(s.expenseCategories), hint: "Blank = Staff benefits (Staff insurance for cover)" },
    { name: "inEos", label: "Counts for end of service — part of the wage the gratuity is worked on", type: "checkbox", hint: "Allowances only" },
    { name: "sortOrder", label: "Sort order", type: "number" },
  ],
  schema: z.object({
    name: z.string().trim().min(1).max(60), kind: z.enum(["allowance", "entitlement", "cover"]), inEos: z.preprocess((v) => v === true || v === "on" || v === "true", z.boolean()),
    calc: z.preprocess((v) => (v === "" || v == null ? "fixed" : v), z.enum(["fixed", "percent_of_basic"])),
    everyMonths: z.preprocess((v) => (v === "" || v == null ? null : v), z.coerce.number().int().min(1).max(120).nullable()),
    remindDays: z.preprocess((v) => (v === "" || v == null ? 30 : v), z.coerce.number().int().min(0).max(365)),
    expenseCategoryId: nullableInt, sortOrder,
  }),
  beforeSave: (input) => ({ ...input, calc: input.kind === "allowance" ? input.calc : "fixed", everyMonths: input.kind === "entitlement" ? input.everyMonths ?? 12 : null, inEos: input.kind === "allowance" && input.inEos }),
  columns: [
    { key: "name", label: "Benefit" },
    { key: "kind", label: "Kind", render: (r) => BENEFIT_KIND_SHORT[String(r.kind)] ?? String(r.kind) },
    { key: "everyMonths", label: "How often", render: (r) => (r.kind === "entitlement" ? `every ${r.everyMonths} months` : r.kind === "allowance" ? (r.calc === "percent_of_basic" ? "% of basic, each pay" : "each pay") : "until it ends") },
    { key: "remindDays", label: "Remind", align: "right", render: (r) => (r.kind === "allowance" ? "—" : `${r.remindDays} days before`) },
    { key: "inEos", label: "End of service", render: (r) => (r.inEos ? "counts" : "—") },
  ],
  searchColumns: [s.hrBenefitTypes.name], orderBy: { column: s.hrBenefitTypes.sortOrder },
});

// H3: leave types (paid or not, days a year, carry-over) and holidays (no pay for daily wages unless they worked)
const optDays = z.preprocess((v) => (v === "" || v == null ? null : v), z.coerce.number().min(0).max(366).nullable());
export const hrLeaveTypes = simple({
  key: "hr-leave-types", title: "Leave types", singular: "leave type", table: s.hrLeaveTypes,
  permissions: { view: "hrm.view", create: "hrm.settings", update: "hrm.settings", delete: "hrm.settings" },
  fields: [
    { name: "name", label: "Name", type: "text", required: true, placeholder: "Annual leave" },
    { name: "paid", label: "Paid — the day is paid as if they worked", type: "checkbox" },
    { name: "daysPerYear", label: "Days a year", type: "number", hint: "Blank = no limit (unpaid leave)" },
    { name: "carryMax", label: "Carry over at most", type: "number", hint: "Unused days that move to next year; 0 = none" },
    { name: "encash", label: "Paid out on leaving — days not taken are paid in the final settlement", type: "checkbox" },
    { name: "sortOrder", label: "Sort order", type: "number" },
  ],
  schema: z.object({
    name: z.string().trim().min(1).max(60), paid: z.preprocess((v) => v === true || v === "on" || v === "true", z.boolean()),
    daysPerYear: optDays, carryMax: z.preprocess((v) => (v === "" || v == null ? 0 : v), z.coerce.number().min(0).max(366)), encash: z.preprocess((v) => v === true || v === "on" || v === "true", z.boolean()), sortOrder,
  }),
  beforeSave: (input) => ({ ...input, daysPerYear: input.daysPerYear == null ? null : String(input.daysPerYear), carryMax: String(input.carryMax) }),
  columns: [
    { key: "name", label: "Leave" },
    { key: "paid", label: "Paid", render: (r) => (r.paid ? "Paid" : "Unpaid") },
    { key: "daysPerYear", label: "Days a year", align: "right", render: (r) => (r.daysPerYear == null ? "no limit" : String(Number(r.daysPerYear))) },
    { key: "carryMax", label: "Carry over", align: "right", render: (r) => (Number(r.carryMax) ? `up to ${Number(r.carryMax)}` : "—") },
    { key: "encash", label: "On leaving", render: (r) => (r.encash ? "paid out" : "lapses") },
  ],
  searchColumns: [s.hrLeaveTypes.name], orderBy: { column: s.hrLeaveTypes.sortOrder },
});
export const hrHolidays = simple({
  key: "hr-holidays", title: "Holidays", singular: "holiday", table: s.hrHolidays,
  permissions: { view: "hrm.view", create: "hrm.settings", update: "hrm.settings", delete: "hrm.settings" },
  fields: [
    { name: "day", label: "Date", type: "date", required: true },
    { name: "name", label: "Name", type: "text", required: true, placeholder: "National Day" },
    { name: "locationId", label: "Location", type: "select", options: opts(s.locations), hint: "Blank = every location" },
  ],
  schema: z.object({ day: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Pick a date"), name: z.string().trim().min(1).max(80), locationId: nullableInt }),
  columns: [
    { key: "day", label: "Date" },
    { key: "name", label: "Holiday" },
  ],
  searchColumns: [s.hrHolidays.name], orderBy: { column: s.hrHolidays.day, dir: "desc" },
});
