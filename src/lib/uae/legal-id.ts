/**
 * The registration a UAE e-invoice names each side by, besides its TRN (IBT-030 / IBT-047 and their types BTAE-15/16).
 * Pure — used by the forms, their checks and the PINT AE file.
 */
export const AE_ID_TYPES = { TL: "Trade licence", EID: "Emirates ID", PAS: "Passport", CD: "Cabinet decision" } as const;
export type AeIdType = keyof typeof AE_ID_TYPES;
/** authority: who issued a trade licence (needed), or the passport's country as 2 letters (needed). */
export type AeLegalId = { type: AeIdType; id: string; authority?: string | null };

/** The label of the "issued by" field for a type; null = the type needs none. */
export const authorityLabel = (t: string) => (t === "TL" ? "Issued by" : t === "PAS" ? "Passport country" : null);

export function uaeIdProblem(v: AeLegalId): { field: "id" | "authority"; message: string } | null {
  if (v.type === "EID" && !/^784\d{12}$/.test(v.id.replace(/[\s-]/g, ""))) return { field: "id", message: "Emirates ID: 15 digits starting with 784" };
  if (v.type === "TL" && !v.authority) return { field: "authority", message: "Who issued the trade licence, e.g. Dubai Economy and Tourism" };
  if (v.type === "PAS" && !/^[A-Za-z]{2}$/.test(v.authority ?? "")) return { field: "authority", message: "The passport's country as 2 letters, e.g. IN" };
  return null;
}
