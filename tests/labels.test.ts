import "../src/lib/env/load";
import { describe, it, expect } from "vitest";
import postgres from "postgres";
import { drizzle } from "drizzle-orm/postgres-js";
import { sql } from "drizzle-orm";
import * as schema from "../src/lib/db/schema";
import type { Tx } from "../src/lib/services/stock";
import type { Session } from "../src/lib/auth/session";
import { completeGtin, gtinCheckDigit, instoreEan13, isValidGtin } from "../src/lib/barcode/ean";
import { code39Modules, code39Patterns, code39Value } from "../src/lib/barcode/code39";
import { pickBarcode } from "../src/lib/barcode";
import { parseScaleBarcode, resolveScan, type ScaleBarcode } from "../src/lib/barcode/scan";
import { DEFAULT_FIELDS, LABEL_PRESETS, labelTemplateSchema, layoutLabel, legacyToTemplate, normalizeFields, pageOf, templateProblem, type LabelRunItem, type LabelTemplate } from "../src/lib/labels";
import { buildThermalJob, encodeLabels, type LabelPrinter } from "../src/lib/print/label";
import { jobBytes } from "../src/lib/print/bytes";
import {
  addLabelPresets, assertBarcodeFree, deleteLabelTemplate, duplicateLabelTemplate, generateBarcodes, labelRowsForDocument, nextInstoreBarcode, saveLabelTemplate, setDefaultLabelTemplate,
} from "../src/lib/services/labels";

/** Barcode labels (modules/products.md §Labels). Pure parts always; DB parts in a rolled-back transaction on TEST_DATABASE_URL. */

describe("EAN / UPC check digits", () => {
  it("computes and checks GS1 check digits", () => {
    expect(gtinCheckDigit("400638133393")).toBe(1); // 4006381333931
    expect(isValidGtin("EAN13", "4006381333931")).toBe(true);
    expect(isValidGtin("EAN13", "4006381333932")).toBe(false);
    expect(isValidGtin("EAN8", "96385074")).toBe(true);
    expect(isValidGtin("UPCA", "036000291452")).toBe(true);
    expect(isValidGtin("UPCA", "036000291453")).toBe(false);
    expect(completeGtin("EAN13", "400638133393")).toBe("4006381333931");
    expect(completeGtin("EAN13", "40063813339A")).toBeNull();
  });
  it("an invalid EAN falls back to Code 128 with a warning", () => {
    const p = pickBarcode("EAN13", "4006381333932");
    expect(p.type).toBe("C128");
    expect(p.warning).toMatch(/Not a valid EAN-13/);
    expect(pickBarcode("EAN13", "4006381333931")).toEqual({ type: "EAN13", value: "4006381333931", warning: null });
    expect(pickBarcode("C39", "abc-1").type).toBe("C39"); // made capitals
    expect(pickBarcode("C39", "ab_c").type).toBe("C128");
  });
});

describe("Code 39", () => {
  it("encodes with * start / stop, 9 elements a character, 3 wide", () => {
    expect(code39Value("ab-12")).toBe("AB-12");
    expect(code39Value("a*b")).toBeNull();
    const pats = code39Patterns("A1");
    expect(pats).toEqual(["nwnnwnwnn", "wnnnnwnnw", "wnnwnnnnw", "nwnnwnwnn"]);
    for (const p of pats) expect([...p].filter((c) => c === "w").length).toBe(3);
    const mods = code39Modules("A1");
    expect(mods.length).toBe(4 * 9 + 3); // + the gaps between characters
    expect(mods.reduce((a, m) => a + m, 0)).toBe(4 * (6 + 3 * 3) + 3);
  });
});

describe("in-store barcodes", () => {
  it("are 20 + PC digits + running number + a valid check digit", () => {
    const c = instoreEan13(1);
    expect(c).toMatch(/^2000000000\d{3}$/);
    expect(c.slice(0, 12)).toBe("200000000001");
    expect(isValidGtin("EAN13", c)).toBe(true);
    expect(instoreEan13(1, 3).slice(0, 4)).toBe("2003");
    expect(() => instoreEan13(100_000_000)).toThrow();
  });
});

