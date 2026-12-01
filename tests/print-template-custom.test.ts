import { describe, expect, it } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { SalePrintDoc } from "@/lib/print/doc";
import type { TaxWords } from "@/lib/tax-system";
import { fillPlaceholders, sanitizeCss, sanitizeHtml, scopedCss } from "@/lib/print/html";
import { orderColumns, orderSections, resolveSettings, type TemplateOverrides } from "@/lib/print/settings";
import { TEMPLATES, type TemplateKey } from "@/components/print/templates";
import { PrintShell } from "@/components/print/templates/shell";

/** Settings › Print templates: the company's own HTML header / footer and CSS, and drag-and-drop layout. */
const AE: TaxWords = { system: "vat", country: "AE", uae: true, tax: "VAT", number: "TRN", india: false, invoiceTitle: "Tax Invoice", returnName: "VAT 201", zatca: false };
const SA: TaxWords = { system: "vat", country: "SA", uae: false, tax: "VAT", number: "VAT no.", india: false, invoiceTitle: "Tax Invoice", returnName: "VAT return", zatca: true };

function doc(tax: TaxWords = AE, over: Partial<SalePrintDoc> = {}): SalePrintDoc {
  return {
    kind: "sale_invoice", status: "final", tax,
    locale: { currency: "AED", symbol: "AED", placement: "before", timeZone: "Asia/Dubai" },
    seller: { name: "Gulf Phones", taxLabel: tax.number, taxNumber: "100200300400003", thermalLine: "Main", logoUrl: "https://cdn.example.com/logo.png", address: "Deira, Dubai" },
    title: "Tax Invoice", number: "INV-77", date: "2026-12-01T05:12:00Z", refs: [], partyRole: "Bill to", saudiKind: tax.zatca ? "simplified" : null,
    customer: { name: "Acme <b>LLC</b>", taxLabel: tax.number, taxNumber: "CUST-TAX-1" }, branch: "Main", preparedBy: "Asha", paymentStatus: "Paid",
    lines: [{ id: 1, name: "Phone", sku: "P-1", qty: "1", rateExc: "100.00", discExc: "0.00", taxable: "100.00", taxRate: 5, tax: "5.00", amount: "105.00", rateInc: "105.00", margin: false }],
    totals: { itemCount: 1, qty: "1", subtotal: "105.00", discount: "0.00", discountLabel: "Discount", lineTaxable: "100.00", lineTax: "5.00", lineDisc: "0.00", lineAmount: "105.00", afterDiscount: false, taxableCharged: "100.00", taxCharged: "5.00", marginTotal: "0.00", shipping: "0.00", otherCharges: [], roundOff: "0.00", grand: "105.00", paid: "105.00", due: "0.00" },
    taxSummary: [{ component: "VAT", rate: 5, amount: "5.00" }], hsnSummary: [], payments: [{ date: "2026-12-01T05:12:00Z", method: "Cash", amount: "105.00" }],
    words: "One Hundred Five Dirhams Only", wordsAr: null,
    qr: tax.zatca ? { kind: "zatca", svg: "<svg data-qr></svg>" } : null,
    flags: { showHsn: false, showDisc: false, showTax: true },
    ...over,
  };
}
const render = (key: TemplateKey, o: TemplateOverrides, d = doc()) => {
  const def = TEMPLATES[key];
  return renderToStaticMarkup(createElement(def.Component, { doc: d, s: resolveSettings(def.defaults, o, def.locks) }));
};

