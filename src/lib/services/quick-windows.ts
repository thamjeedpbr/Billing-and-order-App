"use server";
import { can, requireSession } from "@/lib/auth/session";
import { expenseOptions } from "./expenses";
import { moneySetupFor } from "./money-setup";

/**
 * What the quick windows (Receive payment, Make payment, Add expense opened as a pop-up over any page) need to draw:
 * the same props the full pages give their screens. `null` = not allowed (the link then opens the page, which says why).
 */

export type QuickExpenseSetup = Awaited<ReturnType<typeof expenseOptions>> & { canPay: boolean; canAddKind: boolean };

export async function quickMoneySetup(direction: "in" | "out", contactId: number | null = null) {
  const session = await requireSession();
  if (!can(session, "payment.create")) return null;
  return moneySetupFor(session, direction === "in" ? "in" : "out", typeof contactId === "number" && Number.isSafeInteger(contactId) && contactId > 0 ? contactId : null);
}

export async function quickExpenseSetup(): Promise<QuickExpenseSetup | null> {
  const session = await requireSession();
  if (!can(session, "expense.create")) return null;
  const o = await expenseOptions(session);
  return { ...o, canPay: can(session, "expense.pay"), canAddKind: can(session, "expense.categories.manage") };
}