const scale: ScaleBarcode = { enabled: true, prefix: "21", itemDigits: 5, valueDigits: 5, decimals: 3, value: "weight" };
describe("scan resolution", () => {
  const items = [
    { id: 1, sku: "SKU-1234", barcode: null },
    { id: 2, sku: "12", barcode: null },
    { id: 3, sku: "X9", barcode: "8901234567890" },
    { id: 4, sku: "00042", barcode: null },
  ];
  it("exact SKU beats a SKU that only contains it, case does not matter", () => {
    expect(resolveScan("12", items)?.item.id).toBe(2);
    expect(resolveScan("sku-1234", items)?.item.id).toBe(1);
    expect(resolveScan("123", items)).toBeNull();
  });
  it("the exact barcode comes first", () => {
    expect(resolveScan("8901234567890", items)).toMatchObject({ via: "barcode", item: { id: 3 } });
  });
  it("reads a weighing-scale label: item code + weight", () => {
    const body = "21" + "00042" + "01250";
    const code = body + gtinCheckDigit(body);
    expect(parseScaleBarcode(code, scale)).toEqual({ itemCode: "00042", value: 1.25, kind: "weight" });
    expect(resolveScan(code, items, scale)).toMatchObject({ via: "scale", item: { id: 4 }, value: 1.25, kind: "weight" });
    expect(parseScaleBarcode(code.slice(0, 12) + ((Number(code[12]) + 1) % 10), scale)).toBeNull(); // bad check digit
    expect(parseScaleBarcode(code, { ...scale, enabled: false })).toBeNull();
    expect(parseScaleBarcode("22" + code.slice(2), scale)).toBeNull();
  });
});

describe("templates (pure)", () => {
  it("presets are valid and fit their paper", () => {
    for (const p of LABEL_PRESETS) expect(templateProblem(p.template), p.key).toBeNull();
    expect(pageOf(LABEL_PRESETS.find((p) => p.key === "a4-65")!.template).perPage).toBe(65);
    expect(pageOf(LABEL_PRESETS.find((p) => p.key === "roll-2up-38x25")!.template)).toMatchObject({ perPage: 2, wMm: 80 });
  });
  it("normalises fields: each once, unknown ones added off", () => {
    const f = normalizeFields([{ key: "price", on: true }, { key: "price", on: false }]);
    expect(f.map((x) => x.key)).toEqual(["price", ...DEFAULT_FIELDS.map((d) => d.key).filter((k) => k !== "price")]);
    expect(f.filter((x) => x.on).map((x) => x.key)).toEqual(["price"]);
  });
  it("turns the old single layout into a template", () => {
    const t = legacyToTemplate({ media: "sheet", widthMm: 50, heightMm: 25, perRow: 4, gapMm: 2, marginMm: 5, fields: ["name", "business", "barcode"] })!;
    expect(t).toMatchObject({ name: "Shop labels", media: "sheet", labelWMm: 50, across: 4, leftMm: 5, colGapMm: 2 });
    expect(t.fields.filter((f) => f.on).map((f) => f.key).sort()).toEqual(["barcode", "name", "shop"]);
    expect(legacyToTemplate(null)).toBeNull();
  });
  it("warns about a missing code and a code too long for the label", () => {
    const t = labelTemplateSchema.parse({ name: "tiny", media: "roll", labelWMm: 20, labelHMm: 12 });
    const base: LabelRunItem = { key: "a", variationId: 1, product: "Rice", variation: null, sku: null, code: "", priceInc: "10", priceExc: "10", qty: 1 };
    expect(layoutLabel(base, t, { shop: "S", sym: "Rs" }).warnings).toContain("No barcode or SKU to print");
    const long = layoutLabel({ ...base, code: "ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789" }, t, { shop: "S", sym: "Rs" });
    expect(long.warnings.some((w) => /too long|thinner/.test(w))).toBe(true);
  });
});

