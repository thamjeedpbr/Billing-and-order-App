import type { CounterState } from "@/lib/orders";

/**
 * Order colours on both POS screens: orange = being made, red = ready and not paid, green = ready and paid (take it
 * off with COMPLETED). The one place the counter uses more than blue and red (docs/43 §3.3, the owner's choice).
 */
export const ORDER_LOOK: Record<CounterState, { card: string; pill: string; label: string }> = {
  preparing: { card: "border-[#C25700] bg-[#FFF1E2]", pill: "bg-[#C25700] text-white", label: "PREPARING" },
  preparing_paid: { card: "border-[#C25700] bg-[#FFF1E2]", pill: "bg-[#C25700] text-white", label: "PREPARING · PAID" },
  ready: { card: "border-stop bg-stop-soft", pill: "bg-stop text-white", label: "READY, NOT PAID" },
  ready_paid: { card: "border-[#1B7F3B] bg-[#E7F6EC]", pill: "bg-[#1B7F3B] text-white", label: "READY, PAID" },
};
/** The button that finishes a green order. */
export const COMPLETE_BTN = "bg-[#1B7F3B] text-white";
