import "server-only";
import type { Lang } from "./core";

/** The words of one language, for a page to hand its screen (registerDict in core.ts). English needs none. */
export async function dictFor(lang: Lang): Promise<Record<string, string> | null> {
  if (lang === "ml") return (await import("./ml")).ml;
  if (lang === "hi") return (await import("./hi")).hi;
  return null;
}
