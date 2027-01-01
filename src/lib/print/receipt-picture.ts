import { cutBands, MAX_ROWS, pictureDots, toDots, type Band, type Rect } from "./picture";

/**
 * BROWSER ONLY. Draws a receipt page (print/doc/sale/[id], loaded in a frame on this page) as a 1-bit picture at the
 * printer's dots (lib/print/picture.ts). The receipt's own HTML and styles go into an SVG image, which the browser
 * draws itself, so the Arabic shaping, the fonts, the logo and the QR are the ones of the page. Chrome, Edge and the
 * Android app allow reading such a drawing back; a browser that doesn't throws here, and the caller opens the usual
 * print dialog instead.
 */
const XHTML = "http://www.w3.org/1999/xhtml";
const asDataUrl = async (url: string): Promise<string> => {
  const r = await fetch(url);
  if (!r.ok) throw new Error(`${url}: ${r.status}`);
  const b = await r.blob();
  return new Promise((ok, no) => { const f = new FileReader(); f.onload = () => ok(f.result as string); f.onerror = () => no(f.error); f.readAsDataURL(b); });
};

/** Every style rule of the page as text, and the fonts it declares. A picture may load nothing, so other addresses go. */
function pageRules(doc: Document): { css: string; fonts: Array<{ rule: CSSFontFaceRule; base: string }> } {
  const css: string[] = [], fonts: Array<{ rule: CSSFontFaceRule; base: string }> = [];
  const View = doc.defaultView as unknown as typeof globalThis;
  const walk = (sheet: CSSStyleSheet) => {
    let rules: CSSRuleList;
    try { rules = sheet.cssRules; } catch { return; } // another site's sheet
    for (const r of rules) {
      if (r instanceof View.CSSFontFaceRule) fonts.push({ rule: r, base: sheet.href ?? doc.baseURI });
      else if (r instanceof View.CSSImportRule) { if (r.styleSheet) walk(r.styleSheet); }
      else css.push(r.cssText.replace(/url\((?!["']?data:)[^)]*\)/g, "none"));
    }
  };
  for (const s of doc.styleSheets) walk(s);
  return { css: css.join("\n"), fonts };
}

const bare = (s: string) => s.replace(/["']/g, "").trim().toLowerCase();
/** The fonts the page really used (the browser loaded them), with their files inside. */
async function usedFonts(doc: Document, fonts: ReturnType<typeof pageRules>["fonts"]): Promise<string> {
  const loaded = new Set([...doc.fonts].filter((f) => f.status === "loaded").map((f) => `${bare(f.family)}|${f.weight}|${f.style}|${f.unicodeRange.replace(/\s/g, "").toUpperCase()}`));
  const out = await Promise.all(fonts.map(async ({ rule, base }) => {
    const p = (n: string) => rule.style.getPropertyValue(n);
    const range = p("unicode-range") || "U+0-10FFFF";
    if (!loaded.has(`${bare(p("font-family"))}|${p("font-weight") || "normal"}|${p("font-style") || "normal"}|${range.replace(/\s/g, "").toUpperCase()}`)) return "";
    const src = /url\((["']?)(.+?)\1\)/.exec(p("src"))?.[2];
    if (!src) return "";
    const data = src.startsWith("data:") ? src : await asDataUrl(new URL(src, base).href);
    return `@font-face{font-family:${p("font-family")};font-weight:${p("font-weight") || "normal"};font-style:${p("font-style") || "normal"};unicode-range:${range};src:url("${data}")}`;
  }));
  return out.join("\n");
}

/**
 * Every slip on the page, top to bottom: a bill is one; an order may be the order bill and the kitchen's slip, each
 * printed on its own so the printer cuts between them.
 */
export async function drawReceipts(doc: Document, paperWidthMm: number): Promise<Band[][]> {
  const out: Band[][] = [];
  const n = Math.max(1, doc.querySelectorAll(".receipt").length);
  for (let i = 0; i < n; i++) out.push(await drawReceipt(doc, paperWidthMm, i));
  return out;
}

/** The receipt in `doc` (the `nth` on the page) as bands for a printer `paperWidthMm` wide. Throws when it can't be drawn. */
export async function drawReceipt(doc: Document, paperWidthMm: number, nth = 0): Promise<Band[]> {
  const el = doc.querySelectorAll<HTMLElement>(".receipt")[nth];
  if (!el) throw new Error("No receipt on the page");
  if (!doc.getElementById("picture-css")) {
    const st = doc.createElement("style");
    st.id = "picture-css"; st.textContent = ".no-print{display:none!important}";
    doc.head.appendChild(st);
  }
  await Promise.race([doc.fonts.ready, new Promise((r) => setTimeout(r, 3000))]);
  const imgs = [...el.querySelectorAll("img")];
  await Promise.all(imgs.map((i) => i.decode().catch(() => undefined)));

  const box = el.getBoundingClientRect();
  const dots = pictureDots(paperWidthMm), k = dots / box.width, rows = Math.ceil(box.height * k);
  if (!box.width || !rows) throw new Error("The receipt is empty");
  if (rows > MAX_ROWS) throw new Error("The receipt is too long for a picture");

  const copy = el.cloneNode(true) as HTMLElement;
  copy.style.margin = "0";
  copy.style.width = `${box.width}px`;
  copy.querySelectorAll("script, .no-print").forEach((n) => n.remove());
  const photos: Rect[] = [];
  await Promise.all([...copy.querySelectorAll("img")].map(async (c, i) => {
    const r = imgs[i]!.getBoundingClientRect();
    try {
      c.src = await asDataUrl(imgs[i]!.currentSrc || imgs[i]!.src);
      c.removeAttribute("srcset"); c.removeAttribute("loading");
      c.style.width = `${r.width}px`; c.style.height = `${r.height}px`;
      photos.push({ x: (r.left - box.left) * k, y: (r.top - box.top) * k, w: r.width * k, h: r.height * k });
    } catch { c.style.visibility = "hidden"; } // a logo on a site that won't hand it over: its space stays, the bill still prints
  }));

  const { css, fonts } = pageRules(doc);
  const parent = getComputedStyle(el.parentElement ?? el);
  const host = document.createElementNS(XHTML, "div") as HTMLElement;
  host.setAttribute("style", `width:${box.width}px;font-family:${parent.fontFamily};font-size:${parent.fontSize};line-height:${parent.lineHeight};color:#000;background:#fff`);
  const style = document.createElementNS(XHTML, "style");
  style.textContent = `${await usedFonts(doc, fonts)}\n${css}`;
  host.appendChild(style); host.appendChild(document.importNode(copy, true));
  // drawn 800 px wide (the receipt in its left part), so styles for narrow phone screens don't apply
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${800 * k}" height="${rows}" viewBox="0 0 800 ${rows / k}"><foreignObject x="0" y="0" width="800" height="${rows / k}">${new XMLSerializer().serializeToString(host)}</foreignObject></svg>`;
  const img = new Image();
  img.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
  await img.decode();
  return bandsOf(dots, rows, (ctx) => ctx.drawImage(img, 0, 0), photos);
}

function bandsOf(w: number, h: number, draw: (ctx: CanvasRenderingContext2D) => void, photos: Rect[] = []): Band[] {
  const canvas = document.createElement("canvas");
  canvas.width = w; canvas.height = h;
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  if (!ctx) throw new Error("This browser can't draw the receipt");
  ctx.fillStyle = "#fff"; ctx.fillRect(0, 0, w, h);
  draw(ctx);
  const px = ctx.getImageData(0, 0, w, h).data; // throws where the browser won't hand the drawing back
  const grey = new Uint8Array(w * h);
  for (let i = 0; i < grey.length; i++) grey[i] = px[i * 4]! * 0.299 + px[i * 4 + 1]! * 0.587 + px[i * 4 + 2]! * 0.114;
  const dots = toDots(grey, w, h, photos);
  if (!dots.includes(1)) throw new Error("The receipt came out blank");
  return cutBands(dots, w, h);
}

/** The test page: English and Arabic, and a line that must reach both edges of the paper. */
export function drawTestPage(printer: string, paperWidthMm: number): Band[] {
  const w = pictureDots(paperWidthMm), h = 250;
  return bandsOf(w, h, (ctx) => {
    ctx.fillStyle = "#000"; ctx.textAlign = "center"; ctx.textBaseline = "middle";
    const line = (text: string, y: number, size: number, weight = 400) => { ctx.font = `${weight} ${size}px Arial, sans-serif`; ctx.fillText(text, w / 2, y, w - 16); };
    line("Test print", 40, 44, 700); line("طباعة تجريبية", 92, 40, 700); line(printer, 140, 28);
    ctx.lineWidth = 4; ctx.strokeRect(2, 170, w - 4, 60);
    line("This box must be complete", 200, 24);
  });
}
