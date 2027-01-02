/**
 * Settings › Business › Manufacturing › "Take the ingredients out when a recipe item is sold" (off until switched on).
 * Each recipe also has its own switch (`recipes.make_when_sold`, on by default). services/make-when-sold.ts does the work.
 */
export const makesWhenSold = (b: { settings: unknown; enabledModules?: unknown }) =>
  !!(b.enabledModules as Record<string, boolean> | null | undefined)?.manufacturing && ((b.settings as { manufacturing?: { make_when_sold?: unknown } } | null)?.manufacturing?.make_when_sold === true);
