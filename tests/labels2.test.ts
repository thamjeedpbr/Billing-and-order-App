import { describe, it, expect } from "vitest";
import { textWidth } from "../src/lib/text-width";
import { labelTemplateSchema, layoutContent, layoutLabel, type LabelRunItem, type LabelTemplate, type SavedLabelTemplate } from "../src/lib/labels";
import { buildThermalJob, encodeLabels, labelPayloadBytes, labelPayloadForQueue, type LabelPrinter } from "../src/lib/print/label";
import { glyphKey, glyphMap, glyphToWire, glyphWireSchema, packBits, tsplBitmap, zplGraphic, type Glyph } from "../src/lib/print/bitmap";
import { jobBytes } from "../src/lib/print/bytes";
import { labelUsesOf, mobileTail, problemText, repairStickerContent, templateForUse, usedTagContent, type UsedTagData } from "../src/lib/label-kinds";

/** Labels round 3 (modules/products.md §Labels): pictures for other scripts, one engine for the price tag / repair sticker. Pure. */

// a 10 × 2 bitmap: row 0 = 1010000001, row 1 = all ten dots black
const TINY = packBits([1, 0, 1, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1], 10, 2);

describe("bitmap encoders", () => {
  it("packs rows MSB first, padded to whole bytes, 1 = black", () => {
    expect([...TINY.data]).toEqual([0xa0, 0x40, 0xff, 0xc0]);
  });
  it("TSPL BITMAP: x,y,width bytes,height,mode 0, the bytes inverted (TSPL prints 0 bits)", () => {
    expect(tsplBitmap(3, 4, TINY)).toBe("BITMAP 3,4,2,2,0," + String.fromCharCode(0x5f, 0xbf, 0x00, 0x3f));
  });
  it("ZPL ^GFA: total bytes, bytes a row, ASCII hex", () => {
    expect(zplGraphic(3, 4, TINY)).toBe("^FO3,4^GFA,4,4,2,A040FFC0^FS");
  });
  it("queued payloads with binary data survive the text column (no NUL) and come back byte for byte", () => {
    const cmds = "CLS\r\n" + tsplBitmap(0, 0, TINY) + "\r\nPRINT 1,1\r\n";
    const stored = labelPayloadForQueue(cmds);
    expect(stored).not.toContain("\u0000");
    expect([...labelPayloadBytes(stored)]).toEqual([...cmds].map((c) => c.charCodeAt(0)));
    expect([...jobBytes({ kind: "label", payload: stored, printer: { profile: "tspl" } })]).toEqual([...cmds].map((c) => c.charCodeAt(0)));
    expect(labelPayloadForQueue("CLS\r\nPRINT 1,1\r\n")).toBe("CLS\r\nPRINT 1,1\r\n"); // plain commands stay readable
  });
  it("glyphs travel as base64 and the size is checked", () => {
    const w = glyphToWire("k", { ...TINY, dx: 1, dy: 0 });
    expect(glyphWireSchema.safeParse(w).success).toBe(true);
    expect(glyphWireSchema.safeParse({ ...w, h: 3 }).success).toBe(false);
    expect([...glyphMap([w]).get("k")!.data]).toEqual([...TINY.data]);
  });
});

const roll: LabelTemplate = labelTemplateSchema.parse({
  name: "Roll", media: "roll", labelWMm: 50, labelHMm: 25, across: 1, rollGapMm: 2,
  fields: [{ key: "name", on: true, size: "M", bold: false }, { key: "barcode", on: true, size: "M", bold: false }, { key: "price", on: true, size: "L", bold: true }],
});
const item = (product: string): LabelRunItem => ({ key: "m", variationId: 1, product, variation: null, sku: "TEA250", code: "TEA250", priceInc: "120.00", priceExc: "114.29", qty: 2 });
const tspl: LabelPrinter = { profile: "tspl", dpi: 203, darkness: 8, speed: 4, offsetXMm: 0, offsetYMm: 0, gapMm: null };
const ctx = { shop: "Shop", sym: "₹" };

