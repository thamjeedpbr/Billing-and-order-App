import type { StatementPdfData } from "@/lib/services/ledger";
import { displayTimeZone } from "@/lib/format";

/**
 * A4 ledger report drawn with jsPDF (loaded on demand), in the usual accounting layout: a ruled grid with Date ·
 * Particulars · Voucher · (Qty · Rate · Amount when item wise) · Debit · Credit · Balance · Narration. Reads in time
 * order — opening balance, first entry … last entry — then the period totals, the total with the opening balance and
 * the closing balance. A customer's bills are debits and receipts credits; a supplier's bills are credits and our
 * payments debits. jsPDF's built-in fonts have no ₹ glyph, so amounts are plain numbers.
 */
const num = (v: string | number) => Number(v || 0).toFixed(2);
const qtyFmt = (v: string) => String(Number(Number(v || 0).toFixed(3)));
const MON = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const p2 = (n: number) => String(n).padStart(2, "0");
const rowDate = (v: string) => { const d = new Date(v); return `${p2(d.getDate())}/${p2(d.getMonth() + 1)}/${d.getFullYear()}`; };
const titleDate = (v: string) => { const [y, m, d] = v.split("-").map(Number) as [number, number, number]; return `${p2(d)}/${MON[m - 1]}/${y}`; };
const PARTICULARS: Record<string, string> = { sale: "SALES", sale_return: "SALES RETURN", purchase: "PURCHASE", purchase_return: "PURCHASE RETURN" };

type Col = { key: string; label: string; w: number; right?: boolean };