// ---------- thermal printers ----------
const roll: LabelTemplate = labelTemplateSchema.parse({
  name: "Roll", media: "roll", labelWMm: 50, labelHMm: 25, across: 2, colGapMm: 2, leftMm: 1, rollGapMm: 2,
  fields: [{ key: "name", on: true, size: "M", bold: false }, { key: "barcode", on: true, size: "M", bold: false }, { key: "price", on: true, size: "L", bold: true }],
});
const item = (key: string, qty: number, product = "Tea 250g"): LabelRunItem => ({ key, variationId: 1, product, variation: null, sku: "TEA250", code: "TEA250", priceInc: "120.00", priceExc: "114.29", qty });
const tspl: LabelPrinter = { profile: "tspl", dpi: 203, darkness: 8, speed: 4, offsetXMm: 0, offsetYMm: 0, gapMm: null };

describe("TSPL / ZPL", () => {
  it("TSPL for a known 2-up run, identical rows collapsed into PRINT 1,n", () => {
    const { job, labels, skippedLines } = buildThermalJob(roll, [item("a", 5)], { shop: "Shop", sym: "Rs" });
    expect(labels).toBe(5);
    expect(skippedLines).toBe(0);
    expect(job.rows.map((r) => [r.cells.filter(Boolean).length, r.copies])).toEqual([[2, 2], [1, 1]]);
    expect(encodeLabels(job, tspl)).toMatchInlineSnapshot(`
      "SIZE 104 mm,25 mm
      GAP 2 mm,0 mm
      DENSITY 8
      SPEED 4
      DIRECTION 1
      REFERENCE 0,0
      CLS
      TEXT 144,10,"3",0,1,1,"Tea 250g"
      BARCODE 57,35,"128",100,0,0,3,3,"TEA250"
      TEXT 172,136,"2",0,1,1,"TEA250"
      TEXT 112,160,"4",0,1,1,"Rs120.00"
      TEXT 113,160,"4",0,1,1,"Rs120.00"
      TEXT 560,10,"3",0,1,1,"Tea 250g"
      BARCODE 473,35,"128",100,0,0,3,3,"TEA250"
      TEXT 588,136,"2",0,1,1,"TEA250"
      TEXT 528,160,"4",0,1,1,"Rs120.00"
      TEXT 529,160,"4",0,1,1,"Rs120.00"
      PRINT 1,2
      CLS
      TEXT 144,10,"3",0,1,1,"Tea 250g"
      BARCODE 57,35,"128",100,0,0,3,3,"TEA250"
      TEXT 172,136,"2",0,1,1,"TEA250"
      TEXT 112,160,"4",0,1,1,"Rs120.00"
      TEXT 113,160,"4",0,1,1,"Rs120.00"
      PRINT 1,1
      "
    `);
  });
  it("ZPL for the same run uses ^PQn", () => {
    const { job } = buildThermalJob({ ...roll, across: 1 }, [item("a", 3)], { shop: "Shop", sym: "Rs" });
    const z = encodeLabels(job, { ...tspl, profile: "zpl" });
    expect(z.match(/\^XA/g)?.length).toBe(1);
    expect(z).toContain("^PQ3");
    expect(z).toMatchInlineSnapshot(`
      "^XA
      ^PW416^LL200
      ^MNY
      ~SD16^PR4
      ^LH0,0
      ^FO20,10^A0N,22,22^FB376,1,0,C^FH^FDTea 250g\\&^FS
      ^FO57,35^BY3,3^BCN,100,N,N,N^FH^FDTEA250^FS
      ^FO20,136^A0N,19,19^FB376,1,0,C^FH^FDTEA250\\&^FS
      ^FO20,160^A0N,29,29^FB376,1,0,C^FH^FDRs120.00\\&^FS
      ^FO21,160^A0N,29,29^FB376,1,0,C^FH^FDRs120.00\\&^FS
      ^PQ3
      ^XZ
      "
    `);
  });
  it("lines in other scripts are left out, never printed as ?", () => {
    const { job, skippedLines } = buildThermalJob({ ...roll, across: 1 }, [item("m", 1, "ചായ")], { shop: "Shop", sym: "Rs" });
    expect(skippedLines).toBe(1);
    expect(encodeLabels(job, tspl)).not.toContain("?");
  });
  it("label jobs skip the ESC/POS conversion", () => {
    const bytes = jobBytes({ kind: "label", payload: "CLS\r\nPRINT 1,1\r\n", printer: { profile: "tspl" } });
    expect(new TextDecoder().decode(bytes)).toBe("CLS\r\nPRINT 1,1\r\n");
    expect(jobBytes({ kind: "kot", payload: "x", printer: { profile: "escpos" } })[0]).toBe(0x1b);
  });
});

