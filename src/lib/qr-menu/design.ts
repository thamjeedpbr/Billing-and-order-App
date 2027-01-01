/**
 * docs/42 — a pasted design (HTML and CSS made by the owner's AI) turned into something safe to show on a public page
 * that shares its web address with the staff app.
 *
 * Nothing pasted is ever passed on as text to be parsed again. The HTML is read into a small tree of allowed tags and
 * attributes, which the page draws with React; the CSS is read into rules and written out again from what was
 * understood, each selector kept inside the menu page. What isn't on the lists is left out and reported in `removed`.
 * Pure (no DOM), so the server is the one that cleans.
 */

export const DESIGN_VERSION = 1, MAX_DESIGN_BYTES = 60 * 1024, MAX_BLOCKS = 8;
/** a string is text (it may hold {{placeholders}}); an element is [tag, attributes, children] */
export type DesignNode = string | [tag: string, attrs: Record<string, string>, children: DesignNode[]];
export type CleanDesign = { css: string; item: DesignNode[] | null; blocks: Array<{ id: string; title: string; nodes: DesignNode[] }> };
export type DesignResult =
  | { ok: true; name: string; version: number; colors: Record<string, string>; clean: CleanDesign; removed: string[] }
  | { ok: false; error: string; removed: string[] };

// ── Reading HTML ───────────────────────────────────────────────────────────────────────────────────────────────────

type El = { tag: string; attrs: Map<string, string>; kids: Array<El | string> };
const VOID = new Set(["br", "hr", "img", "input", "link", "meta", "area", "base", "col", "embed", "source", "track", "wbr", "param"]);
/** what is inside is text, whatever it looks like */
const RAW = new Set(["script", "style", "textarea", "title", "xmp", "iframe", "noembed", "noframes", "noscript", "plaintext"]);
const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: "\u00a0", middot: "·", bull: "•", hellip: "…", ndash: "–", mdash: "—", lsquo: "‘", rsquo: "’", ldquo: "“", rdquo: "”", times: "×", copy: "©", reg: "®", deg: "°", star: "☆", starf: "★", hearts: "♥", rarr: "→", larr: "←", euro: "€", pound: "£", frac12: "½" };
const decode = (t: string) => t.replace(/&(?:#(\d{1,7})|#x([0-9a-f]{1,6})|([a-z][a-z0-9]{1,12}));/gi, (all, dec: string, hex: string, name: string) => {
  if (name) return ENTITIES[name.toLowerCase()] ?? all;
  const n = dec ? Number(dec) : parseInt(hex, 16);
  return n >= 32 && n <= 0x10ffff && !(n >= 0xd800 && n <= 0xdfff) ? String.fromCodePoint(n) : "";
});

