/**
 * Text-mode thermal receipt from a PrintDoc and the template's settings (docs/33 §5, P5): what a network / agent
 * ESC/POS printer prints when it can't take the browser's page. Same heading, labels, totals, tax lines, payments,
 * QR (a `qrLine`, drawn by the printer) and footer as the t80 templates; width = the printer's characters per line
 * (48 for 80 mm, 32 for 58 mm). Latin script only: a line the printer font can't print (Arabic, ₹) is left out or
 * spelled in ASCII — raster mode (escpos.ts imageLine) is for those.
 */
import { qrLine } from "./escpos";
import type { PrintDoc } from "./doc";
import { printFormat } from "./format";
import { loyaltyText } from "@/lib/loyalty-config";
import { headingFor, label, type TemplateSettings } from "./settings";

const ascii = (s: string) => /^[\x20-\x7e]*$/.test(s);
/** Printer-safe: currency signs become their code, everything else non-ASCII is dropped. */
export function toAscii(s: string, currency = ""): string {
  return s.replace(/[₹﷼\u20c1\u20c3]|ر\.س|د\.إ/g, currency ? `${currency} ` : "").replace(/[–—]/g, "-").replace(/[‘’]/g, "'").replace(/[“”]/g, '"').replace(/·/g, "-").replace(/[^\x20-\x7e]/g, "").replace(/\s{2,}/g, " ").trim();
}

const padR = (s: string, n: number) => (s.length >= n ? s.slice(0, n) : s + " ".repeat(n - s.length));
const padL = (s: string, n: number) => (s.length >= n ? s.slice(0, n) : " ".repeat(n - s.length) + s);
const center = (s: string, n: number) => { const t = s.slice(0, n); const l = Math.floor((n - t.length) / 2); return " ".repeat(l) + t; };
function wrap(s: string, n: number): string[] {
  const out: string[] = [];
  for (const para of s.split("\n")) {
    let cur = "";
    for (const w of para.split(/\s+/).filter(Boolean)) {
      if (!cur) cur = w;
      else if (cur.length + 1 + w.length <= n) cur += ` ${w}`;
      else { out.push(cur); cur = w; }
      while (cur.length > n) { out.push(cur.slice(0, n)); cur = cur.slice(n); }
    }
    if (cur) out.push(cur);
  }
  return out;
}

/** The English heading the t80 templates print (ZATCA's kind, the company's wording), ASCII. */
function headingText(doc: PrintDoc, s: TemplateSettings): string | null {
  const bill = doc.kind === "pos_bill" || doc.kind === "sale_invoice";
  const fallback = doc.tax.zatca
    ? { en: doc.kind === "credit_note" ? (doc.saudiKind === "standard" ? "Credit Note" : "Simplified Credit Note") : doc.saudiKind === "standard" ? "Tax Invoice" : "Simplified Tax Invoice" }
    : doc.tax.india && bill ? { en: doc.flags.showTax ? "Tax Invoice" : "Bill of Supply" } : { en: bill ? doc.title : doc.kind.replace(/_/g, " ").replace(/\b\w/g, (c) => c.toUpperCase()) };
  const h = headingFor(s, doc.kind, fallback);
  // a plain shop bill with no company heading prints none (as t80.standard)
  if (!doc.tax.zatca && !doc.tax.india && bill && !s.headings[doc.kind]?.en) return null;
  return toAscii(h.en) || null;
}