describe("other scripts on a label printer", () => {
  it("a line with a picture the browser drew prints as BITMAP / ^GFA at its place; plain lines stay text", () => {
    const name = layoutLabel(item("ചായ"), roll, ctx).els.find((e) => e.kind === "text" && e.text === "ചായ")!;
    const glyph: Glyph = { ...TINY, dx: 5, dy: 0 };
    const glyphs = new Map([[glyphKey(name as never, 203), glyph]]);
    const { job, skippedLines } = buildThermalJob(roll, [item("ചായ")], ctx, null, { dpi: 203, glyphs, asciiSym: "INR " });
    expect(skippedLines).toBe(0);
    const t = encodeLabels(job, tspl);
    const x = Math.round((name.xMm * 203) / 25.4) + Math.round((roll.leftMm * 203) / 25.4) + 5, y = Math.round((name.yMm * 203) / 25.4);
    expect(t).toContain(`BITMAP ${x},${y},2,2,0,`);
    expect(t).toContain('"TEA250"'); // the barcode stays a native command
    expect(t).toContain('"INR 120.00"'); // ₹ with no picture: the currency code
    expect(t).toContain("PRINT 1,2");
    const z = encodeLabels(job, { ...tspl, profile: "zpl" });
    expect(z).toContain(`^FO${x},${y}^GFA,4,4,2,A040FFC0^FS`);
  });
  it("with no picture a line in another script is left out and counted", () => {
    const { skippedLines, job } = buildThermalJob(roll, [item("ചായ")], ctx, null, { dpi: 203, asciiSym: "INR " });
    expect(skippedLines).toBe(1);
    expect(encodeLabels(job, tspl)).not.toContain("?");
  });
});

// ---------- one engine: used-phone price tag, repair sticker ----------
const tag: UsedTagData = { shop: "Mobile World", model: "Apple iPhone 13", storage: "128GB", ram: "4GB", colour: "Blue", grade: "A", gradeName: "Like new", battery: 88, imei: "356938035643809", price: "₹32,500.00", udNo: "UD-25-0012", warrantyDays: 7 };
const tmpl = (p: Partial<SavedLabelTemplate>): SavedLabelTemplate => ({ ...labelTemplateSchema.parse({ name: p.name ?? "T", media: p.media ?? "roll", labelWMm: p.labelWMm ?? 50, labelHMm: p.labelHMm ?? 25 }), id: p.id ?? 1, isDefault: p.isDefault ?? false });

describe("used phone price tag", () => {
  it("full size: shop, model, specs, grade, price, IMEI barcode with its digits, UD no., warranty", () => {
    const c = usedTagContent(tag, { labelHMm: 50 });
    const lines = c.rows.map((r) => ("line" in r ? r.line.text : `[${r.bar.want} ${r.bar.code}]`));
    expect(lines).toEqual(["Mobile World", "Apple iPhone 13", "128GB, 4GB RAM, Blue", "Grade A - Like new - Battery 88%", "₹32,500.00", "[C128 356938035643809]", "UD-25-0012", "7 days checking warranty"]);
    const l = layoutContent(c, tmpl({ labelWMm: 100, labelHMm: 50 }));
    const bar = l.els.find((e) => e.kind === "bar")!;
    expect(bar).toMatchObject({ type: "C128", value: "356938035643809" });
    expect(l.els.some((e) => e.kind === "text" && e.mono && e.text === "356938035643809")).toBe(true);
    expect(l.warnings).toEqual([]);
  });
  it("a small label (50 × 25) drops the shop and warranty, grade beside the storage — and still fits", () => {
    const c = usedTagContent(tag, { labelHMm: 25 });
    expect(c.rows.filter((r) => "line" in r).map((r) => ("line" in r ? r.line.text : ""))).toEqual(["Apple iPhone 13", "128GB, 4GB RAM, Blue - Grade A", "₹32,500.00", "UD-25-0012"]);
    expect(layoutContent(c, tmpl({})).warnings.filter((w) => /Too many lines/.test(w))).toEqual([]);
  });
  it("no asking price: no price line", () => {
    expect(usedTagContent({ ...tag, price: null }, { labelHMm: 25 }).rows.some((r) => "line" in r && r.line.size === "L")).toBe(false);
  });
});

