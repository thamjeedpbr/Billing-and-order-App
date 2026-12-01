/**
 * A company's own HTML header / footer and CSS on a print template (docs/33 §4.3, Settings › Print templates).
 * Staff paste it, so it is cleaned before it is stored and again before it prints: only layout tags and attributes
 * stay; scripts, frames, forms, event handlers and `javascript:` links are dropped. The output is rebuilt from an
 * allow-list (never the input passed through), so a tag the reader mis-parses can only lose content, not add code.
 * Pure: runs on the Worker and in the browser (the editor's live preview).
 */

const TAGS = new Set([
  "div", "span", "p", "br", "hr", "b", "strong", "i", "em", "u", "s", "small", "sub", "sup", "mark",
  "h1", "h2", "h3", "h4", "h5", "h6", "img", "figure", "figcaption",
  "table", "thead", "tbody", "tfoot", "tr", "td", "th", "colgroup", "col", "caption",
  "ul", "ol", "li", "dl", "dt", "dd", "blockquote", "pre", "code", "font", "center", "a", "header", "footer", "section",
]);
const VOID = new Set(["br", "hr", "img", "col"]);
/** dropped with everything inside them */
const RAW = new Set(["script", "style", "iframe", "frame", "frameset", "object", "embed", "applet", "noscript", "template", "textarea", "title", "xmp", "svg", "math", "select", "button", "form", "base", "link", "meta"]);
const ATTRS = new Set(["style", "class", "align", "valign", "width", "height", "colspan", "rowspan", "dir", "lang", "src", "alt", "title", "border", "cellpadding", "cellspacing", "bgcolor", "color", "face", "size", "href"]);

