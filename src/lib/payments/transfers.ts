/**
 * Transfer money (docs/modules/payments.md §3e): why money moves, and which accounts each reason may use. Plain code:
 * the screen offers exactly what the server accepts.
 */
export const REASONS = ["self", "branch", "master", "adjust", "share"] as const;
export type Reason = (typeof REASONS)[number];
export const REASON_TEXT: Record<Reason, { label: string; hint: string; blocked: string }> = {
  self: { label: "Self transfer", hint: "Between this branch's own accounts, like cash to bank", blocked: "Needs two accounts of its own" },
  branch: { label: "To another branch", hint: "That branch confirms when the money arrives", blocked: "No other branch to send to" },
  master: { label: "Master account", hint: "Send money to it, or take money from it", blocked: "This branch already uses the master accounts" },
  adjust: { label: "Adjustment", hint: "Correct a balance that is wrong", blocked: "No account to correct" },
  share: { label: "Profit sharing", hint: "Pay an owner or partner their share", blocked: "No account to pay from" },
};
/** What each reason needs besides `payment.create`. */
export const REASON_PERM: Record<Reason, string> = { self: "account.transfer", branch: "account.transfer", master: "account.transfer", adjust: "account.adjust", share: "account.share_profit" };

export type TransferAccount = { id: number; name: string; /** null = a master account */ locationId: number | null };

export const ownsAccounts = (accounts: TransferAccount[], branchId: number) => accounts.some((a) => a.locationId === branchId);

/**
 * The accounts money can leave at a branch: its own, or the master's when it has none. Someone who works in every
 * branch can also use the master's from a branch that has its own (else nobody could correct one).
 */
export function fromAccounts<T extends TransferAccount>(accounts: T[], branchId: number, everyBranch: boolean, reason: Reason): T[] {
  const own = ownsAccounts(accounts, branchId);
  return accounts.filter((a) => a.locationId === branchId || (a.locationId == null && (!own || everyBranch || reason === "master")));
}
/** Where money from `from` can go within the branch (self) or between it and the master (master). */
export function toAccounts<T extends TransferAccount>(accounts: T[], branchId: number, everyBranch: boolean, reason: "self" | "master", from: TransferAccount | null): T[] {
  return fromAccounts(accounts, branchId, everyBranch, reason).filter((a) => !from || (a.id !== from.id && (reason === "self" ? a.locationId === from.locationId : (a.locationId == null) !== (from.locationId == null))));
}
/** Another branch's account: its own ones, or the master's when it has none. */
export const isAccountOf = (accounts: TransferAccount[], a: TransferAccount, branchId: number) => a.locationId === branchId || (a.locationId == null && !ownsAccounts(accounts, branchId));

/** One line for the lists: "Self transfer to Bank", "Received from Edappally cash", "Adjustment: counted again". */
export function transferLine(t: { reason: Reason; from: string | null; to: string | null; who: string | null; note: string | null }, received = false): string {
  if (t.reason === "adjust") return `Adjustment: ${t.note ?? ""}`.trim();
  if (t.reason === "share") return `Profit share to ${t.who ?? "an owner"}${t.note ? `, ${t.note}` : ""}`;
  if (received) return `Received from ${t.from ?? "another branch"}`;
  return `${t.reason === "self" ? "Self transfer" : "Sent"} to ${t.to ?? "another account"}`;
}
