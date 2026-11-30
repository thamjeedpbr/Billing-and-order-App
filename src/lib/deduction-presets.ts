/**
 * docs/32 §7.6 — turning a country's starter rules (deduction_starter_rules, kept by the super admin) into one
 * business's rules. Pure, so it is unit-tested. A starter rule's base can name an allowance type by words
 * (`named:housing|hra|accommodation|rent`): it becomes the business's first allowance type whose name has one of them.
 */

export type AllowanceTypeName = { id: number; name: string };

/** The `named:` words a type name must have: a word of 3 letters or fewer must stand alone ("DA", not "daily"). */
export function nameMatches(name: string, words: string): boolean {
  const n = name.toLowerCase();
  return words.split("|").map((w) => w.trim().toLowerCase()).filter(Boolean).some((w) =>
    w.length <= 3 ? new RegExp(`(^|[^a-z0-9])${w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}([^a-z0-9]|$)`).test(n) : n.includes(w));
}

/** A starter rule's base parts for this business: `named:` → `allowance:<id>`, or left out when no type has the name. */
export function resolveBaseParts(parts: string[], types: AllowanceTypeName[]): string[] {
  const out: string[] = [];
  for (const p of parts) {
    if (!p.startsWith("named:")) { out.push(p); continue; }
    const t = types.find((x) => nameMatches(x.name, p.slice(6)));
    if (t && !out.includes(`allowance:${t.id}`)) out.push(`allowance:${t.id}`);
  }
  return out;
}

export const STARTER_BASE_RE = /^(basic|all_allowances|overtime|extras|named:[^|]{1,40}(\|[^|]{1,40}){0,9})$/;
