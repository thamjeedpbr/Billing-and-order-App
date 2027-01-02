export type PriceOption = { id: number | null; /** null = the normal price */ name: string | null; /** the chosen customer's own */ own: boolean };

/**
 * The prices this cart can be put on, for the row under the customer on the Simple POS: the normal price, the customer's
 * own price group, then every other group for staff who may change it (pos.change_price_group). Only one = nothing to choose.
 */
export function priceOptions(groups: Array<{ id: number; name: string }>, o: { own: number | null; normal: number | null; current: number | null; any: boolean }): PriceOption[] {
  const shown = groups.filter((g) => g.id !== o.normal && (o.any || g.id === o.own || g.id === o.current));
  return [{ id: o.normal, name: null, own: false }, ...shown.map((g) => ({ id: g.id, name: g.name, own: g.id === o.own })).sort((a, b) => Number(b.own) - Number(a.own))];
}
