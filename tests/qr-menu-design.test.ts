import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { readDesign, type DesignNode } from "../src/lib/qr-menu/design";
import { DESIGN_GUIDE, exampleDesign, guideForShop } from "../src/lib/qr-menu/guide";
import { contrast, guestMenu, hardToRead, menuSections, PALETTES, priceFrom, qrMenuSettings, readableOn, slideLive, tableNames, type ArrangedItem } from "../src/lib/qr-menu/rules";

/** docs/42 — a pasted design may change how the menu looks and nothing else. */
const wrap = (inner: string) => `<qr-design version="1" name="T">${inner}</qr-design>`;
const pics = new Map([["door", "/api/store/v1/images/1/store/qrmenu/x.png"]]);
const ok = (inner: string) => { const r = readDesign(wrap(inner), pics); if (!r.ok) throw new Error(r.error); return r; };
const css = (text: string) => ok(`<section data-block="a">x</section><style>${text}</style>`).clean.css;
const tags = (nodes: DesignNode[]): string[] => nodes.flatMap((n) => (typeof n === "string" ? [] : [n[0], ...tags(n[2])]));

describe("the guide", () => {
  it("is docs/42 word for word, and its own example is accepted whole", () => {
    expect(DESIGN_GUIDE).toBe(readFileSync("docs/42-qr-menu-design-guide.md", "utf8"));
    const r = readDesign(exampleDesign(), pics);
    expect(r.ok && r.removed).toEqual([]);
    if (r.ok) { expect(r.clean.item).not.toBeNull(); expect(r.clean.blocks.length).toBeGreaterThan(0); expect(r.clean.css).toContain(".qm.qm-menu .qm-item"); expect(Object.keys(r.colors)).toHaveLength(6); }
    expect(guideForShop({ shop: "Zed", categories: ["Tea"], colors: { header: "#000000" }, pictures: ["door"] })).toContain("image:door");
  });
});

describe("hostile HTML", () => {
  it("drops everything that can run, load or ask for something", () => {
    const r = ok(`<section data-block="a" data-title="Hi"><script>alert(1)</script><img src=x onerror=alert(1)><img src="https://evil.example/p.png"><img src="image:door" onload="x()"><iframe src="//e"></iframe>
      <form action="//e"><input name="card"><button>Pay</button></form><a href="javascript:alert(1)" onclick="x()">link</a><svg onload="x()"><script>1</script><foreignObject><div>z</div></foreignObject><image href="//e"/><use href="//e#x"/><path d="M0 0" onclick="x()"/><a href="//e"><text>t</text></a></svg><p style="background:url(//e);color:red" id="root">p</p></section>`);
    const json = JSON.stringify(r.clean);
    expect(json).not.toMatch(/script|onerror|onload|onclick|evil|javascript|iframe|input|form|href|foreignObject|\/\/e/i);
    expect(new Set(tags(r.clean.blocks[0]!.nodes))).toEqual(new Set(["img", "svg", "path", "text", "p"]));
    expect(json).toContain("color:red"); expect(json).toContain("link");
    expect(r.removed).toEqual(expect.arrayContaining(["<script>", "<iframe>", "<form>", "<a>"]));
  });
  it("isn't fooled by broken markup, odd case, entities or a mutation trick", () => {
    for (const t of ["<ScRiPt>alert(1)</sCrIpT>", "<script/x>alert(1)</script >", "<<script>alert(1)</script>", "<svg><style><img src=x onerror=alert(1)></style></svg>", "<noscript><p title='</noscript><img src=x onerror=alert(1)>'></noscript>",
      "<math><mtext><table><mglyph><style><!--</style><img title='--&gt;&lt;img src=1 onerror=alert(1)&gt;'>", "<p title='\"><img src=x onerror=alert(1)>'>x</p>", "<img src='IMAGE:door' srcset='//e 1x'>", "<div\nonclick\n=\nalert(1)>x</div>"]) {
      const walk = (n: DesignNode[]): void => n.forEach((x) => { if (typeof x === "string") return; expect(x[0]).toMatch(/^(p|div|img|svg|span)$/); for (const k of Object.keys(x[1])) expect(k).toMatch(/^(title|src)$/); if (x[1].src) expect(x[1].src).toBe(pics.get("door")); walk(x[2]); });
      walk(ok(`<section data-block="a">${t}</section>`).clean.blocks[0]!.nodes);
    }
  });
  it("keeps the app's own classes and ids out of reach", () => {
    const n = ok(`<section data-block="a"><div class="fixed inset-0 qm-item mine" id="d-x">x</div></section><style>.mine{color:red}.fixed{color:blue}</style>`);
    expect((n.clean.blocks[0]!.nodes[0] as [string, Record<string, string>, DesignNode[]])[1]).toEqual({ class: "x-fixed x-inset-0 qm-item x-mine", id: "d-x" });
    expect(n.clean.css).toBe(".qm.qm-menu .x-mine{color:red}\n.qm.qm-menu .x-fixed{color:blue}");
  });
  it("nests only what a browser would keep where it is", () => {
    expect(tags(ok(`<section data-block="a"><p><div>a</div><button>b</button></p><button data-go="Tea"><button>c</button></button></section>`).clean.blocks[0]!.nodes)).not.toContain("script");
    const r = readDesign(wrap(`<template data-part="item"><button><b>{{name}}</b>{{price}}{{add}}</button></template>`));
    expect(r.ok && tags(r.clean.item!)).toEqual(["span", "b"]);
  });
  it("copes with a huge or deep paste quickly", () => {
    const t = Date.now();
    expect(readDesign(wrap("x".repeat(70_000))).ok).toBe(false);
    ok(`<section data-block="a">${"<div>".repeat(9000)}</section>`); readDesign(wrap(`<style>${"a{".repeat(20_000)}</style>`)); readDesign(wrap(`<style>${"(".repeat(50_000)}</style>`)); readDesign(wrap("<p ".repeat(15_000)));
    expect(Date.now() - t).toBeLessThan(3000);
  });
});

