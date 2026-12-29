import { and, eq, sql } from "drizzle-orm";
import type { Db } from "@/lib/db/client";
import * as s from "@/lib/db/schema";
import { taxWords, taxSystemOf, vatPresetOf, type TaxSystem, type VatPreset } from "@/lib/tax-system";

/**
 * Master-data defaults for a new business (idempotent). Called by scripts/seed.ts and by business onboarding.
 * Taxes follow the business's tax system (lib/tax-system.ts): `seedTaxPreset`.
 */
export async function seedBusinessDefaults(db: Db, businessId: number) {
  // Payment methods (modules/payments.md §1)
  const methods = [
    { code: "cash", name: "Cash", kind: "cash", isCash: true, sortOrder: 1 },
    { code: "upi", name: "UPI", kind: "upi", requiresReference: true, referenceLabel: "UTR / Txn ID", sortOrder: 2 },
    { code: "card", name: "Card", kind: "card", requiresReference: false, sortOrder: 3 },
    { code: "bank_transfer", name: "Bank transfer", kind: "bank", requiresReference: true, referenceLabel: "UTR", sortOrder: 4 },
    { code: "cheque", name: "Cheque", kind: "cheque", requiresReference: true, referenceLabel: "Cheque no.", sortOrder: 5 },
    { code: "credit", name: "Credit (pay later)", kind: "credit", allowedInPurchase: false, sortOrder: 6 },
    { code: "other", name: "Other", kind: "other", sortOrder: 9 },
  ];
  // UPI is India's: a company elsewhere starts without it (it can add one in Settings › Payment methods)
  const biz = await db.query.businesses.findFirst({ where: eq(s.businesses.id, businessId) });
  const india = taxWords(biz).country === "IN";
  for (const m of methods.filter((m) => india || m.code !== "upi")) {
    const exists = await db.query.paymentMethods.findFirst({ where: and(eq(s.paymentMethods.businessId, businessId), eq(s.paymentMethods.code, m.code)) });
    if (!exists) await db.insert(s.paymentMethods).values({ businessId, isSystem: true, ...m });
  }

  // Account types + a cash drawer
  let cashType = await db.query.accountTypes.findFirst({ where: and(eq(s.accountTypes.businessId, businessId), eq(s.accountTypes.name, "Cash")) });
  if (!cashType) [cashType] = await db.insert(s.accountTypes).values({ businessId, name: "Cash" }).returning();
  let bankType = await db.query.accountTypes.findFirst({ where: and(eq(s.accountTypes.businessId, businessId), eq(s.accountTypes.name, "Bank")) });
  if (!bankType) [bankType] = await db.insert(s.accountTypes).values({ businessId, name: "Bank" }).returning();
  let drawer = await db.query.paymentAccounts.findFirst({ where: and(eq(s.paymentAccounts.businessId, businessId), eq(s.paymentAccounts.name, "Cash drawer")) });
  if (!drawer) [drawer] = await db.insert(s.paymentAccounts).values({ businessId, name: "Cash drawer", accountTypeId: cashType!.id }).returning();

  // Link Cash payment method defaultAccountId to drawer.id and accountTypeId to cashType.id
  await db.update(s.paymentMethods)
    .set({ defaultAccountId: drawer!.id, accountTypeId: cashType!.id })
    .where(and(eq(s.paymentMethods.businessId, businessId), eq(s.paymentMethods.code, "cash")));

  // Link bank-related methods to Bank account type
  if (bankType) {
    await db.update(s.paymentMethods)
      .set({ accountTypeId: bankType.id })
      .where(and(eq(s.paymentMethods.businessId, businessId), sql`${s.paymentMethods.code} IN ('bank_transfer', 'card', 'cheque')`, sql`${s.paymentMethods.accountTypeId} IS NULL`));
  }

  // Units
  const unitRows = [
    { name: "Piece", shortName: "pcs", allowDecimal: false },
    { name: "Kilogram", shortName: "kg", allowDecimal: true },
    { name: "Gram", shortName: "g", allowDecimal: true },
    { name: "Litre", shortName: "L", allowDecimal: true },
    { name: "Dozen", shortName: "doz", allowDecimal: false },
    { name: "Box", shortName: "box", allowDecimal: false },
  ];
  for (const u of unitRows) {
    const exists = await db.query.units.findFirst({ where: and(eq(s.units.businessId, businessId), eq(s.units.shortName, u.shortName)) });
    if (!exists) await db.insert(s.units).values({ businessId, ...u });
  }

  await seedTaxPreset(db, businessId);

  // Expense categories
  // the first four are the buttons on Add expense (is_favourite); the rest sit under "More kinds"
  const favourites = ["Salaries & wages", "Transport & fuel", "Rent", "Food"];
  for (const name of [...favourites, "Electricity", "Packing material", "Marketing", "Bank charges", "Repairs & maintenance", "Staff commission", "Miscellaneous"]) {
    const exists = await db.query.expenseCategories.findFirst({ where: and(eq(s.expenseCategories.businessId, businessId), eq(s.expenseCategories.name, name)) });
    if (!exists) await db.insert(s.expenseCategories).values({ businessId, name, isFavourite: favourites.includes(name) });
  }

  // Price groups + customer group
  let retail = await db.query.priceGroups.findFirst({ where: and(eq(s.priceGroups.businessId, businessId), eq(s.priceGroups.name, "Retail")) });
  if (!retail) [retail] = await db.insert(s.priceGroups).values({ businessId, name: "Retail", description: "Default counter price" }).returning();
  const wholesale = await db.query.priceGroups.findFirst({ where: and(eq(s.priceGroups.businessId, businessId), eq(s.priceGroups.name, "Wholesale")) });
  if (!wholesale) await db.insert(s.priceGroups).values({ businessId, name: "Wholesale" });
  const cg = await db.query.customerGroups.findFirst({ where: and(eq(s.customerGroups.businessId, businessId), eq(s.customerGroups.name, "Regular")) });
  if (!cg) await db.insert(s.customerGroups).values({ businessId, name: "Regular", priceGroupId: retail!.id });

  // Repair charges (modules/repair.md §Repair prices): the same rows, with the same uid, as drizzle/custom/0005 makes
  await db.execute(sql`insert into repair_charge_types (uid, business_id, name, sort_order)
    select md5(b.uid::text || ':repair_charge:' || t.key)::uuid, b.id, t.name, t.pos from businesses b cross join (values ('labour', 'Labour', 0), ('diagnosis', 'Diagnosis', 1)) t(key, name, pos)
     where b.id = ${businessId} and not exists (select 1 from repair_charge_types x where x.business_id = b.id) on conflict do nothing`);

  // Walk-in customer
  const walkIn = await db.query.contacts.findFirst({ where: and(eq(s.contacts.businessId, businessId), eq(s.contacts.isDefault, true)) });
  if (!walkIn) await db.insert(s.contacts).values({ businessId, kind: "customer", firstName: "Walk-in", displayName: "Walk-in customer", mobile: "0000000000", isDefault: true, code: "WALKIN" });

  // Stock adjustment reasons (modules/inventory.md §Stock adjustments)
  const REASONS: Array<[string, string, "out" | "in" | "both", "normal" | "abnormal", boolean]> = [
    ["damaged", "Damaged", "out", "normal", false], ["expired", "Expired", "out", "normal", false], ["theft", "Theft", "out", "normal", true], ["lost", "Lost", "out", "normal", true],
    ["sample_free", "Sample / free", "out", "normal", false], ["own_use", "Own use", "out", "normal", false], ["wastage_kitchen", "Kitchen wastage", "out", "normal", false], ["wastage_production", "Production wastage", "out", "normal", false],
    ["count_correction", "Stock count correction", "both", "abnormal", false], ["found", "Found", "in", "abnormal", false], ["returned_not_resalable", "Returned – not resalable", "out", "normal", false], ["write_off", "Write off", "out", "normal", true], ["other", "Other", "both", "normal", true],
  ];
  for (const [i, [code, name, direction, category, requiresNote]] of REASONS.entries()) {
    await db.insert(s.stockAdjustmentReasons).values({ businessId, code, name, direction, category, requiresNote, isSystem: true, sortOrder: i }).onConflictDoNothing();
  }

  // Kitchen cancel reasons (modules/kitchen-orders.md §4d)
  const CANCEL_REASONS = [
    { code: "customer_left", name: "Customer left", isStaffError: false, requiresNote: false },
    { code: "customer_changed_mind", name: "Customer changed mind", isStaffError: false, requiresNote: false },
    { code: "out_of_stock", name: "Out of stock", isStaffError: false, requiresNote: false },
    { code: "wrong_item", name: "Wrong item entered", isStaffError: true, requiresNote: false },
    { code: "too_late", name: "Too late / delay", isStaffError: true, requiresNote: false },
    { code: "quality_issue", name: "Quality issue", isStaffError: true, requiresNote: false },
    { code: "duplicate", name: "Duplicate order", isStaffError: true, requiresNote: false },
    { code: "other", name: "Other", isStaffError: false, requiresNote: true },
  ];
  for (const [i, r] of CANCEL_REASONS.entries()) {
    await db.insert(s.kitchenCancelReasons).values({ businessId, ...r, sortOrder: i }).onConflictDoNothing();
  }

  // Number sequences
  const DOC_TYPES = [
    { docType: "sale", prefix: "INV-", pattern: "{prefix}{fyy}-{seq}", seqPadding: 4, resetPeriod: "fy" },
    { docType: "sales_order", prefix: "SO-", pattern: "{prefix}{fyy}-{seq}", seqPadding: 4, resetPeriod: "fy" },
    { docType: "purchase", prefix: "PUR-", pattern: "{prefix}{fyy}-{seq}", seqPadding: 4, resetPeriod: "fy" },
    { docType: "sale_return", prefix: "CN-", pattern: "{prefix}{fyy}-{seq}", seqPadding: 4, resetPeriod: "fy" },
    { docType: "purchase_return", prefix: "DN-", pattern: "{prefix}{fyy}-{seq}", seqPadding: 4, resetPeriod: "fy" },
    { docType: "stock_adjustment", prefix: "ADJ-", pattern: "{prefix}{fyy}-{seq}", seqPadding: 4, resetPeriod: "fy" },
    { docType: "stock_transfer", prefix: "TR-", pattern: "{prefix}{fyy}-{seq}", seqPadding: 4, resetPeriod: "fy" },
    { docType: "production", prefix: "PR-", pattern: "{prefix}{fyy}-{seq}", seqPadding: 4, resetPeriod: "fy" },
    { docType: "expense", prefix: "EXP-", pattern: "{prefix}{fyy}-{seq}", seqPadding: 4, resetPeriod: "fy" },
    { docType: "token", prefix: "", pattern: "{seq}", seqPadding: 3, resetPeriod: "daily" },
  ];
  for (const dt of DOC_TYPES) {
    const exists = await db.query.numberSequences.findFirst({
      where: and(eq(s.numberSequences.businessId, businessId), eq(s.numberSequences.docType, dt.docType))
    });
    if (!exists) {
      await db.insert(s.numberSequences).values({
        businessId,
        docType: dt.docType,
        name: dt.docType,
        isDefault: true,
        prefix: dt.prefix,
        pattern: dt.pattern,
        seqPadding: dt.seqPadding,
        resetPeriod: dt.resetPeriod,
      }).onConflictDoNothing();
    }
  }
}

