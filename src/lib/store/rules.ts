import Decimal from "decimal.js";

/**
 * docs/27 — the Online store's rules that the screens, the services and the Store API share. Pure: no database, no
 * "server-only", nothing kept per request (safe at module scope on Workers).
 */

// ── Store settings (`businesses.settings.ecommerce`) ───────────────────────────────────────────────────────────────

export type DayHours = { day: number; closed: boolean; open: string; close: string };
export type StoreSettings = {
  /** switched on for customers; while off, live keys get STORE_OFFLINE (test keys keep working) */
  live: boolean;
  /** the shop (location) that takes online orders and whose stock the store shows; null = the first active one */
  locationId: number | null;
  /** shown as the store's name; "" = the business name */
  name: string;
  tagline: string;
  /** #rrggbb */
  primaryColor: string;
  phone: string;
  email: string;
  whatsapp: string;
  address: string;
  /** a short note on top of the shop front ("Closed on Friday afternoon") */
  notice: string;
  /** Sunday = 0 … Saturday = 6, always 7 entries */
  hours: DayHours[];
  delivery: { enabled: boolean; charge: string; freeAbove: string; minOrder: string };
  pickup: { enabled: boolean };
  payments: { cod: boolean; payAtPickup: boolean };
  /** "status" = in stock / out of stock on every product; "hide" = never say */
  showStock: "status" | "hide";
  // ── Look & pages (docs/27 §5b): what a shop front shows besides the catalogue ──
  /** store pictures (images.ts kind "brand"), uploaded on their own — a settings save keeps them */
  logoKey: string | null;
  iconKey: string | null;
  /** #rrggbb, for banners and accents; "" = a shade of the main colour */
  secondaryColor: string;
  corners: "rounded" | "square";
  font: StoreFont;
  /** products on a phone: two a row, or a list */
  cards: "grid" | "list";
  seoTitle: string;
  seoDescription: string;
  social: { instagram: string; facebook: string; youtube: string; website: string };
  /** footer pages, short text with simple formatting (## heading, - list, [text](https://…)); "" = no page */
  pages: Record<StorePage, string>;
  /** sign-in codes a day (platform knob, not on the screen; a save keeps it) */
  otpDailyLimit: number | null;
  // ── Checkout (docs/27 §7b) ──
  /** how customers order: a WhatsApp code first, no code (guest), or the customer chooses */
  checkout: CheckoutMode;
  /** guest orders the whole store takes in 24 hours */
  guestDailyLimit: number;
  /** a guest's delivery address needs a pin on the map */
  guestPin: boolean;
  /** numbers staff blocked from ordering and signing in (Block this number on an online order); a save keeps them */
  blockedPhones: string[];
  // ── The customer's account after the code (docs/27 §7c) ──
  /** every final bill and return on the customer, with what is still due */
  accountBills: boolean;
  /** payments and the statement */
  accountStatement: boolean;
  /** a Pay by UPI button with the shop's UPI ID (needs one; marks nothing paid) */
  accountUpi: boolean;
  /** "₹ 300 with the shop" when the shop holds an advance (else only a negative balance) */
  accountAdvance: boolean;
};

export const CHECKOUT_MODES = ["signin", "guest", "both"] as const;
export type CheckoutMode = (typeof CHECKOUT_MODES)[number];
export const CHECKOUT_LABELS: Record<CheckoutMode, string> = { signin: "Sign-in only", guest: "Guest only", both: "Both" };
export const MAX_BLOCKED_PHONES = 500;

