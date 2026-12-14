/** Languages the sell screen speaks (docs/22 §4.5). The key of every string is its English text. Server-safe. */
export type Lang = "en" | "ml" | "hi";
export const LANGS: Array<{ code: Lang; label: string; speech: string }> = [
  { code: "en", label: "English", speech: "en-IN" },
  { code: "ml", label: "മലയാളം", speech: "ml-IN" },
  { code: "hi", label: "हिन्दी", speech: "hi-IN" },
];
export const isLang = (v: unknown): v is Lang => v === "en" || v === "ml" || v === "hi";

// Only English is built in: the other languages (~45 KB each) come from the server with the page that needs them
// (i18n/dicts.ts → registerDict), so a browser loads at most the one it shows.
const DICTS: Partial<Record<Lang, Record<string, string>>> = { en: {} };
export function registerDict(lang: Lang, dict: Record<string, string> | null | undefined) {
  if (dict && DICTS[lang] !== dict) DICTS[lang] = dict;
}

/** Translate `key` (its English text) into `lang`; `{name}` placeholders are filled from `vars`. Missing → English. */
export function translate(lang: Lang, key: string, vars?: Record<string, string | number>): string {
  const s = DICTS[lang]?.[key] ?? key;
  return vars ? s.replace(/\{(\w+)\}/g, (m, k: string) => (k in vars ? String(vars[k]) : m)) : s;
}