/**
 * The starting rates of the business's tax system (lib/tax-system.ts), or of `system` when it is being switched to.
 * Idempotent and additive: what exists (by component code / category name) is kept, nothing is removed, so switching
 * systems never touches the rates old bills were made with.
 *   • GST: components CGST / SGST / IGST / CESS, categories 0/5/12/18/28 + Exempt, rules intra / inter / export.
 *   • VAT: one component named after the country's tax (VAT, GST, MwSt…), the standard and reduced rates (each with a
 *     zero-rated export rule), "0% (zero-rated)" and Exempt; in the UAE also the two reverse-charge purchase categories.
 *   • No tax: nothing.
 */
export async function seedTaxPreset(db: Db, businessId: number, system?: TaxSystem) {
  const [b] = await db.select({ countryId: s.businesses.countryId, settings: s.businesses.settings }).from(s.businesses).where(eq(s.businesses.id, businessId));
  const sys = system ?? taxSystemOf(b);
  if (sys === "gst") return seedGst(db, businessId);
  if (sys === "vat") return seedVat(db, businessId, vatPresetOf(b));
}

async function seedGst(db: Db, businessId: number) {
  const comps = [["CGST", "Central GST"], ["SGST", "State GST"], ["IGST", "Integrated GST"], ["CESS", "Cess"]] as const;
  for (const [code, name] of comps) {
    const exists = await db.query.taxComponents.findFirst({ where: and(eq(s.taxComponents.businessId, businessId), eq(s.taxComponents.code, code)) });
    if (!exists) await db.insert(s.taxComponents).values({ businessId, code, name });
  }
  for (const rate of [0, 5, 12, 18, 28]) {
    const name = rate === 0 ? "GST 0% (Nil)" : `GST ${rate}%`;
    let cat = await db.query.taxCategories.findFirst({ where: and(eq(s.taxCategories.businessId, businessId), eq(s.taxCategories.name, name)) });
    if (!cat) [cat] = await db.insert(s.taxCategories).values({ businessId, name, nominalRate: String(rate) }).returning();
    const rules = await db.select({ n: sql<number>`count(*)` }).from(s.taxRules).where(eq(s.taxRules.taxCategoryId, cat!.id));
    if (Number(rules[0]?.n ?? 0) === 0) {
      await db.insert(s.taxRules).values([
        { businessId, taxCategoryId: cat!.id, name: `${name} intra-state`, supplyType: "intra_state", components: [{ component: "CGST", rate: rate / 2 }, { component: "SGST", rate: rate / 2 }] },
        { businessId, taxCategoryId: cat!.id, name: `${name} inter-state`, supplyType: "inter_state", components: [{ component: "IGST", rate }] },
        { businessId, taxCategoryId: cat!.id, name: `${name} export/SEZ`, supplyType: "export", components: [] },
      ]);
    }
  }
  const exempt = await db.query.taxCategories.findFirst({ where: and(eq(s.taxCategories.businessId, businessId), eq(s.taxCategories.name, "Exempt")) });
  if (!exempt) {
    const [c] = await db.insert(s.taxCategories).values({ businessId, name: "Exempt", nominalRate: "0" }).returning();
    await db.insert(s.taxRules).values({ businessId, taxCategoryId: c!.id, name: "Exempt", components: [] });
  }

}

