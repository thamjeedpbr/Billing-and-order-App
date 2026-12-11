import { describe, expect, it } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { SalePrintDoc } from "@/lib/print/doc";
import type { TaxWords } from "@/lib/tax-system";
import { fillPlaceholders, sanitizeCss, sanitizeHtml, scopedCss } from "@/lib/print/html";
import { arrangeMove, arrangeOwnRow, businessDarkness, fieldShown, orderColumns, orderKeys, orderSections, resolveSettings, sectionGrid, toGrid, type TemplateOverrides } from "@/lib/print/settings";
import { ArrangeProvider } from "@/components/print/arrange";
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
  it("the company's order; a key it never placed goes after the one before it in the template's; hidden ones go unless required", () => {
    const s = resolveSettings({}, { layout: { order: ["items", "header", "party", "nope"], hidden: ["party", "qr"] } });
    expect(orderSections(own, s)).toEqual(["items", "totals", "footer", "header"]);
    expect(orderSections(own, s, ["qr"])).toEqual(["items", "totals", "qr", "footer", "header"]);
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
    expect(h).toContain("VAT (rate)");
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
      expect(h).not.toContain("data-field");
      expect(h).not.toContain("data-resize");
    }
  });

  it("the editor's preview has a − per field and a width handle per column", () => {
    const def = TEMPLATES["a4.standard"];
    const noop = () => {};
    const value = {
      sectionLabel: (k: string) => k, moveSection: noop, hideSection: noop, alignSection: noop, sectionAlign: () => null,
      joined: () => false, ownRow: noop, required: [], moveColumn: noop, hideColumn: noop, fixedColumns: [], setColumnWidth: noop, hideField: noop, fieldLabel: (k: string) => k,
    };
    const h = renderToStaticMarkup(ArrangeProvider({ value, children: createElement(def.Component, { doc: doc(), s: resolveSettings(def.defaults, {}, def.locks) }) }));
    expect(h).toContain('data-field="details.preparedBy"');
    expect(h).toContain('data-field="totals.paid"');
    expect(h).toContain('data-resize="qty"');
    expect(h).not.toContain('data-field="totals.grand"');
  });
});