export const STORE_FONTS = ["inter", "poppins", "serif"] as const;
export type StoreFont = (typeof STORE_FONTS)[number];
export const STORE_PAGES = ["about", "delivery", "privacy", "terms"] as const;
export type StorePage = (typeof STORE_PAGES)[number];
export const STORE_PAGE_TITLES: Record<StorePage, string> = { about: "About us", delivery: "Delivery & returns", privacy: "Privacy", terms: "Terms" };
export const SOCIAL_KEYS = ["instagram", "facebook", "youtube", "website"] as const;
const BRAND_KEY = /^\d+\/store\/brand\/[0-9a-f-]{36}\.(jpg|png|webp)$/;
/** an https address, or "" */
export function httpsUrl(v: unknown, max = 300): string {
  const t = typeof v === "string" ? v.trim().slice(0, max) : "";
  if (!t) return "";
  try { const u = new URL(/^https?:\/\//i.test(t) ? t : `https://${t}`); return u.protocol === "https:" && u.hostname.includes(".") ? u.toString() : ""; } catch { return ""; }
}

const DAY_NAMES = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"] as const;
export const dayName = (d: number) => DAY_NAMES[d] ?? "";

const str = (v: unknown, max: number) => (typeof v === "string" ? v.trim().slice(0, max) : "");
const bool = (v: unknown, d: boolean) => (typeof v === "boolean" ? v : d);
const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;
const time = (v: unknown, d: string) => (typeof v === "string" && TIME.test(v) ? v : d);
/** a non-negative amount as a plain decimal string, "" when not set */
export function amount(v: unknown): string {
  if (v === null || v === undefined || v === "") return "";
  try { const d = new Decimal(String(v).trim()); return d.isFinite() && d.gte(0) ? d.toDecimalPlaces(4).toString() : ""; } catch { return ""; }
}

/** The business's store settings with defaults filled in. Unknown keys are dropped. */
export function storeSettings(settings: Record<string, unknown> | null | undefined): StoreSettings {
  const e = (((settings ?? {}) as { ecommerce?: Record<string, unknown> }).ecommerce ?? {}) as Record<string, unknown>;
  const hoursIn = Array.isArray(e.hours) ? (e.hours as Array<Record<string, unknown>>) : [];
  const hours = DAY_NAMES.map((_, day) => {
    const h = hoursIn.find((x) => x && Number(x.day) === day) ?? {};
    return { day, closed: bool(h.closed, false), open: time(h.open, "09:00"), close: time(h.close, "21:00") };
  });
  const d = (e.delivery ?? {}) as Record<string, unknown>;
  const p = (e.pickup ?? {}) as Record<string, unknown>;
  const pay = (e.payments ?? {}) as Record<string, unknown>;
  const color = str(e.primaryColor, 7);
  const loc = Number(e.locationId);
  return {
    live: bool(e.live, false),
    locationId: Number.isInteger(loc) && loc > 0 ? loc : null,
    name: str(e.name, 80), tagline: str(e.tagline, 160),
    primaryColor: /^#[0-9a-f]{6}$/i.test(color) ? color.toLowerCase() : "#2563eb",
    phone: str(e.phone, 30), email: str(e.email, 120), whatsapp: str(e.whatsapp, 30), address: str(e.address, 300), notice: str(e.notice, 200),
    hours,
    delivery: { enabled: bool(d.enabled, true), charge: amount(d.charge), freeAbove: amount(d.freeAbove), minOrder: amount(d.minOrder) },
    pickup: { enabled: bool(p.enabled, true) },
    payments: { cod: bool(pay.cod, true), payAtPickup: bool(pay.payAtPickup, true) },
    showStock: e.showStock === "hide" ? "hide" : "status",
    logoKey: typeof e.logoKey === "string" && BRAND_KEY.test(e.logoKey) ? e.logoKey : null,
    iconKey: typeof e.iconKey === "string" && BRAND_KEY.test(e.iconKey) ? e.iconKey : null,
    secondaryColor: /^#[0-9a-f]{6}$/i.test(str(e.secondaryColor, 7)) ? str(e.secondaryColor, 7).toLowerCase() : "",
    corners: e.corners === "square" ? "square" : "rounded",
    font: (STORE_FONTS as readonly string[]).includes(e.font as string) ? (e.font as StoreFont) : "inter",
    cards: e.cards === "list" ? "list" : "grid",
    seoTitle: str(e.seoTitle, 70), seoDescription: str(e.seoDescription, 170),
    social: Object.fromEntries(SOCIAL_KEYS.map((k) => [k, httpsUrl(((e.social ?? {}) as Record<string, unknown>)[k])])) as StoreSettings["social"],
    pages: Object.fromEntries(STORE_PAGES.map((k) => [k, pageText(((e.pages ?? {}) as Record<string, unknown>)[k])])) as StoreSettings["pages"],
    otpDailyLimit: Number.isInteger(Number(e.otpDailyLimit)) && Number(e.otpDailyLimit) > 0 ? Number(e.otpDailyLimit) : null,
    checkout: (CHECKOUT_MODES as readonly string[]).includes(e.checkout as string) ? (e.checkout as CheckoutMode) : "both",
    guestDailyLimit: Number.isInteger(Number(e.guestDailyLimit)) && Number(e.guestDailyLimit) > 0 ? Math.min(Number(e.guestDailyLimit), 10_000) : 50,
    guestPin: bool(e.guestPin, true),
    blockedPhones: Array.isArray(e.blockedPhones)
      ? [...new Set((e.blockedPhones as unknown[]).filter((x): x is string => typeof x === "string" && /^\+\d{6,15}$/.test(x)))].slice(0, MAX_BLOCKED_PHONES) : [],
    accountBills: bool(e.accountBills, true),
    accountStatement: bool(e.accountStatement, true),
    accountUpi: bool(e.accountUpi, true),
    accountAdvance: bool(e.accountAdvance, false),
  };
}

export const MAX_PAGE_CHARS = 8000;
/** A footer page's text: kept as typed (line breaks too), at most MAX_PAGE_CHARS. */
const pageText = (v: unknown) => (typeof v === "string" ? v.replace(/\r\n?/g, "\n").trim().slice(0, MAX_PAGE_CHARS) : "");

/** "HH:MM" and the weekday now in the business's time zone. */
export function localNow(timeZone: string, now = new Date()): { day: number; time: string; date: string } {
  const parts = new Intl.DateTimeFormat("en-GB", { timeZone, weekday: "short", hour: "2-digit", minute: "2-digit", year: "numeric", month: "2-digit", day: "2-digit", hourCycle: "h23" }).formatToParts(now);
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? "";
  const day = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].indexOf(get("weekday"));
  return { day, time: `${get("hour")}:${get("minute")}`, date: `${get("year")}-${get("month")}-${get("day")}` };
}

/** Open right now? A closing time before the opening time runs past midnight (18:00–02:00). */
export function isOpenNow(hours: DayHours[], timeZone: string, now = new Date()): boolean {
  const { day, time: t } = localNow(timeZone, now);
  const today = hours.find((h) => h.day === day);
  const yesterday = hours.find((h) => h.day === (day + 6) % 7);
  if (today && !today.closed) {
    if (today.open <= today.close ? t >= today.open && t < today.close : t >= today.open) return true;
  }
  // yesterday's late opening still running after midnight
  return !!yesterday && !yesterday.closed && yesterday.open > yesterday.close && t < yesterday.close;
}

// ── Allowed web addresses (CORS) ───────────────────────────────────────────────────────────────────────────────────

export const MAX_ORIGINS = 10;
const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);

