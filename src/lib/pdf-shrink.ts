import { PDFArray, PDFDict, PDFDocument, PDFName, PDFNumber, PDFRawStream } from "pdf-lib";
import { keepShrunk, pdfImageReencodable } from "./purchase-bills";

/**
 * Rewrites a PDF with its large plain-JPEG images re-encoded (docs/modules/purchases.md § Supplier's bill). The
 * re-encoding itself is passed in — the browser decodes and saves through a canvas (components/purchases/shrinkBill.ts),
 * tests pass a fake. Pages, text, fonts and every other image are kept as they are.
 * Returns the new bytes, or null when the file can't be read (encrypted, broken) or nothing got smaller.
 */
export type Reencode = (jpeg: Uint8Array) => Promise<{ bytes: Uint8Array; width: number; height: number } | null>;

const N = (n: string) => PDFName.of(n);
const nameOf = (v: unknown) => (v instanceof PDFName ? v.decodeText() : null);

export async function shrinkPdfBytes(input: Uint8Array, reencode: Reencode): Promise<{ bytes: Uint8Array; images: number } | null> {
  let doc: PDFDocument;
  try { doc = await PDFDocument.load(input, { updateMetadata: false }); } catch { return null; }
  let images = 0;
  for (const [ref, obj] of doc.context.enumerateIndirectObjects()) {
    if (!(obj instanceof PDFRawStream)) continue;
    const d = obj.dict;
    if (nameOf(d.get(N("Subtype"))) !== "Image") continue;
    const f = d.lookup(N("Filter"));
    const filter = f instanceof PDFArray ? f.asArray().map((x) => nameOf(x) ?? "?") : nameOf(f);
    const cs = d.lookup(N("ColorSpace"));
    let colorSpace: string | null = nameOf(cs), components: number | null = null;
    if (cs instanceof PDFArray) {
      colorSpace = nameOf(cs.get(0));
      const icc = colorSpace === "ICCBased" ? cs.lookup(1) : null;
      const iccDict = icc instanceof PDFRawStream ? icc.dict : icc instanceof PDFDict ? icc : null;
      const n = iccDict?.lookup(N("N"));
      components = n instanceof PDFNumber ? n.asNumber() : null;
    }
    const bpc = d.lookup(N("BitsPerComponent"));
    if (!pdfImageReencodable({
      filter, colorSpace, components, bitsPerComponent: bpc instanceof PDFNumber ? bpc.asNumber() : null,
      isMask: d.has(N("ImageMask")) || d.has(N("SMaskInData")), hasDecode: d.has(N("Decode")), bytes: obj.contents.length,
    })) continue;
    const out = await reencode(obj.contents).catch(() => null);
    if (!out || !keepShrunk(obj.contents.length, out.bytes.length)) continue;
    const nd = d.clone(doc.context);
    nd.set(N("Width"), PDFNumber.of(out.width)); nd.set(N("Height"), PDFNumber.of(out.height));
    nd.set(N("ColorSpace"), N("DeviceRGB")); nd.set(N("BitsPerComponent"), PDFNumber.of(8)); nd.set(N("Filter"), N("DCTDecode"));
    nd.delete(N("DecodeParms"));
    doc.context.assign(ref, PDFRawStream.of(nd, out.bytes));
    images++;
  }
  const bytes = await doc.save({ useObjectStreams: true, addDefaultPage: false, updateFieldAppearances: false });
  return keepShrunk(input.length, bytes.length) ? { bytes, images } : null;
}
