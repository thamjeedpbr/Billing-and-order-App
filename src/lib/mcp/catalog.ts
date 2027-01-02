import "server-only";
import { z, type ZodType } from "zod";
import { can, type Session } from "@/lib/auth/session";
import { PERMISSIONS } from "@/lib/auth/permissions";
import { PAGE_SIZE } from "@/lib/list-params";
import { getDb } from "@/lib/db/client";
import * as L from "@/lib/services/list-actions";
import { getContact } from "@/lib/services/contacts";
import { contactLedger } from "@/lib/services/ledger";
import { listJobs, REPAIR_TABS, repairScope } from "@/lib/services/repair";
import { readPricesByName } from "@/lib/services/repair-prices";
import { RENTAL_TABS } from "@/lib/services/rental-queries";
import { TABS as DEVICE_TABS } from "@/lib/services/used-devices";
import { rentalsPage } from "@/app/(app)/rentals/actions";
import { usedDevicesPage } from "@/app/(app)/used-devices/actions";
import { hrAlerts, listStaff, today as hrToday } from "@/lib/services/hrm";
import { balancesFor, listLeave } from "@/lib/services/attendance";
import { listRuns } from "@/lib/services/payroll";
import { myHr } from "@/lib/services/my-hr";
import { REPORTS } from "@/lib/reports/registry";
import { readFilters, runReport } from "@/lib/reports/run";
import { dropSecrets, redactFor } from "./redact";
import { OPTIONS_ENTRY } from "./options";
import { taxWords } from "@/lib/tax-system";
import { AppError } from "@/lib/errors";
import { BILL_TABS, billRowView, listZatcaBills, zatcaAlerts, zatcaBillDetail, zatcaDevices, zatcaStats } from "@/lib/services/zatca-monitor";
import { zatcaDeadline, zatcaQueueHealth } from "@/lib/services/zatca-watch";
import { listPriceRows, priceGroupsOf } from "@/lib/services/price-update";
import { getRecipe, listRecipes } from "@/lib/services/manufacturing";
import { getProduct } from "@/lib/services/products";
import { productRecipes, saleProfit } from "@/lib/services/recipe-profit";
import { posOrdersOf } from "@/lib/pos-orders";
import { makesWhenSold } from "@/lib/make-when-sold";
import { openPartRequests } from "@/lib/services/repair-extras";
import { listLanes } from "@/lib/services/lanes";
import { getTrip } from "@/lib/services/trips";
import { cleanFeedbackFilter, listFeedback } from "@/lib/services/feedback";
import { loyaltyOverview } from "@/lib/services/loyalty";
import { journalEntries, searchLedgersAction } from "@/lib/services/accounts";
import { PREVIEWS, WRITES } from "./writes";

/**
 * docs/26 — the action catalog: everything an AI assistant may reach besides search / fetch / reports. It is the
 * allow-list (deny by default): an action that is not here does not exist for an assistant. Every entry runs the app's
 * own server function — the list actions the screens page through, the services the pages call — as the connected
 * user, so scoping, own-vs-all rules and validation are the screens' own. The catalog checks the permission again
 * first because several read services leave that check to their page.
 *
 * Writes (slice 3, writes.ts) reuse each `action()`'s own Zod schema and permission; any action whose permission is
 * marked `dangerous` in the registry is never listed (a test checks).
 */
export type CatalogEntry = {
  name: string;
  kind: "read" | "write";
  /** Optional module that must be switched on. */
  module?: string;
  /** Only for some businesses (a country add-on): the reason it is off, else null. */
  when?: (session: Session) => string | null;
  /** Any one of these lets the user call it (checked with `can()`: role ∩ modules ∩ plan, deny overrides). */
  permission: string[];
  description: string;
  input: ZodType<Record<string, unknown>>;
  run: (session: Session, input: Record<string, unknown>) => Promise<unknown>;
  /** Writes (writes.ts): `run` gets the input as sent (after `prepare`), not the parsed copy — the action parses it once, itself. */
  raw?: boolean;
  /** Fields the model is not shown ("a.b" = b inside a, or inside each item of list a). */
  hide?: string[];
  /** Applied to the input before it is checked: drops hidden fields, pins fixed ones. */
  prepare?: (input: Record<string, unknown>) => Record<string, unknown>;
  /** The stored record as this action's input would have it, so a review form can show "now" beside "new". */
  current?: (session: Session, input: Record<string, unknown>) => Promise<Record<string, unknown> | null>;
  /** Turns a shorthand ("+5% on Chargers") into the exact change a review form shows and saves. */
  expand?: (session: Session, input: Record<string, unknown>) => Promise<Record<string, unknown>>;
  /** An input that may not be run as sent: it must go through review_change, which saves the expanded one. */
  needsReview?: (input: Record<string, unknown>) => boolean;
  /** The JSON Schema the action's tool shows, when it isn't the input schema's (patch updates). */
  display?: () => Record<string, unknown>;
};

