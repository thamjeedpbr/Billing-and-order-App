/** Super admin figures and words — shared by its server pages and client components. */
export const PER: Record<string, string> = { monthly: "month", quarterly: "quarter", yearly: "year", none: "one time" };
const whole = new Intl.NumberFormat("en-IN", { maximumFractionDigits: 2 });
/** ₹1,500 — no ".00" on whole rupees. */
export const inr = (v: string | number | null | undefined) => `₹${whole.format(Number(v ?? 0))}`;
export const days = (n: number | null | undefined) => `${n ?? 0} day${n === 1 ? "" : "s"}`;
/** "₹1,500 / month", "₹9,000 one time" */
export const priceLabel = (price: string | number | null | undefined, period: string | null | undefined) =>
  period === "none" ? `${inr(price)} one time` : `${inr(price)} / ${PER[period ?? ""] ?? period ?? "month"}`;