// ---------- the database ----------
const url = process.env.DATABASE_URL;
const run = url ? describe : describe.skip;
const ROLLBACK = new Error("rollback");
async function inRollback(fn: (tx: Tx) => Promise<void>) {
  const client = postgres(url!, { prepare: false, max: 1 });
  const db = drizzle(client, { schema, casing: "snake_case" });
  try { await db.transaction(async (tx) => { await fn(tx); throw ROLLBACK; }).catch((e) => { if (e !== ROLLBACK) throw e; }); }
  finally { await client.end(); }
}
async function fixture(tx: Tx) {
  const [biz] = await tx.execute<{ id: number }>(sql`select id from businesses order by id limit 1`);
  const bid = Number(biz!.id);
  const [usr] = await tx.execute<{ id: number }>(sql`select id from users where business_id = ${bid} limit 1`);
  const [loc] = await tx.execute<{ id: number }>(sql`select id from locations where business_id = ${bid} order by id limit 1`);
  const [unit] = await tx.execute<{ id: number }>(sql`select id from units where business_id = ${bid} limit 1`);
  await tx.execute(sql`delete from label_templates where business_id = ${bid}`);
  const session = { user: { id: Number(usr!.id) }, business: { id: bid, name: "Test shop", currencySymbol: "₹", currencyCode: "INR", settings: {}, timeZone: "Asia/Kolkata" }, permissions: new Set<string>(), locationIds: [Number(loc!.id)] } as unknown as Session;
  const product = async (name: string, barcode: string | null = null, track = false) => {
    const [p] = await tx.execute<{ id: number }>(sql`insert into products (business_id, name, sku, unit_id, track_batches) values (${bid}, ${name}, ${name}, ${unit!.id}, ${track}) returning id`);
    const [v] = await tx.execute<{ id: number }>(sql`insert into variations (business_id, product_id, sku, barcode, sell_price_inc, sell_price_exc) values (${bid}, ${p!.id}, ${name}, ${barcode}, 100, 100) returning id`);
    return { productId: Number(p!.id), variationId: Number(v!.id) };
  };
  return { bid, session, L: Number(loc!.id), U: Number(usr!.id), product };
}

