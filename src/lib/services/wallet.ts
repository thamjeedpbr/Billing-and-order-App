"use server";
import { revalidatePath } from "next/cache";
import { and, eq } from "drizzle-orm";
import { z } from "zod";
import Decimal from "decimal.js";
import { getDb } from "@/lib/db/client";
import * as s from "@/lib/db/schema";
import { action, AppError } from "@/lib/actions";
import { assertServerSession, can, type Session } from "@/lib/auth/session";
import { moveLockTx } from "./investors";
import { paymentMethodsFor } from "./sale-post";
import { openRegisterFor } from "./register";
import { assertMayMove, editWalletEntryTx, walletContact, walletEditSchema, type WalletEditInput } from "./wallet-post";
import { WALLET_TOP_UP as TOP_UP, WALLET_WITHDRAW as WITHDRAW, spendableWallet, walletBalance, walletEntries, walletLocked, type WalletEntry, type WalletSide } from "./customer-balance";
import { atLocalDate } from "@/lib/dates";
import { assertOpenPeriod } from "./period-lock";
import { logEvent } from "@/lib/db/log";
import { assertAccountsMine, payingBranch } from "@/lib/auth/locations";
import { issueAdvanceInvoiceTx, refundAdvancesTx } from "./advance-post";
import { assertRefundCap } from "./refund-cap";
import { moneyAmount } from "@/lib/money-input";

/**
 * Contact wallet — add funds, withdraw, history. The wallet is not a stored balance: it is the contact's advance
 * payments not set against a bill (customer-balance.ts walletBalance). So every top-up / withdrawal is a real payment
 * into / out of the chosen payment account (cash, bank, UPI …) and shows on that account's statement with its note;
 * paying a bill from the wallet moves no money (it only sets the earlier payment against the bill).
 */

const PAY_DIR = (side: WalletSide) => (side === "customer" ? "in" : "out");
const REFUND_DIR = (side: WalletSide) => (side === "customer" ? "out" : "in");

const moveSchema = z.object({
  contactId: z.coerce.number().int(), side: z.enum(["customer", "supplier"]),
  paidAt: z.string().min(1), note: z.string().trim().max(200).nullable().default(null),
  // one payment per method (cash + UPI …) from the payment sheet — recorded whole or not at all
  lines: z.array(z.object({
    paymentMethodId: z.coerce.number().int(), accountId: z.coerce.number().int().nullable().default(null),
    amount: moneyAmount("Amount must be more than 0"), referenceNo: z.string().trim().max(80).nullable().default(null),
  })).min(1, "Enter an amount"),
  /** modules/investments.md: Add funds on the investor's page — the money is locked for investments as it comes in */
  lockFor: z.preprocess((v) => (v === "" || v == null ? null : v), z.coerce.number().int().nullable()).default(null),
  /** docs/36 Phase B2: the VAT the advance is taken in (ZATCA Phase 2 — an advance tax invoice is made); default the standard rate */
  taxCategoryId: z.preprocess((v) => (v === "" || v == null ? null : v), z.coerce.number().int().nullable()).default(null),
});