describe("sanitizeHtml", () => {
  it("keeps layout HTML and inline styles", () => {
    const h = '<table style="width:100%"><tr><td align="right"><b>Shop</b><br><img src="https://x.test/a.png" style="height:40px"></td></tr></table>';
    expect(sanitizeHtml(h)).toBe('<table style="width:100%"><tr><td align="right"><b>Shop</b><br><img src="https://x.test/a.png" style="height:40px"></td></tr></table>');
  });

  it.each([
    ["<script>alert(1)</script>ok", "ok"],
    ["<SCRIPT src=x></SCRIPT>ok", "ok"],
    ['<img src=x onerror="alert(1)">', "<img>"],
    ['<img src="javascript:alert(1)">', "<img>"],
    ['<a href="javascript:alert(1)">x</a>', '<a rel="noopener noreferrer" target="_blank">x</a>'],
    ['<a href="jav&#x61;script:alert(1)">x</a>', '<a rel="noopener noreferrer" target="_blank">x</a>'],
    ['<iframe src="https://evil.test"></iframe>ok', "ok"],
    ["<svg onload=alert(1)><circle/></svg>ok", "ok"],
    ['<div style="background:url(javascript:alert(1))">x</div>', "<div>x</div>"],
    ['<div style="width:expression(alert(1))">x</div>', "<div>x</div>"],
    ["<style>body{display:none}</style>ok", "ok"],
    ["<!-- <script>x</script> -->ok", "ok"],
    ["<form action=https://evil.test><input name=p></form>ok", "ok"],
    ["a < b & c > d", "a &lt; b & c &gt; d"],
    ["<b>unclosed", "<b>unclosed</b>"],
    ["<div><span>x</div>", "<div><span>x</span></div>"],
    ['<img src="data:text/html;base64,PHNjcmlwdD4=">', "<img>"],
    ['<p title="&quot; onmouseover=&quot;alert(1)">x</p>', '<p title="&quot; onmouseover=&quot;alert(1)">x</p>'],
  ])("%s", (input, out) => {
    expect(sanitizeHtml(input)).toBe(out);
  });

  it("keeps a {{logo}} placeholder as the image link, then fills it escaped", () => {
    const clean = sanitizeHtml('<img src="{{logo}}"><b>{{name}}</b>');
    expect(clean).toBe('<img src="{{logo}}"><b>{{name}}</b>');
    expect(fillPlaceholders(clean, { logo: "https://x.test/l.png", name: 'A "B" <C>' })).toBe('<img src="https://x.test/l.png"><b>A &quot;B&quot; &lt;C&gt;</b>');
  });
});

describe("custom CSS", () => {
  it("drops imports, scripts and the way out of the style tag; nests the rest under the page", () => {
    const c = sanitizeCss('@import url(https://evil.test/x.css); .items th { background: #fde68a } </style><script>x</script> .a { background: url(javascript:x) } .b { behavior: url(x.htc) }');
    expect(c).not.toMatch(/@import|<\/?style|<script|javascript:|behavior:/i);
    expect(c).toContain(".items th { background: #fde68a }");
    expect(scopedCss(".items th { color: red }")).toBe(".tpl {\n.items th { color: red }\n}");
    expect(scopedCss("  ")).toBe("");
  });
});

describe("layout: drag and drop order", () => {
  const own = ["header", "party", "items", "totals", "qr", "footer"] as const;
  it("the company's order first, then the rest in the template's; hidden ones go unless required", () => {
    const s = resolveSettings({}, { layout: { order: ["items", "header", "nope"], hidden: ["party", "qr"] } });
    expect(orderSections(own, s)).toEqual(["items", "header", "totals", "footer"]);
    expect(orderSections(own, s, ["qr"])).toEqual(["items", "header", "totals", "qr", "footer"]);
  });
  it("columns: dragged order; item, qty and amount can't be hidden", () => {
    const s = resolveSettings({}, { layout: { columns: ["amount", "item"], hiddenColumns: ["no", "item", "amount", "rate"] } });
    expect(orderColumns(["no", "item", "qty", "rate", "amount"] as const, s)).toEqual(["amount", "item", "qty"]);
  });
});