export async function statementPdf(st: StatementPdfData): Promise<Blob> {
  const { jsPDF } = await import("jspdf");
  const pdf = new jsPDF({ unit: "mm", format: "a4" });
  const W = 210, H = 297, M = 8, BOTTOM = H - 14, PAD = 1.2, LH = 3.7;
  const customer = st.side === "customer";
  const cols: Col[] = st.items
    ? [{ key: "date", label: "Date", w: 18 }, { key: "part", label: "Particulars", w: 40 }, { key: "voucher", label: "Voucher", w: 20 }, { key: "qty", label: "Qty", w: 12, right: true }, { key: "rate", label: "Rate", w: 14, right: true }, { key: "amount", label: "Amount", w: 17, right: true },
      { key: "debit", label: "Debit", w: 18, right: true }, { key: "credit", label: "Credit", w: 18, right: true }, { key: "bal", label: "Balance", w: 23, right: true }, { key: "narr", label: "Narration", w: 14 }]
    : [{ key: "date", label: "Date", w: 19 }, { key: "part", label: "Particulars", w: 50 }, { key: "voucher", label: "Voucher", w: 26 },
      { key: "debit", label: "Debit", w: 21, right: true }, { key: "credit", label: "Credit", w: 21, right: true }, { key: "bal", label: "Balance", w: 25, right: true }, { key: "narr", label: "Narration", w: 32 }];
  const TW = cols.reduce((a, c) => a + c.w, 0);
  let y = 14;

  // ---- heading: business, address lines, report title (centred)
  pdf.setTextColor(0, 0, 0); pdf.setFont("helvetica", "bold").setFontSize(10.5);
  for (const l of [st.business.name.toUpperCase(), ...(st.business.address ?? "").split(",").map((x) => x.trim()).filter(Boolean).slice(0, 4)]) { pdf.text(l, W / 2, y, { align: "center" }); y += 5.4; }
  if (st.business.taxNumber) { pdf.setFont("helvetica", "normal").setFontSize(9); pdf.text(`${st.business.taxLabel || "Tax no."} : ${st.business.taxNumber}`, W / 2, y, { align: "center" }); y += 5.4; }
  y += 5; pdf.setFont("helvetica", "bold").setFontSize(10.5);
  const today = new Date(); const toIso = st.to ?? `${today.getFullYear()}-${p2(today.getMonth() + 1)}-${p2(today.getDate())}`;
  for (const l of pdf.splitTextToSize(`Ledger Report   ${st.contact.name.toUpperCase()}   ${st.from ? `From : ${titleDate(st.from)}  ` : "Up "}To : ${titleDate(toIso)}`, TW) as string[]) { pdf.text(l, W / 2, y, { align: "center" }); y += 5.4; }
  y += 6;

  // ---- grid
  pdf.setDrawColor(170, 170, 170); pdf.setLineWidth(0.2);
  const head = () => {
    let x = M; pdf.setFont("helvetica", "normal").setFontSize(8.5); pdf.setTextColor(0, 0, 0);
    for (const c of cols) { pdf.setFillColor(215, 215, 215); pdf.rect(x, y, c.w, 6, "FD"); pdf.text(c.label, x + c.w / 2, y + 4.1, { align: "center" }); x += c.w; }
    y += 6;
  };
  const row = (cells: Record<string, string | undefined>, opts: { bold?: boolean } = {}) => {
    pdf.setFont("helvetica", opts.bold ? "bold" : "normal").setFontSize(8.5);
    const wrapped = cols.map((c) => { const v = cells[c.key]; return !v ? [] : c.right || c.key === "date" ? [v] : (pdf.splitTextToSize(v, c.w - PAD * 2) as string[]).slice(0, 4); });
    const h = Math.max(6, Math.max(...wrapped.map((l) => l.length)) * LH + 2.3);
    if (y + h > BOTTOM) { pdf.addPage(); y = 12; head(); pdf.setFont("helvetica", opts.bold ? "bold" : "normal").setFontSize(8.5); }
    let x = M;
    cols.forEach((c, i) => {
      pdf.rect(x, y, c.w, h);
      if (wrapped[i]!.length) { if (c.right) pdf.text(wrapped[i]![0]!, x + c.w - PAD, y + 4.1, { align: "right" }); else pdf.text(wrapped[i]!, x + PAD, y + 4.1); }
      x += c.w;
    });
    y += h;
  };
  /** Balance with its side: a customer who owes us / a supplier who owes us is Dr; money we hold or owe is Cr. */
  const drCr = (v: number) => (v > 0.004) === customer ? "Dr" : "Cr";
  const balText = (v: string | number) => { const n = Number(v); return Math.abs(n) < 0.005 ? "0.00" : `${num(Math.abs(n))} ${drCr(n)}`; };
  /** Put an amount on its own side and 0.00 on the other. */
  const sides = (dr: number, cr: number) => ({ debit: num(dr), credit: num(cr) });

  head();
  const opening = Number(st.opening); const openDr = Math.abs(opening) < 0.005 ? 0 : drCr(opening) === "Dr" ? Math.abs(opening) : 0, openCr = Math.abs(opening) < 0.005 ? 0 : drCr(opening) === "Cr" ? Math.abs(opening) : 0;
  row({ part: "Opening Balance", ...sides(openDr, openCr), bal: balText(opening) });

  let totDr = 0, totCr = 0;
  for (const r of st.rows) {
    // ledger "debit" = what raises the balance (a bill); for a supplier that is a credit in their account
    const up = Number(r.debit || 0), down = Number(r.credit || 0);
    const dr = customer ? up : down, cr = customer ? down : up; totDr += dr; totCr += cr;
    const isDoc = r.paymentId == null;
    row({
      date: rowDate(r.at),
      part: isDoc ? (PARTICULARS[r.kind] ?? r.kind.toUpperCase()) : (r.account ?? r.method ?? "PAYMENT").toUpperCase(),
      voucher: isDoc ? (r.ref ?? "") : dr > 0 ? "PAYMENT" : "RECEIPT",
      ...sides(dr, cr), bal: balText(r.balance),
      narr: (isDoc ? [r.note] : [r.ref, r.note]).filter(Boolean).join(" - "),
    });
    if (st.items) for (const l of r.lines ?? []) row({ part: l.name.toUpperCase(), qty: `${qtyFmt(l.qty)}`, rate: num(l.rate), amount: num(l.amount) });
  }

  // ---- totals
  const closing = Number(st.closing); const rule = "=========";
  row({ debit: rule, credit: rule });
  row(sides(totDr, totCr));
  row({ part: "Total With Opening Balance", ...sides(totDr + openDr, totCr + openCr) });
  row({ part: "Closing Balance", [Math.abs(closing) < 0.005 || drCr(closing) === "Dr" ? "debit" : "credit"]: num(Math.abs(closing)), bal: Math.abs(closing) < 0.005 ? "" : drCr(closing) }, { bold: true });
  row({ debit: rule, credit: rule });

  // ---- printed-on stamp, page numbers
  if (y + 10 > H - 8) { pdf.addPage(); y = 12; }
  pdf.setFont("helvetica", "normal").setFontSize(8.5); pdf.setTextColor(0, 0, 255);
  pdf.text(today.toLocaleString("en-GB", { weekday: "long", day: "2-digit", month: "long", year: "numeric", hour: "2-digit", minute: "2-digit", hour12: true, timeZone: displayTimeZone() }).replace(" at ", " ").replace(/\b(am|pm)\b/, (m) => m.toUpperCase()), M + 24, y + 7);
  const pages = pdf.getNumberOfPages();
  if (pages > 1) for (let i = 1; i <= pages; i++) { pdf.setPage(i); pdf.setTextColor(110, 110, 110); pdf.setFontSize(8); pdf.text(`Page ${i} of ${pages}`, W - M, H - 6, { align: "right" }); }
  return pdf.output("blob");
}
