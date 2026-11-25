/**
 * One colour per item (stable by product id), muted so the grid stays readable. A plain module (not "use client") so
 * the calendar page can colour its key on the server as well.
 */
const PALETTE = ["#2563eb", "#0891b2", "#7c3aed", "#059669", "#d97706", "#db2777", "#4f46e5", "#0d9488", "#9333ea", "#65a30d"];
export const productColour = (id: number) => PALETTE[id % PALETTE.length]!;
