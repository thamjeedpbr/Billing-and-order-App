/** How each serial status reads on screen (Stock › IMEI / serials, the product page's Serials section). */
export const SERIAL_STATUS: Record<string, { label: string; tone: "neutral" | "green" | "amber" | "red" | "blue" }> = {
  in_stock: { label: "In stock", tone: "blue" }, sold: { label: "Sold", tone: "green" }, held: { label: "Kept for a customer", tone: "amber" },
  returned: { label: "Returned to supplier", tone: "neutral" }, in_transit: { label: "In transit", tone: "amber" }, rented: { label: "On rent", tone: "amber" },
  in_repair: { label: "In repair", tone: "amber" }, damaged: { label: "Damaged", tone: "red" }, lost: { label: "Lost", tone: "red" },
  under_maintenance: { label: "Under maintenance", tone: "amber" }, scrapped: { label: "Written off", tone: "neutral" }, void: { label: "Cancelled", tone: "neutral" },
};
export const SERIAL_FILTERS = ["in_stock", "sold", "damaged", "lost", "in_transit", "in_repair", "held", "rented", "returned", "scrapped", "void"] as const;
