import { describe, expect, it } from "vitest";
import {
  BILL_MAX_SIDE, BILL_SMALL_PHOTO, PDF_IMAGE_MIN_BYTES, billDisplayName, extOf, fitWithin, fmtBytes, isBillType, keepShrunk,
  pdfImageReencodable, photoNeedsShrink, purchaseBillKey, safeDay, safeSegment,
} from "@/lib/purchase-bills";
import { ownerOfKey } from "@/lib/files/config";
import { contentDisposition } from "@/lib/files/drivers";
import { PDFDocument, PDFName, PDFNumber, PDFRawStream } from "pdf-lib";
import { shrinkPdfBytes } from "@/lib/pdf-shrink";

describe("supplier's bill: folder names", () => {
  it("keeps plain names, turns the rest into dashes", () => {
    expect(safeSegment("Fresh Farms Pvt. Ltd.")).toBe("Fresh-Farms-Pvt.-Ltd");
    expect(safeSegment("A/B\\C:D*E?F\"G<H>I|J")).toBe("A-B-C-D-E-F-G-H-I-J");
    expect(safeSegment("Café Müller")).toBe("Cafe-Muller");
  });
  it("never escapes the folder or ends up empty", () => {
    expect(safeSegment("../../etc/passwd")).toBe("etc-passwd");
    expect(safeSegment("..")).toBe("unknown");
    expect(safeSegment("   ")).toBe("unknown");
    expect(safeSegment(null, "no-supplier")).toBe("no-supplier");
    expect(safeSegment("ಕನ್ನಡ ಸ್ಟೋರ್", "no-supplier")).toBe("no-supplier"); // nothing Latin left
  });
  it("is cut to the limit without a trailing dash", () => {
    const s = safeSegment("A".repeat(39) + " B C D");
    expect(s.length).toBeLessThanOrEqual(40);
    expect(s.endsWith("-")).toBe(false);
  });
  it("dates are YYYY-MM-DD or 'undated'", () => {
    expect(safeDay("2026-11-28")).toBe("2026-11-28");
    expect(safeDay("28/11/2026")).toBe("undated");
    expect(safeDay("2026-11-28/../x")).toBe("undated");
    expect(safeDay(undefined)).toBe("undated");
  });
});

describe("supplier's bill: storage key", () => {
  const base = { businessId: 7, supplier: "Fresh Farms", day: "2026-11-28", docNo: "PUR-0042", purchaseId: 42, contentType: "image/webp", unique: "3f2a9c1e-77b0-4c1d-9e0a-1b2c3d4e5f60" };
  it("is <business>/purchases/<supplier>/<date>/<no>-<random>.<ext>", () => {
    expect(purchaseBillKey(base)).toBe("7/purchases/Fresh-Farms/2026-11-28/PUR-0042-3f2a9c1e77b0.webp");
  });
  it("starts with the business id, so the business's own store is used", () => {
    expect(ownerOfKey(purchaseBillKey(base))).toBe(7);
  });
  it("two files of one purchase never share a key", () => {
    const a = purchaseBillKey({ ...base, unique: crypto.randomUUID() });
    const b = purchaseBillKey({ ...base, unique: crypto.randomUUID() });
    expect(a).not.toBe(b);
  });
  it("falls back when the purchase has no number, supplier or date", () => {
    expect(purchaseBillKey({ ...base, supplier: null, docNo: null, day: null, contentType: "application/pdf", unique: "abc" }))
      .toBe("7/purchases/no-supplier/undated/purchase-42-abc.pdf");
  });
  it("a hostile supplier name stays inside its folder", () => {
    const k = purchaseBillKey({ ...base, supplier: "../../8/purchases", docNo: "../x" });
    expect(k.startsWith("7/purchases/")).toBe(true);
    expect(k.split("/")).toHaveLength(5);
    expect(k).not.toContain("..");
  });
  it("refuses a missing business", () => {
    expect(() => purchaseBillKey({ ...base, businessId: 0 })).toThrow();
  });
});

