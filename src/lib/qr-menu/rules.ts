import Decimal from "decimal.js";
import type { CleanDesign } from "./design";
import { qrOrderSettings, type QrOrderSettings } from "./order";

/**
 * docs/41 — the QR menu's rules shared by its screens, the services and the guest page. Pure: no database, no
 * "server-only", nothing kept per request.
 */

// ── Colours ────────────────────────────────────────────────────────────────────────────────────────────────────────

export const COLOR_KEYS = ["header", "button", "page", "card", "text", "tint"] as const;
export type ColorKey = (typeof COLOR_KEYS)[number];
export type MenuColors = Record<ColorKey, string>;
export const COLOR_LABELS: Record<ColorKey, string> = { header: "Header", button: "Buttons", page: "Page", card: "Cards", text: "Text", tint: "Tint" };
const set = (header: string, button: string, page: string, card: string, text: string, tint: string): MenuColors => ({ header, button, page, card, text, tint });
export const PALETTES: Array<{ name: string; colors: MenuColors }> = [
  { name: "Blue", colors: set("#0B3D91", "#1A5FE0", "#FFFFFF", "#FFFFFF", "#121C2E", "#E8F0FD") },
  { name: "Forest", colors: set("#1E4034", "#2F7D4F", "#F6F8F3", "#FFFFFF", "#18261F", "#E2EEDF") },
  { name: "Spice", colors: set("#5A1A12", "#C4451C", "#FFF9F2", "#FFFFFF", "#2B1512", "#FBE5D2") },
  { name: "Night", colors: set("#101418", "#E8B04A", "#171C22", "#222932", "#F4F1EA", "#2E3742") },
  { name: "Berry", colors: set("#4B1238", "#B3246B", "#FFF7FA", "#FFFFFF", "#2C1022", "#F9DFEB") },
];
export const DEFAULT_COLORS = PALETTES[0]!.colors;
export const HEX = /^#[0-9a-fA-F]{6}$/;

const luminance = (hex: string) => {
  const c = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
  return 0.2126 * c[0]! + 0.7152 * c[1]! + 0.0722 * c[2]!;
};
/** WCAG contrast of two #rrggbb colours, 1 to 21. */
export const contrast = (a: string, b: string) => { const x = luminance(a), y = luminance(b); return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05); };
/** Black or white, whichever reads better on `bg`. */
export const readableOn = (bg: string) => (contrast(bg, "#ffffff") >= contrast(bg, "#111111") ? "#ffffff" : "#111111");
/** The backgrounds the text colour is hard to read on (under 4.5 to 1). */
export const hardToRead = (c: MenuColors): ColorKey[] => (["page", "card", "tint"] as const).filter((k) => contrast(c.text, c[k]) < 4.5);
export const menuColors = (raw: unknown, fallback: MenuColors = DEFAULT_COLORS): MenuColors => {
  const r = (raw ?? {}) as Partial<Record<ColorKey, unknown>>;
  return Object.fromEntries(COLOR_KEYS.map((k) => [k, typeof r[k] === "string" && HEX.test(r[k]) ? r[k] : fallback[k]])) as MenuColors;
};
/** The page's CSS variables (docs/42 §2). */
export const colorVars = (c: MenuColors): Record<string, string> => ({
  ...Object.fromEntries(COLOR_KEYS.map((k) => [`--qm-${k}`, c[k]])), "--qm-on-header": readableOn(c.header), "--qm-on-button": readableOn(c.button),
});

// ── Settings (`businesses.settings.qrMenu`) ────────────────────────────────────────────────────────────────────────

export const SECTION_KEYS = ["slider", "banner", "note", "search", "popular", "items"] as const;
export type SectionKey = (typeof SECTION_KEYS)[number];
/** `key`: one of SECTION_KEYS, or `block:<id>` for a block of the design. */
export type MenuSection = { key: string; on: boolean };
export const SECTION_LABELS: Record<SectionKey, { name: string; hint: string }> = {
  slider: { name: "Offers slider", hint: "Pictures that slide by" }, banner: { name: "Banner", hint: "One still picture" }, note: { name: "Shop note", hint: "A line of text" },
  search: { name: "Search", hint: "" }, popular: { name: "Popular", hint: "Items you marked as popular" }, items: { name: "All items", hint: "By category" },
};
export type MenuPicture = { name: string; key: string };
export type QrMenuSettings = {
  sections: MenuSection[];
  /** where the category bar sits */
  bar: "top" | "bottom";
  /** products two in a line, or a list */
  look: "grid" | "list";
  note: string;
  colors: MenuColors;
  /** shown on the page and as the installed app's name; "" = the business name */
  shopName: string;
  tagline: string;
  /** a square PNG for the installed app (made in the browser); null = drawn from the colours */
  iconKey: string | null;
  /** offer to install on the first visit */
  install: boolean;
  /** pictures uploaded for designs, used as image:NAME */
  pictures: MenuPicture[];
  /** the menu's own address without a table, /m/<token>: the installed app opens it */
  shopToken: string | null;
  /** ordering from the table (lib/qr-menu/order.ts) */
  order: QrOrderSettings;
};
export const MAX_NOTE = 200, MAX_PICTURES = 20, MAX_MENU_ITEMS = 1000, MAX_SLIDES = 12, KEEP_DESIGNS = 10;
export const BLOCK_ID = /^[a-z0-9-]{1,30}$/;
export const PICTURE_NAME = /^[a-z0-9][a-z0-9-]{0,29}$/;

