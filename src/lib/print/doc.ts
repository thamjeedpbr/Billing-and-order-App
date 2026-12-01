/**
 * PrintDoc — the one data contract every print template reads (docs/33-print-templates.md §5). A builder turns a
 * document (lib/print/build/*) into a PrintDoc; a template (components/print/templates/*) only lays it out. Amounts
 * are strings computed with decimal.js by the builder; templates format them with lib/print/format.ts and do no maths.
 * Safe to import from client components (types and pure helpers only).
 */
import type { TaxWords } from "@/lib/tax-system";

/** The document kinds a template can be assigned to (docs/33 §4.1). P0 builds the first two. */
export type DocKind =
  | "sale_invoice" | "pos_bill" | "credit_note" | "debit_note" | "quotation" | "sales_order" | "delivery_note" | "payment_receipt"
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
};

export type PrintQr = { kind: "zatca" | "irn"; svg: string };

export type SalePrintDoc = {
  kind: "sale_invoice" | "pos_bill";
  status: "final" | "cancelled";
  locale: PrintLocale;
  tax: TaxWords;
  seller: PrintSeller;
  /** the A4 heading: "Tax Invoice · فاتورة ضريبية" or "Invoice" (a thermal bill prints its own, if any) */
  title: string;
  number: string;
  /** "01 Dec 2026" (A4) */
  date: string;
  /** "01 Dec 2026, 10:42 am" (thermal) */
  dateTime: string;
  dueDate?: string | null;
  reference?: string | null;
  tokenNo?: string | null;
  orderType?: string | null;
  /** null = walk-in customer */
  customer: PrintParty | null;
  branch?: string | null;
  preparedBy: string;
  paymentStatus: "Paid" | "Partly paid" | "Unpaid" | "Cancelled";
  lines: PrintLine[];
  totals: PrintTotals;
  /** tax breakup by component (margin-scheme lines left out) */
  taxSummary: Array<{ component: string; rate: number; amount: string }>;
  payments: Array<{ date: string; method: string; reference?: string | null; amount: string }>;
  words: string;
  /** Arabic tafqit — Arabic-speaking countries */
  wordsAr?: string | null;
  notes?: string | null;
  repairNote?: string | null;
  marginNote?: string | null;
  irn?: { irn: string; ackNo: string | null; ackDate: string | null; ewbNo: string | null; ewbValidTill: string | null } | null;
  qr: PrintQr | null;
  /** Settings › Receipt footer (thermal) */
  footer?: string | null;
  flags: { showHsn: boolean; showDisc: boolean; showTax: boolean };
};

export type PrintDoc = SalePrintDoc;

/** Countries whose invoices also print the amount in Arabic words. */
export const ARABIC_WORDS_COUNTRIES = new Set(["SA", "AE", "QA", "OM", "KW", "BH", "EG"]);