/**
 * A typed address → the origin a browser sends (`https://shop.example.com`, port only when not the default), or why
 * not. Live keys take https only; test keys also take http://localhost / 127.0.0.1 for a developer's own machine.
 */
export function normaliseOrigin(input: string, mode: "test" | "live"): { ok: true; origin: string } | { ok: false; error: string } {
  const raw = input.trim();
  if (!raw) return { ok: false, error: "Type the address" };
  let u: URL;
  try { u = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(raw) ? raw : `https://${raw}`); } catch { return { ok: false, error: `"${raw}" isn't a web address` }; }
  if (u.username || u.password) return { ok: false, error: "Leave out the user name and password" };
  const local = LOCAL_HOSTS.has(u.hostname);
  if (u.protocol === "http:" && !(local && mode === "test")) return { ok: false, error: local ? "localhost is allowed on test keys only" : "Use https:// — browsers only allow a shop on a secure address" };
  if (u.protocol !== "https:" && u.protocol !== "http:") return { ok: false, error: "Use an https:// address" };
  if (local && mode === "live") return { ok: false, error: "localhost is allowed on test keys only" };
  if (!local && !u.hostname.includes(".")) return { ok: false, error: `"${u.hostname}" isn't a full domain name` };
  if (u.hostname.startsWith("*")) return { ok: false, error: "List every address on its own — no * wildcards" };
  return { ok: true, origin: u.origin };
}

