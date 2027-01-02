/**
 * PrintDoc — the one data contract every print template reads (docs/33-print-templates.md §5). A builder turns a
 * document (lib/print/build/*) into a PrintDoc; a template (components/print/templates/*) only lays it out. Amounts
 * are strings computed with decimal.js by the builder; templates format them with lib/print/format.ts and do no maths.
 * Safe to import from client components (types and pure helpers only).
 */
import type { TaxWords } from "@/lib/tax-system";
import type { PrintLoyalty } from "@/lib/loyalty-config";

/** The document kinds a template can be assigned to (docs/33 §4.1). P0 builds the first two. */
export type DocKind =
  | "sale_invoice" | "pos_bill" | "credit_note" | "debit_note" | "advance_invoice" | "quotation" | "sales_order" | "delivery_note" | "payment_receipt"
  | "purchase_order" | "goods_received" | "purchase_return" | "repair_job_card" | "repair_receipt" | "rental_agreement"
  | "used_buy_slip" | "customer_statement" | "account_statement" | "payslip" | "register_close" | "kot";

export type Paper = "a4" | "thermal";

export type PrintLocale = {
  /** ISO 4217 code of the business currency ("SAR", "INR"…). */
  currency: string;
  symbol: string;
  placement: "before" | "after";
  /** IANA time zone the document's dates print in — the business's. */
  timeZone: string;
};

export type PrintParty = {
  name: string;
  /** a company name different from the contact's display name */
  company?: string | null;
  address?: string | null;
  phone?: string | null;
  email?: string | null;
  /** "GSTIN" / "VAT no." / "TRN" — the business's country's word, never hard-coded */
  taxLabel?: string | null;
  taxNumber?: string | null;
};

export type PrintSeller = PrintParty & {
  logoUrl?: string | null;
  /** branch name when it differs from the business name */
  branch?: string | null;
  /** one line for the thermal header: "Olaya · Riyadh · +966 11 …" */
  thermalLine?: string | null;
};

export type PrintLine = {
  id: number;
  name: string;
  /** the product's Arabic name, printed under the name (Arabic-speaking countries only) */
  nameAr?: string | null;
  /** the product's category, small under the name on receipts (columns.category) */
  category?: string | null;
  note?: string | null;
  sku?: string | null;
  hsn?: string | null;
  /** "Used device · IMEI … · Grade A · margin scheme" */
  usedNote?: string | null;
  /** IMEI / serial numbers of serial-tracked units (none when the used-device note already shows the IMEI) */
  serials?: string | null;
  qty: string;
  unit?: string | null;
  /** price before tax and before the line discount (A4: Rate × Qty − Disc = Taxable) */
  rateExc: string;
  /** line discount before tax, for the whole quantity */
  discExc: string;
  /** "10%" when the line discount was a percentage */
  discLabel?: string | null;
  /** the line discount as a receipt shows it, tax included: unit price before it, and what came off the whole quantity */
  discInc?: { price: string; off: string; label: string | null } | null;
  taxable: string;
  taxRate: number;
  tax: string;
  /** the line total the customer pays */
  amount: string;
  /** price per unit with tax, as the thermal bill shows it */
  rateInc: string;
  /** sold under the GST margin scheme: its tax is on the margin and not shown */
  margin: boolean;
};

export type PrintTotals = {
  itemCount: number;
  qty: string;
  subtotal: string;
  discount: string;
  /** "Discount (5%)" */
  discountLabel: string;
  /** Σ line taxable / tax before a bill discount */
  lineTaxable: string;
  lineTax: string;
  lineDisc: string;
  lineAmount: string;
  /** India: Σ CGST / SGST / IGST of the lines */
  gst?: { cgst: string; sgst: string; igst: string } | null;
  /** true when a bill discount lowered the tax: taxable / tax charged are printed after the discount */
  afterDiscount: boolean;
  taxableCharged: string;
  taxCharged: string;
  marginTotal: string;
  shipping: string;
  otherCharges: Array<{ label: string; amount: string }>;
  roundOff: string;
  grand: string;
  paid: string;
  due: string;
  /** "You saved": price-group saving plus the bill discount; "0.00" on a bill at normal prices */
  saved?: string;
};