describe("hostile CSS", () => {
  it("keeps every rule inside the menu", () => {
    expect(css("body{color:red}")).toBe(".qm.qm-menu{color:red}");
    expect(css(":root{--x:1px} html body .qm-item{color:red}")).toBe(".qm.qm-menu{--x:1px}\n.qm.qm-menu .qm-item{color:red}");
    expect(css(".qm-item,.qm ~ div,div > body, + p{color:red}")).toBe(".qm.qm-menu .qm-item{color:red}");
    expect(css(".qm .qm-item:hover, .qm.is-x{color:red}")).toBe(".qm.qm-menu .qm-item:hover,.qm.qm-menu.x-is-x{color:red}");
  });
  it("drops loading, covering and escaping", () => {
    for (const t of ["@import url(//e);", "@font-face{font-family:x;src:url(//e)}", ".a{background:url(//e)}", ".a{background:u\\72l(//e)}", ".a{background:image-set('//e' 1x)}", ".a{position:fixed}", ".a{position:var(--p)}", ".a{position:FIXED!important}", ".a{behavior:url(#x)}", ".a{width:expression(alert(1))}", ".a{contain:none}", ".a{color:red;}</style><script>alert(1)</script><style>", ".a{content:'</style><script>'}", ".a{background:url(image:nope)}"]) {
      expect(css(t), t).not.toMatch(/url|\/\/e|fixed|FIXED|position|expression|behavior|contain|script|import|font-face|image-set|</);
    }
    expect(css(".a{background:url(image:door) center}")).toContain(`url("${pics.get("door")}")`);
    expect(css(".a{z-index:99999}")).toContain("z-index:5");
  });
  it("keeps what a good design needs", () => {
    const t = css("/* hi */@media (max-width:400px){.a{color:color-mix(in srgb,var(--qm-text) 70%,white)}}@keyframes spin{from{opacity:0}to{transform:rotate(1turn)}}.a::before{content:'★';display:none}.a{background:linear-gradient(90deg,#fff,#000)}");
    for (const x of ["@media (max-width:400px)", "@keyframes spin", "content:'★'", "linear-gradient(90deg,#fff,#000)", "color-mix("]) expect(t).toContain(x);
  });
  it("refuses a design that hides what guests must see", () => {
    for (const t of [".qm-price{display:none}", ".qm .qm-price{visibility:hidden}", "@media (min-width:1px){.qm-table{opacity:0}}", ".qm-name{font-size:2px}", ".qm-header .qm-table{display:none!important}", ".qm-cats{height:0}", ".qm-item{transform:scale(0)}"]) expect(readDesign(wrap(`<style>${t}</style>`)).ok, t).toBe(false);
    for (const t of [".qm-desc{display:none}", ".qm-price::before{display:none}", ".qm-item .qm-photo{display:none}"]) expect(readDesign(wrap(`<style>${t}</style>`)).ok, t).toBe(true);
    expect(readDesign(wrap(`<template data-part="item"><b>{{name}}</b>{{price}}</template>`))).toMatchObject({ ok: false, error: expect.stringContaining("{{add}}") });
    expect(readDesign(wrap(`<template data-part="item"><b style="display:none">{{name}}</b>{{price}}{{add}}</template>`)).ok).toBe(false);
  });
  it("says when it isn't a design", () => {
    expect(readDesign("Sure! Here is a menu").ok).toBe(false); expect(readDesign(wrap("")).ok).toBe(false); expect(readDesign('<qr-design version="2"><style>.a{color:red}</style></qr-design>').ok).toBe(false);
    expect(readDesign("Sure!\n```html\n" + wrap("<style>.qm-item{color:red}</style>") + "\n```\nEnjoy").ok).toBe(true);
  });
});