async function postMove(session: Session, input: z.infer<typeof moveSchema>, kind: "top_up" | "withdraw") {
  assertMayMove(session, input.side, kind);
  if (input.lockFor != null && (kind !== "top_up" || input.side !== "customer")) throw new AppError("Only money added to an investor's wallet can be locked");
  if (input.lockFor != null && !can(session, "investments.lock")) throw new AppError("You are not allowed to lock investors' money — add the funds from the contact's wallet instead.");
  const db = await getDb(); const bid = session.business!.id;
  const r = await db.transaction(async (tx) => {
    const c = await walletContact(tx, session, input.contactId, input.side);
    const total = input.lines.reduce((a, l) => a.plus(l.amount), new Decimal(0));
    if (kind === "withdraw") {
      if (input.side === "customer") assertRefundCap(session, total);
      const have = await spendableWallet(tx, c.id, input.side, { lock: true });
      if (total.gt(have.plus(0.005))) {
        const locked = input.side === "customer" ? await walletLocked(tx, c.id) : new Decimal(0);
        throw new AppError(locked.gt(0) ? `Only ${have.toFixed(2)} can be withdrawn — ${locked.toFixed(2)} is kept for investments (locked or in deals).` : `Only ${have.toFixed(2)} is in the wallet`, "amount");
      }
    }
    await assertAccountsMine(tx, session, input.lines.map((l) => l.accountId));
    const methods = await paymentMethodsFor(tx, bid, input.lines.map((l) => ({ ...l, referenceNo: null, tendered: null })), { locationId: payingBranch(session) });
    if (methods.some((m) => m.kind === "credit")) throw new AppError("'Credit' is not money — pick cash, bank, UPI…", "paymentMethodId");
    const reg = await openRegisterFor(tx, session.user.id);
    await assertOpenPeriod(tx, bid, atLocalDate(input.paidAt, session.business!.timeZone), { id: payingBranch(session) });
    const label = `${kind === "top_up" ? TOP_UP : WITHDRAW} — ${c.displayName}${input.note ? ` · ${input.note}` : ""}`;
    const made: number[] = [];
    for (const l of input.lines) {
      const m = methods.find((x) => x.id === l.paymentMethodId)!;
      const [p] = await tx.insert(s.payments).values({
        businessId: bid, locationId: payingBranch(session), contactId: c.id,
        direction: kind === "top_up" ? PAY_DIR(input.side) : REFUND_DIR(input.side), isRefund: kind === "withdraw",
        paymentMethodId: l.paymentMethodId, accountId: l.accountId ?? m.defaultAccountId ?? null, cashRegisterId: reg?.id ?? null,
        amount: new Decimal(l.amount).toFixed(2), paidAt: atLocalDate(input.paidAt, session.business!.timeZone), referenceNo: l.referenceNo || null, note: label, createdBy: session.user.id,
      }).returning({ id: s.payments.id });
      await logEvent(tx, { businessId: bid, userId: session.user.id, entity: "payment", entityId: p!.id, action: kind === "top_up" ? "wallet_top_up" : "wallet_withdrawal", changes: { contact: c.id, side: input.side, amount: l.amount } });
      made.push(p!.id);
    }
    // ZATCA Phase 2: money a customer pays in ahead is an advance — its advance tax invoice (386), signed now
    // an investor's money locked for investments is not an advance for a sale
    const adv = kind === "top_up" && input.side === "customer" && input.lockFor == null ? await issueAdvanceInvoiceTx(tx, session, { paymentIds: made, taxCategoryId: input.taxCategoryId, what: input.note }) : null;
    // … and money given back out of it is a credit note against those advance invoices
    const back = kind === "withdraw" && input.side === "customer" ? await refundAdvancesTx(tx, session, c.id, total, input.note) : [];
    if (input.lockFor != null) {
      const [inv] = await tx.select({ contactId: s.investors.contactId, status: s.investors.status }).from(s.investors).where(and(eq(s.investors.id, input.lockFor), eq(s.investors.businessId, bid)));
      if (!inv || inv.contactId !== c.id) throw new AppError("Investor not found");
      await moveLockTx(tx, session, { id: input.lockFor, amount: total.toNumber(), note: input.note }, "lock");
    }
    return { total: total.toFixed(2), balance: (await walletBalance(tx, c.id, input.side)).toFixed(2), locked: input.lockFor != null, advanceDocNo: adv?.docNo ?? null, creditNotes: back.map((b) => b.docNo) };
  });
  revalidatePath(`/contacts/${input.contactId}`);
  if (input.lockFor != null) { revalidatePath(`/investments/investors/${input.lockFor}`); revalidatePath("/investments", "layout"); }
  return r;
}

/** Add funds: a real payment into the chosen account (from a supplier's side: money we pay them ahead). */
export const walletTopUp = action({ schema: moveSchema, permission: "payment.pay_contact_due", run: (input, session) => postMove(session, input, "top_up") });
/** Withdraw: money handed back out of the chosen account (a supplier returning our advance: money in). */
export const walletWithdraw = action({ schema: moveSchema, permission: "payment.refund", run: (input, session) => postMove(session, input, "withdraw") });

async function editMove(session: Session, input: WalletEditInput, kind: "top_up" | "withdraw") {
  assertMayMove(session, input.side, kind);
  // changing money already recorded is not the counter's call (review H7): a cashier could take 5,000 in, edit it to
  // 500 before close, and the drawer would still balance. Editing needs payment.update on top of the right to record it.
  if (!can(session, kind === "top_up" ? "payment.pay_contact_due" : "payment.refund")) throw new AppError("You are not allowed to change this entry");
  const db = await getDb();
  const r = await db.transaction((tx) => editWalletEntryTx(tx, session, input, kind));
  revalidatePath(`/contacts/${input.contactId}`);
  return r;
}
/** Correct the latest wallet entry (wallet-post.ts editWalletEntryTx) — payment.update, plus the right to record it. */
export const walletEditTopUp = action({ schema: walletEditSchema, permission: "payment.update", run: (input, session) => editMove(session, input, "top_up") });
export const walletEditWithdraw = action({ schema: walletEditSchema, permission: "payment.update", run: (input, session) => editMove(session, input, "withdraw") });

/** Every wallet movement with a running balance (oldest first) — see customer-balance walletEntries. */
export async function walletHistory(session: Session, contactId: number, side: WalletSide): Promise<WalletEntry[]> {
  assertServerSession(session);
  return walletEntries(await getDb(), session.business!.id, contactId, side);
}
