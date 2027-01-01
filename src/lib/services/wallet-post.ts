import "server-only";
import { and, eq, isNull, sql } from "drizzle-orm";
import { z } from "zod";
import Decimal from "decimal.js";
import * as s from "@/lib/db/schema";
import { AppError } from "@/lib/errors";
import { canPayDues, type Session } from "@/lib/auth/session";
import { paymentMethodsFor } from "./sale-post";
import type { Tx } from "./stock";
import { WALLET_TOP_UP, WALLET_WITHDRAW, walletBalance, walletEntries, walletLocked, type WalletSide } from "./customer-balance";
import { assertOpenPeriod } from "./period-lock";
import { atLocalDate } from "@/lib/dates";
import { logEvent } from "@/lib/db/log";
import { moneyAmount } from "@/lib/money-input";

/** Wallet postings kept out of the "use server" action file (wallet.ts) so they are not reachable from the browser. */

/** Money into a supplier's wallet is paying them ahead: it needs payment.pay_supplier too (canPayDues). */
export function assertMayMove(session: Session, side: WalletSide, kind: "top_up" | "withdraw") {
  if (kind === "top_up" && side === "supplier" && !canPayDues(session, "out")) throw new AppError("You need permission: payment.pay_supplier");
}

export const walletEditSchema = z.object({
  contactId: z.coerce.number().int(), side: z.enum(["customer", "supplier"]), paymentId: z.coerce.number().int(),
  amount: moneyAmount("Amount must be more than 0"),
  paymentMethodId: z.coerce.number().int(), accountId: z.coerce.number().int().nullable().default(null),
  paidAt: z.string().min(1), referenceNo: z.string().trim().max(80).nullable().default(null), note: z.string().trim().max(200).nullable().default(null),
});
export type WalletEditInput = z.infer<typeof walletEditSchema>;

/** The contact row, locked: wallet moves on one contact run one after another. */
export async function walletContact(tx: Tx, session: Session, contactId: number, side: WalletSide) {
  const [c] = await tx.select().from(s.contacts).where(and(eq(s.contacts.id, contactId), eq(s.contacts.businessId, session.business!.id))).for("update");
  if (!c) throw new AppError("Contact not found");
  if (c.isDefault) throw new AppError("A walk-in customer has no wallet");
  if (c.kind !== "both" && c.kind !== side) throw new AppError(`This contact is not a ${side}`);
  return c;
}

/**
 * Correct money put into the wallet (`top_up`: a top-up or an advance received) or taken out of it (`withdraw`: a
 * withdrawal or a refund of an advance): amount, method, account, date, reference, note. Only the latest wallet entry —
 * anything entered after it (another top-up, a bill paid from the wallet, a withdrawal) builds on its balance, so an
 * older one is fixed with a new entry instead. Also refused once part of it is used on a bill, once its cash register
 * is closed (counted), or if the change would take the wallet below zero at any point.
 */
