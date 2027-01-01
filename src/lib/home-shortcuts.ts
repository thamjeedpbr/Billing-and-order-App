import { z } from "zod";
import { NAV_GROUPS, QUICK_NEW } from "@/components/shell/nav";
import { CORE_MODULES } from "@/lib/auth/permissions";
import { moduleOfPermission } from "@/lib/modules/registry";

/**
 * The start keys at the top of Home (docs/modules/dashboard.md §Home shortcuts): which ones and in what order is the
 * business's choice, Settings › Home shortcuts, saved as a list of addresses in `businesses.settings.homeShortcuts`.
 * Nothing saved = the standard six (`home` in nav.ts QUICK_NEW). Each person sees only the ones they may open.
 */
export type HomeShortcut = { href: string; label: string; desc: string; icon: string; perm: string; also?: string; group: string };

/** Two rows of four on a computer. */
export const MAX_HOME_SHORTCUTS = 8;

/** Menu screens worth a key of their own, besides every action in the Actions panel. Name, icon and permission come from the menu. */
const SCREENS: Record<string, string> = {
  "/sales": "Bills made so far",
  "/sales/orders": "Orders waiting and done",
  "/contacts/customers": "Names, dues and history",
  "/purchases": "Stock bought so far",
  "/contacts/suppliers": "Who you buy from",
  "/expenses": "What was spent",
  "/products": "Items, prices and stock",
  "/inventory/stock": "What is in stock now",
  "/whatsapp": "Chats with customers",
  "/kds": "Orders to prepare",
  "/scales": "Scales and their items",
  "/repairs": "All jobs and their status",
  "/repairs/board": "Jobs by technician",
  "/repairs/parts": "Parts the jobs wait for",
  "/used-devices": "Phones bought and sold",
  "/rentals": "Bookings, out and due back",
  "/rentals/calendar": "What is booked when",
  "/rentals/availability": "What is free to rent",
  "/feedback": "What customers said",
  "/store": "Your online shop",
  "/lanes": "Van-sales rounds",
  "/lanes/trips": "Today's rounds",
  "/commissions": "What staff have earned",
  "/investments": "Investors and their profit",
  "/staff": "People who work here",
  "/staff/attendance": "Who is in today",
  "/staff/leave": "Leave asked for and given",
  "/staff/payroll": "Salaries for the month",
  "/manufacturing/productions": "Batches made",
  "/manufacturing/plans": "What to make next",
  "/accounts/profit-loss": "What the business earned",
};

/** Everything that can be put on Home, each address once. */
export const HOME_SHORTCUTS: HomeShortcut[] = (() => {
  const out: HomeShortcut[] = QUICK_NEW.filter((q) => !q.soon).map(({ href, label, desc, icon, perm, also, group }) => ({ href, label, desc, icon, perm, also, group }));
  const seen = new Set(out.map((x) => x.href));
  for (const g of NAV_GROUPS) for (const i of g.items) {
    const desc = SCREENS[i.href];
    if (!desc || i.soon || seen.has(i.href)) continue;
    seen.add(i.href);
    out.push({ href: i.href, label: i.label, desc, icon: i.icon, perm: i.perm, also: i.also, group: "Screens" });
  }
  return out;
})();
const BY_HREF = new Map(HOME_SHORTCUTS.map((x) => [x.href, x]));

export const DEFAULT_HOME_SHORTCUTS: string[] = QUICK_NEW.filter((q) => q.home && !q.soon).map((q) => q.href);

export const homeShortcutsSchema = z.object({
  shortcuts: z.array(z.string()).min(1, "Choose at least one shortcut").max(MAX_HOME_SHORTCUTS, `Choose up to ${MAX_HOME_SHORTCUTS} shortcuts`)
    .refine((v) => v.every((h) => BY_HREF.has(h)), "One of these shortcuts no longer exists — reload the page")
    .refine((v) => new Set(v).size === v.length, "A shortcut is there twice"),
});

/** The business's choice (addresses, in order); the standard six when none is saved. Addresses that no longer exist are dropped. */
export function homeShortcutsOf(settings: Record<string, unknown> | null | undefined): string[] {
  const v = settings?.homeShortcuts;
  const saved = Array.isArray(v) ? [...new Set(v.filter((h): h is string => typeof h === "string" && BY_HREF.has(h)))].slice(0, MAX_HOME_SHORTCUTS) : [];
  return saved.length ? saved : DEFAULT_HOME_SHORTCUTS;
}

/** The keys one person gets: the business's choice less what they may not open — or, if that leaves nothing, the standard ones they may. */
export function homeKeys(settings: Record<string, unknown> | null | undefined, may: (x: HomeShortcut) => boolean): HomeShortcut[] {
  const pick = (hrefs: string[]) => hrefs.map((h) => BY_HREF.get(h)!).filter(may);
  const keys = pick(homeShortcutsOf(settings));
  return keys.length ? keys : pick(DEFAULT_HOME_SHORTCUTS);
}

/** Is the module (or modules) behind a shortcut switched on for this business? */
export function shortcutOn(x: Pick<HomeShortcut, "perm" | "also">, modules: Record<string, boolean> | null | undefined): boolean {
  const on = (key: string) => { const m = moduleOfPermission(key); return CORE_MODULES.has(m) || !!modules?.[m]; };
  return x.perm.split("|").some(on) && (!x.also || on(x.also));
}
