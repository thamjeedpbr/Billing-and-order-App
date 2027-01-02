import { pgTable, text, boolean, integer, numeric, jsonb, date, timestamp, uniqueIndex, index, primaryKey, check, smallint, type AnyPgColumn } from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import type { DayCheck } from "@/lib/payments/money-day";
import { id, fk, timestamps, money, qty, pct } from "./_shared";
import { businesses, locations } from "./tenant";
import { contacts } from "./contacts";
import { products, variations } from "./products";
import { units, taxCategories, priceGroups, customerGroups, expenseCategories, paymentMethods, paymentAccounts } from "./master";
import { users } from "./auth";
import { ledgers } from "./accounts";

export type OtherCharge = { label: string; amount: string };
export type TaxComponentAmt = { component: string; rate: number; amount: string };

// ---------- docs/03 §5: one slim header + one unified line table for every commercial document ----------
export const documents = pgTable("documents", {
  id: id(),
  publicId: text("public_id").notNull().unique(),
  businessId: fk("business_id").notNull().references(() => businesses.id),
  locationId: fk("location_id").references(() => locations.id),
  type: text("type").notNull(),            // sale | sale_return | quotation | sales_order | purchase | purchase_return | stock_adjustment | stock_transfer | opening_stock | production | expense | opening_balance  // (sale_revision / purchase_revision, superseded: the lines a billed sale or received purchase had before an edit — drizzle/0012, 0099; never read by reports)
  status: text("status").notNull(),        // per-type list in docs/03 (checked in service layer + documents_type_status_chk)
  subType: text("sub_type"),
  contactId: fk("contact_id").references(() => contacts.id),
  customerGroupId: fk("customer_group_id").references(() => customerGroups.id),
  priceGroupId: fk("price_group_id").references(() => priceGroups.id),
  docNo: text("doc_no"),
  referenceNo: text("reference_no"),
  docDate: timestamp("doc_date", { withTimezone: true }).notNull().defaultNow(),
  dueDate: date("due_date"),
  expectedAt: date("expected_at"),         // purchases: expected delivery; transfers: expected arrival
  parentId: fk("parent_id"),
  // money
  subtotal: numeric("subtotal", money).notNull().default("0"),           // Σ line_total (inc line tax)
  discountType: text("discount_type"), discountValue: numeric("discount_value", money).notNull().default("0"),
  discountAmount: numeric("discount_amount", money).notNull().default("0"),
  taxAmount: numeric("tax_amount", money).notNull().default("0"),        // Σ line tax (+ order-level tax)
  taxBreakup: jsonb("tax_breakup").notNull().default(sql`'[]'::jsonb`).$type<TaxComponentAmt[]>(),
  shippingCharges: numeric("shipping_charges", money).notNull().default("0"),
  otherCharges: jsonb("other_charges").notNull().default(sql`'[]'::jsonb`).$type<OtherCharge[]>(),
  /** VAT inside shipping + other charges (VAT businesses: charges are entered VAT-inclusive at the main supply's rate,
   *  documents.ts computeTotals). Included in tax_amount / tax_breakup; 0 under GST and for bills before 2026-12. */
  chargesTax: numeric("charges_tax", money).notNull().default("0"),
  chargesTaxRate: numeric("charges_tax_rate", money).notNull().default("0"),
  roundOff: numeric("round_off", money).notNull().default("0"),
  grandTotal: numeric("grand_total", money).notNull().default("0"),
  paidTotal: numeric("paid_total", money).notNull().default("0"),
  paymentStatus: text("payment_status").notNull().default("due"),        // paid | partial | due
  // misc
  expenseCategoryId: fk("expense_category_id").references(() => expenseCategories.id),
  expenseForUserId: fk("expense_for_user_id").references(() => users.id),
  /** An expense document that bought a shop asset (modules/expenses.md §Buying an asset): the Fixed Assets ledger it adds to, in place of a category. */
  assetLedgerId: fk("asset_ledger_id").references((): AnyPgColumn => ledgers.id),
  notes: text("notes"), staffNote: text("staff_note"), attachmentUrl: text("attachment_url"),
  customFields: jsonb("custom_fields").notNull().default(sql`'{}'::jsonb`).$type<Record<string, unknown>>(),
  meta: jsonb("meta").notNull().default(sql`'{}'::jsonb`).$type<Record<string, unknown>>(),
  orderType: text("order_type"),
  covers: smallint("covers"),
  deliveryAddress: jsonb("delivery_address").$type<{line1?:string;line2?:string;landmark?:string;city?:string;pincode?:string;lat?:number;lng?:number;phone?:string;contactName?:string}>(),
  deliveryZoneId: fk("delivery_zone_id"),
  deliveryCharge: numeric("delivery_charge", money).notNull().default("0"),
  packingCharge: numeric("packing_charge", money).notNull().default("0"),
  deliveryStatus: text("delivery_status"),
  deliveryPersonId: fk("delivery_person_id"),
  deliveredAt: timestamp("delivered_at", { withTimezone: true }),
  deliveryNote: text("delivery_note"),
  source: text("source"),
  // modules/lanes-field-sales.md — where and on whose round the sale was made. FK constraints live in the migration
  // (drizzle/0011_lanes.sql) so the schema files do not import each other in a cycle.
  laneId: fk("lane_id"),
  tripId: fk("trip_id"),
  geoLatitude: numeric("geo_latitude", { precision: 10, scale: 7 }),
  geoLongitude: numeric("geo_longitude", { precision: 10, scale: 7 }),
  promisedAt: timestamp("promised_at", { withTimezone: true }),
  stationId: fk("station_id"),
  isKitchenOrder: boolean("is_kitchen_order").notNull().default(false),
  tableId: fk("table_id"),
  tokenNo: text("token_no"),
  waiterId: fk("waiter_id"),
  kitchenStatus: text("kitchen_status"),
  createdBy: fk("created_by").notNull().references(() => users.id),
  /** modules/commissions.md: the sales agent picked on the bill (a staff member); earns the sale commission instead of created_by */
  commissionAgentId: fk("commission_agent_id").references(() => users.id),
  finalisedAt: timestamp("finalised_at", { withTimezone: true }),
  cancelledAt: timestamp("cancelled_at", { withTimezone: true }), cancelledReason: text("cancelled_reason"),
  ...timestamps,
}, (t) => [
  uniqueIndex("documents_docno_uq").on(t.businessId, t.type, t.docNo).where(sql`doc_no is not null`),
  index("documents_agent_idx").on(t.businessId, t.commissionAgentId, t.docDate).where(sql`commission_agent_id is not null`),
  index("documents_list_idx").on(t.businessId, t.type, t.status, t.docDate),
  // list screens: newest first (order by id desc), status only filtered out — the index above would sort every row
  index("documents_list_id_idx").on(t.businessId, t.type, t.id),
  index("documents_contact_idx").on(t.contactId, t.docDate),
  index("documents_trip_idx").on(t.tripId).where(sql`trip_id is not null`),
  index("documents_location_idx").on(t.locationId, t.docDate),
  index("documents_parent_idx").on(t.parentId),
  index("documents_asset_ledger_idx").on(t.assetLedgerId).where(sql`asset_ledger_id is not null`),
  // supplier bill no. duplicate check (unique per supplier per FY is enforced in purchases.ts — FY varies per business)
  index("documents_supplier_ref_idx").on(t.businessId, t.contactId, sql`lower(trim(${t.referenceNo}))`).where(sql`type = 'purchase' and reference_no is not null`),
  // POS pending panel, orders board, queue display: open (undelivered) orders / kitchen sales per location.
  index("documents_open_orders_idx").on(t.locationId, t.id)
    .where(sql`type in ('sales_order', 'sale') and status <> 'cancelled' and delivery_status is distinct from 'delivered'`),
]);