/** `{{logo}}` and friends: filled in after cleaning (fillPlaceholders), so they may stand where a link goes. */
const PLACEHOLDER = /^\{\{\s*[a-z_]+\s*\}\}$/;
const SAFE_SRC = /^(https?:\/\/|data:image\/(png|jpe?g|gif|webp|svg\+xml);base64,)/i;
const SAFE_HREF = /^(https?:\/\/|mailto:|tel:)/i;
const BAD_STYLE = /expression\s*\(|javascript:|vbscript:|behavior\s*:|-moz-binding|@import|<|url\s*\(\s*['"]?\s*(?!https?:|data:image\/)/i;

const esc = (v: string) => v.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
/** text between tags: no new tags can start; entities the author wrote stay as they are */
const escText = (v: string) => v.replace(/</g, "&lt;").replace(/>/g, "&gt;");
const decode = (v: string) => v.replace(/&#x([0-9a-f]+);?/gi, (_, h: string) => String.fromCodePoint(parseInt(h, 16))).replace(/&#(\d+);?/g, (_, d: string) => String.fromCodePoint(Number(d))).replace(/&colon;/gi, ":").replace(/&tab;|&newline;/gi, "").replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");

function cleanAttr(tag: string, name: string, raw: string): string | null {
  if (!ATTRS.has(name)) return null;
  const v = decode(raw).trim();
  if (name === "src") return tag === "img" && (SAFE_SRC.test(v) || PLACEHOLDER.test(v)) ? v : null;
  if (name === "href") return tag === "a" && (SAFE_HREF.test(v.replace(/[\s\u0000-\u001f]/g, "")) || PLACEHOLDER.test(v)) ? v : null;
  if (name === "style") return BAD_STYLE.test(v) ? null : v;
  return v.length > 200 ? v.slice(0, 200) : v;
}

const TAG_RE = /<!--[\s\S]*?(?:-->|$)|<!\[CDATA\[[\s\S]*?(?:\]\]>|$)|<![^>]*>?|<\?[^>]*>?|<(\/?)([a-zA-Z][a-zA-Z0-9-]*)((?:\s+[^\s"'>/=]+(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s"'=<>`]+))?)*)\s*(\/?)>/g;
const ATTR_RE = /([^\s"'>/=]+)(?:\s*=\s*("([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;

/** The company's HTML, safe to print: allowed tags and attributes only, every open tag closed. */
export function sanitizeHtml(input: string | null | undefined): string {
  const src = (input ?? "").slice(0, 60_000);
  let out = "";
  const open: string[] = [];
  let i = 0;
  TAG_RE.lastIndex = 0;
  for (let m = TAG_RE.exec(src); m; m = TAG_RE.exec(src)) {
    out += escText(src.slice(i, m.index));
    i = TAG_RE.lastIndex;
    const [, close, rawName, attrs = ""] = m;
    if (!rawName) continue; // comment, doctype, processing instruction, CDATA: dropped
    const tag = rawName.toLowerCase();
    if (RAW.has(tag)) {
      if (close) continue;
      // skip to its closing tag (or the end): nothing inside prints
      const end = src.toLowerCase().indexOf(`</${tag}`, i);
      if (end < 0) { i = src.length; break; }
      const gt = src.indexOf(">", end);
      i = gt < 0 ? src.length : gt + 1;
      TAG_RE.lastIndex = i;
      continue;
    }
    if (!TAGS.has(tag)) continue;
    if (close) {
      const at = open.lastIndexOf(tag);
      if (at < 0) continue;
      while (open.length > at) out += `</${open.pop()}>`;
      continue;
    }
    let a = "";
    ATTR_RE.lastIndex = 0;
    for (let am = ATTR_RE.exec(attrs); am; am = ATTR_RE.exec(attrs)) {
      const name = am[1]!.toLowerCase();
      const v = cleanAttr(tag, name, am[3] ?? am[4] ?? am[5] ?? "");
      if (v !== null) a += ` ${name}="${esc(v)}"`;
    }
    if (tag === "a") a += ` rel="noopener noreferrer" target="_blank"`;
    out += `<${tag}${a}>`;
    if (!VOID.has(tag)) open.push(tag);
  }
  out += escText(src.slice(i));
  while (open.length) out += `</${open.pop()}>`;
  return out;
}

/**
 * The company's CSS: no way out of the <style> tag, no imports, no scripts in styles, images only from https / data.
 * It prints nested under `.tpl` (scopedCss), so it styles the page and nothing else on the screen.
 */
export function sanitizeCss(input: string | null | undefined): string {
  return (input ?? "")
    .slice(0, 20_000)
    .replace(/<\/?\s*style/gi, "")
    .replace(/</g, "")
    .replace(/@import[^;]*;?/gi, "")
    .replace(/expression\s*\(|javascript:|vbscript:|behavior\s*:|-moz-binding/gi, "")
    .replace(/url\s*\(\s*(['"]?)\s*(?!https?:|data:image\/)[^)]*\)/gi, "none");
}

/** Wrapped so every rule only reaches inside the template (CSS nesting: `.tpl { .items th { … } }`). */
export const scopedCss = (css: string | null | undefined) => {
  const c = sanitizeCss(css).trim();
  return c ? `.tpl {\n${c}\n}` : "";
};

export const PLACEHOLDERS: Array<[string, string]> = [
  ["name", "Business name"], ["name_ar", "Business name in Arabic"], ["branch", "Branch"], ["address", "Branch address"],
  ["phone", "Phone"], ["email", "Email"], ["tax_label", "Tax no. label (GSTIN, VAT no.)"], ["tax_no", "Our tax number"], ["cr_no", "CR / registration no."],
  ["logo", "Logo link (for <img src>)"], ["title", "Document heading"], ["title_ar", "Heading in Arabic"], ["number", "Document number"],
  ["date", "Document date"], ["customer", "Customer name"],
];

/** `{{name}}` → the value, HTML-escaped; unknown names print as nothing. Runs on cleaned HTML. */
export function fillPlaceholders(html: string, values: Record<string, string | null | undefined>): string {
  return html.replace(/\{\{\s*([a-z_]+)\s*\}\}/g, (_, k: string) => esc(values[k] ?? ""));
}
