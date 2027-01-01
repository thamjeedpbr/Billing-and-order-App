import { requirePermission, can, canPayDues } from "@/lib/auth/session";
import { dictFor } from "@/lib/i18n/dicts";
import { posCatalog, parkedSales, searchCustomersAction } from "@/lib/services/sales";
import { currentRegister } from "@/lib/services/register";
import { pendingOrders, listKitchenStations } from "@/lib/services/sales-orders";
import type { SP } from "@/components/crud/SimpleCrudPage";
import { getDb, schema as s } from "@/lib/db/client";
import { eq } from "drizzle-orm";
import { PosScreen } from "@/components/pos/PosScreen";
import { liveTopic } from "@/lib/live";
import { EmptyState, LinkButton } from "@/components/ui";
import { saleUiSettings } from "@/lib/sale-settings";
import { cookies, headers } from "next/headers";
import { redirect } from "next/navigation";
import { isPhoneUa, phoneSaleHref } from "@/lib/phone-sale";
import { PhoneToBill } from "@/components/pos/PhoneToBill";
import { POS_UI_COOKIE, type PosUiMode } from "@/components/pos/ui-mode";
import { PREF_COOKIES, resolvePrefs } from "@/components/pos/device-prefs";
import { allowedScreens } from "@/lib/auth/landing";
import { counterPrinters } from "@/lib/services/counter-print";
import { chosenPrinter } from "@/lib/print/counter";
import { dayStartOf, shopDay } from "@/lib/dates";
import { posOrdersOf, registerRequired } from "@/lib/pos-orders";
import { canSeePosSales } from "@/lib/services/pos-sales";
import { agentOptions } from "@/lib/services/commissions";