describe("the menu's rules", () => {
  it("makes the sections whole", () => {
    expect(menuSections(null).map((s) => s.key)).toEqual(["slider", "banner", "note", "search", "popular", "items"]);
    expect(menuSections([{ key: "items", on: false }, { key: "search", on: false }, { key: "search", on: true }, { key: "junk", on: true }, { key: "block:gone", on: true }], ["hero"])).toEqual(expect.arrayContaining([{ key: "items", on: true }, { key: "search", on: false }, { key: "block:hero", on: true }]));
    expect(menuSections([{ key: "items", on: true }], ["hero"]).filter((s) => s.key === "block:gone")).toHaveLength(0);
    expect(qrMenuSettings({ qrMenu: { bar: "x", colors: { header: "red" }, pictures: [{ name: "Bad Name", key: "k" }] } })).toMatchObject({ bar: "top", colors: PALETTES[0]!.colors, pictures: [] });
  });
  it("ready colour sets are readable", () => { for (const p of PALETTES) { expect(hardToRead(p.colors), p.name).toEqual([]); expect(contrast(p.colors.header, readableOn(p.colors.header)), p.name).toBeGreaterThan(4.5); expect(contrast(p.colors.button, readableOn(p.colors.button)), p.name).toBeGreaterThan(4.5); } });
  const item = (productId: number, over: Partial<ArrangedItem> = {}): ArrangedItem => ({ productId, productName: `P${productId}`, productDescription: "own", productImage: null, title: "", description: "", image: null, categoryId: 1, on: true, popular: false, soldOut: false, choices: [{ id: productId * 10, name: "x", price: "10", on: true, soldOut: false }], ...over });
  it("never sends hidden things to a guest", () => {
    const m = guestMenu({ settings: qrMenuSettings({}), shop: "S", sym: "₹", today: "2026-12-31", design: null, categories: [{ id: 1, name: "A", title: "Mains", on: true }, { id: 2, name: "SECRETCAT", title: "", on: false }, { id: 3, name: "EMPTY", title: "", on: true }],
      items: [item(1, { title: "Dish" }), item(2, { on: false, productName: "SECRET" }), item(3, { categoryId: 2, productName: "SECRET" }), item(4, { choices: [{ id: 41, name: "SECRET", price: "1", on: false, soldOut: false }, { id: 42, name: "Full", price: "9", on: true, soldOut: true }] })],
      slides: [{ id: 1, kind: "slide", image: null, title: "SECRET", subtitle: "", link: null, startsOn: "2027-01-01", endsOn: null, isActive: true }, { id: 2, kind: "slide", image: null, title: "Now", subtitle: "", link: { type: "product", id: 2 }, startsOn: null, endsOn: "2026-12-31", isActive: true }] });
    expect(JSON.stringify(m)).not.toMatch(/SECRET|EMPTY/);
    expect(m.items.map((i) => i.name)).toEqual(["Dish", "P4"]); expect(m.items[1]!.soldOut).toBe(true); expect(m.categories).toEqual([{ id: 1, name: "Mains" }]); expect(m.slides[0]!.link).toBeNull();
  });
  it("prices, dates and table names", () => {
    expect(priceFrom([{ price: "320.0000" }, { price: "180.0000" }])).toEqual({ price: "180", from: true }); expect(priceFrom([{ price: "9" }, { price: "9.00" }]).from).toBe(false);
    expect(slideLive({ startsOn: "2026-12-31", endsOn: "2026-12-31", isActive: true }, "2026-12-31")).toBe(true);
    expect(tableNames("Table", 1, 4, ["table 2"])).toEqual(["Table 1", "Table 3", "Table 4"]);
  });
});
