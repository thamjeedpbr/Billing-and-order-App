import type { PaymentAccountOption, PaymentMethodOption } from "./account-fit";

/**
 * A branch's own payment accounts (docs/modules/payments.md §Branch accounts), kept in `locations.default_payment_accounts`.
 * `own` off (or nothing saved) = the branch works on the master setup, Settings › Payment methods, exactly as it is.
 * A method not listed follows the master. The ids sit in a list, not as keys, so offline sync can translate them
 * (lib/sync/meta.ts JSON_REFS). Plain code: the payment screens and the server read the setup the same way.
 */
export type BranchAccounts = { own?: boolean; methods?: Array<{ methodId: number; /** null = where the master sends it */ accountId: number | null; /** not used in this branch */ off?: boolean }> };

/** What a branch changes about one method. */
export type BranchRule = { accountId?: number | null; off?: boolean };

export const isOwn = (b: BranchAccounts | null | undefined) => b?.own === true;
export const branchRule = (b: BranchAccounts | null | undefined, methodId: number): BranchRule | undefined =>
  isOwn(b) ? b!.methods?.find((m) => Number(m.methodId) === Number(methodId)) : undefined;

/**
 * May this branch's money use the account? Shared ones and its own, always; another branch's only while neither branch
 * has its own setup (how it worked before branches could have one), or when the master itself sends the method there.
 */
export function accountOpenTo(a: { id: number; locationId?: number | null }, locationId: number | null | undefined, own: { here: boolean; there: boolean }, defaultAccountId?: number | null) {
  if (a.locationId == null || (locationId != null && Number(a.locationId) === Number(locationId))) return true;
  return (!own.here && !own.there) || (defaultAccountId != null && Number(a.id) === Number(defaultAccountId));
}

type M = Pick<PaymentMethodOption, "id"> & Partial<Pick<PaymentMethodOption, "defaultAccountId" | "branches">> & { kind?: string | null };
/**
 * The methods and accounts to offer for a payment of this branch: methods it does not use are gone, each one's usual
 * account is the branch's, other branches' accounts are not listed. The same lists come back when no branch has a setup.
 */
export function payChoices<T extends M, A extends PaymentAccountOption>(methods: T[], accounts: A[], locationId: number | null | undefined): { methods: T[]; accounts: A[] } {
  const here = locationId != null && methods.some((m) => m.branches?.[locationId]);
  if (!here && !accounts.some((a) => a.reserved)) return { methods, accounts };
  const mine = !here ? methods : methods.filter((m) => !m.branches?.[locationId]?.off).map((m) => {
    const to = m.branches?.[locationId]?.accountId;
    return to ? { ...m, defaultAccountId: to } : m;
  });
  const usual = new Set(mine.map((m) => m.defaultAccountId).filter((x) => x != null).map(Number));
  return { methods: mine, accounts: accounts.filter((a) => accountOpenTo(a, locationId, { here, there: !!a.reserved }, usual.has(Number(a.id)) ? a.id : null)) };
}

/**
 * A form's branch was changed: the method and account it should now have. null = no branch has its own accounts, so
 * whatever was picked stays. `methods` = the ones offered for the new branch, already filtered as the form shows them.
 */
export function branchRepick<T extends M>(methods: T[], methodId: number | string | null | undefined): { method: T | null; accountId: number | null } | null {
  if (!methods.some((m) => m.branches)) return null;
  const method = methods.find((m) => String(m.id) === String(methodId)) ?? methods.find((m) => m.kind !== "credit") ?? null;
  return { method, accountId: method?.defaultAccountId ?? null };
}
