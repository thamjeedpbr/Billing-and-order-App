/** Shared types for `<AsyncSelect>` and `lookup()` (services/lookups.ts) — client-safe, no server imports. */
export type LookupSource = "contacts" | "users" | "expenseCategories";
export type LookupOption = { id: number; label: string; hint?: string | null; tag?: string | null };
export type LookupPage = { rows: LookupOption[]; hasMore: boolean };
/** Source-specific narrowing, e.g. `{ kind: "supplier" }` for contacts. */
export type LookupParams = { kind?: "supplier" | "customer" | "any" };
