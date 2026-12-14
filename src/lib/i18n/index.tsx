"use client";
import { createContext, useCallback, useContext, type ReactNode } from "react";
import { translate, type Lang } from "./core";

export { LANGS, isLang, registerDict, translate, type Lang } from "./core";

const Ctx = createContext<Lang>("en");
export function I18nProvider({ lang, children }: { lang: Lang; children: ReactNode }) {
  return <Ctx.Provider value={lang}>{children}</Ctx.Provider>;
}
export function useLang(): Lang { return useContext(Ctx); }
/** `t("Cash given")`, `t("Use {amount} already paid by {name}", { amount, name })`. */
export function useT() {
  const lang = useContext(Ctx);
  return useCallback((key: string, vars?: Record<string, string | number>) => translate(lang, key, vars), [lang]);
}
