/** Status pills for a used phone (its serial status), shared by the list, the device page and the server pages. */
export const STATUS_PILL: Record<string, { label: string; tone: "neutral" | "green" | "amber" | "red" | "blue" }> = {
  in_stock: { label: "In stock", tone: "blue" }, sold: { label: "Sold", tone: "green" }, in_repair: { label: "In repair", tone: "amber" },
  returned: { label: "Returned to seller", tone: "neutral" }, void: { label: "Cancelled", tone: "neutral" }, scrapped: { label: "Written off", tone: "neutral" },
  held: { label: "Kept for a customer", tone: "amber" }, damaged: { label: "Damaged", tone: "red" }, lost: { label: "Lost", tone: "red" },
};
