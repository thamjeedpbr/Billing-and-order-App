import type { ReportPdfData } from "@/lib/reports/types";
import { displayTimeZone } from "@/lib/format";

/**
 * A report as an A4 PDF (jsPDF, loaded on demand), in the ledger-PDF style (statement-pdf.ts): the business heading,
 * the title and period centred, a row of figures, then each section as a ruled grid. A band row spans the grid (a
 * deal's heading); a bold row is a total. jsPDF's built-in fonts have no ₹ glyph, so amounts are plain numbers.
 */
export async function reportPdf(d: ReportPdfData): Promise<Blob> {
  const { jsPDF } = await import("jspdf");
  const pdf = new jsPDF({ unit: "mm", format: "a4" });
  const W = 210, H = 297, M = 8, BOTTOM = H - 14, PAD = 1.2, LH = 3.7;
  let y = 14;

  pdf.setTextColor(0, 0, 0); pdf.setFont("helvetica", "bold").setFontSize(10.5);
  for (const l of [d.business.name.toUpperCase(), ...(d.business.address ?? "").split(",").map((x) => x.trim()).filter(Boolean).slice(0, 4)]) { pdf.text(l, W / 2, y, { align: "center" }); y += 5.4; }
  if (d.business.taxNumber) { pdf.setFont("helvetica", "normal").setFontSize(9); pdf.text(`${d.business.taxLabel || "Tax no."} : ${d.business.taxNumber}`, W / 2, y, { align: "center" }); y += 5.4; }
  y += 4; pdf.setFont("helvetica", "bold").setFontSize(10.5);
  for (const l of pdf.splitTextToSize(d.title, W - M * 2) as string[]) { pdf.text(l, W / 2, y, { align: "center" }); y += 5.4; }
  pdf.setFont("helvetica", "normal").setFontSize(9);
  if (d.who) { pdf.text(d.who, W / 2, y, { align: "center" }); y += 4.8; }
  pdf.text(d.period, W / 2, y, { align: "center" }); y += 7;

  pdf.setDrawColor(170, 170, 170); pdf.setLineWidth(0.2);
  if (d.figures?.length) {
    const fw = (W - M * 2) / d.figures.length;
    d.figures.forEach((f, i) => {
      const x = M + i * fw; pdf.rect(x, y, fw, 12);
      pdf.setFont("helvetica", "normal").setFontSize(8); pdf.setTextColor(90, 90, 90); pdf.text(f.label, x + PAD + 1, y + 4.3);
      pdf.setFont("helvetica", "bold").setFontSize(10.5); pdf.setTextColor(0, 0, 0); pdf.text(f.value, x + PAD + 1, y + 9.5);
    });
    y += 18;
  }

  for (const s of d.sections) {
    const cols = s.columns;
    const TW = cols.reduce((a, c) => a + c.w, 0);
    const head = () => {
      let x = M; pdf.setFont("helvetica", "normal").setFontSize(8.5); pdf.setTextColor(0, 0, 0);
      for (const c of cols) { pdf.setFillColor(215, 215, 215); pdf.rect(x, y, c.w, 6, "FD"); pdf.text(c.label, x + c.w / 2, y + 4.1, { align: "center" }); x += c.w; }
      y += 6;
    };
    if (y + 20 > BOTTOM) { pdf.addPage(); y = 12; }
    pdf.setFont("helvetica", "bold").setFontSize(10); pdf.setTextColor(0, 0, 0); pdf.text(s.heading, M, y + 3); y += 6;
    head();
    if (!s.rows.length) {
      pdf.setFont("helvetica", "normal").setFontSize(8.5); pdf.rect(M, y, TW, 7); pdf.setTextColor(90, 90, 90); pdf.text(s.empty ?? "Nothing to show.", M + PAD, y + 4.6); pdf.setTextColor(0, 0, 0); y += 7;
    }
    for (const r of s.rows) {
      pdf.setFont("helvetica", r.bold || r.band ? "bold" : "normal").setFontSize(8.5);
      if (r.band) {
        const lines = (pdf.splitTextToSize(r.cells[0] ?? "", TW - PAD * 2) as string[]).slice(0, 3);
        const h = Math.max(6, lines.length * LH + 2.3);
        if (y + h + 6 > BOTTOM) { pdf.addPage(); y = 12; head(); pdf.setFont("helvetica", "bold").setFontSize(8.5); }
        pdf.setFillColor(232, 240, 254); pdf.rect(M, y, TW, h, "FD"); pdf.text(lines, M + PAD, y + 4.1); y += h;
        continue;
      }
      const wrapped = cols.map((c, i) => { const v = r.cells[i]; return !v ? [] : c.right ? [v] : (pdf.splitTextToSize(v, c.w - PAD * 2) as string[]).slice(0, 4); });
      const h = Math.max(6, Math.max(...wrapped.map((l) => l.length)) * LH + 2.3);
      if (y + h > BOTTOM) { pdf.addPage(); y = 12; head(); pdf.setFont("helvetica", r.bold ? "bold" : "normal").setFontSize(8.5); }
      let x = M;
      cols.forEach((c, i) => {
        pdf.rect(x, y, c.w, h);
        if (wrapped[i]!.length) { if (c.right) pdf.text(wrapped[i]![0]!, x + c.w - PAD, y + 4.1, { align: "right" }); else pdf.text(wrapped[i]!, x + PAD, y + 4.1); }
        x += c.w;
      });
      y += h;
    }
    y += 6;
  }

  pdf.setFont("helvetica", "normal").setFontSize(8);
  if (d.foot) { const l = pdf.splitTextToSize(d.foot, W - M * 2) as string[]; if (y + l.length * 4 > BOTTOM) { pdf.addPage(); y = 12; } pdf.setTextColor(90, 90, 90); pdf.text(l, M, y); y += l.length * 4 + 2; }
  if (y + 8 > H - 8) { pdf.addPage(); y = 12; }
  pdf.setFontSize(8.5); pdf.setTextColor(0, 0, 255);
  pdf.text(new Date().toLocaleString("en-GB", { weekday: "long", day: "2-digit", month: "long", year: "numeric", hour: "2-digit", minute: "2-digit", hour12: true, timeZone: displayTimeZone() }).replace(" at ", " ").replace(/\b(am|pm)\b/, (m) => m.toUpperCase()), M, y + 4);
  const pages = pdf.getNumberOfPages();
  if (pages > 1) for (let i = 1; i <= pages; i++) { pdf.setPage(i); pdf.setTextColor(110, 110, 110); pdf.setFontSize(8); pdf.text(`Page ${i} of ${pages}`, W - M, H - 6, { align: "right" }); }
  return pdf.output("blob");
}