const DAY = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "a date in YYYY-MM-DD form");
const page = z.coerce.number().int().min(1).max(10_000).default(1).describe(`Page number; ${PAGE_SIZE} rows a page`);
const search = z.string().trim().max(100).optional().describe("Text to look for (name, number, phone …)");
const id = z.coerce.number().int().positive();

/** A page of rows with how many there are, so the model knows when a list was cut short. */
function paged(r: { rows: unknown[]; total: number }, p: number) {
  // page 2 on of the big lists isn't counted again (total -1, list-actions.ts noCount): a full page means there may be more
  const counted = r.total >= 0;
  const more = counted ? r.total > p * PAGE_SIZE : r.rows.length >= PAGE_SIZE;
  return { page: p, per_page: PAGE_SIZE, ...(counted ? { total: r.total } : {}), rows: r.rows, ...(more ? { next_page: p + 1 } : {}) };
}

const saudiOnly = (s: Session) => (taxWords(s.business).zatca ? null : "ZATCA e-invoicing is only for businesses in Saudi Arabia.");
const ENV_WORD: Record<string, string> = { production: "live", simulation: "simulation (test)", sandbox: "developer sandbox (test)" };
const STATUS_WORD: Record<string, string> = { pending: "waiting to be sent", error: "waiting — last send failed, will retry", reported: "accepted (reported)", cleared: "accepted (cleared)",
  warning: "accepted with warnings", rejected: "rejected — not a valid tax invoice", not_signed: "not signed" };

const entry = <S extends z.ZodObject>(e: Omit<CatalogEntry, "input" | "run"> & { input: S; run: (session: Session, input: z.output<S>) => Promise<unknown> }) => e as unknown as CatalogEntry;