function readHtml(src: string): El {
  const root: El = { tag: "#root", attrs: new Map(), kids: [] };
  const stack: El[] = [root];
  const top = () => stack[stack.length - 1]!;
  const close = (tag: string) => { const at = stack.map((e) => e.tag).lastIndexOf(tag); if (at > 0) stack.length = at; };
  let i = 0;
  while (i < src.length) {
    const lt = src.indexOf("<", i);
    if (lt < 0) { top().kids.push(decode(src.slice(i))); break; }
    if (lt > i) top().kids.push(decode(src.slice(i, lt)));
    if (src.startsWith("<!--", lt)) { const e = src.indexOf("-->", lt + 4); i = e < 0 ? src.length : e + 3; continue; }
    if (/^<[!?]/.test(src.slice(lt, lt + 2))) { const e = src.indexOf(">", lt); i = e < 0 ? src.length : e + 1; continue; }
    const end = /^<\/([a-zA-Z][\w:-]*)[^>]*>/.exec(src.slice(lt, lt + 200));
    if (end) { close(end[1]!.toLowerCase()); i = lt + end[0].length; continue; }
    const open = /^<([a-zA-Z][\w:-]*)/.exec(src.slice(lt, lt + 80));
    if (!open) { top().kids.push("<"); i = lt + 1; continue; }
    const tag = open[1]!.toLowerCase(), attrs = new Map<string, string>();
    i = lt + open[0].length;
    let selfClosed = false;
    for (;;) {
      while (i < src.length && /[\s/]/.test(src[i]!)) { selfClosed = src[i] === "/"; i++; }
      if (i >= src.length) break;
      if (src[i] === ">") { i++; break; }
      selfClosed = false;
      const s = i;
      while (i < src.length && !/[\s=>/]/.test(src[i]!)) i++;
      if (i === s) { i++; continue; }
      const name = src.slice(s, i).toLowerCase();
      while (i < src.length && /\s/.test(src[i]!)) i++;
      let value = "";
      if (src[i] === "=") {
        i++;
        while (i < src.length && /\s/.test(src[i]!)) i++;
        const q = src[i];
        if (q === '"' || q === "'") { const e = src.indexOf(q, i + 1); value = src.slice(i + 1, e < 0 ? src.length : e); i = e < 0 ? src.length : e + 1; }
        else { const v = i; while (i < src.length && !/[\s>]/.test(src[i]!)) i++; value = src.slice(v, i); }
      }
      if (!attrs.has(name)) attrs.set(name, decode(value));
    }
    const el: El = { tag, attrs, kids: [] };
    if (tag === "li") { const li = stack.map((e) => e.tag).lastIndexOf("li"), list = Math.max(...["ul", "ol"].map((t) => stack.map((e) => e.tag).lastIndexOf(t))); if (li > list) stack.length = li; }
    if (/^(p|div|h[1-6]|ul|ol|figure|hr|section)$/.test(tag) && top().tag === "p") stack.pop();
    top().kids.push(el);
    if (selfClosed || VOID.has(tag)) continue;
    if (RAW.has(tag)) {
      const m = new RegExp(`</${tag}[^>]*>`, "i").exec(src.slice(i));
      el.kids.push(m ? src.slice(i, i + m.index) : src.slice(i));
      i = m ? i + m.index + m[0].length : src.length;
      continue;
    }
    if (stack.length < 60) stack.push(el);
  }
  return root;
}
const isEl = (k: El | string): k is El => typeof k !== "string";
const all = (e: El, tag: string): El[] => e.kids.filter(isEl).flatMap((k) => [...(k.tag === tag ? [k] : []), ...all(k, tag)]);

// ── Values ─────────────────────────────────────────────────────────────────────────────────────────────────────────

/** CSS functions a value may use. `url()` only as the owner's pictures (`image:NAME`) or an SVG gradient (`#d-…`). */
const FUNCTIONS = new Set(("var calc min max clamp rgb rgba hsl hsla hwb lab lch oklab oklch color-mix linear-gradient radial-gradient conic-gradient repeating-linear-gradient repeating-radial-gradient repeating-conic-gradient "
  + "translate translatex translatey translatez translate3d scale scalex scaley scalez scale3d rotate rotatex rotatey rotatez rotate3d skew skewx skewy matrix matrix3d perspective cubic-bezier steps linear "
  + "blur brightness contrast drop-shadow grayscale hue-rotate invert opacity saturate sepia polygon circle ellipse inset path repeat minmax fit-content env counter counters").split(" "));
const DENIED_PROPS = new Set(["behavior", "-moz-binding", "contain", "content-visibility", "container", "container-type", "all"]);
type Pictures = ReadonlyMap<string, string>;

