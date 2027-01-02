/**
 * docs/26 slice 4 — one audit row (`ai_tool_calls`) in plain words for Settings › AI assistants › Activity. Only what a
 * call reached is stored (tool, action / report / record type, what it made, a short refusal) — never its content —
 * so that is all this can say. Pure: the page resolves `result` refs to bill numbers and names.
 */
export type CallRow = { tool: string; target: string | null; isError: boolean; error: string | null; result: string | null; inputHash?: string | null };
export type Kind = "change" | "look" | "refused" | "waiting";
export type Described = { kind: Kind; text: string; detail: string | null };

/** What a change did, by action name (writes.ts). */
const DID: Record<string, string> = {
  "contacts.create": "Added a customer or supplier", "contacts.update": "Changed a customer's or supplier's details",
  "products.create": "Added a product", "products.update": "Changed a product", "products.set_prices": "Changed prices",
  "sales.create": "Made a bill", "sales.add_payment": "Took a payment on a bill", "sales.return": "Took goods back",
  "purchases.create": "Recorded a purchase", "purchases.receive": "Received goods into stock", "purchases.add_payment": "Paid a purchase bill", "purchases.return": "Sent goods back to a supplier",
  "payments.receive": "Took a payment", "payments.pay": "Paid a supplier", "payments.refund": "Gave money back", "payments.voucher": "Posted a money voucher", "wallet.top_up": "Added money to a wallet",
  "expenses.create": "Recorded an expense", "expenses.update": "Changed an expense", "expenses.pay": "Paid an expense",
  "stock.adjust": "Corrected stock", "stock.transfer": "Moved stock between shops", "stock.transfer_send": "Sent a stock transfer", "stock.transfer_receive": "Received a stock transfer",
  "sales_orders.create": "Took an order", "sales_orders.confirm": "Confirmed an order",
  "repairs.create": "Booked in a repair job", "repairs.update": "Changed a repair job", "repairs.set_status": "Moved a repair job on", "repairs.assign": "Gave a repair job to a technician", "repairs.transfer": "Sent repair jobs to another branch",
  "repair_prices.set": "Changed repair prices", "repair_prices.set_issue": "Changed a repair issue",
  "repairs.add_part": "Added a part or labour to a repair job", "repairs.take_advance": "Took an advance on a repair job", "repairs.approve_estimate": "Recorded an approved estimate", "repairs.deliver": "Delivered and billed a repair job", "repairs.claim_warranty": "Recorded a warranty claim on a repair job",
  "rentals.create": "Booked a rental", "rentals.confirm": "Confirmed a rental", "rentals.hand_over": "Handed over a rental", "rentals.extend": "Extended a rental", "rentals.take_back": "Took a rental back", "rentals.settle": "Settled a rental",
  "used_devices.buy": "Bought a used device", "used_devices.update": "Changed a used device's details", "used_devices.pay_seller": "Paid a used device's seller",
  "leave.book": "Booked leave", "leave.decide": "Decided a leave request", "leave.ask": "Asked for leave", "leave.take_back": "Took back a leave request", "reminders.add": "Added an HR reminder",
  "prices.update": "Changed many prices", "sales.price_credit": "Took money off a bill", "sales.debit_note": "Charged more on a bill", "wallet.withdraw": "Gave wallet money back", "journals.create": "Posted a journal",
  "stock.opening": "Entered opening stock", "serials.add": "Added serial numbers", "scales.send": "Sent prices to the scales", "sales_orders.deliver": "Handed over an order", "kitchen.mark_served": "Marked an order as served",
  "productions.create": "Made a production batch", "recipes.create": "Wrote a recipe", "recipes.update": "Changed a recipe", "trips.start": "Started a round", "trips.mark_stop": "Marked a stop on a round", "trips.end": "Ended a round",
  "loyalty.adjust": "Changed loyalty points", "feedback.follow_up": "Noted a feedback call back",
  "repairs.change_line": "Changed a line on a repair job", "repairs.set_discount": "Set a repair discount", "repairs.request_part": "Asked for a repair part", "repairs.set_part_status": "Moved a requested part on",
  "repairs.start_timer": "Started a repair timer", "repairs.stop_timer": "Stopped a repair timer", "repairs.batch_status": "Moved a batch of repair jobs on", "repairs.batch_deliver": "Delivered a batch of repair jobs",
  "rentals.take_money": "Took money on a rental", "rentals.add_item": "Added an item to a rental", "rentals.add_addon": "Added an add-on to a rental", "rentals.bill_so_far": "Billed a rental so far",
  "used_devices.set_listed": "Changed whether a used device is on sale", "used_devices.add_cost": "Added a used device's repair cost", "attendance.clock": "Clocked in or out", "attendance.mark_day": "Marked attendance",
};
/** "sales.list" → "sales"; "used_devices.list" → "used phones". */
const AREA: Record<string, string> = { sales_orders: "orders", used_devices: "used devices", stock: "stock", contacts: "customers and suppliers", registers: "cash registers", staff: "staff", my_hr: "my HR", payroll: "payroll runs", options: "pick lists" };
const area = (name: string) => { const a = name.split(".")[0]!; return AREA[a] ?? a.replace(/_/g, " "); };
const TYPE: Record<string, string> = { customer: "customer", supplier: "supplier", product: "product", sale: "bill", purchase: "purchase", expense: "expense", sales_order: "order", repair: "repair job", rental: "rental", used_device: "used device" };

