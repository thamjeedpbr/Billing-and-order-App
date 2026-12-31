import type { BranchRule } from "./branch-accounts";

/**
 * Which payment accounts a method's money can land in (Cash → the cash drawer, UPI → a UPI / QR account, Card → bank…).
 * Plain code, shared by the money screens (to pre-pick the account) and the server (sale-post paymentMethodsFor, which
 * uses the business's only fitting account when nothing was picked).
 */
export type PaymentMethodOption = {
  id: number;
  name: string;
  kind: string;
  code?: string | null;
  defaultAccountId?: number | null;
  accountTypeId?: number | null;
  /** Settings › Payment methods › "Available for supplier payments" (false = not offered when paying a supplier). */
  allowedInPurchase?: boolean;
  /** Only when some branch has its own payment accounts: what each of those branches changes, by location id (branch-accounts.ts payChoices). */
  branches?: Record<number, BranchRule>;
};

export type PaymentAccountOption = {
  id: number;
  name: string;
  accountTypeId?: number | null;
  accountTypeName?: string | null;
  /** The branch it belongs to, and whether only that branch may use it. Absent = shared. */
  locationId?: number | null;
  reserved?: boolean;
};

export function getAccountsForMethod(
  method: PaymentMethodOption,
  accounts: PaymentAccountOption[]
): PaymentAccountOption[] {
  return accounts.filter((acc) => {
    if (method.defaultAccountId && acc.id === method.defaultAccountId) return true;
    if (method.accountTypeId && acc.accountTypeId && acc.accountTypeId === method.accountTypeId) return true;

    const accType = (acc.accountTypeName || "").toLowerCase();
    const accName = (acc.name || "").toLowerCase();
    const mKind = (method.kind || "").toLowerCase();
    const mName = (method.name || "").toLowerCase();

    if (mKind === "cash" || mName === "cash") {
      return accType === "cash" || accName.includes("cash") || accName.includes("drawer");
    }
    if (mKind === "upi" || mName === "upi") {
      return (
        accType === "upi" ||
        accType === "gpay" ||
        accType === "wallet" ||
        accType === "phonepe" ||
        accType === "paytm" ||
        accName.includes("upi") ||
        accName.includes("gpay") ||
        accName.includes("qr")
      );
    }
    if (mKind === "card") {
      return (
        accType === "bank" ||
        accType === "card" ||
        accType === "current" ||
        accName.includes("card") ||
        accName.includes("pos") ||
        accName.includes("bank")
      );
    }
    if (mKind === "bank" || mKind === "bank_transfer") {
      return (
        accType === "bank" ||
        accType === "current" ||
        accType === "savings" ||
        accName.includes("bank") ||
        accName.includes("a/c") ||
        accName.includes("account")
      );
    }
    if (mKind === "cheque") {
      return accType === "bank" || accName.includes("bank");
    }
    return accType === mKind || accType === mName;
  });
}