/** A declaration's value as it may be written out, or null with the reason noted. */
function cleanValue(prop: string, value: string, pictures: Pictures, gone: Set<string>): string | null {
  const v = value.replace(/\s+/g, " ").trim();
  if (!v || v.length > 2000) return null;
  // split into quoted strings and the rest: a backslash is only ever allowed in a string, as a character code
  const parts = v.match(/"[^"\n]*"|'[^'\n]*'|[^"']+/g) ?? [];
  if (parts.join("") !== v) return null;
  let bad = false;
  const out = parts.map((p) => {
    if (/^["']/.test(p)) { if (/[<>]/.test(p) || /\\(?![0-9a-fA-F]{1,6})/.test(p)) bad = true; return p; }
    if (/[\\<>{};@]/.test(p)) { bad = true; return ""; }
    return p;
  }).join("");
  if (bad) { gone.add(`${prop} with a character that isn't allowed`); return null; }
  let result = "", at = 0;
  for (const m of out.matchAll(/([a-zA-Z-][\w-]*)?\(/g)) {
    if (m.index < at) continue;
    const fn = (m[1] ?? "").toLowerCase();
    if (fn === "url") {
      const e = out.indexOf(")", m.index), ref = out.slice(m.index + m[0].length, e < 0 ? undefined : e).trim().replace(/^["']|["']$/g, "");
      const pic = /^image:([a-z0-9-]+)$/i.exec(ref);
      const to = pic ? pictures.get(pic[1]!.toLowerCase()) : /^#d-[\w-]+$/.test(ref) ? ref : undefined;
      if (e < 0 || !to) { gone.add(pic ? `picture "${pic[1]}" (not uploaded)` : "url(...)"); return null; }
      result += `${out.slice(at, m.index)}url("${to}")`; at = e + 1;
    } else if (fn && !FUNCTIONS.has(fn)) { gone.add(`${fn}(...)`); return null; }
  }
  return result + out.slice(at);
}

/** One `prop: value` pair, or null. */
function cleanDecl(rawProp: string, rawValue: string, pictures: Pictures, gone: Set<string>): [string, string] | null {
  const prop = rawProp.trim().toLowerCase();
  if (!/^(--)?-?[a-z][a-z0-9-]*$/.test(prop) || DENIED_PROPS.has(prop)) { if (DENIED_PROPS.has(prop)) gone.add(prop); return null; }
  const important = /!\s*important\s*$/i.test(rawValue);
  const value = cleanValue(prop, rawValue.replace(/!\s*important\s*$/i, ""), pictures, gone);
  if (value === null) return null;
  // the word may also arrive through a variable: position takes only plain known words
  if (prop === "position" && !/^(static|relative|absolute|sticky)$/i.test(value)) { gone.add("position: fixed"); return null; }
  if (/^-?\d+$/.test(value) && prop === "z-index" && Number(value) > 5) return [prop, "5"];
  return [prop, important ? `${value} !important` : value];
}

/** `a:b;c:d` split at the semicolons outside brackets and quotes. */
function declarations(body: string): Array<[string, string]> {
  return splitAt(body, ";").map((d) => { const i = d.indexOf(":"); return i < 1 ? null : [d.slice(0, i), d.slice(i + 1)] as [string, string]; }).filter((d): d is [string, string] => !!d);
}
function splitAt(t: string, sep: string): string[] {
  const out: string[] = []; let depth = 0, quote = "", cur = "";
  for (const ch of t) {
    if (quote) { if (ch === quote) quote = ""; } else if (ch === '"' || ch === "'") quote = ch; else if (ch === "(" || ch === "[") depth++; else if (ch === ")" || ch === "]") depth--;
    if (ch === sep && !quote && depth <= 0) { out.push(cur); cur = ""; } else cur += ch;
  }
  return [...out, cur];
}

// ── HTML: the allowed tags ─────────────────────────────────────────────────────────────────────────────────────────

const HTML_TAGS = new Set("div p span strong b em i small br hr h2 h3 h4 ul ol li figure figcaption button img svg".split(" "));
const SVG_TAGS: Record<string, string> = Object.fromEntries("svg g path circle ellipse rect line polyline polygon text tspan defs linearGradient radialGradient stop".split(" ").map((t) => [t.toLowerCase(), t]));
/** left out with everything in them; any other unknown tag only loses its tag */
const DROP = new Set("script style iframe object embed form input textarea select option video audio canvas template link meta base math foreignobject image use animate set animatetransform animatemotion noscript title xmp noembed noframes plaintext frame frameset applet portal dialog".split(" "));
const ATTRS = new Set("title alt role width height viewbox preserveaspectratio d fill fill-rule fill-opacity stroke stroke-width stroke-linecap stroke-linejoin stroke-dasharray stroke-dashoffset stroke-opacity stroke-miterlimit opacity transform x y x1 x2 y1 y2 cx cy r rx ry fx fy dx dy points offset stop-color stop-opacity gradientunits gradienttransform spreadmethod text-anchor dominant-baseline font-size font-weight font-family letter-spacing".split(" "));
/** The page's own classes a design may style and use (docs/42 §3). Any other class gets a prefix, so it can't pick up the app's own styles (Tailwind's "fixed", "inset-0"…). */
const PAGE_CLASS = /^qm(-(header|shop|tagline|table|cats|cat|slider|slide|banner|note|search|title|grid|item|photo|name|desc|price|add|qty|block(-[a-z0-9-]+)?|cart|soldout|foot))?$/;
const className = (c: string) => (PAGE_CLASS.test(c) || c === "is-on" || c === "is-list" ? c : `x-${c}`);

/** What the tree is inside of: a browser would move a block out of a paragraph, HTML out of a drawing, a button out of a button — and the page would no longer match what was cleaned. */
type Inside = { p?: boolean; svg?: boolean; button?: boolean };
const BLOCK_TAGS = new Set("div p h2 h3 h4 ul ol li figure figcaption hr".split(" "));

function cleanNodes(kids: Array<El | string>, pictures: Pictures, gone: Set<string>, count: { n: number }, inside: Inside = {}): DesignNode[] {
  const out: DesignNode[] = [];
  for (const k of kids) {
    if (++count.n > 4000) { gone.add("everything after the first 4,000 parts"); break; }
    if (typeof k === "string") { const t = k.replace(/\s+/g, " "); if (t) out.push(t); continue; }
    if (DROP.has(k.tag)) { gone.add(`<${k.tag}>`); continue; }
    const drawing = !!SVG_TAGS[k.tag];
    if (inside.svg || k.tag === "svg" ? !drawing : !HTML_TAGS.has(k.tag)) { gone.add(`<${k.tag}>`); out.push(...cleanNodes(k.kids, pictures, gone, count, inside)); continue; }
    const attrs: Record<string, string> = {};
    for (const [name, value] of k.attrs) {
      if (name === "class") { const c = value.split(/\s+/).filter((x) => /^[\w-]{1,60}$/.test(x)).map(className); if (c.length) attrs.class = c.join(" "); continue; }
      if (name === "style") { const d = declarations(value).map(([p, v]) => cleanDecl(p, v, pictures, gone)).filter((x): x is [string, string] => !!x); if (d.length) attrs.style = d.map(([p, v]) => `${p}:${v}`).join(";"); continue; }
      if (name === "id") { if (/^d-[\w-]{1,40}$/.test(value)) attrs.id = value; else gone.add("id"); continue; }
      if (name === "data-go" && k.tag === "button") { attrs["data-go"] = value.slice(0, 80); continue; }
      if (name === "src" && k.tag === "img") { const to = pictures.get(value.replace(/^image:/i, "").toLowerCase()); if (/^image:/i.test(value) && to) attrs.src = to; else gone.add(/^image:/i.test(value) ? `picture "${value.slice(6, 46)}" (not uploaded)` : "a picture from another website"); continue; }
      if (/^aria-[a-z]+$/.test(name)) { attrs[name] = value.slice(0, 200); continue; }
      if (name === "xmlns" || name === "type") continue; // nothing to say: every AI writes these
      if (!ATTRS.has(name)) { gone.add(name.slice(0, 30)); continue; }
      if (/url\s*\(|\\|&#/i.test(value) && !/^url\(\s*["']?#d-[\w-]+["']?\s*\)$/i.test(value.trim())) { gone.add(`${name} with url(...)`); continue; }
      attrs[name] = value.slice(0, 8000);
    }
    if (k.tag === "img" && !attrs.src) continue;
    const tag = (inside.p && BLOCK_TAGS.has(k.tag)) || (inside.button && k.tag === "button") ? "span" : SVG_TAGS[k.tag] ?? k.tag;
    out.push([tag, attrs, VOID.has(k.tag) ? [] : cleanNodes(k.kids, pictures, gone, count, { p: inside.p || k.tag === "p", svg: inside.svg || k.tag === "svg", button: inside.button || k.tag === "button" })]);
  }
  return out;
}

// ── CSS ────────────────────────────────────────────────────────────────────────────────────────────────────────────

type Rule = { head: string; body: string | null };
/** Top-level rules: what is before the `{` (or `;`), and what is inside. Quotes and nesting are respected. */
function readRules(css: string): Rule[] {
  const out: Rule[] = []; let head = "", i = 0, quote = "";
  while (i < css.length) {
    const ch = css[i]!;
    if (quote) { head += ch; if (ch === quote) quote = ""; i++; continue; }
    if (ch === '"' || ch === "'") { quote = ch; head += ch; i++; continue; }
    if (ch === ";") { if (head.trim()) out.push({ head: head.trim(), body: null }); head = ""; i++; continue; }
    if (ch === "}") { head = ""; i++; continue; }
    if (ch !== "{") { head += ch; i++; continue; }
    let depth = 1, j = i + 1, q = "";
    for (; j < css.length && depth; j++) { const c = css[j]!; if (q) { if (c === q) q = ""; } else if (c === '"' || c === "'") q = c; else if (c === "{") depth++; else if (c === "}") depth--; }
    out.push({ head: head.trim(), body: css.slice(i + 1, depth ? j : j - 1) });
    head = ""; i = j;
  }
  return out;
}

const SCOPE = ".qm.qm-menu";
/** A selector kept inside the menu page, or null when it can't be. */
function cleanSelector(raw: string): string | null {
  let s = raw.replace(/\s+/g, " ").trim();
  if (!s || s.length > 400 || !/^[\w\s.#:>+~*,()\-="'[\]^$|%]+$/.test(s)) return null;
  s = s.replace(/\.(-?[_a-zA-Z][\w-]*)/g, (_, c: string) => `.${className(c)}`);
  // "body .qm-item", ":root": the page itself stands for them
  while (/^(html|body|:root)\s+(?![>+~])/i.test(s)) s = s.replace(/^\S+\s+/, "");
  s = s.replace(/^(html|body|:root)(?![\w-])/i, ".qm");
  if (/(^|[\s>+~(,])(html|body|:root)(?![\w-])/i.test(s)) return null;
  const own = /^\.qm(?![\w-])/.test(s);
  const rest = own ? s.slice(3) : s;
  // a sibling of the page would be outside it; a selector can't start with a combinator
  if (own ? /^[^\s>]*\s*[+~]/.test(rest) : /^[>+~]/.test(rest)) return null;
  return own ? SCOPE + rest : `${SCOPE} ${rest}`;
}

/** The parts a guest must always see (docs/42 §6), and what to call them. */
const MUST_SHOW: Array<[RegExp, string]> = [
  [/\.qm-table(?![\w-])/, "the table"], [/\.qm-name(?![\w-])/, "product names"], [/\.qm-price(?![\w-])/, "prices"], [/\.qm-(add|qty)(?![\w-])/, "the Add button"],
  [/\.qm-cats?(?![\w-])/, "the category bar"], [/\.qm-cart(?![\w-])/, "the cart button"], [/\.qm-(item|grid)(?![\w-])/, "the products"], [/\.qm-header(?![\w-])/, "the header"],
];
const hides = (prop: string, value: string) => {
  const v = value.replace(/\s*!important$/, "").trim().toLowerCase();
  if (prop === "display") return v === "none";
  if (prop === "visibility") return v !== "visible" && v !== "inherit";
  if (prop === "opacity") return /%$/.test(v) ? parseFloat(v) < 50 : Number(v) < 0.5;
  if (prop === "font-size") return /^[\d.]+(px)?$/.test(v) && parseFloat(v) < 11;
  if (prop === "color") return v === "transparent";
  if (/^(max-)?(width|height)$/.test(prop)) return /^[0-7](\.\d+)?(px)?$/.test(v);
  if (prop === "transform" || prop === "scale") return /(^|scale[xy3d]*\()\s*0(\.[0-4]\d*)?\s*(,|\)|$)/.test(v);
  return false;
};
const subject = (sel: string) => sel.split(/[\s>+~]+(?![^(]*\))/).pop() ?? "";
const PAGE_ITSELF = /^\.qm\.qm-menu(?![\w-])/;

function cleanCss(text: string, pictures: Pictures, gone: Set<string>, hidden: Set<string>): string {
  const src = text.replace(/\/\*[\s\S]*?(\*\/|$)/g, " ").replace(/<!--|-->/g, " ");
  const decls = (body: string, sel: string) => {
    // nested rules ("&:hover { … }") aren't read: say so, keep the plain declarations before them
    if (body.includes("{")) { gone.add("rules inside rules"); body = body.slice(0, Math.max(body.lastIndexOf(";", body.indexOf("{")) + 1, 0)); }
    return declarations(body).map(([p, v]) => cleanDecl(p, v, pictures, gone)).filter((x): x is [string, string] => !!x).map(([p, v]) => {
      if (hides(p, v)) for (const one of splitAt(sel, ",")) {
        const last = subject(one.trim());
        if (/::?(before|after|placeholder|marker|first-letter|first-line)|:disabled/.test(last)) continue;
        for (const [re, what] of MUST_SHOW) if (re.test(last)) hidden.add(what);
        if (PAGE_ITSELF.test(last)) hidden.add("the page");
      }
      return `${p}:${v}`;
    }).join(";");
  };
  const walk = (css: string, depth: number): string => readRules(css).map(({ head, body }) => {
    const at = /^@([\w-]+)\s*([\s\S]*)$/.exec(head);
    if (!at) {
      if (body === null) return "";
      const sel = splitAt(head, ",").map(cleanSelector);
      const keep = sel.filter((x): x is string => !!x);
      if (keep.length < sel.length) gone.add(`the selector "${head.replace(/\s+/g, " ").slice(0, 40)}"`);
      const d = keep.length ? decls(body, keep.join(",")) : "";
      return d ? `${keep.join(",")}{${d}}` : "";
    }
    const name = at[1]!.toLowerCase(), prelude = at[2]!.replace(/\s+/g, " ").trim();
    if ((name === "media" || name === "supports") && body !== null && depth < 3 && /^[\w\s().:,<>=/%-]+$/.test(prelude)) { const inner = walk(body, depth + 1); return inner ? `@${name} ${prelude}{${inner}}` : ""; }
    if ((name === "keyframes" || name === "-webkit-keyframes") && body !== null && /^[\w-]{1,60}$/.test(prelude)) {
      const frames = readRules(body).filter((f) => f.body !== null && /^[\d.%,\s]+$|^(from|to)(\s*,\s*(from|to|[\d.]+%))*$/i.test(f.head)).map((f) => { const d = decls(f.body!, ""); return d ? `${f.head.replace(/\s+/g, " ")}{${d}}` : ""; }).join("");
      return `@${name} ${prelude}{${frames}}`;
    }
    gone.add(`@${name}`);
    return "";
  }).filter(Boolean).join("\n");
  return walk(src, 0);
}

// ── The design ─────────────────────────────────────────────────────────────────────────────────────────────────────

const textOf = (nodes: DesignNode[]): string => nodes.map((n) => (typeof n === "string" ? n : textOf(n[2]))).join("");
/** An element around a placeholder that hides it (an inline `display:none`). */
const hiddenAround = (nodes: DesignNode[]): boolean => nodes.some((n) => typeof n !== "string" && (/\{\{(name|price|add)\}\}/.test(textOf(n[2])) && (declarations(n[1].style ?? "").some(([p, v]) => hides(p, v)) || hiddenAround(n[2]))));

/** Clean a pasted design. `pictures`: the owner's uploaded pictures, name → address. */
export function readDesign(source: string, pictures: Pictures = new Map()): DesignResult {
  const gone = new Set<string>(), hidden = new Set<string>();
  const fail = (error: string): DesignResult => ({ ok: false, error, removed: [...gone] });
  const from = source.search(/<qr-design[\s>]/i), to = source.toLowerCase().lastIndexOf("</qr-design>");
  if (from < 0 || to < from) return fail("This is not a design. Paste everything from <qr-design to </qr-design>.");
  const src = source.slice(from, to + "</qr-design>".length);
  if (new TextEncoder().encode(src).length > MAX_DESIGN_BYTES) return fail("This design is too large (60 KB at most).");
  const root = all(readHtml(src), "qr-design")[0]!;
  const version = Number(root.attrs.get("version") ?? 1);
  if (version !== DESIGN_VERSION) return fail(`This design is for version ${String(root.attrs.get("version")).slice(0, 10)} of the guide. Copy the guide again and ask for a new one.`);
  for (const t of ["script", "link", "iframe"]) if (all(root, t).length) gone.add(`<${t}>`);

  const count = { n: 0 };
  const tpl = all(root, "template").find((t) => t.attrs.get("data-part") === "item");
  let item: DesignNode[] | null = null;
  if (tpl) {
    item = cleanNodes(tpl.kids, pictures, gone, count, { button: true }); // {{add}} is a button: none around it
    const t = textOf(item), bad = ["name", "price", "add"].filter((k) => t.split(`{{${k}}}`).length !== 2);
    if (bad.length) return fail(`The product card needs these once each: ${bad.map((k) => `{{${k}}}`).join(", ")}. Ask the AI to fix it.`);
    if (hiddenAround(item)) return fail("This design hides the name, price or Add button of the products. Ask the AI to fix it.");
  }
  const css = cleanCss(all(root, "style").map((x) => x.kids.join("")).join("\n"), pictures, gone, hidden);
  if (hidden.size) return fail(`This design hides ${[...hidden].join(", ")}. Guests must always see that. Ask the AI to fix it.`);

  const blocks: CleanDesign["blocks"] = [];
  for (const b of all(root, "section").filter((x) => x.attrs.has("data-block"))) {
    const id = b.attrs.get("data-block")!.trim().toLowerCase();
    if (!/^[a-z0-9-]{1,30}$/.test(id) || blocks.some((x) => x.id === id)) { gone.add(`block "${id.slice(0, 30)}"`); continue; }
    if (blocks.length >= MAX_BLOCKS) { gone.add(`blocks after the first ${MAX_BLOCKS}`); break; }
    blocks.push({ id, title: (b.attrs.get("data-title") ?? "").trim().slice(0, 60) || id, nodes: cleanNodes(b.kids, pictures, gone, count) });
  }
  const colors: Record<string, string> = {}, c = all(root, "qr-colors")[0];
  if (c) for (const k of ["header", "button", "page", "card", "text", "tint"]) { const v = c.attrs.get(k)?.trim() ?? ""; if (/^#[0-9a-f]{6}$/i.test(v)) colors[k] = v; else if (v) gone.add(`the ${k} colour (use #rrggbb)`); }
  if (!css && !item && !blocks.length && !Object.keys(colors).length) return fail("There is nothing in this design. Ask the AI for the whole design again.");
  return { ok: true, name: (root.attrs.get("name") ?? "").trim().slice(0, 60) || "My design", version, colors, clean: { css, item, blocks }, removed: [...gone] };
}
