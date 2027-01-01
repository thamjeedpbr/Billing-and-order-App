/**
 * Which branches a user works in, as one choice on the user form (Settings › Users), kept as permission overrides:
 * "all" = main-branch user, every branch and the Branch reports; "main" = main-branch user for the ticked locations only
 * (6 of 8 ticked: works in and reports on those 6); "ticked" = branch staff, the ticked locations and no Branch reports;
 * "role" = no override, as their roles say.
 */
export const BRANCH_ACCESS = ["role", "all", "main", "ticked"] as const;
export type BranchAccess = (typeof BRANCH_ACCESS)[number];
type Override = { key: string; effect: string };

const KEYS = ["location.access_all", "location.overview", "report.view_all_locations"];
const allow = (key: string) => ({ key, effect: "allow" }), deny = (key: string) => ({ key, effect: "deny" });
const SETS: Record<BranchAccess, Override[]> = {
  role: [],
  all: [allow("location.access_all"), allow("location.overview")],
  main: [deny("location.access_all"), deny("report.view_all_locations"), allow("location.overview")],
  ticked: [deny("location.access_all"), deny("report.view_all_locations"), deny("location.overview")],
};

export function branchAccessOf(overrides: Override[]): BranchAccess {
  const e = (key: string) => overrides.find((o) => o.key === key)?.effect;
  const all = e("location.access_all");
  return all === "allow" ? "all" : all === "deny" ? (e("location.overview") === "allow" ? "main" : "ticked") : "role";
}

/** The overrides with the choice put in; anything that is not one of the choices leaves them as they are. */
export function withBranchAccess(overrides: Override[], choice: unknown): Override[] {
  if (!(BRANCH_ACCESS as readonly unknown[]).includes(choice)) return overrides;
  return [...overrides.filter((o) => !KEYS.includes(o.key)), ...SETS[choice as BranchAccess]];
}
