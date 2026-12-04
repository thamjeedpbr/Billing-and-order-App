/** How a signed document is named on screen (ubl.ts ZatcaDocType) — shared by server and client components. */
export const zatcaDocLabel = (t: string | null | undefined) => (t === "credit" ? "credit note" : t === "debit" ? "debit note" : t === "advance" ? "advance invoice" : "invoice");