describe("repair job sticker", () => {
  const d = { jobNo: "RJ-25-0042", customer: "Anil", mobile: "+919876543210", device: "Samsung A52 - Black", problem: "Screen broken", received: "13 Nov", promised: "15 Nov", warranty: false };
  it("job no. (large, bold), customer with the mobile's last 4 digits, device, problem, dates, QR of the job no.", () => {
    const c = repairStickerContent(d);
    expect(c.rows.map((r) => ("line" in r ? r.line.text : `[${r.bar.want} ${r.bar.code}]`))).toEqual(["[QR RJ-25-0042]", "RJ-25-0042", "Anil ..3210", "Samsung A52 - Black", "Screen broken", "In 13 Nov - Due 15 Nov"]);
    expect(mobileTail(null)).toBe("");
    expect(repairStickerContent({ ...d, mobile: null, warranty: true }).rows.map((r) => ("line" in r ? r.line.text : "")).filter(Boolean)).toContain("In 13 Nov - Due 15 Nov - Warranty");
  });
  it("a picked problem and the typed description both print", () => {
    const words = (t: Parameters<typeof tmpl>[0], o = {}) => layoutContent(repairStickerContent({ ...d, note: "Fell in water", ...o }), tmpl(t)).els.flatMap((e) => (e.kind === "text" ? [e.text] : []));
    expect(words({})).toEqual(expect.arrayContaining(["Screen broken", "Fell in water"]));
    expect(words({}, { problem: null })).toContain("Fell in water");
    expect(layoutContent(repairStickerContent({ ...d, note: "Fell in water" }), tmpl({ labelWMm: 38, labelHMm: 21 })).warnings.filter((w) => /Too many lines/.test(w))).toEqual([]); // the smallest sheet label
    expect([problemText(["Battery", "Display"], " Hot "), problemText([], "Hot"), problemText(["Battery"], null)]).toEqual(["Battery, Display. Hot", "Hot", "Battery"]);
  });
  it("on a wide label the QR sits on the left and the lines beside it, left-aligned", () => {
    const l = layoutContent(repairStickerContent(d), tmpl({}));
    const qr = l.els[0]!;
    expect(qr).toMatchObject({ kind: "bar", type: "QR", xMm: 1.5 });
    const texts = l.els.filter((e) => e.kind === "text");
    expect(texts).toHaveLength(5);
    for (const t of texts) { expect(t.xMm).toBeGreaterThan(qr.xMm + qr.wMm); expect(t).toMatchObject({ align: "left" }); }
    expect(texts[0]).toMatchObject({ text: "RJ-25-0042", bold: true });
    for (const t of texts) if (t.kind === "text") expect(textWidth(t.text, !!t.bold) * t.hMm, t.text).toBeLessThanOrEqual(t.wMm); // none of it is cut
  });
});

describe("which template each label uses", () => {
  const sheet = tmpl({ id: 1, name: "A4 65", media: "sheet", labelWMm: 38, labelHMm: 21, isDefault: true });
  const roll50 = tmpl({ id: 2, name: "Roll 50", media: "roll" });
  const roll38 = tmpl({ id: 3, name: "Roll 38", media: "roll", labelWMm: 38 });
  it("automatic: the default when it is a roll, else the first roll, else the default; none → built-in", () => {
    expect(templateForUse([sheet, roll50, roll38], null)?.id).toBe(2);
    expect(templateForUse([{ ...roll38, isDefault: true }, roll50], null)?.id).toBe(3);
    expect(templateForUse([sheet], null)?.id).toBe(1);
    expect(templateForUse([], null)).toBeNull();
  });
  it("a chosen template, built-in, and the print page's ?t= override", () => {
    expect(templateForUse([sheet, roll50, roll38], 3)?.id).toBe(3);
    expect(templateForUse([sheet, roll50], 99)?.id).toBe(2); // deleted since → automatic
    expect(templateForUse([sheet, roll50], "builtin")).toBeNull();
    expect(templateForUse([sheet, roll50], "builtin", "1")?.id).toBe(1);
    expect(templateForUse([sheet, roll50], 2, "builtin")).toBeNull();
  });
  it("reads the setting, tolerating junk", () => {
    expect(labelUsesOf({ labelUses: { usedTag: 4, repairSticker: "builtin" } })).toEqual({ usedTag: 4, repairSticker: "builtin" });
    expect(labelUsesOf({ labelUses: { usedTag: "x" } })).toEqual({ usedTag: null, repairSticker: null });
    expect(labelUsesOf(null)).toEqual({ usedTag: null, repairSticker: null });
  });
});