const lower = (s: string) => s.charAt(0).toLowerCase() + s.slice(1);

export function describeCall(r: CallRow, reportTitle: (key: string) => string | null = () => null): Described {
  const t = r.target ?? "";
  if (r.isError) {
    const why = r.error ?? "";
    // a change without confirmed: true (tools.ts) — nothing ran, the assistant was told to ask the user first
    if (/was NOT run/.test(why)) return { kind: "waiting", text: DID[t] ? `Tried: ${lower(DID[t])}` : `Tried ${t}`, detail: "Not confirmed by you yet — nothing changed" };
    if (/^Not run again/.test(why)) return { kind: "refused", text: `Tried the same ${t} again`, detail: "Already done a few minutes before — not made twice" };
    const what = r.tool === "call_action" ? (DID[t] ? `Tried: ${lower(DID[t])}` : `Tried ${t || "an action"}`) : r.tool === "run_report" ? `Tried the report ${reportTitle(t.replace(/^report:/, "")) ?? t.replace(/^report:/, "")}` : `Tried ${r.tool.replace(/_/g, " ")}`;
    return { kind: "refused", text: what, detail: why.slice(0, 160) || null };
  }
  switch (r.tool) {
    // every action tool (sales_list, contacts_create …) is logged as call_action + the action's name (tools.ts)
    case "call_action":
      if (DID[t]) return { kind: "change", text: DID[t], detail: t };
      if (t === "options.list") return { kind: "look", text: "Read a pick list", detail: t };
      if (/\.(quote|extend_preview|take_back_preview)$/.test(t)) return { kind: "look", text: "Priced a rental change", detail: t };
      return { kind: "look", text: `Listed ${area(t)}`, detail: t };
    case "run_report": { const k = t.replace(/^report:/, ""); return { kind: "look", text: `Ran the report ${reportTitle(k) ?? k}`, detail: "run_report" }; }
    case "search": return { kind: "look", text: t && t !== "all" ? `Searched ${t.split(",").map((x) => TYPE[x] ?? x).join(", ")}` : "Searched", detail: "search" };
    case "fetch": return { kind: "look", text: `Looked up a ${TYPE[t] ?? (t || "record")}`, detail: "fetch" };
    case "get_current_user": return { kind: "look", text: "Checked who it works as", detail: null };
    // rows from before each action was its own tool
    case "list_actions": case "describe_action": return { kind: "look", text: "Looked at what it may do", detail: r.tool };
    case "review_change": return { kind: "look", text: DID[t] ? `Showed a form to check: ${lower(DID[t])}` : "Showed a form to check", detail: "Nothing changed until Save is pressed" };
    case "how_to": return { kind: "look", text: "Looked up how to do something", detail: null };
    case "get_help": return { kind: "look", text: "Read how to use the connector", detail: null };
    default: return { kind: "look", text: r.tool.replace(/_/g, " "), detail: null };
  }
}

/** Where a result ref opens in the app: `sale:40` → /sales/40. */
const PATHS: Record<string, (id: number) => string> = {
  contact: (n) => `/contacts/${n}`, product: (n) => `/products/${n}`, sale: (n) => `/sales/${n}`, purchase: (n) => `/purchases/${n}`, expense: (n) => `/expenses/${n}`,
  sales_order: (n) => `/sales/orders/${n}`, stock_adjustment: (n) => `/inventory/adjustments/${n}`, stock_transfer: (n) => `/inventory/transfers/${n}`,
  repair: (n) => `/repairs/${n}`, rental: (n) => `/rentals/${n}`, used_device: (n) => `/used-devices/${n}`,
  sale_return: () => "/sales/returns", purchase_return: () => "/purchases/returns",
};
export function refLink(ref: string | null): { type: string; id: number; href: string | null } | null {
  const m = /^([a-z_]+):(\d+)$/.exec(ref ?? "");
  if (!m) return null;
  const id = Number(m[2]);
  return { type: m[1]!, id, href: PATHS[m[1]!]?.(id) ?? null };
}

/** Every action that changes data (kept equal to the write entries in writes.ts by tests/mcp-activity.test.ts). */
export const CHANGE_ACTIONS = Object.keys(DID);
