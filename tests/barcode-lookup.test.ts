import { describe, it, expect } from "vitest";
import { classifyCode, lookupGtin, LookupUnavailable, matchCategory, nameWithSize, parseOpenFacts, parseUpcItemDb, pieceUnit } from "../src/lib/barcode/lookup";

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

describe("classifyCode", () => {
  it("knows makers' retail barcodes", () => {
    expect(classifyCode("5449000000996").kind).toBe("EAN13"); // Coca-Cola 330 ml
    expect(classifyCode("96385074").kind).toBe("EAN8");
    expect(classifyCode("012000001291").kind).toBe("UPCA");
    expect(classifyCode(" 5449000000996 ").code).toBe("5449000000996");
  });
  it("leaves shop-made and other codes alone", () => {
    expect(classifyCode("2000000000015").kind).toBe("instore"); // our Generate / scale prefix 2
    expect(classifyCode("5449000000997").kind).toBe("other"); // wrong check digit
    expect(classifyCode("P00012").kind).toBe("other");
  });
  it("reads a carton GTIN-14 as the item's EAN-13", () => {
    expect(classifyCode("05449000000996")).toEqual({ kind: "EAN13", code: "5449000000996" });
  });
});

describe("parsing", () => {
  it("Open Food Facts", () => {
    const i = parseOpenFacts("5449000000996", "EAN13", "Open Food Facts", { status: 1, product: { product_name: "Coca-Cola", brands: "Coca-Cola, The Coca-Cola Company", quantity: "330 ml", categories: "Beverages, Carbonated drinks, en:sodas", image_front_url: "https://images.openfoodfacts.org/x.jpg" } });
    expect(i).toMatchObject({ name: "Coca-Cola 330 ml", brand: "Coca-Cola", quantity: "330 ml", categories: ["Beverages", "Carbonated drinks", "sodas"], imageUrl: "https://images.openfoodfacts.org/x.jpg" });
    expect(parseOpenFacts("1", "EAN13", "x", { status: 0 })).toBeNull();
  });
  it("UPCitemdb", () => {
    const i = parseUpcItemDb("0194252707456", "EAN13", { code: "OK", items: [{ title: "Apple iPhone 13 128GB", brand: "Apple", category: "Electronics > Cell Phones > Smartphones", images: ["http://x/a.jpg", "https://x/b.jpg"] }] });
    expect(i).toMatchObject({ name: "Apple iPhone 13 128GB", brand: "Apple", categories: ["Electronics", "Cell Phones", "Smartphones"], imageUrl: "https://x/b.jpg", source: "UPCitemdb" });
    expect(parseUpcItemDb("1", "EAN13", { code: "OK", items: [] })).toBeNull();
  });
  it("adds the pack size once", () => {
    expect(nameWithSize("Pepsi", "500 ml")).toBe("Pepsi 500 ml");
    expect(nameWithSize("Pepsi 500ml", "500 ml")).toBe("Pepsi 500ml");
  });
});

describe("lookupGtin", () => {
  it("asks UPCitemdb only when the Open … Facts lists don't know the code, and pads UPC-A for them", async () => {
    const urls: string[] = [];
    const f = async (url: string) => {
      urls.push(url);
      if (url.includes("upcitemdb")) return json({ code: "OK", items: [{ title: "Thing" }] });
      return json({ status: 0 }, 404);
    };
    expect((await lookupGtin("012000001291", "UPCA", f))?.name).toBe("Thing");
    expect(urls.filter((u) => u.includes("/api/v2/product/0012000001291.json"))).toHaveLength(3);
  });
  it("says not found only when a source answered", async () => {
    expect(await lookupGtin("5449000000996", "EAN13", async () => json({ status: 0 }, 404))).toBeNull();
    await expect(lookupGtin("5449000000996", "EAN13", async () => { throw new Error("offline"); })).rejects.toBeInstanceOf(LookupUnavailable);
  });
});

describe("matchCategory", () => {
  const cats = [{ id: 1, name: "Beverages", parentId: null }, { id: 2, name: "Soda", parentId: 1 }, { id: 3, name: "Mobiles", parentId: null }, { id: 4, name: "Smartphones", parentId: 3 }];
  it("prefers the most specific match", () => {
    expect(matchCategory(cats, ["Beverages", "Carbonated drinks", "sodas"])).toEqual({ categoryId: 1, subCategoryId: 2 });
    expect(matchCategory(cats, ["Electronics", "Cell Phones", "Smartphones"])).toEqual({ categoryId: 3, subCategoryId: 4 });
    expect(matchCategory(cats, ["Toys"])).toEqual({ categoryId: null, subCategoryId: null });
  });
});

describe("pieceUnit (Scan to add: the unit a product made from a scan is sold in)", () => {
  it("finds pcs / piece / nos / each, else the only unit, else none", () => {
    expect(pieceUnit([{ name: "Kilogram", shortName: "kg" }, { name: "Pieces", shortName: "Pc(s)" }, { name: "Piece", shortName: "pcs" }])?.shortName).toBe("Pc(s)");
    expect(pieceUnit([{ name: "Nos", shortName: "N" }, { name: "Litre", shortName: "l" }])?.name).toBe("Nos");
    expect(pieceUnit([{ name: "Box", shortName: "bx" }])?.name).toBe("Box");
    expect(pieceUnit([{ name: "Kilogram", shortName: "kg" }, { name: "Litre", shortName: "l" }])).toBeUndefined();
  });
});
