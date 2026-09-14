# 05 — API & Server Actions

## Principles
- **Server Actions** for mutations invoked from forms (`'use server'`), one per use-case, living in `lib/actions/*` and delegating to `lib/services/*`.
- **Route handlers (`app/api`)** only for things that need HTTP: public invoice view/payment link, printing endpoints, webhooks (WhatsApp, payment gateway), file upload signing, mobile app (later).
- Every action: `parse (Zod) → auth session → assert permission → service (DB tx) → audit log → revalidatePath/Tag → return {ok, data} | {ok:false, error}`.
- Return typed results; never throw to the client. Errors: `{ code: 'VALIDATION'|'FORBIDDEN'|'NOT_FOUND'|'CONFLICT'|'STOCK'|'CREDIT_LIMIT', message, fieldErrors? }`.
- Lists: `listX({ filters, sort, page, pageSize })` → `{ rows, total, aggregates }`. Server-side always.

## Permission keys (seeded)
**Authoritative catalogue: [modules/permissions-roles.md](modules/permissions-roles.md).** Summary (names mirror the reference where sensible):

`dashboard.view` · `pos.access` · `sale.view / view_own / create / update / delete / cancel` · `sale.edit_price` · `sale.edit_discount` · `sale.credit` · `sale.payments` · `quotation.*` · `sale_return.*` · `purchase.view / view_own / create / update / delete / update_status / payments` · `purchase_order.*` · `purchase_return.*` · `contact.customer.view/create/update/delete` · `contact.supplier.*` · `contact.view_own` · `product.view / create / update / delete / opening_stock / view_purchase_price / view_stock_value` · `price_group.manage` · `price_group.access.{id}` · `discount.manage` · `stock.adjust / transfer / view` · `payment.view / create / update / delete` · `cash_register.open / close / view` · `report.{sales|purchase|stock|contacts|tax|profit_loss|staff|register|expense}` · `manufacturing.recipe.view|create|update|delete` · `manufacturing.production.view|create|update|finalise|delete` · `manufacturing.report` · `manufacturing.edit_ingredient_qty` · `commission.rules.manage|view_own|view_all|payout` · `contact.wallet_adjust` · `dashboard.<widget>` · `kitchen.send|void_after_send|orders.view|orders.mark_served|kds.access|settings|report` · `printer.manage` · `settings.business / locations / taxes / units / invoice / users / roles / custom_fields` · `location.access.{id}` · `export.access`.

## Service map (lib/services)

| Service | Key functions |
|---|---|
| `contacts.ts` | create, update, setStatus, importCsv, getLedger(contactId, range), getBalance |
| `products.ts` | create (with variations), update, bulkUpdate, importCsv, search(term, locationId, priceGroupId), getStockByLocation, labels |
| `pricing.ts` | resolvePrice(variationId, {contactId, customerGroupId, locationId, priceGroupId}), upsertGroupPrices, bulkPriceUpdate(%), applicableDiscounts |
| `numbering.ts` | nextNumber(businessId, locationId, docType) — inside tx |
| `sales.ts` | createSale(input, {finalize}), updateSale, finalizeDraft, convertQuotation→proforma→invoice, cancel, duplicate, receiptData(id) |
| `purchases.ts` | createPurchase(status), updateStatus(ordered→pending→received), createPO, convertPO→purchase, cancel |
| `returns.ts` | createSaleReturn(saleId, lines), createPurchaseReturn(purchaseId?, lines) |
| `stock.ts` | recordMovement(tx, …), allocateFifo(tx, line), releaseFifo(tx, line), adjust, transfer, openingStock, levels, history, recomputeLevel |
| `payments.ts` | addPayment(direction, contact, methodId, accountId, amount, allocations[]) (+ account_transactions row), payContactDue(auto-allocate oldest first), applyAdvance, edit, delete, recomputeDocumentPaid, linkPaymentToAccount |
| `accounts.ts` | upsertAccount, close/activate, deposit, withdraw, fundTransfer (2 legs), editAccountTransaction, accountLedger, cashFlow, balanceSheet, trialBalance, paymentAccountReport; `payment_methods` CRUD |
| `manufacturing.ts` | upsertRecipe (+ cycle check), recipesForVariation, recipesUsingIngredient, recipeCost(recipeId, locationId), scaleRecipe(recipeId, multiplier), createProduction(draft/final), finaliseProduction (stock out ingredients via FIFO → cost → stock in each output), cancelProduction, shortages(recipeId, multiplier, locationId) |
| `kitchen.ts`, `print.ts` | sendToKitchen, voidKitchenLines, updateLineStatus, bumpTicket, reprintTicket, renderKot/renderBill (ESC/POS), print queue claim/ack, nextToken |
| `lanes.ts`, `trips.ts` | upsertLane, setStops, optimiseStops, nearbyCustomers, setDefaultLane, startTrip, markStop, endTrip, laneReport |
| `sharing.ts`, `whatsapp-api.ts` | createShareLink, resolveShareLink, buildMessage(templates), waMeUrl, renderPdfForShare, logShare; sendTemplate, handleWebhook |
| `expenses.ts` | createExpense, updateExpense, submit/approve/reject, cancel, createRecurring, runRecurring (job), importCsv, expenseReport |
| `commissions.ts` | upsertRule, syncSource(sourceType, sourceId) (delta engine), payout, pendingBalance, report |
| `wallets.ts` | credit/debit(contactId, amount, source), applyFromWallet(documentId, amount), heldTotals |
| `dashboard.ts` | one function per widget, cached 3 min |
| `registers.ts` | open, close, summary |
| `reports/*.ts` | one file per report returning `{ columns, rows, totals }` |
| `exports.ts` | toXlsx(reportResult), toPdf(html) |