export const documentLines = pgTable("document_lines", {
  id: id(),
  documentId: fk("document_id").notNull().references(() => documents.id, { onDelete: "cascade" }),
  lineNo: integer("line_no").notNull(),
  productId: fk("product_id").notNull().references(() => products.id),
  variationId: fk("variation_id").notNull().references(() => variations.id),
  parentLineId: fk("parent_line_id"),
  description: text("description"),
  quantity: numeric("quantity", qty).notNull(),                  // in the line unit; base qty = quantity * unit_multiplier
  quantityOrdered: numeric("quantity_ordered", qty),             // purchases: ordered vs received (quantity)
  unitId: fk("unit_id").references(() => units.id),
  unitMultiplier: numeric("unit_multiplier", qty).notNull().default("1"),
  unitPriceBeforeDiscount: numeric("unit_price_before_discount", money).notNull().default("0"),
  lineDiscountType: text("line_discount_type"), lineDiscountValue: numeric("line_discount_value", money).notNull().default("0"),
  unitPriceExc: numeric("unit_price_exc", money).notNull().default("0"),
  taxCategoryId: fk("tax_category_id").references(() => taxCategories.id),
  taxRate: numeric("tax_rate", pct).notNull().default("0"),
  // review M13: how the line is reported on the VAT return, frozen when it posts (documents.ts freezeTaxClass):
  // std · zero · exempt · rc_goods · rc_services. Null on lines posted before — the return falls back to reading it.
  taxClass: text("tax_class"),
  unitTax: numeric("unit_tax", money).notNull().default("0"),
  taxBreakup: jsonb("tax_breakup").notNull().default(sql`'[]'::jsonb`).$type<TaxComponentAmt[]>(),
  unitPriceInc: numeric("unit_price_inc", money).notNull().default("0"),
  lineTotal: numeric("line_total", money).notNull().default("0"),  // quantity * unit_price_inc
  sellPriceInc: numeric("sell_price_inc", money),                // purchases: optional new selling price
  // batch / expiry (the purchase/opening/adjustment-in/transfer line becomes the stock layer)
  lotNumber: text("lot_number"), mfgDate: date("mfg_date"), expiryDate: date("expiry_date"),
  quantityReturned: numeric("quantity_returned", qty).notNull().default("0"),
  quantityReceived: numeric("quantity_received", qty),
  layerId: fk("layer_id"),
  sourceLineId: fk("source_line_id"),
  quantityFulfilled: numeric("quantity_fulfilled", qty).notNull().default("0"),
  serialNumbers: text("serial_numbers").array(),
  note: text("note"),
  isKitchenItem: boolean("is_kitchen_item").notNull().default(false),
  orderedQuantity: numeric("ordered_quantity", qty),
  modifiers: jsonb("modifiers").default(sql`'[]'::jsonb`).$type<Array<{optionId?:number;name:string;price:string}>>(),
  kitchenNote: text("kitchen_note"),
  // manufacturing (production)
  isOutput: boolean("is_output").notNull().default(false),
  expectedQty: numeric("expected_qty", qty),
  wastedQty: numeric("wasted_qty", qty).notNull().default("0"),
  costSharePercent: numeric("cost_share_percent", pct),
  recipeGroupId: fk("recipe_group_id"),
}, (t) => [
  uniqueIndex("document_lines_no_uq").on(t.documentId, t.lineNo),
  index("document_lines_variation_idx").on(t.variationId),
  index("document_lines_product_idx").on(t.productId),
  index("document_lines_document_idx").on(t.documentId),
]);