export default async function PosPage({ searchParams }: { searchParams: SP }) {
  const session = await requirePermission("pos.access");
  const sp = await searchParams;
  // phones sell on New bill, not here (lib/phone-sale.ts)
  const billHref = can(session, "sale.create") ? phoneSaleHref({ get: (k) => (typeof sp[k] === "string" ? sp[k] : null) }) : null;
  if (billHref && isPhoneUa((await headers()).get("user-agent"))) redirect(billHref);
  const preId = Number(sp.customer) || null;
  const initialDraftId = Number(sp.draftId || sp.edit) || null;
  const locationId = session.user.defaultLocationId ?? session.locationIds[0] ?? null;
  if (!locationId) return <EmptyState title="No location assigned" hint="Ask an admin to give your user a default location (Settings → Users)." action={<LinkButton href="/dashboard">Back</LinkButton>} />;
  const db = await getDb();
  const [loc, catalog, parked, pre, reg, pending, stations, topic] = await Promise.all([
    db.query.locations.findFirst({ where: eq(s.locations.id, locationId) }),
    posCatalog(session, locationId),
    parkedSales(session, locationId),
    preId ? db.query.contacts.findFirst({ where: eq(s.contacts.id, preId) }) : Promise.resolve(null),
    currentRegister(session),
    pendingOrders(session, locationId),
    listKitchenStations(session, locationId),
    liveTopic(locationId),
  ]);
  const initialCustomer = pre && pre.businessId === session.business!.id && !pre.isDefault ? (await searchCustomersAction(pre.mobile ?? pre.displayName)).find((c) => c.id === pre.id) ?? null : null;
  const pos = (session.business!.settings as Record<string, Record<string, unknown>> | null)?.pos ?? {};
  // Classic or Simple sell screen (docs/22): fixed by the user's own setting or their role's (Settings › Users / Roles), else the business
  // default, overridden per device by a cookie set under More.
  const jar = await cookies();
  const deviceMode = jar.get(POS_UI_COOKIE)?.value;
  const userMode = session.start.posUiMode;
  const uiMode: PosUiMode = (userMode ?? (deviceMode === "simple" || deviceMode === "classic" ? deviceMode : pos.ui_mode)) === "simple" ? "simple" : "classic";
  // the other screens this user may open from the POS (MORE / Screens), each with a way back here
  // Simple POS: Receive / Pay money / Add expense are big buttons on MORE, so not again in the list
  const moneyButtons: string[] = uiMode === "simple" && can(session, "payment.create") ? ["/money/receive", "/money/pay", "/money?tab=receive", ...(can(session, "expense.create") ? ["/expenses/new"] : [])] : [];
  // …and Make stock is a big button too (can() also checks the Manufacturing module is on)
  const makeStock = can(session, "manufacturing.production.create");
  if (uiMode === "simple" && makeStock) moneyButtons.push("/manufacturing/productions/new");
  const screens = allowedScreens(session, ["/pos", ...moneyButtons]);
  const prefs = resolvePrefs((n) => jar.get(n)?.value, session.user.language, pos.language, uiMode === "simple", pos.print_preview === true);
  const [agents, printers, dict] = await Promise.all([agentOptions(session), counterPrinters(db as never, session, locationId), dictFor(prefs.lang)]);
  const choice = chosenPrinter(jar.get(PREF_COOKIES.printer)?.value, session.business!.id, printers);
  const screen = <PosScreen posOrders={posOrdersOf(session.business!.settings as Record<string, unknown>)} counterPrinter={{ businessId: session.business!.id, printers, chosen: choice.printer, gone: choice.gone }} uiMode={uiMode} uiLocked={!!userMode} screens={screens} agents={agents} prefs={prefs} dict={dict} register={reg ? { id: reg.id, openedAt: reg.openedAt.toISOString(), opening: String(reg.openingAmount), cash: reg.totals.cashNet, sales: reg.totals.sales, openedBy: session.user.firstName, stale: shopDay(reg.openedAt, session.business!.timeZone, dayStartOf(session.business)) < shopDay(new Date(), session.business!.timeZone, dayStartOf(session.business)) } : null} requireRegister={registerRequired(session.business!.settings as Record<string, unknown>)} requireSerial={pos.require_serial === true} initialSerial={typeof sp.imei === "string" && sp.imei ? sp.imei.slice(0, 40) : null} liveTopic={topic} initialCustomer={initialCustomer} initialDraftId={initialDraftId} catalog={catalog} parked={parked} pendingOrders={pending} stations={stations} locationId={locationId} locationName={loc?.name ?? ""} sym={session.business!.currencySymbol} defaultPriceGroupId={null} roundToWhole={pos.round_to_whole === true} defaultBillDiscount={saleUiSettings(session.business!.settings).posBillDiscount}
    can={{ discount: can(session, "pos.discount"), editPrice: can(session, "pos.edit_price"), chooseBatch: can(session, "sale.choose_batch"), credit: can(session, "sale.credit_sale"), park: can(session, "pos.draft") || can(session, "pos.suspend"), changePriceGroup: can(session, "pos.change_price_group"), openRegister: can(session, "cash_register.open"), closeRegister: can(session, "cash_register.close"),
      // More › Receive money / Pay money (counter-money.ts): the same checks the voucher posting makes
      receiveMoney: can(session, "payment.create") && can(session, "payment.pay_contact_due"),
      payMoney: can(session, "payment.create") && (canPayDues(session, "out") || can(session, "expense.create")),
      // Pay money's lists: suppliers, staff (salary / wage / advance), customers given their advance back
      paySupplier: canPayDues(session, "out"), payStaff: can(session, "expense.create"), refund: can(session, "payment.refund"),
      // More › Add expense: a paid expense against a head (counter-money.ts); "+ New" head needs expense.categories.manage
      addExpense: can(session, "payment.create") && can(session, "expense.create"),
      addExpenseHead: can(session, "expense.categories.manage"),
      addCustomer: can(session, "contact.customer.create"),
      purchase: can(session, "purchase.create") && can(session, "purchase.receive"),
      purchasePay: (can(session, "purchase.add_payment") && can(session, "payment.pay_supplier")),
      addSupplier: can(session, "contact.supplier.create"),
      // Buy stock › a scanned barcode no item has → New product from it (QuickProductModal)
      addProduct: can(session, "product.create"),
      attachBill: can(session, "purchase.attach_bill"),
      // More › Make stock (counter-production.ts)
      makeStock,
      confirmWeight: can(session, "kitchen.confirm_from_counter"),
      // ORDERS: the same checks order-flow.ts markReadyTx and sales-orders.ts internalInvoiceFromOrder make
      readyKitchen: can(session, "sales_order.view_all") && (can(session, "kitchen.confirm_from_counter") || can(session, "kitchen.kds.access")),
      readyPlain: can(session, "sales_order.view_all") && can(session, "sales_order.confirm"),
      billEarly: can(session, "sale.finalise_without_kitchen_confirmation"),
      sales: canSeePosSales(session),
      sendOrder: can(session, "sales_order.create"), editOrder: can(session, "sales_order.update"), deliver: can(session, "sales_order.confirm"),
      cancelOrder: can(session, "sales_order.cancel") || can(session, "kitchen.cancel_sent"), cancelSale: can(session, "sale.cancel"), print: can(session, "sale.print") || can(session, "pos.reprint") }} />;
  return billHref ? <PhoneToBill href={billHref}>{screen}</PhoneToBill> : screen;
}
