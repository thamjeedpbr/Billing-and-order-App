import type { InvoicePdfData } from "@/lib/services/sales";
import { asciiMoney } from "@/lib/format";

/**
 * A4 invoice PDF drawn with jsPDF (loaded on demand — only when someone taps "Share PDF"). Text, not a screenshot, so
 * it is small and sharp. jsPDF's built-in fonts have no ₹ or Arabic glyphs, so amounts read "Rs. 1,234.00" / "SAR 1,234.00".
 */
// "Rs. 1,234.00" for rupees, "SAR 1,234.00" for riyals… (lib/format.ts asciiMoney: the business's currency, set by CountryProvider)
const money = (v: string | number) => asciiMoney(v);
const qtyFmt = (v: string) => Number(v || 0).toLocaleString("en-IN", { maximumFractionDigits: 3 });

export async function invoicePdf(inv: InvoicePdfData): Promise<Blob> {
  const { jsPDF } = await import("jspdf");
  const pdf = new jsPDF({ unit: "mm", format: "a4" });
  const W = 210, M = 14, R = W - M; // page width, margins, right edge
  const INK = [17, 24, 39] as const, SOFT = [107, 114, 128] as const, LINE = [229, 231, 235] as const, BRAND = [47, 92, 255] as const;
  const color = (c: readonly [number, number, number]) => pdf.setTextColor(c[0], c[1], c[2]);
  let y = M;

  // ---- header: business + invoice box
  pdf.setFont("helvetica", "bold").setFontSize(16); color(INK); pdf.text(inv.business.name, M, y + 5);
  pdf.setFont("helvetica", "normal").setFontSize(9); color(SOFT);
  const shopLines = [inv.shop?.name && inv.shop.name !== inv.business.name ? inv.shop.name : null, inv.shop?.address, [inv.shop?.mobile, inv.shop?.email].filter(Boolean).join("  |  "), inv.business.taxNumber ? `${inv.business.taxLabel} ${inv.business.taxNumber}` : null].filter(Boolean) as string[];
  let hy = y + 10;
  for (const l of shopLines) for (const part of pdf.splitTextToSize(l, 110) as string[]) { pdf.text(part, M, hy); hy += 4.2; }

  pdf.setFont("helvetica", "bold").setFontSize(18); pdf.setTextColor(BRAND[0], BRAND[1], BRAND[2]); pdf.text(inv.status === "cancelled" ? "INVOICE (CANCELLED)" : "TAX INVOICE", R, y + 5, { align: "right" });
  pdf.setFont("helvetica", "normal").setFontSize(9.5); color(INK);
  pdf.text(`Invoice no: ${inv.docNo}`, R, y + 11, { align: "right" });
  pdf.text(`Date: ${inv.date}`, R, y + 16, { align: "right" });
  y = Math.max(hy, y + 20) + 3;
  pdf.setDrawColor(LINE[0], LINE[1], LINE[2]); pdf.line(M, y, R, y); y += 6;

  // ---- billed to
  pdf.setFont("helvetica", "bold").setFontSize(8); color(SOFT); pdf.text("BILLED TO", M, y); y += 5;
  pdf.setFont("helvetica", "bold").setFontSize(11); color(INK); pdf.text(inv.customer?.name ?? "Walk-in customer", M, y); y += 5;
  pdf.setFont("helvetica", "normal").setFontSize(9); color(SOFT);
  if (inv.customer?.mobile) { pdf.text(inv.customer.mobile, M, y); y += 4.2; }
  if (inv.customer?.taxNumber) { pdf.text(`GSTIN ${inv.customer.taxNumber}`, M, y); y += 4.2; }
  y += 4;

  // ---- items table
  const cols = [{ k: "#", x: M + 2, w: 8 }, { k: "Item", x: M + 10, w: 82 }, { k: "HSN", x: M + 94, w: 18 }, { k: "Qty", x: M + 128, w: 0, right: true }, { k: "Rate", x: M + 154, w: 0, right: true }, { k: "Amount", x: R - 2, w: 0, right: true }];
  const head = () => {
    pdf.setFillColor(243, 244, 246); pdf.rect(M, y, R - M, 8, "F");
    pdf.setFont("helvetica", "bold").setFontSize(8.5); color(SOFT);
    for (const c of cols) pdf.text(c.k.toUpperCase(), c.x, y + 5.3, c.right ? { align: "right" } : undefined);
    y += 8;
  };
  head();
  pdf.setFontSize(9.5);
  inv.lines.forEach((l, i) => {
    const name = pdf.splitTextToSize(l.name, 80) as string[];
    const note = l.note ? (pdf.setFontSize(8.5), pdf.splitTextToSize(l.note, 80) as string[]) : [];
    pdf.setFontSize(9.5);
    const h = Math.max(7, name.length * 4.4 + note.length * 3.8 + 2.6);
    if (y + h > 297 - 60) { pdf.addPage(); y = M; head(); pdf.setFontSize(9.5); }
    pdf.setFont("helvetica", "normal"); color(SOFT); pdf.text(String(i + 1), cols[0]!.x, y + 4.8);
    color(INK); pdf.text(name, cols[1]!.x, y + 4.8);
    if (note.length) { pdf.setFontSize(8.5); color(SOFT); pdf.text(note, cols[1]!.x, y + 4.8 + name.length * 4.4); pdf.setFontSize(9.5); }
    color(SOFT); pdf.text(l.hsn ?? "-", cols[2]!.x, y + 4.8);
    color(INK); pdf.text(`${qtyFmt(l.qty)}${l.unit ? ` ${l.unit}` : ""}`, cols[3]!.x, y + 4.8, { align: "right" });
    pdf.text(money(l.rate), cols[4]!.x, y + 4.8, { align: "right" });
    pdf.setFont("helvetica", "bold"); pdf.text(money(l.amount), cols[5]!.x, y + 4.8, { align: "right" });
    y += h; pdf.line(M, y, R, y);
  });
  y += 6;

  // ---- totals (right) and payments (left)
  const tx = R - 70;
  const row = (label: string, value: string, opts: { bold?: boolean; soft?: boolean; big?: boolean } = {}) => {
    pdf.setFont("helvetica", opts.bold ? "bold" : "normal").setFontSize(opts.big ? 11.5 : 9.5); color(opts.soft ? SOFT : INK);
    pdf.text(label, tx, y); pdf.text(value, R, y, { align: "right" }); y += opts.big ? 6.5 : 5;
  };
  const top = y;
  row("Subtotal", money(inv.subtotal));
  if (Number(inv.discount) > 0.005) row("Discount", `- ${money(inv.discount)}`);
  if (Math.abs(Number(inv.roundOff)) >= 0.005) row("Round off", money(inv.roundOff));
  pdf.line(tx, y - 3, R, y - 3); y += 1.5;
  row("Total", money(inv.total), { bold: true, big: true });
  for (const t of inv.tax) row(`${t.label} (incl.)`, money(t.amount), { soft: true });
  const due = Math.max(Number(inv.total) - Number(inv.paid), 0);
  if (Number(inv.paid) > 0.005) row("Paid", money(inv.paid));
  if (inv.status !== "cancelled") row("Balance due", money(due), { bold: true });
  const totalsEnd = y;

  if (inv.payments.length) {
    y = top;
    pdf.setFont("helvetica", "bold").setFontSize(8); color(SOFT); pdf.text("PAYMENTS RECEIVED", M, y); y += 5;
    pdf.setFont("helvetica", "normal").setFontSize(9); color(INK);
    for (const p of inv.payments) { pdf.text(`${p.method}  |  ${p.date}`, M, y); pdf.text(money(p.amount), tx - 8, y, { align: "right" }); y += 4.6; }
  }
  y = Math.max(y, totalsEnd) + 10;

  // ---- footer
  pdf.setFont("helvetica", "normal").setFontSize(8.5); color(SOFT);
  pdf.text(`Thank you for your business. Questions about this bill? Contact ${inv.business.name}${inv.shop?.mobile ? ` on ${inv.shop.mobile}` : ""}.`, W / 2, Math.min(y, 297 - 12), { align: "center" });
  return pdf.output("blob");
}