export type PrintQr = { kind: "zatca" | "irn"; svg: string; /** the encoded text, for a printer that draws its own QR (ESC/POS) */ text?: string };

/** India GST split of a line or a summary row: CGST + SGST inside a state, IGST across states. */
export type GstSplit = { cgst: string; sgst: string; igst: string };

/**
 * A commercial document as printed: invoice, POS bill, credit / debit note, quotation, order, delivery note, purchase
 * order, goods received, purchase return. Dates are ISO (a timestamp, or yyyy-mm-dd for a whole day); the template
 * formats them in `locale.timeZone` with its date format.
 */
export type PrintDoc = {
  kind: DocKind;
  status: "final" | "cancelled" | "draft";
  locale: PrintLocale;
  tax: TaxWords;
  seller: PrintSeller & { crn?: string | null; otherIdLabel?: string | null; otherId?: string | null; stateLabel?: string | null };
  /** the standard template's heading: "Tax Invoice · فاتورة ضريبية" or "Invoice"; country templates pick their own */
  title: string;
  number: string;
  /** ISO timestamp of the document */
  date: string;
  dueDate?: string | null;
  reference?: string | null;
  /** more rows for the details strip: "Original invoice" · "INV-12", "Valid till" · "2026-12-31", "Reason" · … */
  refs: Array<{ label: string; labelAr?: string | null; value: string }>;
  tokenNo?: string | null;
  orderType?: string | null;
  /** the other party (customer, or supplier on purchase documents); null = walk-in */
  customer: (PrintParty & { stateLabel?: string | null }) | null;
  /** "Bill to" / "Supplier" / "Deliver to" */
  partyRole: string;
  branch?: string | null;
  preparedBy: string;
  paymentStatus: "Paid" | "Partly paid" | "Unpaid" | "Cancelled" | null;
  /** Saudi Arabia: standard (B2B, buyer has a VAT no.) or simplified (B2C) tax invoice — ZATCA's two kinds */
  saudiKind?: "standard" | "simplified" | null;
  /** India: "32-Kerala"; and whether the supply is across states (IGST) */
  placeOfSupply?: string | null;
  interState?: boolean;
  lines: Array<PrintLine & Partial<GstSplit>>;
  totals: PrintTotals;
  /** tax breakup by component (margin-scheme lines left out) */
  taxSummary: Array<{ component: string; rate: number; amount: string }>;
  /** India: per HSN and rate */
  hsnSummary: Array<{ hsn: string; rate: number; taxable: string; tax: string } & GstSplit>;
  /** taxable value and tax per rate, 0% included, after a bill discount (the supermarket receipt's tax table); India adds the GST split */
  rateSummary?: Array<{ rate: number; taxable: string; tax: string } & Partial<GstSplit>>;
  payments: Array<{ date: string; method: string; reference?: string | null; amount: string }>;
  /** modules/loyalty.md §10: points used on this bill and earned by it (net of returns), and the customer's balance now — printed when Settings › Loyalty says so */
  loyalty?: PrintLoyalty | null;
  words: string;
  /** Arabic tafqit — Arabic-speaking countries */
  wordsAr?: string | null;
  notes?: string | null;
  repairNote?: string | null;
  marginNote?: string | null;
  irn?: { irn: string; ackNo: string | null; ackDate: string | null; ewbNo: string | null; ewbValidTill: string | null } | null;
  /** Saudi Arabia: the UUID ZATCA knows the bill by — only once it is signed and valid to hand over (a B2B bill: cleared) */
  zatcaUuid?: string | null;
  qr: PrintQr | null;
  /** Settings › Receipt footer (thermal) */
  footer?: string | null;
  flags: { showHsn: boolean; showDisc: boolean; showTax: boolean; /** delivery note: quantities only, no prices or totals */ noPrices?: boolean };
  /** where it came from: the document id, its branch and its frozen print choice (documents.meta.print) */
  source?: { id: number; locationId: number | null; frozen?: unknown };
};

/** @deprecated the P0 name */
export type SalePrintDoc = PrintDoc;



/** Countries whose invoices also print the amount in Arabic words. */
export const ARABIC_WORDS_COUNTRIES = new Set(["SA", "AE", "QA", "OM", "KW", "BH", "EG"]);