async function seedVat(db: Db, businessId: number, p: VatPreset) {
  const code = p.tax.toUpperCase().replace(/[^A-Z0-9]/g, "") || "VAT";
  const comp = await db.query.taxComponents.findFirst({ where: and(eq(s.taxComponents.businessId, businessId), eq(s.taxComponents.code, code)) });
  if (!comp) await db.insert(s.taxComponents).values({ businessId, code, name: p.tax === code ? p.tax : `${p.tax} (${code})` });
  const category = async (name: string, rate: number, rules: Array<{ name: string; supplyType: string | null; components: Array<{ component: string; rate: number }> }>) => {
    let cat = await db.query.taxCategories.findFirst({ where: and(eq(s.taxCategories.businessId, businessId), eq(s.taxCategories.name, name)) });
    if (!cat) [cat] = await db.insert(s.taxCategories).values({ businessId, name, nominalRate: String(rate) }).returning();
    const n = await db.select({ n: sql<number>`count(*)` }).from(s.taxRules).where(eq(s.taxRules.taxCategoryId, cat!.id));
    if (Number(n[0]?.n ?? 0) === 0) await db.insert(s.taxRules).values(rules.map((r) => ({ businessId, taxCategoryId: cat!.id, ...r })));
  };
  for (const rate of [p.standard, ...(p.reduced ?? [])].filter((r) => r > 0)) {
    const name = `${p.tax} ${rate}%`;
    await category(name, rate, [
      { name, supplyType: null, components: [{ component: code, rate }] },
      { name: `${name} export (zero-rated)`, supplyType: "export", components: [] },
    ]);
  }
  await category(`${p.tax} 0% (zero-rated)`, 0, [{ name: `${p.tax} 0% (zero-rated)`, supplyType: null, components: [] }]);
  await category("Exempt", 0, [{ name: "Exempt", supplyType: null, components: [] }]);
  // Reverse charge (UAE): the foreign supplier charges no VAT, the buyer accounts for it at the standard rate — the
  // category carries the rate, its rule none; the VAT 201 report puts it in box 3 / 6 (due) and box 10 (recoverable).
  if (p.reverseCharge && p.standard > 0) {
    for (const what of ["imported services", "imported goods"]) {
      const name = `${p.tax} ${p.standard}% reverse charge (${what})`;
      await category(name, p.standard, [{ name, supplyType: null, components: [] }]);
    }
  }
}