// ---------- docs/03 §6: append-only stock ledger + cached levels + FIFO/FEFO cost layers ----------
export const stockMovements = pgTable("stock_movements", {
  id: id(),
  businessId: fk("business_id").notNull().references(() => businesses.id),
  locationId: fk("location_id").notNull().references(() => locations.id),
  variationId: fk("variation_id").notNull().references(() => variations.id),
  productId: fk("product_id").notNull().references(() => products.id),
  type: text("type").notNull(),            // purchase | purchase_return | sale | sale_return | adjustment_in | adjustment_out | transfer_in | transfer_out | opening | production_in | production_out | revaluation | refurbish_out
  quantity: numeric("quantity", qty).notNull(),   // +in / -out, base unit
  unitCost: numeric("unit_cost", money),
  documentId: fk("document_id").references(() => documents.id),
  documentLineId: fk("document_line_id").references(() => documentLines.id),
  movedAt: timestamp("moved_at", { withTimezone: true }).notNull(),
  createdBy: fk("created_by").references(() => users.id),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  index("stock_movements_var_loc_idx").on(t.variationId, t.locationId, t.movedAt),
  index("stock_movements_doc_idx").on(t.documentId),
  // cost of a bill line (profit reports, commissions, product sales panel, reverseDocumentStock)
  index("stock_movements_line_idx").on(t.documentLineId).where(sql`document_line_id is not null`),
  // a business's ledger by date: dashboard stock value, stock reports, P&L
  index("stock_movements_biz_idx").on(t.businessId, t.movedAt),
]);