describe("templates use it", () => {
  it("HTML header with fill-ins replaces the logo block; footer HTML replaces the footer text", () => {
    const h = render("a4.standard", { header: { mode: "html", html: '<div class="mine">{{name}} · {{tax_label}} {{tax_no}} · {{number}}<script>x</script></div>' }, footer: { html: "<p>Visit <b>{{name}}</b></p>", text: "OLD FOOTER" } });
    expect(h).toContain('<div class="mine">Gulf Phones · TRN 100200300400003 · INV-77</div>');
    expect(h).toContain("<p>Visit <b>Gulf Phones</b></p>");
    expect(h).not.toContain("OLD FOOTER");
    expect(h).not.toContain("<script>x");
  });

  it("sections print in the dragged order and hidden ones don't print", () => {
    const h = render("a4.standard", { layout: { order: ["footer", "items", "header"], hidden: ["party"] }, footer: { text: "FOOT-TEXT" } });
    const at = (t: string) => h.indexOf(t);
    expect(at("FOOT-TEXT")).toBeGreaterThan(-1);
    expect(at("FOOT-TEXT")).toBeLessThan(at("Phone"));
    expect(at("Phone")).toBeLessThan(at("INV-77"));
    expect(h).not.toContain("Acme");
  });

  it("columns print in the dragged order", () => {
    const h = render("a4.standard", { layout: { columns: ["amount", "qty", "item"] } });
    const head = h.slice(h.indexOf("<thead>"), h.indexOf("</thead>"));
    expect(head.indexOf("Amount")).toBeLessThan(head.indexOf("Qty"));
    expect(head.indexOf("Qty")).toBeLessThan(head.indexOf("Item"));
  });

  it("a Saudi tax invoice keeps its QR and VAT columns even when hidden", () => {
    const h = render("a4.saudi", { layout: { hidden: ["qr", "party", "header"], hiddenColumns: ["tax", "taxable"] } }, doc(SA));
    expect(h).toContain("data-qr");
    expect(h).toContain("CUST-TAX-1");
    expect(h).toContain("VAT %");
    expect(h).not.toContain("Deira, Dubai</div>");
  });

  it("style: colours, font, margin and the company's CSS reach the page", () => {
    const h = render("a4.standard", { style: { accent: "#aa0000", ink: "#222222", line: "#123456", font: "serif", margin: 20, css: ".items th { color: #00ff00 }" } });
    for (const t of ["--accent: #aa0000", "--ink: #222222", "--line: #123456", "Georgia", "padding: 20mm", ".tpl {\n.items th { color: #00ff00 }\n}", 'class="tpl"']) expect(h).toContain(t);
  });

  it("thermal: HTML header and reordered columns", () => {
    const h = render("t80.standard", { header: { mode: "html", html: "<h3>{{name}}</h3>" }, layout: { columns: ["amount", "item"], hiddenColumns: ["rate"] } });
    expect(h).toContain("<h3>Gulf Phones</h3>");
    const head = h.slice(h.indexOf("<thead>"), h.indexOf("</thead>"));
    expect(head.indexOf("Amt")).toBeLessThan(head.indexOf("Item"));
    expect(head).not.toContain("Rate");
  });
});

describe("other prints (PrintShell) follow the company's header and footer", () => {
  const d = doc();
  const head = { kind: "repair_job_card" as const, seller: d.seller, tax: d.tax, locale: d.locale, flags: d.flags, saudiKind: null };
  const s = resolveSettings({}, { header: { mode: "html", html: "<h2>{{name}} {{number}}{{date}}</h2>" }, footer: { html: "<i>bye</i>" }, style: { css: ".x { color: red }" } });
  it.each(["a4", "thermal"] as const)("%s", (paper) => {
    const h = renderToStaticMarkup(PrintShell({ head, s, paper, children: "BODY" }));
    expect(h).toContain("<h2>Gulf Phones </h2>");
    expect(h).toContain("<i>bye</i>");
    expect(h).toContain(".tpl {\n.x { color: red }\n}");
  });
});

describe("drag and arrange on the preview", () => {
  it("a real print has no drag handles or wrappers (only the editor's preview does)", () => {
    for (const key of ["a4.standard", "a4.saudi", "t80.standard"] as const) {
      const h = render(key, {}, key === "a4.saudi" ? doc(SA) : doc());
      expect(h).not.toContain("data-section");
      expect(h).not.toContain("data-column");
      expect(h).not.toContain("draggable");
    }
  });
});
