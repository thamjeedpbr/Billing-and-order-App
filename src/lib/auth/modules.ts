import { CORE_MODULES, OPTIONAL_MODULES, PERMISSIONS } from "./permissions";
import type { Session } from "./session";
import { moduleOfPermission } from "@/lib/modules/registry";

/** Permission modules visible for this business: core + optional ones switched on. */
export function enabledModules(session: Session): string[] {
  const on = new Set<string>(CORE_MODULES);
  for (const m of OPTIONAL_MODULES) if (session.business?.enabledModules?.[m]) on.add(m);
  // include any module in the registry that isn't an optional one (e.g. sale_return lives under "sale_return")
  for (const p of PERMISSIONS) { const m = moduleOfPermission(p.key); if (!(OPTIONAL_MODULES as readonly string[]).includes(m)) on.add(m); }
  return [...on];
}