export const CATALOG: CatalogEntry[] = [
  entry({
    name: "sales.list", kind: "read", permission: ["sale.view_own"],
    description: "Sales bills, newest first; drafts only when asked for with status. Staff without sale.view_all see only their own. Search finds a bill number, customer name or mobile.",
    input: z.object({ search, status: z.enum(["final", "draft", "cancelled", "all"]).optional(), payment: z.enum(["paid", "partial", "due"]).optional(),
      contact_id: id.optional().describe("Only this customer"), from: DAY.optional(), to: DAY.optional(), page }),
    run: async (s, q) => paged(await L.salesPage({ search: q.search, status: q.status, payment: q.payment, contactId: q.contact_id, from: q.from, to: q.to }, q.page), q.page),
  }),
  entry({
    name: "sales.lines", kind: "read", permission: ["sale.view_own"],
    description: "Item lines of sales bills (one row per item sold), with the same filters as sales.list.",
    input: z.object({ search, contact_id: id.optional(), from: DAY.optional(), to: DAY.optional(), page }),
    run: async (s, q) => redactFor(s, "sale", paged(await L.saleLinesPage({ search: q.search, contactId: q.contact_id, from: q.from, to: q.to }, q.page), q.page)),
  }),
  entry({
    name: "purchases.list", kind: "read", permission: ["purchase.view_all"],
    description: "Purchase bills from suppliers, newest first.",
    input: z.object({ search, status: z.string().max(20).optional().describe("ordered, pending, received, cancelled"), payment: z.enum(["paid", "partial", "due"]).optional(),
      contact_id: id.optional().describe("Only this supplier"), from: DAY.optional(), to: DAY.optional(), page }),
    run: async (s, q) => paged(await L.purchasesPage({ search: q.search, status: q.status, payment: q.payment, contactId: q.contact_id, from: q.from, to: q.to }, q.page), q.page),
  }),
  entry({
    name: "purchases.lines", kind: "read", permission: ["purchase.view_all"],
    description: "Item lines of purchase bills.",
    input: z.object({ search, contact_id: id.optional(), from: DAY.optional(), to: DAY.optional(), page }),
    run: async (s, q) => paged(await L.purchaseLinesPage({ search: q.search, contactId: q.contact_id, from: q.from, to: q.to }, q.page), q.page),
  }),
  entry({
    name: "contacts.list", kind: "read", permission: ["contact.customer.view_all", "contact.supplier.view_all"],
    description: "Customers or suppliers with their balance. `due` narrows to those who owe / are owed money.",
    input: z.object({ kind: z.enum(["customer", "supplier"]), search, status: z.enum(["active", "inactive", "all"]).optional(), due: z.enum(["any", "due", "overdue", "credit", "none"]).optional(), page }),
    run: async (s, q) => paged(await L.contactsPage({ kind: q.kind, search: q.search, status: q.status, due: q.due }, q.page), q.page),
  }),
  entry({
    name: "contacts.ledger", kind: "read", permission: ["contact.view_ledger"],
    description: `One customer's or supplier's account: bills, payments and returns with the running balance, ${PAGE_SIZE} entries a page. Page 1 is the latest entries and higher pages go back in time; within a page rows run oldest first. opening, closing, debit and credit are the whole period's. A contact that is both a customer and a supplier has two accounts: \`side\` picks one (default customer).`,
    input: z.object({ contact_id: id, side: z.enum(["customer", "supplier"]).optional().describe("Only for a contact that is both"), from: DAY.optional(), to: DAY.optional(), page }),
    run: async (s, q) => {
      const c = await getContact(s, q.contact_id); // business-scoped: another business's id is simply not found
      if (!c) return { error: "No such customer or supplier. Find it with search first." };
      const kind = c.kind === "supplier" ? "supplier" : c.kind === "customer" ? "customer" : q.side ?? "customer";
      if (!can(s, `contact.${kind}.view_all`)) return { error: `Your role lacks contact.${kind}.view_all; an admin can grant it in Settings › Roles.` };
      const l = await contactLedger(await getDb(), c.id, kind, { from: q.from, to: q.to, page: { page: q.page, size: PAGE_SIZE } });
      const more = q.page * PAGE_SIZE < l.total;
      return { contact: { id: c.id, name: c.displayName, side: kind }, from: q.from ?? null, to: q.to ?? null, opening: l.opening, closing: l.closing, debit: l.debit, credit: l.credit,
        page: q.page, per_page: PAGE_SIZE, total: l.total, rows: l.rows, ...(more ? { next_page: q.page + 1 } : {}) };
    },
  }),
  entry({
    name: "products.list", kind: "read", permission: ["product.view"],
    description: "Products and services with prices.",
    input: z.object({ search, status: z.enum(["active", "inactive", "all"]).optional(), category_id: id.optional(), page }),
    run: async (s, q) => redactFor(s, "product", paged(await L.productsPage({ search: q.search, status: q.status, categoryId: q.category_id }, q.page), q.page)),
  }),
  entry({
    name: "stock.list", kind: "read", permission: ["stock.view"],
    description: "Stock on hand per product. filter: low = at or below the alert level, out = none left.",
    input: z.object({ search, filter: z.enum(["all", "low", "out", "instock"]).optional(), location_id: id.optional(), category_id: id.optional(), page }),
    run: async (s, q) => redactFor(s, "stock", paged(await L.stockPage({ search: q.search, filter: q.filter, locationId: q.location_id ?? null, categoryId: q.category_id }, q.page), q.page)),
  }),
  entry({
    name: "stock.history", kind: "read", permission: ["stock.history"],
    description: "Every stock movement of one product variation (variation_id from fetch on a product).",
    input: z.object({ variation_id: id, location_id: id.optional(), page }),
    run: async (s, q) => paged(await L.stockHistoryPage({ variationId: q.variation_id, locationId: q.location_id ?? null }, q.page), q.page),
  }),
  entry({
    name: "stock.batches", kind: "read", permission: ["stock.batches.view"],
    description: "Stock by batch / lot, with expiry dates. expiring_days narrows to batches expiring within that many days.",
    input: z.object({ search, location_id: id.optional(), expiring_days: z.coerce.number().int().min(1).max(3650).optional(), page }),
    // unit cost only for roles that see purchase prices (the batches screen hides it the same way)
    run: async (s, q) => redactFor(s, "stock", paged(await L.batchesPage({ search: q.search, locationId: q.location_id ?? null, expiringDays: q.expiring_days ?? null, onlyWithStock: true }, q.page), q.page)),
  }),
  entry({
    name: "stock.adjustments", kind: "read", permission: ["stock.adjust.view"],
    description: "Stock adjustments (damage, loss, corrections), newest first.",
    input: z.object({ search, page }),
    run: async (s, q) => paged(await L.stockDocsPage("stock_adjustment", { search: q.search }, q.page), q.page),
  }),
  entry({
    name: "stock.transfers", kind: "read", permission: ["stock.transfer.view"],
    description: "Stock transfers between locations, newest first.",
    input: z.object({ search, status: z.string().max(20).optional(), page }),
    run: async (s, q) => paged(await L.stockDocsPage("stock_transfer", { search: q.search, status: q.status }, q.page), q.page),
  }),
  entry({
    name: "expenses.list", kind: "read", permission: ["expense.view_own"],
    description: "Expenses, newest first. Staff without expense.view_all see only their own.",
    input: z.object({ search, category_id: id.optional(), from: DAY.optional(), to: DAY.optional(), page }),
    run: async (s, q) => paged(await L.expensesPage({ search: q.search, categoryId: q.category_id ?? null, from: q.from, to: q.to }, q.page), q.page),
  }),
  entry({
    name: "returns.list", kind: "read", permission: ["sale.return.view", "purchase.return.view"],
    description: "Sales returns (customer brought goods back) or purchase returns (goods sent back to a supplier).",
    input: z.object({ type: z.enum(["sale_return", "purchase_return"]), search, from: DAY.optional(), to: DAY.optional(), page }),
    run: async (s, q) => paged(await L.returnsPage(q.type, { search: q.search, from: q.from, to: q.to }, q.page), q.page),
  }),
  entry({
    name: "sales_orders.list", kind: "read", permission: ["sales_order.view_all"],
    description: "Orders taken for later (counter orders, kitchen orders, delivery), newest first.",
    input: z.object({ search, status: z.string().max(20).optional(), page }),
    run: async (s, q) => paged(await L.salesOrdersPage({ search: q.search, status: q.status }, q.page), q.page),
  }),
  entry({
    name: "registers.list", kind: "read", permission: ["cash_register.view_own"],
    description: "Cash register sessions (open / close, counted cash), newest first.",
    input: z.object({ page }),
    run: async (s, q) => paged(await L.registerHistoryPage(q.page), q.page),
  }),
  entry({
    name: "trips.list", kind: "read", module: "lanes", permission: ["lanes.view"],
    description: "Van-sales trips on lanes (rounds): who went, when, what was sold and collected.",
    input: z.object({ lane_id: id.optional(), status: z.string().max(20).optional(), from: DAY.optional(), to: DAY.optional(), page }),
    run: async (s, q) => paged(await L.tripsPage({ laneId: q.lane_id ?? null, status: q.status, from: q.from, to: q.to }, q.page), q.page),
  }),
  entry({
    name: "productions.list", kind: "read", module: "manufacturing", permission: ["manufacturing.production.view_all"],
    description: "Production runs (recipes made into products), newest first. made = batches (entered by someone) or sold (made by itself with a bill, see forBill); both if left out.",
    input: z.object({ search, status: z.string().max(20).optional(), made: z.enum(["batches", "sold"]).optional(), page }),
    run: async (s, q) => paged(await L.productionsPage({ search: q.search, status: q.status, made: q.made }, q.page), q.page),
  }),
  entry({
    name: "commissions.list", kind: "read", module: "commissions", permission: ["commissions.view_own", "commissions.view_all"],
    description: "Staff commission entries. Without commissions.view_all only your own.",
    input: z.object({ from: DAY.optional(), to: DAY.optional(), user_id: id.optional(), page }),
    run: async (s, q) => paged(await L.commissionEntriesPage({ from: q.from, to: q.to, userId: q.user_id ?? null }, q.page), q.page),
  }),
  entry({
    name: "repairs.list", kind: "read", module: "repair", permission: ["repair.view_all", "repair.view_own", "repair.view_assigned_only"],
    description: "Repair jobs (tickets) on one tab. Search by job no., customer, phone or IMEI. Technicians see only jobs assigned to them.",
    input: z.object({ tab: z.enum(REPAIR_TABS).default("open"), search, from: DAY.optional(), to: DAY.optional(), due: z.boolean().optional().describe("Only jobs with money due"), contact_id: id.optional(), page }),
    run: async (s, q) => {
      if (repairScope(s) === "none") return { error: "Your role can't see repair jobs." };
      const r = await listJobs(s, { tab: q.tab, q: q.search, from: q.from, to: q.to, due: q.due, contactId: q.contact_id ?? null, page: q.page, pageSize: PAGE_SIZE });
      return { tab: r.tab, page: r.page, pages: r.pages, counts: r.counts, rows: r.rows, ...(r.page < r.pages ? { next_page: r.page + 1 } : {}) };
    },
  }),
  entry({
    name: "repair_prices.list", kind: "read", module: "repair", permission: ["repair.prices.open"],
    description: "Repair prices: the shop's issues (Display change, Labour…) with their default charge per price group, and the models of one item with their own prices. Give issue to also see what each price group pays now for every model listed.",
    input: z.object({ item: z.string().max(60).optional().describe("Phone, Laptop… (the first one when left out)"), brand: z.string().max(80).optional(), issue: z.string().max(60).optional(), search, page }),
    run: async (s, q) => { try { return await readPricesByName((await getDb()) as never, s, q); } catch (e) { if (e instanceof AppError) return { error: e.message }; throw e; } },
  }),
  entry({
    name: "rentals.list", kind: "read", module: "rental", permission: ["rental.view_all", "rental.view_own"],
    description: "Rentals on one tab (today, out, overdue, upcoming, quotes, settle, closed, cancelled, all).",
    input: z.object({ tab: z.enum(RENTAL_TABS).default("today"), search, page }),
    run: async (s, q) => paged(await rentalsPage({ tab: q.tab, q: q.search ?? "" }, q.page), q.page),
  }),
  entry({
    name: "used_devices.list", kind: "read", module: "used_devices", permission: ["used_devices.view"],
    description: "Second-hand phones bought from customers, on one tab. Search by IMEI, model, seller or buyer.",
    input: z.object({ tab: z.enum(DEVICE_TABS).default("in_stock"), search, page }),
    // buy price and the seller only with used_devices.view_buy_price / view_seller, as on the screen
    run: async (s, q) => redactFor(s, "used_device", paged(await usedDevicesPage({ tab: q.tab, q: q.search ?? "" }, q.page), q.page)),
  }),
  entry({
    name: "prices.list", kind: "read", permission: ["product.edit_prices"],
    description: "Prices of products as on Inventory › Price update: per item its variation id, selling price including tax, purchase price (if the role sees it) and one price per price group. Read it before prices.update.",
    input: z.object({ search, category_id: id.optional(), brand_id: id.optional(), status: z.enum(["active", "inactive", "all"]).optional(), page }),
    run: async (s, q) => { const db = (await getDb()) as never; const [r, groups] = await Promise.all([listPriceRows(db, s, { search: q.search, categoryId: q.category_id, brandId: q.brand_id, status: q.status, page: q.page, pageSize: PAGE_SIZE }), priceGroupsOf(db, s.business!.id)]); return { price_groups: groups, ...paged(r, q.page) }; },
  }),
  entry({
    name: "recipes.list", kind: "read", module: "manufacturing", permission: ["manufacturing.recipe.view"],
    description: "Recipes (what goes into a batch, what comes out, and how to prepare it). product_id = the recipes that make one product. Give recipe_id for one recipe's ingredients, outputs and preparation instructions. kitchen_slip_instructions says whether the shop's kitchen slips (KOT) print them at all; ingredients_out_when_sold whether selling a recipe item takes its ingredients out of stock by itself (if not, a batch has to be entered).",
    input: z.object({ search, product_id: id.optional(), recipe_id: id.optional() }),
    run: async (s, q) => {
      if (!q.recipe_id) return { kitchen_slip_instructions: posOrdersOf(s.business!.settings as Record<string, unknown>).kotInstructions, ingredients_out_when_sold: makesWhenSold(s.business!), rows: await listRecipes(s, { search: q.search, productId: q.product_id }) };
      return (await getRecipe(q.recipe_id, s)) ?? { error: "No such recipe." };
    },
  }),
  entry({
    name: "products.profit", kind: "read", permission: ["product.view_purchase_price", "manufacturing.recipe.view"],
    description: "What one sale of a product earns at today's price and cost (before tax and discounts): its cost, profit and margin, for each size; the same for the products that take their stock from it, and for a product that takes its stock from another one. For a made product also each recipe: cost of a batch, and cost, profit and margin of every product that comes out of it. What was really sold and earned: the sales-profit and production-profit reports.",
    input: z.object({ product_id: id }),
    run: async (s, q) => {
      if (!can(s, "product.view") || !(await getProduct(s, q.product_id))) return { error: "No such product that you can see." };
      const recipes = await productRecipes(s, q.product_id), one = await saleProfit(s, q.product_id);
      if (!one && !recipes.length) return { error: "Your role can't see costs and profit (product.view_purchase_price and report.profit_loss)." };
      return { one_sale: one?.own ?? null, take_their_stock_from_it: one?.others ?? null, recipes };
    },
  }),
  entry({
    name: "production_plans.list", kind: "read", module: "mfg_planning", permission: ["mfg_planning.view"],
    description: "Production plans, newest first.",
    input: z.object({ search, page }),
    run: async (_s, q) => paged(await L.plansPage({ q: q.search }, q.page), q.page),
  }),
  entry({
    name: "repairs.parts_to_order", kind: "read", module: "repair", permission: ["repair.view_all", "repair.view_own", "repair.view_assigned_only"],
    description: "Parts asked for on open repair jobs that haven't arrived, oldest first, and a shopping list by part name.",
    input: z.object({}),
    run: async (s) => openPartRequests((await getDb()) as never, s, 200),
  }),
  entry({
    name: "lanes.list", kind: "read", module: "lanes", permission: ["lanes.view"],
    description: "Lanes (van-sales, delivery and collection rounds) with their stops count and money owed.",
    input: z.object({ search }),
    run: async (s, q) => ({ rows: await listLanes(s, { search: q.search }) }),
  }),
  entry({
    name: "trips.read", kind: "read", module: "lanes", permission: ["lanes.view"],
    description: "One round with its stops (trip_id from trips.list).",
    input: z.object({ trip_id: id }),
    run: async (s, q) => dropSecrets(await getTrip(s, q.trip_id)) ?? { error: "No such round that you can see." },
  }),
  entry({
    name: "feedback.list", kind: "read", module: "feedback", permission: ["feedback.view"],
    description: "Customer feedback: ratings and comments; tab follow_up = unhappy customers still to call back, waiting = asked but not answered.",
    input: z.object({ tab: z.enum(["all", "follow_up", "waiting"]).default("all"), search, stars: z.coerce.number().int().min(1).max(5).optional(), from: DAY.optional(), to: DAY.optional(), page }),
    run: async (s, q) => dropSecrets(await listFeedback((await getDb()) as never, s, cleanFeedbackFilter({ tab: q.tab, q: q.search, stars: q.stars, from: q.from, to: q.to }), q.page)),
  }),
  entry({
    name: "loyalty.balance", kind: "read", module: "loyalty", permission: ["contact.customer.view_all"],
    description: "One customer's loyalty points: balance and the latest entries.",
    input: z.object({ contact_id: id }),
    run: async (s, q) => { const c = await getContact(s, q.contact_id); return c ? loyaltyOverview((await getDb()) as never, s.business!.id, q.contact_id, { tz: s.business!.timeZone }) : { error: "No such customer. Find them with search first." }; },
  }),
  entry({
    name: "journals.list", kind: "read", permission: ["account.journal.view", "account.journal.create"],
    description: "Journal entries of one day.",
    input: z.object({ date: DAY }),
    run: async (_s, q) => ({ rows: await journalEntries(q.date) }),
  }),
  entry({
    name: "journals.accounts", kind: "read", permission: ["account.journal.create", "account.view"],
    description: "Find the accounts (ledgers) a journal can use, by name, with the key journals.create takes.",
    input: z.object({ search }),
    run: async (_s, q) => ({ groups: await searchLedgersAction(q.search ?? "") }),
  }),
  // docs/32 H4 — Staff & HR. Reads only, plus leave and reminders in writes.ts. Approving or paying payroll, final
  // settlements and pay changes are never offered to an assistant.
  entry({
    name: "staff.list", kind: "read", module: "hrm", permission: ["hrm.view"],
    description: "Staff (people in HR): code, designation, department, location, type, status, joining date and how many papers are expired, due or missing. No pay or bank details.",
    input: z.object({ search, status: z.enum(["active", "left", "all"]).default("active"), papers: z.enum(["all", "attention"]).default("all").describe("attention = only people with papers expired, due or missing"), page }),
    run: async (s, q) => { const r = await listStaff(s, { search: q.search, status: q.status, papers: q.papers, page: q.page, pageSize: PAGE_SIZE }); return paged(r, q.page); },
  }),
  entry({
    name: "staff.alerts", kind: "read", module: "hrm", permission: ["hrm.view"],
    description: "What needs action in HR: papers expired or expiring (Iqama, visa, passport, licence…), required papers missing, probation / contract ends and reminders, soonest first.",
    input: z.object({ user_id: id.optional(), horizon: z.coerce.number().int().min(1).max(365).optional().describe("Days ahead to look; default each paper's own reminder lead") }),
    run: async (s, q) => ({ rows: await hrAlerts(await getDb(), s.business!.id, hrToday(s), { userId: q.user_id, horizon: q.horizon }) }),
  }),
  entry({
    name: "leave.requests", kind: "read", module: "hrm", permission: ["hrm.view"],
    description: "Leave requests, waiting ones first: who, leave type, from / to, days, status and who decided.",
    input: z.object({ status: z.enum(["pending", "approved", "rejected", "cancelled"]).optional(), user_id: id.optional(), year: z.coerce.number().int().min(2000).max(2100).optional() }),
    run: async (s, q) => ({ rows: await listLeave(s, { status: q.status ?? null, userId: q.user_id ?? null, year: q.year ?? null, limit: 100 }) }),
  }),
  entry({
    name: "leave.balances", kind: "read", module: "hrm", permission: ["hrm.view"],
    description: "Leave left for everyone still working, every leave type, for a year: given, carried over, taken, waiting, left.",
    input: z.object({ year: z.coerce.number().int().min(2000).max(2100).optional().describe("Default this year") }),
    run: async (s, q) => balancesFor(s, q.year ?? Number(hrToday(s).slice(0, 4))),
  }),
  entry({
    name: "attendance.summary", kind: "read", module: "hrm", permission: ["hrm.view"],
    description: "Per person for a date range: days worked, on days off, absent, half days, paid and unpaid leave, overtime hours. Default this month.",
    input: z.object({ from: DAY.optional(), to: DAY.optional() }),
    run: async (s, q) => {
      const def = REPORTS.find((r) => r.slug === "attendance-summary")!;
      return runReport(s, def, readFilters(s, def, { ...(q.from ? { from: q.from } : {}), ...(q.to ? { to: q.to } : {}) }, []));
    },
  }),
  entry({
    name: "payroll.runs", kind: "read", module: "hrm", permission: ["hrm.payroll.create", "hrm.pay_details"],
    description: "Payroll runs, newest first: period, status (draft / approved / paid), people, gross, net and salary still owed. For each person's lines use run_report payroll-register.",
    input: z.object({ status: z.enum(["draft", "approved", "paid", "cancelled"]).optional(), page }),
    run: async (s, q) => listRuns(s, { status: q.status ?? null, page: q.page }),
  }),
  entry({
    name: "my_hr.read", kind: "read", module: "hrm", permission: ["hrm.self"],
    description: "The signed-in person's own HR: payslips (last 12), papers and expiry, leave left and requests, this month's attendance, salary advance. Only their own — never anyone else's.",
    input: z.object({}),
    run: async (s) => myHr(s),
  }),
  // Saudi Arabia — ZATCA e-invoicing status, read only: the same figures as Settings › ZATCA (Monitor, Bills). ZATCA has
  // no "look up a bill" API; what it answered when each bill was sent is stored, and that is what these return.
  entry({
    name: "zatca.status", kind: "read", when: saudiOnly, permission: ["zatca.view"],
    description: "ZATCA e-invoicing at a glance: each device (shop, environment live / simulation / test, health, certificate expiry, bills waiting or rejected, last accepted send), counts of bills signed / reported / cleared / with warnings / waiting / rejected for the period, B2C bills close to the 24-hour limit, the send queue, and what needs action now. Default period today.",
    input: z.object({ from: DAY.optional(), to: DAY.optional() }),
    run: async (s, q) => {
      const b = s.business!, tz = b.timeZone || "Asia/Riyadh";
      const today = new Date().toLocaleDateString("en-CA", { timeZone: tz });
      const range = { from: q.from ?? (q.to ? "" : today), to: q.to ?? (q.from ? "" : today) };
      const [stats, devices, deadline, queue] = await Promise.all([zatcaStats(b.id, range, tz), zatcaDevices(b.id, range, tz), zatcaDeadline(b.id), zatcaQueueHealth(b.id)]);
      const alerts = await zatcaAlerts(b.id, b.settings, devices, queue);
      return {
        period: range, bills: stats, deadline, queue,
        needs_action: alerts.map((a) => a.text),
        devices: devices.map((d) => ({ device: d.common_name, shop: d.shop ?? "Whole business", environment: ENV_WORD[d.env] ?? d.env, status: d.status, health: d.health,
          counter: d.icv, certificate_until: d.cert_expires_at, certificate_days_left: d.certDays, bills_in_period: d.in_range, waiting: d.waiting, rejected: d.rejected,
          warnings_in_period: d.warnings, last_bill: d.last_doc_no, last_bill_at: d.last_bill_at, last_accepted_at: d.last_ok_at,
          ...(d.down_since ? { failing_since: d.down_since, failing_http: d.down_http, failing_message: d.down_msg } : {}) })),
      };
    },
  }),
  entry({
    name: "zatca.bills", kind: "read", when: saudiOnly, permission: ["zatca.view"],
    description: "Bills signed for ZATCA, newest first, with ZATCA's status and its error / warning messages. status: waiting (not sent yet), accepted, warning (accepted with warnings), rejected (not a valid tax invoice — fix and sign again), b2b_waiting (B2B not cleared yet: don't hand it to the buyer), not_signed (should have been signed and wasn't). Search finds a bill number, customer or UUID.",
    input: z.object({ status: z.enum(BILL_TABS).default("all"), search, from: DAY.optional().describe("Bill date from"), to: DAY.optional(), kind: z.enum(["standard", "simplified"]).optional().describe("standard = B2B, simplified = B2C"),
      type: z.enum(["invoice", "credit", "debit", "advance"]).optional(), page }),
    run: async (s, q) => {
      const b = s.business!;
      const f = { status: q.status, q: q.search ?? "", from: q.from ?? "", to: q.to ?? "", loc: null, unit: null, kind: q.kind ?? "", type: q.type ?? "" } as const;
      const r = await listZatcaBills(b.id, b.timeZone || "Asia/Riyadh", f, q.page);
      return paged({ total: r.total, rows: r.rows.map(billRowView).map(({ sale_id: _s, bill_href: _h, ...x }) => ({ ...x, status_label: STATUS_WORD[x.status] ?? x.status })) }, q.page);
    },
  }),
  entry({
    name: "zatca.bill", kind: "read", when: saudiOnly, permission: ["zatca.view"],
    description: "One bill's ZATCA record: status, device and counter, UUID, hashes, when it was sent and how many tries, ZATCA's messages with what to do about each, and the history of signings and sends. Give document_id (from zatca.bills) or bill_no.",
    input: z.object({ document_id: id.optional(), bill_no: z.string().trim().min(1).max(40).optional() }),
    run: async (s, q) => {
      const b = s.business!;
      let docId = q.document_id;
      if (!docId && q.bill_no) {
        const r = await listZatcaBills(b.id, b.timeZone || "Asia/Riyadh", { status: "all", q: q.bill_no, from: "", to: "", loc: null, unit: null, kind: "", type: "" }, 1);
        docId = r.rows.find((x) => x.doc_no?.toLowerCase() === q.bill_no!.toLowerCase())?.document_id;
      }
      if (!docId) return { error: "Give document_id or bill_no of a bill signed for ZATCA (find it with zatca.bills)." };
      try {
        const d = await zatcaBillDetail(b.id, docId);
        return { document_id: d.documentId, bill_no: d.docNo, kind: d.kind === "standard" ? "B2B (standard)" : "B2C (simplified)", document: d.docType, status: d.status, status_label: STATUS_WORD[d.status] ?? d.status,
          device: d.unit, environment: ENV_WORD[d.env] ?? d.env, counter: d.icv, uuid: d.uuid, invoice_hash: d.hash, previous_hash: d.pih,
          signed_at: d.createdAt, sent_at: d.submittedAt, tries: d.attempts, http: d.http, cleared_by_zatca: d.hasCleared, messages: d.messages, history: d.history };
      } catch (e) {
        if (e instanceof AppError) return { error: e.message };
        throw e;
      }
    },
  }),
  OPTIONS_ENTRY,
  ...PREVIEWS,
  ...WRITES,
];