describe("arrange: rows, columns, alignment, widths, single fields", () => {
  const ORDER = ["header", "items", "words", "payments", "totals", "qr", "footer"];
  const grid = (r: { order: string[]; join: string[]; stack: string[] }) => toGrid(r.order, r.join, r.stack);
  // the A4 default: words over payments on the left, totals on the right
  const BASE = { order: ORDER, join: ["totals"], stack: ["payments"] };

  it("the QR between the payments and the totals: a new column", () => {
    const r = arrangeMove(BASE.order, BASE.join, BASE.stack, "qr", "payments", "right");
    expect(grid(r)).toEqual([[["header"]], [["items"]], [["words", "payments"], ["qr"], ["totals"]], [["footer"]]]);
  });

  it("amount in words below the payments (same column), or a row of its own above the row", () => {
    expect(grid(arrangeMove(BASE.order, BASE.join, BASE.stack, "words", "payments", "below"))).toEqual([[["header"]], [["items"]], [["payments", "words"], ["totals"]], [["qr"]], [["footer"]]]);
    expect(grid(arrangeMove(BASE.order, BASE.join, BASE.stack, "words", "items", "after"))).toEqual([[["header"]], [["items"]], [["words"]], [["payments"], ["totals"]], [["qr"]], [["footer"]]]);
    expect(grid(arrangeMove(BASE.order, BASE.join, BASE.stack, "qr", "totals", "left"))).toEqual([[["header"]], [["items"]], [["words", "payments"], ["qr"], ["totals"]], [["footer"]]]);
  });

  it("own row takes it out under its row; a new section key goes after the one before it", () => {
    expect(grid(arrangeOwnRow(BASE.order, BASE.join, BASE.stack, "payments"))).toEqual([[["header"]], [["items"]], [["words"], ["totals"]], [["payments"]], [["qr"]], [["footer"]]]);
    expect(orderKeys(["header", "items", "words", "totals", "qr"], ["qr", "header", "items", "totals"])).toEqual(["qr", "header", "items", "words", "totals"]);
  });

  it("sections not printed leave the grid; a column with nothing left goes", () => {
    const s = resolveSettings({}, { layout: { join: ["totals"], stack: ["payments"] } });
    expect(sectionGrid(ORDER, ["header", "items", "payments", "totals", "footer"], s)).toEqual([[["header"]], [["items"]], [["payments"], ["totals"]], [["footer"]]]);
  });

  it("A4 templates print words / payments beside the totals by default; the QR between them; widths and alignment reach the page", () => {
    expect(render("a4.standard", {})).toContain('class="sec-row"');
    const h = render("a4.standard", { layout: { join: ["qr", "totals"], stack: ["taxes", "payments", "notes"], order: ["header", "party", "items", "words", "taxes", "payments", "notes", "qr", "totals"], align: { footer: "center" }, widths: { qty: 12, "sec:words": 40 } } });
    const row = h.slice(h.indexOf('class="sec-row"'));
    expect(row.indexOf("Payments received")).toBeLessThan(row.indexOf("data-qr") >= 0 ? row.indexOf("data-qr") : row.indexOf("Grand total"));
    expect(h).toContain("justify-content:center");
    expect(h).toContain("width:12%");
    expect(h).toContain("flex:0 1 40%");
    expect(render("a4.saudi", {}, doc(SA))).toContain('class="sec-row"');
  });

  it("a field's − takes it off; the switch it maps to is turned off; the country's fields stay", () => {
    let s = resolveSettings({}, { layout: { hiddenFields: ["details.preparedBy"] } });
    expect(fieldShown(s, "details.preparedBy")).toBe(false);
    s = resolveSettings({}, { party: { showPhone: false } });
    expect(fieldShown(s, "party.phone")).toBe(false);
    expect(fieldShown(s, "party.phone", true)).toBe(true);

    const h = render("a4.standard", { layout: { hiddenFields: ["details.preparedBy", "totals.taxable", "party.company"] } }, doc(AE, { customer: { name: "Acme", company: "Acme Holdings", taxLabel: "TRN", taxNumber: "1" } }));
    expect(h).not.toContain("Prepared by");
    expect(h).not.toContain("Taxable value");
    expect(h).not.toContain("Acme Holdings");
    expect(h).toContain("Grand total");

    // ZATCA: taxable value and VAT stay on a Saudi tax invoice
    const sa = render("a4.saudi", { layout: { hiddenFields: ["totals.taxable", "totals.tax", "seller.crNo"] } }, doc(SA));
    expect(sa).toContain("Taxable value");
    expect(sa).toMatch(/>Tax</);
  });
});

describe("thermal print darkness", () => {
  const thermal = (Object.keys(TEMPLATES) as TemplateKey[]).filter((k) => TEMPLATES[k].paper === "thermal");

  it.each(thermal)("%s prints no grey: a thermal head turns it into scattered dots", (key) => {
    expect(render(key, {}, doc(key.includes("saudi") ? SA : AE))).not.toMatch(/#(?!000\b|fff\b)[0-9a-f]{3}\b(?=[;\s}])/i);
  });

  it("is dark unless the company picks another", () => {
    expect(render("t80.saudi", {}, doc(SA))).toContain("font-weight: 600 }");
    expect(render("t80.saudi", { style: { darkness: "normal" } }, doc(SA))).not.toContain(".receipt { font-weight");
    expect(render("t80.saudi", { style: { darkness: "extra" } }, doc(SA))).toContain("-webkit-text-stroke");
  });

  it("takes the shop's choice, and a template's own wins over it", () => {
    const def = TEMPLATES["t80.saudi"];
    expect(resolveSettings(def.defaults, {}, def.locks, "extra").style.darkness).toBe("extra");
    expect(resolveSettings(def.defaults, { style: { darkness: "normal" } }, def.locks, "extra").style.darkness).toBe("normal");
    expect(businessDarkness({ print: { preview: true, darkness: "extra" } })).toBe("extra");
    for (const bad of [null, {}, { print: { darkness: "black" } }]) expect(businessDarkness(bad)).toBe("dark");
  });

  it("follows the text size", () => {
    expect(render("t80.standard", {})).toContain("font-size:12px");
    expect(render("t80.standard", { style: { density: "large" } })).toContain("font-size:13.5px");
  });
});