## Route handlers

| Method & path | Purpose |
|---|---|
| `GET /api/public/invoice/[publicId]` | Public HTML invoice (share via WhatsApp) |
| `GET /api/public/invoice/[publicId]/pdf` | PDF |
| `GET /api/print/receipt/[id]?layout=thermal_80` | Receipt HTML for printing |
| `POST /api/uploads/sign` | Presigned S3 upload |
| `POST /api/webhooks/whatsapp` | Delivery status (later) |
| `GET /api/search?q=` | Unified search (products, contacts, docs) |
| `POST /api/kds/[stationId]/lines/status` | Kitchen display actions (live updates arrive via **Supabase Realtime**, not SSE) |
| `GET /api/print/queue`, `POST /api/print/jobs/[id]/ack` | Print agent fallback polling/ack (primary path = Realtime subscription on `print_jobs`) |
| `GET /s/[token]`, `GET /s/[token]/pdf` | Public invoice / statement links (rate-limited, noindex) |
| `POST /api/webhooks/whatsapp` | Cloud API delivery status + inbound replies |
| `GET /api/health` | DB/Hyperdrive health for Cloudflare Health Checks |

## Validation schema examples (Zod, shared)

```ts
export const documentLineSchema = z.object({
  variationId: z.number().int(),
  quantity: z.coerce.number().positive(),
  unitId: z.number().int().optional(),
  unitPriceInc: z.coerce.number().nonnegative(),
  lineDiscountType: z.enum(['fixed','percentage']).optional(),
  lineDiscountValue: z.coerce.number().nonnegative().default(0),
  taxId: z.number().int().nullable(),
  lotNumber: z.string().optional(), expiryDate: z.coerce.date().optional(),
  note: z.string().max(500).optional(),
});

export const createSaleSchema = z.object({
  locationId: z.number().int(),
  contactId: z.number().int(),
  priceGroupId: z.number().int().nullable(),
  docDate: z.coerce.date(),
  status: z.enum(['draft','final']),
  subType: z.enum(['pos','invoice','quotation','proforma']).default('invoice'),
  lines: z.array(documentLineSchema).min(1),
  discountType: z.enum(['fixed','percentage']).optional(),
  discountValue: z.coerce.number().nonnegative().default(0),
  taxId: z.number().int().nullable(),
  shippingCharges: z.coerce.number().nonnegative().default(0),
  otherCharges: z.array(z.object({ label: z.string(), amount: z.coerce.number() })).default([]),
  payments: z.array(z.object({
    method: z.enum(['cash','card','upi','bank_transfer','cheque','other']),
    amount: z.coerce.number().positive(), accountId: z.number().int().optional(), referenceNo: z.string().optional(),
  })).default([]),
  notes: z.string().optional(), staffNote: z.string().optional(),
  customFields: z.record(z.any()).default({}),
});
```

## Concurrency & integrity
- Document create/finalise runs in `db.transaction()` with `select … for update` on `number_sequences` and `stock_levels` rows touched.
- Stock check on finalise: if `qty_on_hand < requested` and business setting `allow_overselling=false` → error `STOCK` listing the short items.
- Edits to finalised sales: allowed within `transaction_edit_days`; the service diffs lines, reverses old movements/allocations, writes new ones (never edits ledger rows).
- Idempotency key on POS "pay" (client UUID) to avoid double invoices on retry.