export const stockLevels = pgTable("stock_levels", {
  variationId: fk("variation_id").notNull().references(() => variations.id, { onDelete: "cascade" }),
  locationId: fk("location_id").notNull().references(() => locations.id, { onDelete: "cascade" }),
  productId: fk("product_id").notNull().references(() => products.id),
  qtyOnHand: numeric("qty_on_hand", qty).notNull().default("0"),
  qtyReserved: numeric("qty_reserved", qty).notNull().default("0"),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [primaryKey({ columns: [t.variationId, t.locationId] })]);

export const stockLayers = pgTable("stock_layers", {
  id: id(),
  businessId: fk("business_id").notNull().references(() => businesses.id),
  locationId: fk("location_id").notNull().references(() => locations.id),
  variationId: fk("variation_id").notNull().references(() => variations.id),
  productId: fk("product_id").notNull().references(() => products.id),
  sourceLineId: fk("source_line_id").references(() => documentLines.id),
  sourceDocumentId: fk("source_document_id").references(() => documents.id),
  receivedAt: timestamp("received_at", { withTimezone: true }).notNull(),
  unitCost: numeric("unit_cost", money).notNull(),
  qtyIn: numeric("qty_in", qty).notNull(),
  qtyRemaining: numeric("qty_remaining", qty).notNull(),
  lotNumber: text("lot_number"), mfgDate: date("mfg_date"), expiryDate: date("expiry_date"),
  notResalable: boolean("not_resalable").notNull().default(false),
}, (t) => [
  index("stock_layers_lot_idx").on(t.variationId, t.locationId, t.lotNumber),
  index("stock_layers_fifo_idx").on(t.variationId, t.locationId, t.receivedAt).where(sql`qty_remaining > 0`),
  index("stock_layers_expiry_idx").on(t.expiryDate).where(sql`qty_remaining > 0 and expiry_date is not null`),
  // reverseDocumentStock: a purchase's layers when it is cancelled or edited
  index("stock_layers_source_doc_idx").on(t.sourceDocumentId).where(sql`source_document_id is not null`),
  index("stock_layers_source_line_idx").on(t.sourceLineId).where(sql`source_line_id is not null`),
  check("stock_layers_remaining_chk", sql`qty_remaining >= 0`),
]);

export const stockLayerAllocations = pgTable("stock_layer_allocations", {
  id: id(),
  layerId: fk("layer_id").notNull().references(() => stockLayers.id),
  documentLineId: fk("document_line_id").notNull().references(() => documentLines.id),
  quantity: numeric("quantity", qty).notNull(),
  unitCost: numeric("unit_cost", money).notNull(),               // frozen for COGS / loss value
  qtyReturned: numeric("qty_returned", qty).notNull().default("0"),
}, (t) => [index("stock_layer_alloc_line_idx").on(t.documentLineId), index("stock_layer_alloc_layer_idx").on(t.layerId)]);

export const stockAdjustmentReasons = pgTable("stock_adjustment_reasons", {
  id: id(),
  businessId: fk("business_id").notNull().references(() => businesses.id),
  code: text("code").notNull(), name: text("name").notNull(),
  direction: text("direction").notNull().default("out"),       // out | in | both
  category: text("category").notNull().default("normal"),      // normal (real loss) | abnormal (count correction)
  requiresNote: boolean("requires_note").notNull().default(false),
  expenseCategoryId: fk("expense_category_id").references(() => expenseCategories.id),
  isSystem: boolean("is_system").notNull().default(false),
  isActive: boolean("is_active").notNull().default(true),
  sortOrder: integer("sort_order").notNull().default(0),
}, (t) => [uniqueIndex("stock_adj_reasons_code_uq").on(t.businessId, t.code)]);

// ---------- modules/products.md §Serial numbers (docs/25 M0): one row per serialised unit ----------
// A serial follows its stock layer: every received serial gets its own layer of qty 1 (stock.ts receiveStock), so its
// cost is exact and the engine can tell which unit left. Status is kept in step with the layer by stock.ts syncSerials.
export const SERIAL_STATUSES = ["in_stock", "held", "sold", "returned", "in_transit", "rented", "in_repair", "damaged", "lost", "under_maintenance", "scrapped", "void"] as const;
export type SerialStatus = (typeof SERIAL_STATUSES)[number];
export const productSerials = pgTable("product_serials", {
  id: id(),
  businessId: fk("business_id").notNull().references(() => businesses.id),
  productId: fk("product_id").notNull().references(() => products.id),
  variationId: fk("variation_id").notNull().references(() => variations.id),
  serialNumber: text("serial_number").notNull(),          // IMEI 1 for phones
  serial2: text("serial_2"),                              // IMEI 2
  locationId: fk("location_id").references(() => locations.id),
  status: text("status").notNull().default("in_stock").$type<SerialStatus>(),
  unitCost: numeric("unit_cost", money),
  layerId: fk("layer_id").references(() => stockLayers.id, { onDelete: "set null" }),
  purchaseLineId: fk("purchase_line_id").references(() => documentLines.id),
  saleLineId: fk("sale_line_id").references(() => documentLines.id),
  receivedAt: timestamp("received_at", { withTimezone: true }),
  soldAt: timestamp("sold_at", { withTimezone: true }),
  warrantyUntil: date("warranty_until", { mode: "string" }),
  /** modules/used-devices.md §Tax: bought second-hand from an unregistered seller — GST on the margin when sold */
  marginScheme: boolean("margin_scheme").notNull().default(false),
  notes: text("notes"),
  ...timestamps,
}, (t) => [
  uniqueIndex("product_serials_number_uq").on(t.businessId, t.serialNumber),
  index("product_serials_serial2_idx").on(t.businessId, t.serial2).where(sql`serial_2 is not null`),
  index("product_serials_layer_idx").on(t.layerId).where(sql`layer_id is not null`),
  index("product_serials_stock_idx").on(t.businessId, t.variationId, t.locationId, t.status),
  check("product_serials_status_chk", sql`status in ('in_stock','held','sold','returned','in_transit','rented','in_repair','damaged','lost','under_maintenance','scrapped','void')`),
]);

/** Append-only history of a serial: every status change, with the document that caused it. */
export const productSerialEvents = pgTable("product_serial_events", {
  id: id(),
  businessId: fk("business_id").notNull().references(() => businesses.id),
  serialId: fk("serial_id").notNull().references(() => productSerials.id),
  event: text("event").notNull(),                          // received | sold | returned | transferred | adjusted | restored | void | status_changed
  documentId: fk("document_id").references(() => documents.id),
  documentLineId: fk("document_line_id").references(() => documentLines.id),
  fromStatus: text("from_status"),
  toStatus: text("to_status"),
  locationId: fk("location_id").references(() => locations.id),
  note: text("note"),
  userId: fk("user_id").references(() => users.id),
  at: timestamp("at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [index("product_serial_events_serial_idx").on(t.serialId, t.at)]);

// ---------- docs/03 §7: payments + allocations ----------
export const payments = pgTable("payments", {
  id: id(),
  businessId: fk("business_id").notNull().references(() => businesses.id),
  locationId: fk("location_id").references(() => locations.id),
  contactId: fk("contact_id").references(() => contacts.id),
  direction: text("direction").notNull(),                       // in (received) | out (paid)
  paymentMethodId: fk("payment_method_id").notNull().references(() => paymentMethods.id),
  accountId: fk("account_id").references(() => paymentAccounts.id),
  amount: numeric("amount", money).notNull(),
  // Part of `amount` set against the contact's opening balance (drizzle/0015). Advance = amount − opening_amount − Σ allocations.
  openingAmount: numeric("opening_amount", money).notNull().default("0"),
  paidAt: timestamp("paid_at", { withTimezone: true }).notNull(),
  referenceNo: text("reference_no"),
  note: text("note"), attachmentUrl: text("attachment_url"),
  isChangeReturn: boolean("is_change_return").notNull().default(false),
  isRefund: boolean("is_refund").notNull().default(false), refundOfPaymentId: fk("refund_of_payment_id"),
  cashRegisterId: fk("cash_register_id"),
  // Which round the money was taken on (modules/lanes-field-sales.md). Attribution for the lane report is by
  // created_by / paid_at, never through the invoice — these answer "what happened on this trip".
  laneId: fk("lane_id"),
  tripId: fk("trip_id"),
  // Money window (modules/payments.md §Money window): the receipt / payment voucher this row was entered on, and the
  // pair id linking the two legs of a cash ↔ bank transfer (contact_id null on both).
  voucherId: fk("voucher_id"),
  transferId: text("transfer_id"),
  // Money window rows against a chart ledger (capital, drawings, loans, other income…): the payment's other side.
  ledgerKey: text("ledger_key"),
  // docs/25 D4: `deposit` = money held for the customer (a rental deposit) — kept out of the wallet balance until it is
  // refunded or set against a bill. ref_type / ref_id: the record the money was taken for (repair_job, rental).
  purpose: text("purpose").notNull().default("payment"),
  refType: text("ref_type"),
  refId: fk("ref_id"),
  // docs/36 Phase B2: the advance tax invoice (documents.type = 'advance', ZATCA 386) issued for this money when it was
  // taken ahead of a bill; a bill that later uses the money deducts that invoice (prepayment line).
  advanceDocId: fk("advance_doc_id").references((): AnyPgColumn => documents.id),
  createdBy: fk("created_by").notNull().references(() => users.id),
  ...timestamps,
  deletedAt: timestamp("deleted_at", { withTimezone: true }),
}, (t) => [
  index("payments_advance_doc_idx").on(t.advanceDocId).where(sql`advance_doc_id is not null`),
  index("payments_contact_idx").on(t.contactId, t.paidAt),
  // payment reports, dashboard revenue, account statements and balances
  index("payments_biz_paid_idx").on(t.businessId, t.paidAt),
  index("payments_account_idx").on(t.accountId, t.paidAt).where(sql`account_id is not null`),
  index("payments_voucher_idx").on(t.voucherId).where(sql`voucher_id is not null`),
  index("payments_transfer_idx").on(t.transferId).where(sql`transfer_id is not null`),
  index("payments_trip_idx").on(t.tripId).where(sql`trip_id is not null`),
  index("payments_register_idx").on(t.cashRegisterId).where(sql`cash_register_id is not null`),
  check("payments_amount_chk", sql`amount > 0`),
  check("payments_purpose_chk", sql`purpose in ('payment','deposit')`),
  index("payments_ref_idx").on(t.refType, t.refId).where(sql`ref_type is not null`),
]);

export const paymentAllocations = pgTable("payment_allocations", {
  paymentId: fk("payment_id").notNull().references(() => payments.id, { onDelete: "cascade" }),
  documentId: fk("document_id").notNull().references(() => documents.id),
  amount: numeric("amount", money).notNull(),
}, (t) => [
  primaryKey({ columns: [t.paymentId, t.documentId] }),
  index("payment_allocations_document_idx").on(t.documentId), // paid_total refresh, payments per bill
  check("payment_alloc_amount_chk", sql`amount > 0`),
]);

// ---------- modules/payments.md §4: cash register (POS payments carry cash_register_id; totals are derived from payments) ----------
export const cashRegisters = pgTable("cash_registers", {
  id: id(),
  businessId: fk("business_id").notNull().references(() => businesses.id),
  locationId: fk("location_id").notNull().references(() => locations.id),
  userId: fk("user_id").notNull().references(() => users.id),
  status: text("status").notNull().default("open"),                  // open | closed
  openedAt: timestamp("opened_at", { withTimezone: true }).notNull().defaultNow(),
  openingAmount: numeric("opening_amount", money).notNull().default("0"),
  closedAt: timestamp("closed_at", { withTimezone: true }),
  closingAmount: numeric("closing_amount", money),
  expectedAmount: numeric("expected_amount", money),
  denominations: jsonb("denominations").$type<Record<string, number>>(),
  closingNote: text("closing_note"),
  summary: jsonb("summary").$type<Record<string, unknown>>(),        // frozen totals by method at close
}, (t) => [index("cash_registers_user_idx").on(t.userId, t.status), index("cash_registers_loc_idx").on(t.locationId, t.openedAt)]);

// ---------- Daily money report (modules/payments.md §3f): one row per branch and day, from the count that starts it ----------
export const moneyDays = pgTable("money_days", {
  id: id(),
  businessId: fk("business_id").notNull().references(() => businesses.id),
  locationId: fk("location_id").notNull().references(() => locations.id),
  day: date("day").notNull(),                                        // on the business clock
  status: text("status").notNull().default("open"),                  // open | closed | verified
  openedAt: timestamp("opened_at", { withTimezone: true }).notNull(),
  openedBy: fk("opened_by").notNull().references(() => users.id),
  openingExpected: numeric("opening_expected", money),               // null = the first count of the branch
  openingCounted: numeric("opening_counted", money),                 // null = the branch takes no cash
  openingNote: text("opening_note"),
  openingPaymentId: fk("opening_payment_id").references(() => payments.id),  // the difference found at the start
  closedAt: timestamp("closed_at", { withTimezone: true }),
  closedBy: fk("closed_by").references(() => users.id),
  checks: jsonb("checks").$type<DayCheck[]>().notNull().default([]),  // each method as it was at the close: names, no ids
  denominations: jsonb("denominations").$type<Record<string, number>>(),
  note: text("note"),
  closingPaymentId: fk("closing_payment_id").references(() => payments.id),  // the difference found at the close
  verifiedAt: timestamp("verified_at", { withTimezone: true }),
  verifiedBy: fk("verified_by").references(() => users.id),
  ...timestamps,
}, (t) => [uniqueIndex("money_days_uq").on(t.businessId, t.locationId, t.day), index("money_days_status_idx").on(t.businessId, t.status, t.day)]);

// ---------- Money window: one receipt (RV) / payment (PV) voucher = many rows, each a normal payment (+ expense) ----------
export const moneyVouchers = pgTable("money_vouchers", {
  id: id(),
  businessId: fk("business_id").notNull().references(() => businesses.id),
  locationId: fk("location_id").references(() => locations.id),
  direction: text("direction").notNull(),                       // in = receipt voucher | out = payment voucher
  docNo: text("doc_no").notNull(),
  voucherDate: timestamp("voucher_date", { withTimezone: true }).notNull(),
  total: numeric("total", money).notNull(),
  note: text("note"),
  createdBy: fk("created_by").notNull().references(() => users.id),
  cancelledAt: timestamp("cancelled_at", { withTimezone: true }),
  // review M4: who cancelled it and why; money later given back on its own (an expense on it cancelled) — the total stays
  // what was paid, this shows how much of it came back
  cancelledBy: fk("cancelled_by").references(() => users.id),
  cancelReason: text("cancel_reason"),
  reversedAmount: numeric("reversed_amount", money).notNull().default("0"),
  // review M2: one key per form from the client; a retry with the same key gets the first voucher back
  clientKey: text("client_key"),
  // Transfer money (modules/payments.md §3e): why it moved (lib/payments/transfers.ts REASONS); null = an ordinary voucher.
  // Money sent to another branch leaves now and lands in to_account_id when that branch confirms (confirmed_at).
  reason: text("reason"),
  toLocationId: fk("to_location_id").references(() => locations.id),
  toAccountId: fk("to_account_id").references(() => paymentAccounts.id),
  confirmedAt: timestamp("confirmed_at", { withTimezone: true }),
  confirmedBy: fk("confirmed_by").references(() => users.id),
  ...timestamps,
}, (t) => [
  index("money_vouchers_waiting_idx").on(t.businessId, t.toLocationId).where(sql`reason = 'branch' and confirmed_at is null and cancelled_at is null`),
  uniqueIndex("money_vouchers_docno_uq").on(t.businessId, t.docNo),
  uniqueIndex("money_vouchers_client_key_uq").on(t.businessId, t.clientKey).where(sql`client_key is not null`),
  index("money_vouchers_list_idx").on(t.businessId, t.direction, t.voucherDate),
]);
