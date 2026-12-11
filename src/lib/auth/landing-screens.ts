/** Start screens a role or user can be given (Settings › Roles / Users), shared by the forms and lib/auth/landing.ts. */
export const HOME_SCREENS = ["auto", "dashboard", "pos", "kds", "queue"] as const;
export type HomeScreen = (typeof HOME_SCREENS)[number];
export type PosUiMode = "simple" | "classic";

export const HOME_SCREEN_LABELS: Record<HomeScreen, { label: string; hint: string; perm: string | null }> = {
  auto: { label: "Automatic", hint: "Dashboard if they may see it, else the screen they use (kitchen display, queue screen, POS)", perm: null },
  dashboard: { label: "Dashboard", hint: "The office screens", perm: "dashboard.view" },
  pos: { label: "POS (sell screen)", hint: "Straight to selling; other screens they may open are under MORE / Screens. On phones: New bill", perm: "pos.access" },
  kds: { label: "Kitchen display", hint: "Their kitchen station's screen, with Sign out on it", perm: "kitchen.kds.access" },
  queue: { label: "Queue screen", hint: "The token board of their default location", perm: "kitchen.queue_screen.access" },
};

/** The start screen of the roles every business starts with (lib/auth/permissions.ts DEFAULT_ROLES); the rest: Automatic. */
export const DEFAULT_ROLE_HOME: Record<string, HomeScreen> = { Cashier: "pos", Cutter: "kds" };

const isHome = (v: unknown): v is HomeScreen => (HOME_SCREENS as readonly unknown[]).includes(v);
const isMode = (v: unknown): v is PosUiMode => v === "simple" || v === "classic";
/** With several roles the most particular screen wins — a counter or kitchen role over one that only adds the dashboard. */
const RANK: Record<HomeScreen, number> = { auto: 0, dashboard: 1, queue: 2, kds: 3, pos: 4 };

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
