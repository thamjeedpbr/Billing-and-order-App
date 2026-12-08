/** How a signed document is named on screen (ubl.ts ZatcaDocType) — shared by server and client components. */
export const zatcaDocLabel = (t: string | null | undefined) => (t === "credit" ? "credit note" : t === "debit" ? "debit note" : t === "advance" ? "advance invoice" : "invoice");

/**
 * Where a ZATCA device signs (docs/36 §9): on the website a PC's device is a copy sent up by that PC — "PC Counter 1 (S1)".
 * Null for this database's own device.
 */
export const pcLabel = (node: string | null | undefined, nodeName?: string | null) => (node ? `PC ${nodeName ? `${nodeName} (${node})` : node}` : null);
