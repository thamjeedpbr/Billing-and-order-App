import "server-only";
import { can, type Session } from "@/lib/auth/session";
import { OPTIONAL_MODULES } from "@/lib/auth/permissions";
import { moduleOfPermission } from "@/lib/modules/registry";
import { enabledModules } from "@/lib/auth/modules";

/**
 * docs/26 slice 6 — "how do I …?" An assistant that has no guide makes one up, with buttons that don't exist. These are
 * the app's own steps, in the words on the screens; a test checks that every link, permission and tool here is real.
 * When a screen's button changes, change it here too.
 */
export type Guide = {
  title: string;
  /** Other words people use for it. */
  also: string;
  path: string;
  /** Any one of these opens the screen; none = everyone. */
  perm?: string[];
  steps: string[];
  /** The connector's tool that does the same (catalog name). */
  tool?: string;
  video?: string;
};

const g = (title: string, also: string, path: string, perm: string | null, steps: string[], tool?: string, video?: string): Guide =>
  ({ title, also, path, perm: perm?.split("|"), steps, tool, video: video ? `https://youtu.be/${video}` : undefined });

export const GUIDES: Guide[] = [
  // Selling
  g("Make a sales bill", "invoice sell new sale create bill customer", "/sales/new", "sale.create", ["Open Actions › New bill (F2).", "Choose the customer with Change, or leave it as a walk-in.", "Type an item name or scan its barcode and press Enter. Set the quantity.", "Choose Paid now, Pay later or Part now.", "Press Save and print (Ctrl+S)."], "sales.create", "fpLMjPTpXes"),
  g("Make a credit bill (pay later)", "udhaar due unpaid sell on credit", "/sales/new", "sale.create", ["Open Actions › New bill (F2).", "Choose the customer: a walk-in can't buy on credit.", "Add the items.", "Choose Pay later, or Part now and enter what they pay today.", "Press Save and print. The rest shows as money the customer owes."], "sales.create", "epJuyzdHYNU"),
  g("Sell at the counter (POS)", "pos till counter checkout scan tap simple classic", "/pos", "pos.access", ["Open Sell (POS) (F4).", "If asked, open the cash register with the cash in the drawer.", "Tap or scan the items.", "Press Bill (PAY on the Simple screen), choose how they pay, and finish."], undefined, "Lvb9v1h3bII"),
  g("Take an order on the POS and take the money later", "order without payment restaurant cafe token kitchen pay later estimate bill first eat", "/pos", "pos.access", ["First an owner or manager switches it on once: Settings › POS settings, choose ORDER and PAY or ORDER only, and press Save.", "On the POS tap the items and press ORDER. The order gets a token, and the order bill prints if that is switched on.", "The order waits in ORDERS: orange is being prepared, red is ready and not paid, green is ready and paid.", "Press READY when it is made. Press PAY when the customer pays; PAY goes away once it is paid.", "Press COMPLETED when the customer has it. It leaves the list.", "Items sold by their IMEI, or from a batch you picked, are always paid at once."], undefined),
  g("Print an order bill (estimate), a payment QR or a kitchen slip with each order", "estimate heading kot kitchen order ticket qr upi scan and pay print order bill settings", "/settings/pos", "settings.business", ["Open Settings › POS settings.", "Under ORDER button choose ORDER and PAY, or ORDER only.", "Switch on Print an order bill and type its heading, such as Estimate or Order bill.", "In India, switch on QR code to pay: the customer scans it and pays the amount on the order bill. It uses the shop's UPI ID.", "Under Kitchen slip (KOT) choose No slip, On the kitchen's own printer, or On this counter's printer, after the order bill.", "Under Print the bill after payment choose Always, Ask each time or Never. Press Save."], undefined),
  g("Choose when the Weigh button shows", "weight scale kg weigh button hide orders", "/settings/pos", "settings.business", ["Open Settings › POS settings.", "Under WEIGH button on orders choose Only for items sold by weight, For every kitchen order, or Never, and press Save.", "An item is sold by weight when By weight is chosen on the product (Products › the product › Edit)."], undefined),
  g("See the bills made on the POS, and correct one", "sales history pos past bills change payment cash to bank upi refund edit reprint", "/pos", "sale.view_all|sale.view_own", ["Open Sell (POS) and press SALES (Sales at the top of the Classic screen). The latest bill is first.", "Choose Today, Yesterday or Dates, search by bill number, token or customer, or pick a way of paying.", "Tap a bill. Print again prints it.", "Change payment moves the money to another way of paying or account, such as cash to bank.", "Edit opens the bill to change it. Bills made from an order or sent to the kitchen can't be edited: return the items and bill again.", "Return / refund takes goods back and gives the money back."], undefined),
  g("Make everyone open the cash register before billing", "must open register first opening cash cash in hand shift closing report compulsory", "/settings/pos", "settings.business", ["Open Settings › POS settings, switch on Open the cash register before billing and press Save.", "The POS then takes no order and no money until the cashier opens the register. The panel opens by itself.", "For the cash in the drawer, press Use the balance of Cash in hand, or type what was counted. This moves no money.", "At the end close the register on the POS. The report shows what was sold between opening and closing.", "Signing out with the register open, or coming back the next day, asks to close it."], undefined),
  g("Set the time the shop's day starts", "day start time night shop past midnight 4 am today report overnight", "/settings/pos", "settings.business", ["Open Settings › POS settings.", "Under The day starts at choose the hour, such as 4:00 am, and press Save. 12 midnight is the calendar day.", "A bill made at 1:30 am then counts in the day before, on the POS, the dashboard, the sales, payment and expense reports and the daily money report. Kitchen tokens restart at that hour too.", "The date printed on a bill, bill numbers, tax returns and the account books keep the calendar date.", "It can't be changed while a day in the Daily money report is counted and not finished."], undefined),
  g("Take back sold goods (sales return)", "refund return items customer credit note exchange", "/sales", "sale.return.create", ["Open Sales › Sales bills and open the bill.", "Press Return items.", "Enter how many of each item came back, and whether they go back into stock.", "Choose to refund the money now or keep it as the customer's credit.", "Press Post return."], "sales.return", "_UKYiVwaaXY"),
  g("Make a sales order for later", "delivery order booking kitchen pre-order", "/sales/new?order=1", "sales_order.create", ["Open Actions › Sales order.", "Choose the customer and add the items.", "Set when it is needed and save. It shows in Sales › Sales orders."], "sales_orders.create"),
  g("Open or close the cash register", "shift drawer day end closing cash count", "/register", "cash_register.view_own", ["Open Sales › Cash register.", "To start: enter the cash in the drawer and press Open register. On the POS, one tap fills in the balance of Cash in hand.", "To finish: count the cash, enter it and press Close register. The screen shows any difference."], undefined, "kqZnHL9trMc"),
  // Money
  g("Receive money from a customer", "collect payment due receipt customer paid balance", "/money/receive", "payment.create", ["Open Actions › Receive payment.", "Choose the customer. What they owe is shown.", "Enter the amount and how they paid.", "Press Record payment. The oldest bills are settled first."], "payments.receive", "MBhq0AUyDO0"),
  g("Pay a supplier", "make payment supplier due vendor", "/money/pay", "payment.create", ["Open Actions › Make payment.", "Choose the supplier. What you owe is shown.", "Enter the amount and the account it is paid from.", "Press Record payment."], "payments.pay", "Qv3U_T0rbjc"),
  g("Add an expense", "rent salary fuel spending cost bill paid", "/expenses/new", "expense.create", ["Open Actions › Add expense.", "Choose the category and enter the amount.", "Say whether it is paid now and from which account, or still owed.", "Press Save expense."], "expenses.create", "oOA__7PEQ_4"),
  g("Start or close the day (daily money report)", "daily money report day close open cash count verify branch statement", "/reports/daily-money", "account.day_count", ["Open Actions › Start or close the day.", "In the morning press Start the day and enter the cash in the drawer.", "In the evening close the cash registers, press Close the day and enter what you counted and what the UPI app or card machine shows.", "A manager opens the same day and presses Verify."]),
  g("Transfer money between accounts or branches", "transfer cash to bank deposit move money self transfer branch adjustment profit share owner partner", "/money/transfer", "account.transfer", ["Open Actions › Transfer money.", "Choose the reason: self transfer, to another branch, master account, adjustment or profit sharing.", "Choose the accounts and enter the amount.", "Press Transfer. Money sent to another branch arrives when that branch opens the same screen and presses Confirm."]),
  g("Post a journal between accounts", "journal entry contra debit credit", "/money?tab=journal", "account.journal.create", ["Open Actions › Journal entry.", "Choose the accounts and enter the amounts: the two sides must be equal.", "Save it."], "journals.create"),
  // Buying
  g("Buy stock (purchase)", "purchase bill supplier goods in stock in receive", "/purchases/new", "purchase.create", ["Open Actions › Buy stock.", "Choose the supplier.", "Add the items with quantity and buying price.", "Choose whether it is paid now or later.", "Press Save purchase."], "purchases.create", "mMQ7Ln4gtBc"),
  g("Return goods to a supplier", "purchase return send back debit", "/purchases", "purchase.return.create", ["Open Purchases › Purchases and open the purchase.", "Choose to return items.", "Enter how many go back.", "Press Post return."], "purchases.return", "MsQypcnWGpU"),
  // Products and stock
  g("Add a product", "new item create product sku barcode", "/products/new", "product.create", ["Open Actions › Add product.", "Enter the name, the selling price and the tax.", "Add a barcode, category or buying price if you have them.", "Save the product."], "products.create"),
  g("Edit a product", "change item details name tax category", "/products", "product.update", ["Open Inventory › Products and search for the item.", "Press the pencil beside it.", "Change what you need and save."], "products.update", "zU-8MJ_uSSU"),
  g("Change one price", "selling price single item mrp", "/products", "product.edit_prices", ["Open Inventory › Price update.", "Search for the item.", "Type the new price.", "Press Save changes."], "prices.update", "roqAiDDfAew"),
  g("Change many prices together", "bulk price update increase percent all prices", "/inventory/prices", "product.edit_prices", ["Open Inventory › Price update.", "Filter to the items you want.", "Type the new prices in the list.", "Press Save changes."], "prices.update", "HwJoi8XHhP0"),
  g("Update prices with Excel", "import price file spreadsheet csv", "/inventory/prices", "product.edit_prices", ["Open Inventory › Price update and choose Update prices with Excel.", "Download the file and change the prices in it.", "Choose the file, check what it found, then press Update."], undefined, "3EElMTOG8_4"),
  g("Check stock", "how many left quantity available low stock", "/inventory/stock", "stock.view", ["Open Inventory › Stock.", "Search for the item, or filter by location.", "Open an item to see what came in and went out."], "stock.list", "r700euVP21U"),
  g("Correct stock (adjustment)", "damage wastage loss count wrong stock", "/inventory/adjustments/new", "stock.adjust.create", ["Open Actions › Stock adjustment.", "Choose the location and the reason.", "Add the items and the quantity to add or take off.", "Press Post adjustment."], "stock.adjust", "EY3CFBG_eHw"),
  g("Enter opening stock", "starting stock first time existing stock", "/inventory/stock", "stock.opening.create", ["Open Inventory › Stock and choose Opening stock.", "Add each item with the quantity you have and its cost.", "Press Post opening stock."], "stock.opening", "ahjW8wHJ00g"),
  g("Move stock to another shop (transfer)", "stock transfer branch location send receive", "/inventory/transfers/new", "stock.transfer.create", ["Open Actions › Stock transfer.", "Choose From and To, and add the items.", "Press Send transfer.", "The other shop opens it in Inventory › Transfers, counts the goods and presses Confirm receipt."], "stock.transfer"),
  // People
  g("Add a customer or supplier", "new contact party create customer vendor", "/contacts/new?kind=customer", "contact.customer.create|contact.supplier.create", ["Open Actions › Add customer (or Add supplier).", "Enter the name and mobile. The rest can wait.", "Press Save customer (or Save supplier)."], "contacts.create", "Nvnafteji64"),
  g("Import contacts from Excel", "upload customers csv file import suppliers", "/contacts/import", "contact.import", ["Open Actions › Import contacts.", "Choose your Excel or CSV file.", "Check the rows it read, then import them."]),
  // Repair
  g("Add a repair job", "repair new job card device intake mobile phone service book in", "/repairs/new", "repair.create", ["Open Repair › New repair job.", "Choose the customer or add a new one.", "Enter the item: brand, model, IMEI or serial, and what's wrong.", "Set the price, the technician (Assign to) and the promised date.", "For more than one item press Add item.", "Take an advance if they pay one, then press Create job, or Create & print for the job card."], "repairs.create"),
  g("Change a repair's status or technician", "assign repair status waiting ready technician", "/repairs", "repair.change_status|repair.assign_technician", ["Open Repair › Repair jobs and open the job.", "Choose the new status, or press Edit to change the technician.", "Technicians can also move jobs on Repair › Technician board."], "repairs.set_status"),
  g("Add parts or labour to a repair", "repair spare part labour charge outside part", "/repairs", "repair.add_parts", ["Open the job from Repair › Repair jobs.", "Press + Part for a part from stock, + Outside part for one bought outside, or + Labour.", "Enter the quantity and price and save."], "repairs.add_part"),
  g("Deliver a repair and bill it", "repair hand back finish ready pay delivered", "/repairs", "repair.deliver", ["Open the job from Repair › Repair jobs.", "Check the parts, labour and discount.", "Press Deliver.", "Enter what the customer pays, then press Deliver & bill, or Deliver & print."], "repairs.deliver"),
  g("Claim warranty on a repair", "repair warranty claim customer came back complaint again history claimed", "/repairs", "repair.reopen", ["Open Repair › Repair jobs and open the delivered job. Its warranty must have been running on the day of the claim.", "Press Claim warranty. It shows if and when the warranty was claimed before.", "Enter the date and what is wrong now.", "Choose Fixed now and write what was done, or Keep it for repair to make a new warranty job linked to this one.", "Save it. The warranty can be claimed again each time the customer comes back.", "All claims are on the job and in the Warranty claims report, under Claim history. To take back a claim made by mistake, press Remove beside it on the job."], "repairs.claim_warranty"),
  g("Transfer repair jobs to another branch", "send move repair jobs other shop location", "/repairs", "repair.transfer", ["Open Repair › Repair jobs and tick the jobs.", "Press Transfer to another branch.", "Choose the branch, add a note if you want, and press Transfer.", "For one job, use the ··· menu on its row or Transfer on the job."], "repairs.transfer"),
  g("Set repair prices", "repair price list issue screen battery default charge models", "/repairs/prices", "repair.prices.open", ["Open Repair › Repair prices and choose the item and brand.", "Type the price for each model and problem. Excel fills many at once.", "Use + Add model for a missing model, and Issues & default charges for prices that fit every model.", "Press Save changes."], "repair_prices.set"),
  // Rental and used devices
  g("Rent something out", "rental booking new rent hire", "/rentals/new", "rental.create", ["Open Rental › New rental.", "Choose the customer, the fleet location, and the start and end.", "Add the items to rent and any delivery charge.", "Press Confirm to book it, or Save as quote.", "When they collect it, open the rental and press Hand over."], "rentals.create"),
  g("Take a rental back and settle it", "rental return deposit refund late damage settle", "/rentals", "rental.take_back", ["Open Rental › Rentals and open the rental.", "Press Take back, and enter what came back and anything damaged or lost.", "Press Bill & settle. The deposit is taken off, and the rest is collected or refunded."], "rentals.take_back"),
  g("Extend a rental", "longer rental new end date more days", "/rentals", "rental.extend", ["Open the rental from Rental › Rentals.", "Press Extend, choose the new end and check the extra charge.", "Press Extend again to save."], "rentals.extend"),
  g("Buy a used device", "second hand phone old mobile purchase seller kyc", "/used-devices/buy", "used_devices.buy", ["Open Used devices › Buy a device.", "Enter the seller's mobile and name, and take a photo of their ID proof.", "Enter the device, its IMEI or serial and its condition.", "Enter the price paid and the asking price.", "Press Save buy."], "used_devices.buy"),
  // Making, lanes, staff
  g("Make a production batch", "manufacturing production job run batch finished goods recipe", "/manufacturing/productions/new", "manufacturing.production.create", ["Open Actions › Production.", "Choose the location and the recipe, and set the Batch multiplier.", "Check the raw materials, what comes out, and the cost.", "Press Finalise to take the materials out and put the goods in, or Save draft."], "productions.create"),
  g("Make a recipe (BOM)", "bill of materials ingredients manufacturing recipe", "/manufacturing/recipes", "manufacturing.recipe.create", ["Open Manufacturing › Recipes (BOM) and press New recipe.", "Name it, add the raw materials that go in and the products that come out.", "Add any production cost.", "Press Save recipe."]),
  g("Start a van round (lane)", "lane trip van sales route round stops", "/lanes", "lanes.trip.start", ["Open Lanes › Lanes. To make a new one press New lane, add the shops and press Create lane.", "Press Start round on the lane.", "Work through the stops: sell, collect money, or skip.", "Press End round when you are back."], "trips.start"),
  g("Add a staff member", "new employee user login staff", "/settings/users/new", "user.create", ["Open Settings › Staff and add a new person.", "Enter their name and mobile.", "Turn on Can sign in to the app for a login, and choose their role and branches.", "Save."]),
  g("Change what a role may do (permissions)", "permission role access allow not allowed refused rights", "/settings/roles", "role.view", ["Open Settings › Roles and open the role, or press New role.", "Tick what the role may do.", "Press Save changes. Only someone allowed to manage roles can do this."]),
  g("Mark attendance", "present absent half day staff attendance clock in", "/staff/attendance", "hrm.view", ["Open Staff & HR › Attendance.", "Press Everyone worked today, then change anyone who was away or worked half.", "Press Save."], "attendance.mark_day"),
  g("Book or approve leave", "holiday leave request vacation sick approve", "/staff/leave", "hrm.view", ["Open Staff & HR › Leave.", "To book leave choose the person, the kind of leave and the dates, then Save.", "To answer a request press Approve or Reject."], "leave.book"),
  g("Ask for my own leave", "my leave holiday request payslip", "/my-hr", "hrm.self", ["Open Staff & HR › My HR.", "Press Ask for leave, choose the kind and the dates, and save.", "You see the answer on the same screen."], "leave.ask"),
  g("Pay salaries (payroll)", "salary payroll wages payslip pay staff", "/staff/payroll", "hrm.payroll.create", ["Open Staff & HR › Payroll and press New payroll run.", "Choose the month and press Work it out. Check each person.", "Press Approve — post the salaries.", "Press Pay all, or Pay beside one person."]),
  // Reports and settings
  g("See reports", "report profit sales tax stock summary", "/reports", "report.*", ["Open Reports › All reports.", "Find the report, then choose the dates and the location."]),
  g("Change business details", "company name address logo gst number business profile", "/settings/business", "settings.business", ["Open Settings › Business profile.", "Change the details and press Save settings."]),
  g("Turn a module on", "enable feature module missing menu repair rental not showing", "/settings/modules", "settings.modules", ["Open Settings › Modules.", "Turn on what you need and press Save modules. Some modules depend on your plan."]),
  g("Change how bills print", "print template bill format receipt thermal a4 paper printer", "/settings/print-templates", "settings.business", ["Open Settings › All settings › Print templates.", "Choose the design for each kind of paper."]),
  g("Connect an AI assistant", "chatgpt claude connector mcp ai assistant connect", "/settings/ai", "ai.connect", ["Open Settings › AI assistants.", "Choose the AI app and copy the connector address into it.", "Sign in when it asks, and choose read only or read & write.", "After new features are released, refresh or reconnect it in the AI app to see them."]),
];