const text = (v: unknown, max: number) => (typeof v === "string" ? v.trim().slice(0, max) : "");

/**
 * The page's sections made whole: every built-in one exactly once (a new kind joins at its usual place), "All items"
 * always on, design blocks only while the live design has them (`blocks`), new blocks at the top.
 */
export function menuSections(raw: unknown, blocks: readonly string[] = []): MenuSection[] {
  const known = new Set<string>([...SECTION_KEYS, ...blocks.map((b) => `block:${b}`)]);
  const out: MenuSection[] = [], seen = new Set<string>();
  for (const x of Array.isArray(raw) ? raw : []) {
    const key = String((x as MenuSection)?.key ?? "");
    if (!known.has(key) || seen.has(key)) continue;
    seen.add(key); out.push({ key, on: key === "items" || (x as MenuSection).on !== false });
  }
  for (const [i, key] of SECTION_KEYS.entries()) {
    if (seen.has(key)) continue;
    const next = SECTION_KEYS.slice(i + 1).map((k) => out.findIndex((x) => x.key === k)).find((n) => n >= 0);
    out.splice(next ?? out.length, 0, { key, on: key !== "note" }); seen.add(key);
  }
  return [...blocks.filter((b) => !seen.has(`block:${b}`)).map((b) => ({ key: `block:${b}`, on: true })), ...out];
}

/** The stored settings with everything missing or wrong put right. `blocks`: the live design's block ids. */
export function qrMenuSettings(settings: Record<string, unknown> | null | undefined, blocks: readonly string[] = []): QrMenuSettings {
  const r = ((settings ?? {}).qrMenu ?? {}) as Record<string, unknown>;
  return {
    sections: menuSections(r.sections, blocks), bar: r.bar === "bottom" ? "bottom" : "top", look: r.look === "list" ? "list" : "grid",
    note: text(r.note, MAX_NOTE), colors: menuColors(r.colors), shopName: text(r.shopName, 60), tagline: text(r.tagline, 80),
    iconKey: typeof r.iconKey === "string" ? r.iconKey : null, install: r.install !== false,
    pictures: (Array.isArray(r.pictures) ? (r.pictures as MenuPicture[]) : []).filter((p) => p && PICTURE_NAME.test(String(p.name)) && typeof p.key === "string").slice(0, MAX_PICTURES),
    shopToken: typeof r.shopToken === "string" ? r.shopToken : null, order: qrOrderSettings(r.order),
  };
}

// ── The menu ───────────────────────────────────────────────────────────────────────────────────────────────────────

/** One thing a guest can choose of a product: the product itself, or Half / Full. */
export type MenuChoice = { id: number; name: string; price: string; /** in the link's price group */ group?: string; soldOut: boolean; /** the signed-in customer's price group makes it cheaper */ special?: boolean };
export type MenuItem = { id: number; name: string; description: string; image: string | null; categoryId: number; popular: boolean; soldOut: boolean; choices: MenuChoice[] };
export type MenuSlide = { id: number; kind: "slide" | "banner"; image: string | null; title: string; subtitle: string; link: { type: "category" | "product"; id: number } | null };
/** All a guest's phone is given. Nothing hidden may ever be in here. */
export type GuestMenuData = {
  shop: string; tagline: string; sym: string;
  bar: "top" | "bottom"; look: "grid" | "list"; note: string; colors: MenuColors; sections: MenuSection[];
  categories: Array<{ id: number; name: string }>; items: MenuItem[]; slides: MenuSlide[]; design: CleanDesign | null;
  /** the shop takes orders from the menu */
  ordering: boolean;
  /** opened from a link with a price group: its name. No other group is ever named here. */
  group: string | null;
};

/** A product as the staff arrange it: with what guests don't see. */
export type ArrangedChoice = { id: number; name: string; price: string; group?: string; on: boolean; soldOut: boolean };
export type ArrangedItem = {
  productId: number; productName: string; productDescription: string; productImage: string | null; title: string; description: string; image: string | null;
  categoryId: number; on: boolean; popular: boolean; soldOut: boolean; choices: ArrangedChoice[];
};
/** id 0 = products with no category */
export type ArrangedCategory = { id: number; name: string; title: string; on: boolean };
export type ArrangedSlide = MenuSlide & { startsOn: string | null; endsOn: string | null; isActive: boolean };