const DANGEROUS = new Set(PERMISSIONS.filter((p) => p.dangerous).map((p) => p.key));
/** True when an entry may never be offered to an assistant (a test runs this over the whole catalog). */
export const isForbiddenEntry = (e: CatalogEntry) => e.permission.length === 0 || e.permission.some((p) => DANGEROUS.has(p));

export function catalogEntry(name: string): CatalogEntry | null {
  const e = CATALOG.find((x) => x.name === name);
  return e && !isForbiddenEntry(e) ? e : null;
}

export type Access = "read" | "write";

/**
 * May this user, on this connection, run this entry? null = yes, else the reason in words the model can pass on.
 * Order: module, connection access, permission.
 */
export function gate(session: Session, access: Access, e: Pick<CatalogEntry, "kind" | "module" | "permission" | "when">): string | null {
  if (e.module && !session.business?.enabledModules?.[e.module]) return `The ${e.module.replace(/_/g, " ")} module is switched off for this business.`;
  const off = e.when?.(session);
  if (off) return off;
  if (e.kind === "write" && access !== "write") return "This connection is read only. To make changes, reconnect the assistant and choose Read & write.";
  if (!e.permission.some((p) => can(session, p))) {
    return `Your role lacks the permission ${e.permission.join(" or ")}. An admin can grant it in Settings › Roles. Don't look for another way to do this.`;
  }
  return null;
}

/** The entries this user and connection may call — the action tools tools/list shows. */
export const allowedEntries = (session: Session, access: Access) => CATALOG.filter((e) => !isForbiddenEntry(e) && !gate(session, access, e));

/** An entry's tool name: "sales.create" → "sales_create" (tool names allow letters, digits, _ and - only). */
export const toolName = (name: string) => name.replace(/\./g, "_");
/** "sales_orders.create" → "Sales orders: create" */
export const toolTitle = (name: string) => {
  const [m = "", a = ""] = name.split(".");
  const words = (x: string) => x.replace(/_/g, " ");
  return `${words(m).charAt(0).toUpperCase()}${words(m).slice(1)}: ${words(a)}`;
};
/** Action names in a description ("check with rentals.quote first") → the tool names the model can call. */
export const mentionTools = (text: string) => text.replace(/\b[a-z_]+\.[a-z_]+\b/g, (m) => (CATALOG.some((e) => e.name === m) ? toolName(m) : m));
