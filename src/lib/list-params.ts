/** Shared helpers for list pages: read search params, build links that keep the current filters (defaults dropped). */
export type SPRec = Record<string, string | string[] | undefined>;
export function str(sp: SPRec, k: string, d = "") { const v = sp[k]; return typeof v === "string" ? v : d; }
export function num(sp: SPRec, k: string) { const v = Number(str(sp, k)); return v > 0 ? v : null; }
export function linker(base: string, current: Record<string, string | number | null | undefined>, defaults: Record<string, string | number> = {}) {
  return (patch: Record<string, string | number | null | undefined> = {}) => {
    const u = new URLSearchParams();
    for (const [k, v] of Object.entries({ ...current, ...patch })) { if (v == null || v === "" || String(v) === String(defaults[k] ?? "")) continue; u.set(k, String(v)); }
    const qs = u.toString(); return qs ? `${base}?${qs}` : base;
  };
}
export const PAGE_SIZE = 30;
