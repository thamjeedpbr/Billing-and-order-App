/** Start screens a role or user can be given (Settings › Roles / Users), shared by the forms and lib/auth/landing.ts. */
export const HOME_SCREENS = ["auto", "dashboard", "pos", "kds", "queue", "repairs", "repair_new"] as const;
export type HomeScreen = (typeof HOME_SCREENS)[number];
export type PosUiMode = "simple" | "classic";

export const HOME_SCREEN_LABELS: Record<HomeScreen, { label: string; hint: string; perm: string | null }> = {
  auto: { label: "Automatic", hint: "Dashboard if they may see it, else the screen they use (kitchen display, queue screen, POS)", perm: null },
  dashboard: { label: "Dashboard", hint: "The office screens", perm: "dashboard.view" },
  pos: { label: "POS (sell screen)", hint: "Straight to selling; other screens they may open are under MORE / Screens. On phones: New bill", perm: "pos.access" },
  kds: { label: "Kitchen display", hint: "Their kitchen station's screen, with Sign out on it", perm: "kitchen.kds.access" },
  queue: { label: "Queue screen", hint: "The token board of their default location", perm: "kitchen.queue_screen.access" },
  repairs: { label: "Repair jobs (list)", hint: "The repair jobs they may see: all, their own, or the ones given to them", perm: "repair.view_all|repair.view_own|repair.view_assigned_only" },
  repair_new: { label: "New repair job", hint: "Straight to taking an item in for repair", perm: "repair.create" },
};

/** The start screen of the roles every business starts with (lib/auth/permissions.ts DEFAULT_ROLES); the rest: Automatic. */
export const DEFAULT_ROLE_HOME: Record<string, HomeScreen> = { Cashier: "pos", Cutter: "kds", Technician: "repairs", "Repair manager": "repairs" };

/** Which start screens a form offers: a module's own screens only while it is on (`coreOrOn`), and always the one already chosen. */
export function homeScreensFor(coreOrOn: (module: string) => boolean, chosen?: string | null): HomeScreen[] {
  return HOME_SCREENS.filter((h) => { const m = HOME_SCREEN_LABELS[h].perm?.split(".")[0]; return !m || h === chosen || coreOrOn(m); });
}
/** Does this set of permissions open the screen (`a|b` = any of them)? */
export const opensHome = (h: HomeScreen, has: (key: string) => boolean) => { const p = HOME_SCREEN_LABELS[h].perm; return !p || p.split("|").some(has); };

const isHome = (v: unknown): v is HomeScreen => (HOME_SCREENS as readonly unknown[]).includes(v);
const isMode = (v: unknown): v is PosUiMode => v === "simple" || v === "classic";
/** With several roles the most particular screen wins — a counter or kitchen role over one that only adds the dashboard. */
const RANK: Record<HomeScreen, number> = { auto: 0, dashboard: 1, repairs: 2, repair_new: 3, queue: 4, kds: 5, pos: 6 };

/**
 * A user's start screen and POS screen: their own choice (Settings › Users) when set, else their roles', else Automatic /
 * the business's POS screen (null).
 */
export function resolveStart(user: { homeScreen: string | null; posUiMode: string | null }, roles: Array<{ homeScreen?: string | null; posUiMode?: string | null }>): { homeScreen: HomeScreen; posUiMode: PosUiMode | null } {
  const ranked = roles.filter((r) => isHome(r.homeScreen)).sort((a, b) => RANK[b.homeScreen as HomeScreen] - RANK[a.homeScreen as HomeScreen]);
  const top = ranked[0];
  const homeScreen = isHome(user.homeScreen) ? user.homeScreen : ((top?.homeScreen as HomeScreen | undefined) ?? "auto");
  // the role that set the start screen says how its POS looks; otherwise the first role that says at all
  const roleMode = (isMode(top?.posUiMode) ? top.posUiMode : roles.find((r) => isMode(r.posUiMode))?.posUiMode) as PosUiMode | undefined;
  return { homeScreen, posUiMode: isMode(user.posUiMode) ? user.posUiMode : (roleMode ?? null) };
}