/** Shown today: switched on and inside its dates (both days included). */
export const slideLive = (s: Pick<ArrangedSlide, "startsOn" | "endsOn" | "isActive">, today: string) => s.isActive && (!s.startsOn || s.startsOn <= today) && (!s.endsOn || s.endsOn >= today);

/**
 * What guests see of the arranged menu: the one place that leaves out hidden products, categories, choices and offers
 * that aren't running. The guest page (server) and the preview both use it, so they can't differ.
 */
export function guestMenu(a: { settings: QrMenuSettings; shop: string; sym: string; categories: ArrangedCategory[]; items: ArrangedItem[]; slides: ArrangedSlide[]; design: CleanDesign | null; today: string; group?: string | null }): GuestMenuData {
  const catOn = new Map(a.categories.map((c) => [c.id, c.on]));
  const items = a.items.filter((i) => i.on && catOn.get(i.categoryId) !== false && i.choices.some((c) => c.on)).map((i): MenuItem => ({
    id: i.productId, name: i.title || i.productName, description: i.description || i.productDescription, image: i.image ?? i.productImage, categoryId: i.categoryId, popular: i.popular,
    soldOut: i.soldOut || i.choices.filter((c) => c.on).every((c) => c.soldOut),
    choices: i.choices.filter((c) => c.on).map((c) => ({ id: c.id, name: c.name, price: c.price, ...(a.group && c.group != null ? { group: c.group } : {}), soldOut: i.soldOut || c.soldOut })),
  }));
  const used = new Set(items.map((i) => i.categoryId)), shown = new Set(items.map((i) => i.id));
  const categories = a.categories.filter((c) => c.on && used.has(c.id)).map((c) => ({ id: c.id, name: c.title || c.name }));
  const opens = (l: MenuSlide["link"]) => l && (l.type === "category" ? used.has(l.id) : shown.has(l.id)) ? l : null;
  return {
    shop: a.settings.shopName || a.shop, tagline: a.settings.tagline, sym: a.sym, bar: a.settings.bar, look: a.settings.look, note: a.settings.note, colors: a.settings.colors,
    sections: a.settings.sections.filter((x) => x.on), categories, items,
    slides: a.slides.filter((x) => slideLive(x, a.today)).map(({ id, kind, image, title, subtitle, link }) => ({ id, kind, image, title, subtitle, link: opens(link) })), design: a.design, ordering: a.settings.order.on, group: a.group ?? null,
  };
}

/** The menu at a customer's price group: its price in place of the usual one. Items without one keep theirs. */
export function withGroupPrices(menu: GuestMenuData, own: ReadonlyMap<number, string>): GuestMenuData {
  return { ...menu, items: menu.items.map((i) => ({ ...i, choices: i.choices.map((c) => { const p = own.get(c.id); return p === undefined ? c : { ...c, price: p, special: new Decimal(p).lt(c.price) }; }) })) };
}
/** The menu at the prices the guest chose: their link's price group, or the normal ones (a signed-in customer's own). */
export const pricedMenu = (m: GuestMenuData, useGroup: boolean): GuestMenuData =>
  (!useGroup || !m.group ? m : { ...m, items: m.items.map((i) => ({ ...i, choices: i.choices.map((c) => ({ ...c, price: c.group ?? c.price, special: undefined })) })) });

/** The lowest price of a product's choices, and whether others cost more ("from ₹180"). */
export function priceFrom(choices: ReadonlyArray<{ price: string }>): { price: string; from: boolean } {
  const all = choices.map((c) => new Decimal(c.price || 0));
  if (!all.length) return { price: "0", from: false };
  const min = Decimal.min(...all);
  return { price: min.toString(), from: all.some((p) => !p.eq(min)) };
}

// ── The installed app ──────────────────────────────────────────────────────────────────────────────────────────────

/** An installed menu opened from its icon still belongs to the table scanned this long ago. */
export const TABLE_REMEMBERED_MS = 4 * 60 * 60 * 1000;
/** The install offer stays away this long after a guest closes it. */
export const INSTALL_QUIET_MS = 30 * 24 * 60 * 60 * 1000;

/** Names for "Add many": Table 1 – 20, skipping those already there. */
export function tableNames(prefix: string, from: number, to: number, have: readonly string[]): string[] {
  const taken = new Set(have.map((n) => n.trim().toLowerCase())), out: string[] = [];
  for (let n = from; n <= to; n++) { const name = `${prefix.trim()} ${n}`.trim(); if (!taken.has(name.toLowerCase())) out.push(name); }
  return out;
}