describe("supplier's bill: file types and names", () => {
  it("accepts photos and PDF only", () => {
    for (const t of ["image/jpeg", "image/png", "image/webp", "image/heic", "application/pdf"]) expect(isBillType(t)).toBe(true);
    for (const t of ["image/gif", "text/html", "application/zip", "image/svg+xml", ""]) expect(isBillType(t)).toBe(false);
  });
  it("extension follows what was stored", () => {
    expect(extOf("image/jpeg")).toBe("jpg");
    expect(billDisplayName("IMG_2041.JPG", "image/webp")).toBe("IMG_2041.webp");
    expect(billDisplayName("bill.pdf", "application/pdf")).toBe("bill.pdf");
    expect(billDisplayName("", "image/jpeg")).toBe("bill.jpg");
  });
  it("sizes read plainly", () => {
    expect(fmtBytes(820 * 1024)).toBe("820 KB");
    expect(fmtBytes(3.4 * 1024 * 1024)).toBe("3.4 MB");
    expect(fmtBytes(10)).toBe("1 KB");
  });
});

describe("supplier's bill: shrinking photos", () => {
  it("fits the long side into 2000 px, keeping the shape", () => {
    expect(fitWithin(4032, 3024)).toEqual({ width: 2000, height: 1500, scaled: true });
    expect(fitWithin(3024, 4032)).toEqual({ width: 1500, height: 2000, scaled: true });
    expect(fitWithin(1200, 1600)).toEqual({ width: 1200, height: 1600, scaled: false });
    expect(fitWithin(BILL_MAX_SIDE, 10)).toEqual({ width: BILL_MAX_SIDE, height: 10, scaled: false });
    expect(fitWithin(40000, 10).height).toBe(1);
  });
  it("re-encodes big photos, leaves small ones alone", () => {
    expect(photoNeedsShrink({ size: 4_000_000, width: 4032, height: 3024, type: "image/jpeg" })).toBe(true);
    expect(photoNeedsShrink({ size: 200_000, width: 3000, height: 1000, type: "image/jpeg" })).toBe(true); // too wide
    expect(photoNeedsShrink({ size: BILL_SMALL_PHOTO - 1, width: 1200, height: 900, type: "image/webp" })).toBe(false);
    expect(photoNeedsShrink({ size: 200 * 1024, width: 1200, height: 900, type: "image/png" })).toBe(true);
  });
  it("keeps the shrunk copy only when it saves at least 5 %", () => {
    expect(keepShrunk(1000, 500)).toBe(true);
    expect(keepShrunk(1000, 960)).toBe(false);
    expect(keepShrunk(1000, 1200)).toBe(false);
    expect(keepShrunk(1000, 0)).toBe(false);
    expect(keepShrunk(1000, null)).toBe(false);
  });
});

describe("supplier's bill: shrinking PDFs", () => {
  const scan = { filter: "DCTDecode", bitsPerComponent: 8, colorSpace: "DeviceRGB", isMask: false, hasDecode: false, bytes: 2_000_000 };
  it("re-encodes a big plain JPEG page scan", () => {
    expect(pdfImageReencodable(scan)).toBe(true);
    expect(pdfImageReencodable({ ...scan, colorSpace: "DeviceGray" })).toBe(true);
    expect(pdfImageReencodable({ ...scan, filter: ["DCTDecode"] })).toBe(true);
    expect(pdfImageReencodable({ ...scan, colorSpace: "ICCBased", components: 3 })).toBe(true);
  });
  it("leaves everything else exactly as it was", () => {
    expect(pdfImageReencodable({ ...scan, bytes: PDF_IMAGE_MIN_BYTES - 1 })).toBe(false); // logos, stamps
    expect(pdfImageReencodable({ ...scan, filter: "FlateDecode" })).toBe(false);
    expect(pdfImageReencodable({ ...scan, filter: ["FlateDecode", "DCTDecode"] })).toBe(false);
    expect(pdfImageReencodable({ ...scan, filter: "JBIG2Decode" })).toBe(false);
    expect(pdfImageReencodable({ ...scan, colorSpace: "DeviceCMYK" })).toBe(false);
    expect(pdfImageReencodable({ ...scan, colorSpace: "ICCBased", components: 4 })).toBe(false);
    expect(pdfImageReencodable({ ...scan, colorSpace: "Indexed" })).toBe(false);
    expect(pdfImageReencodable({ ...scan, isMask: true })).toBe(false);
    expect(pdfImageReencodable({ ...scan, hasDecode: true })).toBe(false);
    expect(pdfImageReencodable({ ...scan, bitsPerComponent: 1 })).toBe(false);
    expect(pdfImageReencodable({ ...scan, filter: null })).toBe(false);
  });
});