export function renderPrintDocText(doc: PrintDoc, s: TemplateSettings, width = 48): string {
  const W = Math.max(24, Math.min(64, width));
  const f = printFormat(doc.locale, s.dateFormat);
  const cur = doc.locale.currency;
  const num = (v: string) => toAscii(f.n2(v));
  const row = (l: string, v: string) => { const vv = toAscii(v, cur); return padR(toAscii(l), W - vv.length - 1) + " " + vv; };
  const dash = "-".repeat(W), eq = "=".repeat(W);
  const out: string[] = [];
  const push = (...l: string[]) => out.push(...l);
  const centred = (t: string | null | undefined) => { const a = t ? toAscii(t, cur) : ""; if (a) for (const l of wrap(a, W)) push(center(l, W)); };

  // ---- seller
  centred(s.header.nameEn || doc.seller.name);
  centred(doc.seller.thermalLine ?? doc.seller.branch);
  if (s.header.useBranchAddress) centred(doc.seller.address);
  for (const l of s.header.lines) centred(l);
  if (s.header.showTaxNo && doc.seller.taxNumber) centred(`${doc.seller.taxLabel}: ${doc.seller.taxNumber}`);
  if (s.header.showCrNo && (doc.seller.crn || doc.seller.otherId)) centred(doc.seller.crn ? `CR no.: ${doc.seller.crn}` : `${doc.seller.otherIdLabel}: ${doc.seller.otherId}`);
  const h = headingText(doc, s);
  if (h) centred(h.toUpperCase());
  if (doc.status === "cancelled") centred("*** CANCELLED ***");
  if (doc.tokenNo) { push(dash); push(`Token: #${doc.tokenNo}${doc.orderType ? ` ${toAscii(doc.orderType)}` : ""}`); }

  // ---- details
  push(dash);
  const bill = doc.kind === "pos_bill" || doc.kind === "sale_invoice";
  push(row(bill ? "Bill" : label(s, "number", "No."), doc.number));
  push(row(label(s, "date", "Date"), f.dateTime(doc.date)));
  for (const r of doc.refs) push(row(r.label, r.value));
  if (doc.customer) {
    push(row(doc.partyRole === "Bill to" ? "Customer" : doc.partyRole, doc.customer.name));
    if (s.party.showPhone && doc.customer.phone) push(row("Phone", doc.customer.phone));
    if (s.party.showTaxNo && doc.customer.taxNumber) push(row(doc.customer.taxLabel ?? "Tax no.", doc.customer.taxNumber));
  }
  if (doc.placeOfSupply) push(row("Place of supply", doc.placeOfSupply));
  if (doc.preparedBy) push(row("Cashier", doc.preparedBy));

  // ---- lines: name on its own row when it doesn't fit; qty × rate = amount
  push(dash);
  const amtW = 10, qtyW = 7, rateW = 9, nameW = W - amtW - qtyW - rateW;
  push(padR(label(s, "item", "Item"), nameW) + padL(label(s, "qty", "Qty"), qtyW) + padL(label(s, "rate", "Rate"), rateW) + padL("Amount", amtW));
  push(dash);
  for (const l of doc.lines) {
    const name = wrap(toAscii(l.name) || "Item", nameW);
    const q = toAscii(f.q(l.qty)) + (l.unit ? toAscii(l.unit).slice(0, 3) : "");
    push(padR(name[0] ?? "", nameW) + padL(q, qtyW) + padL(num(l.rateInc), rateW) + padL(num(l.amount), amtW));
    for (const n of name.slice(1)) push(n);
    const notes = [s.columns.category ? l.category : null, s.columns.hsn && doc.tax.india && l.hsn ? `HSN ${l.hsn} - ${l.taxRate}%` : null, s.columns.discount && l.discInc ? `Price ${l.discInc.price}, discount${l.discInc.label ? ` ${l.discInc.label}` : ""} -${l.discInc.off}` : null, l.note, l.usedNote, s.columns.serial ? l.serials : null].filter(Boolean) as string[];
    for (const n of notes) for (const w of wrap(toAscii(n), W - 2)) push(`  ${w}`);
  }

  // ---- totals
  push(dash);
  const t = doc.totals;
  push(row("Subtotal", f.money(t.subtotal)));
  if (Number(t.discount) > 0.004) push(row(t.discountLabel || "Discount", `-${f.money(t.discount)}`));
  if (Number(t.shipping) > 0.004) push(row("Shipping", f.money(t.shipping)));
  for (const c of t.otherCharges) push(row(c.label, f.money(c.amount)));
  if (Math.abs(Number(t.roundOff)) >= 0.005) push(row("Round off", f.money(t.roundOff)));
  push(eq);
  push(row(label(s, "grand", "TOTAL").toUpperCase(), f.money(t.grand)));
  push(eq);
  if (Number(t.saved) > 0.004 && doc.status !== "cancelled") push(row("You saved", f.money(t.saved!)));
  if (s.totals.taxSummary) {
    if (doc.tax.india && t.gst && doc.flags.showTax) {
      if (doc.interState) push(row("  IGST (incl.)", f.money(t.gst.igst)));
      else { push(row("  CGST (incl.)", f.money(t.gst.cgst))); push(row("  SGST (incl.)", f.money(t.gst.sgst))); }
    } else for (const c of doc.taxSummary) push(row(`  ${c.component} ${c.rate}% (incl.)`, f.money(c.amount)));
  }
  if (s.totals.showPaidAndDue && doc.paymentStatus) {
    if (doc.payments.length) { push("Payments:"); for (const p of doc.payments) push(row(`  ${p.method}`, f.money(p.amount))); }
    if (Number(t.due) > 0.005) push(row("BALANCE DUE", f.money(t.due)));
  }
  const pts = doc.loyalty && loyaltyText(doc.loyalty);
  if (pts) for (const w of wrap(toAscii(pts), W)) push(center(w, W));
  if (s.totals.words !== "off" && s.totals.words !== "ar" && doc.words) { push(dash); for (const w of wrap(toAscii(doc.words), W)) push(w); }
  if (doc.marginNote) { push(dash); for (const w of wrap(toAscii(doc.marginNote), W)) push(w); }
  if (doc.repairNote) { push(dash); for (const w of wrap(toAscii(doc.repairNote), W)) push(center(w, W)); }

  // ---- QR (the printer draws it) and the footer
  push(dash);
  if (doc.qr?.text && s.qr.kind !== "none" && (s.qr.kind === "auto" || s.qr.kind === doc.qr.kind) && ascii(doc.qr.text)) push(qrLine(doc.qr.text));
  const foot = s.footer.text || doc.footer || "Thank you! Visit again.";
  for (const l of foot.split("\n")) for (const w of wrap(toAscii(l, cur), W)) push(center(w, W));
  return out.join("\n");
}