const STOP = new Set("a an the to in on of for and or is are do does did how i my we you can could what where when with this that it from me make want need please app way there have has get use using into some".split(" "));
const stem = (w: string) => (w.length > 4 ? w.replace(/(ies)$/, "y").replace(/(ing|ed|es|s)$/, "") : w.replace(/s$/, ""));
const words = (t: string) => [...new Set(t.toLowerCase().split(/[^a-z0-9]+/).filter((w) => w && !STOP.has(w)).map(stem))];
const INDEX = GUIDES.map((x) => ({ guide: x, title: new Set(words(x.title)), also: new Set(words(x.also)) }));
const rarity = (w: string) => 1 / Math.sqrt(INDEX.filter((x) => x.title.has(w) || x.also.has(w)).length || 1);

/** Guides that fit the question, best first. A guide the person may not use is still told, with who can help. */
export function matchGuides(question: string): Guide[] {
  const asked = words(question);
  const scored = INDEX.map((x) => ({ guide: x.guide, score: asked.reduce((n, w) => n + (x.title.has(w) ? 2 : x.also.has(w) ? 1 : 0) * rarity(w), 0) }))
    .filter((x) => x.score >= 0.5).sort((a, b) => b.score - a.score);
  return scored.filter((x) => x.score >= scored[0]!.score * 0.6).slice(0, 3).map((x) => x.guide);
}

/** Why this person can't open the screen, or null. */
function blocked(session: Session, x: Guide): string | null {
  if (!x.perm || x.perm.some((p) => can(session, p))) return null;
  const part = moduleOfPermission(x.perm[0]!);
  if ((OPTIONAL_MODULES as readonly string[]).includes(part) && !enabledModules(session).includes(part)) return "This part of the app is switched off for this business. An admin can turn it on in Settings › Modules.";
  return "This user's role doesn't allow it. An admin can allow it in Settings › Roles.";
}

export function findGuides(session: Session, question: string, baseUrl: string, canTool: (name: string) => boolean) {
  return matchGuides(question).map((x) => ({
    title: x.title, steps: x.steps, url: baseUrl + x.path,
    ...(x.video ? { video: x.video } : {}),
    not_allowed: blocked(session, x) ?? undefined,
    can_do_it_here: x.tool && canTool(x.tool) ? `Offer to do it for them with ${x.tool.replace(".", "_")}.` : undefined,
  }));
}

export const guideList = (session: Session) => GUIDES.filter((x) => !blocked(session, x)).map((x) => x.title);