run("labels in the database", () => {
  it("template CRUD and one default", { timeout: 30000 }, async () => {
    await inRollback(async (tx) => {
      const f = await fixture(tx);
      const a = await saveLabelTemplate(tx, f.session, LABEL_PRESETS[0]!.template);
      expect(a.isDefault).toBe(true); // the first one
      const b = await saveLabelTemplate(tx, f.session, LABEL_PRESETS[4]!.template);
      expect(b.isDefault).toBe(false);
      await expect(saveLabelTemplate(tx, f.session, { ...LABEL_PRESETS[4]!.template, name: LABEL_PRESETS[4]!.template.name.toUpperCase() })).rejects.toThrow(/already a template/);
      await expect(saveLabelTemplate(tx, f.session, { ...LABEL_PRESETS[0]!.template, name: "Too wide", across: 9 })).rejects.toThrow(/don't fit across/);
      await setDefaultLabelTemplate(tx, f.session, b.id);
      const defaults = await tx.execute<{ id: number }>(sql`select id from label_templates where business_id = ${f.bid} and is_default`);
      expect(defaults.map((r) => Number(r.id))).toEqual([b.id]);
      const c = await duplicateLabelTemplate(tx, f.session, b.id);
      expect(c.name).toBe(`${b.name} (copy)`);
      expect(c.isDefault).toBe(false);
      expect((await saveLabelTemplate(tx, f.session, { ...c, id: c.id, labelHMm: 30 })).labelHMm).toBe(30);
      await deleteLabelTemplate(tx, f.session, b.id);
      const left = await tx.execute<{ id: number; is_default: boolean }>(sql`select id, is_default from label_templates where business_id = ${f.bid}`);
      expect(left.filter((r) => r.is_default).length).toBe(1);
      expect(await addLabelPresets(tx, f.session, ["a4-65", "roll-50x30"])).toBe(1); // a4-65 is there already
    });
  });

  it("a purchase gives label rows with the received quantity and its own batch", { timeout: 30000 }, async () => {
    await inRollback(async (tx) => {
      const f = await fixture(tx);
      const { productId, variationId } = await f.product("T-lbl-oil", null, true);
      const mk = async () => (await tx.execute<{ id: number }>(sql`insert into documents (public_id, business_id, location_id, type, status, doc_no, doc_date, created_by) values (${"t" + Math.random()}, ${f.bid}, ${f.L}, 'purchase', 'received', ${"PUR-T" + Math.random()}, now(), ${f.U}) returning id`))[0]!.id;
      const d1 = Number(await mk()), d2 = Number(await mk());
      const layer = (doc: number, qty: number, lot: string) => tx.execute(sql`insert into stock_layers (business_id, location_id, variation_id, product_id, source_document_id, received_at, unit_cost, qty_in, qty_remaining, lot_number, expiry_date)
        values (${f.bid}, ${f.L}, ${variationId}, ${productId}, ${doc}, now(), 10, ${qty}, ${qty}, ${lot}, '2027-01-31')`);
      await layer(d1, 6, "LOT-A"); await layer(d1, 2.5, "LOT-B"); await layer(d2, 40, "LOT-OTHER");
      const r = await labelRowsForDocument(f.session, d1, tx);
      expect(r!.rows.map((x) => [x.qty, x.batch, x.expiry])).toEqual([[6, "LOT-A", "2027-01-31"], [3, "LOT-B", "2027-01-31"]]);
      expect(await labelRowsForDocument({ ...f.session, business: { ...f.session.business!, id: -1 } } as Session, d1, tx)).toBeNull();
    });
  });

  it("a barcode can be on one item only", { timeout: 30000 }, async () => {
    await inRollback(async (tx) => {
      const f = await fixture(tx);
      const a = await f.product("T-lbl-a", "8900000000017");
      await expect(assertBarcodeFree(tx, f.bid, "8900000000017")).rejects.toThrow(/already on "T-lbl-a"/);
      await assertBarcodeFree(tx, f.bid, "8900000000017", [a.variationId]); // its own
      await expect(f.product("T-lbl-b", "8900000000017")).rejects.toThrow();
    });
  });

  it("generated barcodes are unique, valid in-store EAN-13s, only for items without one", { timeout: 30000 }, async () => {
    await inRollback(async (tx) => {
      const f = await fixture(tx);
      const a = await f.product("T-lbl-g1"), b = await f.product("T-lbl-g2"), c = await f.product("T-lbl-g3", "1234");
      const out = await generateBarcodes(tx, f.session, [a.variationId, b.variationId, c.variationId]);
      expect(Object.keys(out).map(Number).sort()).toEqual([a.variationId, b.variationId].sort());
      const codes = Object.values(out);
      expect(new Set(codes).size).toBe(2);
      for (const x of codes) { expect(x).toMatch(/^20\d{11}$/); expect(isValidGtin("EAN13", x)).toBe(true); }
      const next = await nextInstoreBarcode(tx, f.bid);
      expect(codes).not.toContain(next);
    });
  });
});