/** May a browser on `origin` use this key? Exact match only; test keys also accept any localhost port. */
export function originAllowed(origin: string, allowed: readonly string[], mode: "test" | "live"): boolean {
  if (allowed.includes(origin)) return true;
  if (mode !== "test") return false;
  try { const u = new URL(origin); return LOCAL_HOSTS.has(u.hostname) && (u.protocol === "http:" || u.protocol === "https:"); } catch { return false; }
}

// ── Keys ───────────────────────────────────────────────────────────────────────────────────────────────────────────

export const KEY_PREFIX = { test: "bo_pk_test_", live: "bo_pk_live_" } as const;
const KEY_RE = /^bo_pk_(test|live)_[A-Za-z0-9_-]{43}$/;
export const looksLikeStoreKey = (k: string) => KEY_RE.test(k);
export const keyMode = (k: string): "test" | "live" => (k.startsWith(KEY_PREFIX.test) ? "test" : "live");

// ── Offers ─────────────────────────────────────────────────────────────────────────────────────────────────────────

export type Offer = { offerKind: "price" | "percent" | null; offerValue: string | null; offerFrom: string | null; offerTo: string | null };

/** Is the offer live on `today` (YYYY-MM-DD in the business's time zone)? Both dates included; an open end never ends. */
export function offerLive(o: Offer, today: string): boolean {
  if (!o.offerKind || o.offerValue == null || o.offerValue === "") return false;
  if (o.offerFrom && today < o.offerFrom) return false;
  if (o.offerTo && today > o.offerTo) return false;
  return true;
}

/**
 * The price after the offer, or null when there is no live offer or it wouldn't lower the price. A fixed offer price
 * replaces the price; a % off takes that share off. Rounded to the currency's decimals.
 */
export function offerPrice(price: string, o: Offer, today: string, decimals = 2): string | null {
  if (!offerLive(o, today)) return null;
  const p = new Decimal(price);
  const v = new Decimal(o.offerValue!);
  const out = o.offerKind === "price" ? v : p.mul(new Decimal(100).minus(Decimal.min(v, 100))).div(100);
  const r = out.toDecimalPlaces(decimals, Decimal.ROUND_HALF_UP);
  return r.lt(p) && r.gte(0) ? r.toFixed(decimals) : null;
}

/** Check an offer as typed on the product listing screen; returns an error (and the field) or null. */
export function offerError(o: Offer, variations: number): { field: string; message: string } | null {
  if (!o.offerKind) return null;
  const v = amount(o.offerValue);
  if (!v) return { field: "offerValue", message: o.offerKind === "price" ? "Type the offer price" : "Type the % off" };
  if (o.offerKind === "percent" && (new Decimal(v).lte(0) || new Decimal(v).gte(100))) return { field: "offerValue", message: "A % off between 0 and 100" };
  if (o.offerKind === "price" && variations > 1) return { field: "offerKind", message: "This product has several variations — use a % off" };
  if (o.offerFrom && o.offerTo && o.offerTo < o.offerFrom) return { field: "offerTo", message: "The offer ends before it starts" };
  return null;
}