export async function editWalletEntryTx(tx: Tx, session: Session, input: WalletEditInput, kind: "top_up" | "withdraw") {
  const bid = session.business!.id;
  const c = await walletContact(tx, session, input.contactId, input.side);
  const last = (await walletEntries(tx, bid, c.id, input.side)).at(-1);
  const kinds = kind === "top_up" ? ["top_up", "advance"] : ["withdraw", "refund"];
  if (!last || last.paymentId !== input.paymentId || !kinds.includes(last.kind)) throw new AppError("Only the latest wallet entry can be changed — later entries build on its balance. Record a new entry to correct it.");
  const [p] = await tx.select().from(s.payments).where(and(eq(s.payments.id, input.paymentId), eq(s.payments.businessId, bid), eq(s.payments.contactId, c.id), isNull(s.payments.deletedAt))).for("update");
  if (!p) throw new AppError("Wallet entry not found");
  if (p.refType === "investment_deal") throw new AppError("This is profit from a settled investment deal — it can't be edited");
  // docs/36 Phase B2: a signed advance invoice can't change — give the money back instead (a credit note against it)
  if (p.advanceDocId) throw new AppError("This advance has an advance tax invoice sent to ZATCA — it can't be changed. Give the money back instead (Withdraw), and record it again if needed");
  await assertOpenPeriod(tx, bid, p.paidAt, { id: p.locationId, existing: true });
  await assertOpenPeriod(tx, bid, atLocalDate(input.paidAt, session.business!.timeZone), { id: p.locationId }); // and where it moves to
  const [used] = await tx.select({ n: sql<string>`coalesce(sum(${s.paymentAllocations.amount}), 0)` }).from(s.paymentAllocations).where(eq(s.paymentAllocations.paymentId, p.id));
  if (new Decimal(used?.n ?? 0).plus(p.openingAmount).gt(0.004)) throw new AppError("Part of this money is already used on a bill — it can no longer be changed");
  if (p.cashRegisterId) {
    const [reg] = await tx.select({ status: s.cashRegisters.status }).from(s.cashRegisters).where(eq(s.cashRegisters.id, p.cashRegisterId));
    if (reg && reg.status !== "open") throw new AppError("This entry went through a cash register that is already closed and counted — record a new entry to correct it");
  }
  const [m] = await paymentMethodsFor(tx, bid, [{ paymentMethodId: input.paymentMethodId, accountId: input.accountId, amount: input.amount, referenceNo: null, tendered: null }], { locationId: p.locationId, anyBranch: p.paymentMethodId === input.paymentMethodId && p.accountId === input.accountId });
  if (!m) throw new AppError("Pick how the money was paid", "paymentMethodId");
  if (m.kind === "credit") throw new AppError("'Credit' is not money — pick cash, bank, UPI…", "paymentMethodId");
  const to = {
    amount: new Decimal(input.amount).toFixed(2), paymentMethodId: input.paymentMethodId, accountId: input.accountId ?? m.defaultAccountId ?? null,
    paidAt: atLocalDate(input.paidAt, session.business!.timeZone), referenceNo: input.referenceNo || null,
    // a top-up / withdrawal keeps its label (the wallet history reads it); an advance / refund keeps a plain note
    note: last.kind === "top_up" || last.kind === "withdraw" ? `${kind === "top_up" ? WALLET_TOP_UP : WALLET_WITHDRAW} — ${c.displayName}${input.note ? ` · ${input.note}` : ""}` : input.note,
  };
  await tx.update(s.payments).set({ ...to, updatedAt: new Date() }).where(eq(s.payments.id, p.id));
  // the running balance must hold at every point, also when the date moved
  // and the money locked for investments must still be there (modules/investments.md)
  if (input.side === "customer") {
    const locked = await walletLocked(tx, c.id, { lock: true });
    if (locked.gt(0) && (await walletBalance(tx, c.id, input.side)).lt(locked.minus(0.005))) throw new AppError(`That would leave the wallet below the ${locked.toFixed(2)} kept for investments (locked or in deals)`, "amount");
  }
  if ((await walletEntries(tx, bid, c.id, input.side)).some((e) => new Decimal(e.balance).lt(-0.005))) {
    throw new AppError(kind === "top_up" ? "That would take the wallet below zero — money from it was already withdrawn or used" : "The wallet did not have that much to withdraw", "amount");
  }
  await logEvent(tx, {
    businessId: bid, userId: session.user.id, entity: "payment", entityId: p.id, action: "wallet_entry_edited",
    changes: { contact: c.id, side: input.side, from: { amount: p.amount, paymentMethodId: p.paymentMethodId, accountId: p.accountId, paidAt: p.paidAt, referenceNo: p.referenceNo, note: p.note }, to },
  });
  return { id: p.id, amount: to.amount, balance: (await walletBalance(tx, c.id, input.side)).toFixed(2) };
}
