import { isLang, type Lang } from "@/lib/i18n/core";

/**
 * Per-device choices for the sell screen (docs/22 §4.5), kept in cookies so the page renders right the first time:
 * language, text size, sounds and the spoken total. Set from More on the Simple screen. `null` = not chosen here,
 * fall back to the user's language, then the business default.
 */
export type TextSize = "normal" | "large" | "xl";
export type DevicePrefs = { lang: Lang; textSize: TextSize; sound: boolean; speak: boolean; /** Practice mode: the whole sell flow runs but nothing is saved (docs/22 §4.5). */ practice: boolean; /** The first-use walkthrough was seen on this device. */ guideSeen: boolean;
  /** After each bill the receipt opens and prints by itself. On unless switched off here (a counter with no printer). */ print: boolean;
  /** Tapping a cart line puts the cursor in Price instead of Quantity (Simple POS; only with pos.edit_price). */ startOnPrice: boolean;
  /** Show the receipt first and print on a tap (off: it goes straight to the printer). A choice made on this device wins; else the business's Settings › POS `print_preview`. */ preview: boolean };
export const PREF_COOKIES = { lang: "pos_lang", textSize: "pos_text", sound: "pos_sound", speak: "pos_speak", practice: "pos_practice", guide: "pos_guide", print: "pos_print", preview: "pos_preview", startOn: "pos_start_on",
  /** The network printer of this counter: `<business>-<printer>` (lib/print/counter.ts), read by the page itself. */ printer: "pos_printer" } as const;
/** CSS zoom per text size: Large bumps 16 → 18 px body and 72 → 81 px buttons; Extra large ≈ 20 px body. */
export const TEXT_ZOOM: Record<TextSize, number> = { normal: 1, large: 1.15, xl: 1.3 };

export function resolvePrefs(get: (name: string) => string | undefined, userLang: string | null | undefined, businessLang: unknown, simple: boolean, businessPreview = false): DevicePrefs {
  const c = get(PREF_COOKIES.lang);
  const lang: Lang = isLang(c) ? c : isLang(userLang) && userLang !== "en" ? userLang : isLang(businessLang) ? businessLang : "en";
  const t = get(PREF_COOKIES.textSize);
  const textSize: TextSize = t === "large" || t === "xl" ? t : "normal";
  const pv = get(PREF_COOKIES.preview);
  const s = get(PREF_COOKIES.sound);
  const sound = s === "1" ? true : s === "0" ? false : simple; // sounds are on by default only on the Simple screen
  return { lang, textSize, sound, speak: get(PREF_COOKIES.speak) === "1", practice: get(PREF_COOKIES.practice) === "1", startOnPrice: get(PREF_COOKIES.startOn) === "price", guideSeen: get(PREF_COOKIES.guide) === "1", print: get(PREF_COOKIES.print) !== "0", preview: pv === "1" ? true : pv === "0" ? false : businessPreview };
}

/** Client: remember one choice on this device (a year). */
export function setDevicePref(name: keyof typeof PREF_COOKIES, value: string) {
  try { document.cookie = `${PREF_COOKIES[name]}=${value}; path=/; max-age=31536000; samesite=lax`; } catch {}
}