describe("download links", () => {
  it("save under the file's name, with a plain-ASCII fallback", () => {
    expect(contentDisposition("bill.pdf")).toBe(`attachment; filename="bill.pdf"; filename*=UTF-8''bill.pdf`);
    expect(contentDisposition('Café "x".webp')).toBe(`attachment; filename="Cafe x.webp"; filename*=UTF-8''Caf%C3%A9%20%22x%22.webp`);
    expect(contentDisposition("ಬಿಲ್")).toContain(`filename="file"`);
  });
});

// ── PDF rewrite (lib/pdf-shrink.ts) on a real PDF, with a fake re-encoder in place of the browser's canvas ──────────

/** A JPEG header pdf-lib can read (SOF0 with the size), padded with comment segments to `bytes`. */
function fakeJpeg(width: number, height: number, bytes: number, fill = 0x41): Uint8Array {
  const parts: number[] = [0xff, 0xd8];
  parts.push(0xff, 0xc0, 0x00, 0x11, 0x08, height >> 8, height & 255, width >> 8, width & 255, 0x03, 1, 0x22, 0, 2, 0x11, 1, 3, 0x11, 1);
  let left = bytes - parts.length - 2;
  while (left > 4) {
    const n = Math.min(65533, left - 4);
    parts.push(0xff, 0xfe, (n + 2) >> 8, (n + 2) & 255, ...new Array<number>(n).fill(fill));
    left -= n + 4;
  }
  parts.push(0xff, 0xd9);
  return new Uint8Array(parts);
}
async function billPdf() {
  const doc = await PDFDocument.create();
  const page = doc.addPage([595, 842]);
  const scan = await doc.embedJpg(fakeJpeg(4000, 5600, 1_500_000));
  const logo = await doc.embedJpg(fakeJpeg(200, 100, 20_000, 0x42));
  page.drawImage(scan, { x: 0, y: 0, width: 595, height: 842 });
  page.drawImage(logo, { x: 10, y: 800, width: 60, height: 30 });
  page.drawText("Fresh Farms — Bill 118", { x: 20, y: 780, size: 12 });
  return doc.save();
}
function imagesOf(doc: PDFDocument) {
  const out: Array<{ w: number; h: number; bytes: number; cs: string }> = [];
  for (const [, o] of doc.context.enumerateIndirectObjects()) {
    if (!(o instanceof PDFRawStream) || o.dict.get(PDFName.of("Subtype")) !== PDFName.of("Image")) continue;
    out.push({ w: (o.dict.get(PDFName.of("Width")) as PDFNumber).asNumber(), h: (o.dict.get(PDFName.of("Height")) as PDFNumber).asNumber(), bytes: o.contents.length, cs: String(o.dict.get(PDFName.of("ColorSpace"))) });
  }
  return out.sort((a, b) => b.bytes - a.bytes);
}

describe("supplier's bill: PDF rewrite", () => {
  it("re-encodes the big scan, keeps the logo and the page text", async () => {
    const input = await billPdf();
    const seen: number[] = [];
    const r = await shrinkPdfBytes(input, async (jpeg) => { seen.push(jpeg.length); return { bytes: fakeJpeg(1429, 2000, 300_000), width: 1429, height: 2000 }; });
    expect(seen).toEqual([1_500_000]); // the 20 KB logo was never touched
    expect(r).not.toBeNull();
    expect(r!.images).toBe(1);
    expect(r!.bytes.length).toBeLessThan(input.length / 3);
    const out = await PDFDocument.load(r!.bytes);
    expect(out.getPageCount()).toBe(1);
    const imgs = imagesOf(out);
    expect(imgs[0]).toMatchObject({ w: 1429, h: 2000, bytes: 300_000, cs: "/DeviceRGB" });
    expect(imgs[1]).toMatchObject({ w: 200, h: 100, bytes: 20_000 });
  });
  it("gives up (null = send the original) when nothing gets smaller", async () => {
    const input = await billPdf();
    expect(await shrinkPdfBytes(input, async () => null)).toBeNull();
    expect(await shrinkPdfBytes(input, async () => ({ bytes: fakeJpeg(4000, 5600, 1_490_000), width: 4000, height: 5600 }))).toBeNull(); // < 5 %
  });
  it("gives up on a file that isn't a PDF", async () => {
    expect(await shrinkPdfBytes(new TextEncoder().encode("not a pdf"), async () => null)).toBeNull();
  });
});
