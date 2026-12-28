import "server-only";
import { and, eq, isNull, sql } from "drizzle-orm";
import { z } from "zod";
import Decimal from "decimal.js";
import * as s from "@/lib/db/schema";
import { AppError } from "@/lib/errors";
import type { Session } from "@/lib/auth/session";
import { CUSTOM_GROUPS } from "@/lib/accounts/chart";
import { fmtDate } from "@/lib/format";
import { logEvent } from "@/lib/db/log";
import { ledgerInUse } from "./journal-post";
import { assertOpeningOpen, signedOpening } from "./period-lock";
import type { Tx } from "./stock";

/** Chart ledgers (modules/accounting.md §Ledgers and keys): create, edit, delete — the actions in accounts.ts wrap these. */
export const ledgerSchema = z.object({
  id: z.preprocess((v) => (v === "" || v == null ? null : v), z.coerce.number().int().nullable()),
  name: z.string().trim().min(1, "Enter a name").max(80),
  groupKey: z.string().refine((g) => CUSTOM_GROUPS.some((x) => x.key === g), "Pick a group"),
  openingBalance: z.preprocess((v) => (v === "" || v == null ? 0 : v), z.coerce.number().min(0, "Enter a positive amount; pick Dr / Cr")),
  openingDc: z.enum(["dr", "cr"]).default("dr"),
  note: z.string().trim().max(200).nullable().default(null),
});
export type LedgerInput = z.infer<typeof ledgerSchema>;

/**
 * Moving a ledger to another group moves its balance to another line (or from the Balance Sheet to the P&L) in every
 * period, so it is refused while the locked period holds an opening balance or an entry on it.
 */
async function assertGroupOpen(tx: Tx, businessId: number, ledgerId: number, opening: Decimal) {
  const [b] = await tx.select({ until: s.businesses.booksLockedUntil, tz: s.businesses.timeZone }).from(s.businesses).where(eq(s.businesses.id, businessId));
  if (!b?.until) return;
  const key = `ledger:${ledgerId}`;
  const [r] = await tx.execute<{ used: boolean }>(sql`select
    exists (select 1 from journal_lines l join journals j on j.id = l.journal_id where j.business_id = ${businessId} and j.cancelled_at is null
              and (l.dr_key = ${key} or l.cr_key = ${key}) and (j.journal_date at time zone ${b.tz})::date <= ${b.until}::date)
    or exists (select 1 from payments p where p.business_id = ${businessId} and p.deleted_at is null
              and p.ledger_key = ${key} and (p.paid_at at time zone ${b.tz})::date <= ${b.until}::date) as used`);
  if (!opening.isZero() || r?.used) throw new AppError(`Books are locked up to ${fmtDate(b.until)} and this ledger has a balance in them, so its group can't be changed. Unlock the period in Accounts to change it.`, "groupKey");
}

export async function saveLedgerTx(tx: Tx, session: Session, { id, ...input }: LedgerInput) {
  const bid = session.business!.id;
  const dup = await tx.select({ id: s.ledgers.id }).from(s.ledgers).where(and(eq(s.ledgers.businessId, bid), isNull(s.ledgers.deletedAt), sql`lower(${s.ledgers.name}) = lower(${input.name})`));
  if (dup.some((d) => d.id !== id)) throw new AppError("A ledger with this name exists", "name");
  const values = { name: input.name, groupKey: input.groupKey, openingBalance: new Decimal(input.openingBalance).toFixed(4), openingDc: input.openingDc, note: input.note };
  const now = signedOpening(input.openingBalance, input.openingDc === "cr");
  if (!id) {
    await assertOpeningOpen(tx, bid, signedOpening(0), now);
    const [l] = await tx.insert(s.ledgers).values({ businessId: bid, ...values }).returning({ id: s.ledgers.id });
    await logEvent(tx, { businessId: bid, userId: session.user.id, entity: "ledger", entityId: l!.id, action: "created", changes: values });
    return { id: l!.id };
  }
  const cur = await lockLedger(tx, bid, id);
  const was = signedOpening(cur.openingBalance, cur.openingDc === "cr");
  await assertOpeningOpen(tx, bid, was, now);
  if (cur.groupKey !== input.groupKey) {
    await assertGroupOpen(tx, bid, id, was);
    // assets bought on it are kept out of the expense reports; under another group the books and the reports would disagree
    const [bought] = await tx.select({ id: s.documents.id }).from(s.documents).where(and(eq(s.documents.businessId, bid), eq(s.documents.assetLedgerId, id), eq(s.documents.status, "final"))).limit(1);
    const [listed] = await tx.select({ id: s.fixedAssets.id }).from(s.fixedAssets).where(and(eq(s.fixedAssets.businessId, bid), eq(s.fixedAssets.ledgerId, id), isNull(s.fixedAssets.deletedAt))).limit(1);
    if (listed && !bought) throw new AppError("Assets in Accounts › Fixed assets are on this ledger, so it has to stay under Fixed Assets", "groupKey");
    if (bought) throw new AppError("Assets were bought on this ledger, so it has to stay under Fixed Assets", "groupKey");
  }
  await tx.update(s.ledgers).set({ ...values, updatedAt: new Date() }).where(and(eq(s.ledgers.id, id), eq(s.ledgers.businessId, bid)));
  await logEvent(tx, { businessId: bid, userId: session.user.id, entity: "ledger", entityId: id, action: "updated",
    changes: { ...values, was: { name: cur.name, groupKey: cur.groupKey, openingBalance: cur.openingBalance, openingDc: cur.openingDc } } });
  return { id };
}

export async function deleteLedgerTx(tx: Tx, session: Session, id: number) {
  const bid = session.business!.id;
  const cur = await lockLedger(tx, bid, id);
  if (await ledgerInUse(tx, bid, id)) throw new AppError("This ledger has entries — it can't be deleted");
  await assertOpeningOpen(tx, bid, signedOpening(cur.openingBalance, cur.openingDc === "cr"), signedOpening(0));
  await tx.update(s.ledgers).set({ deletedAt: new Date() }).where(and(eq(s.ledgers.id, id), eq(s.ledgers.businessId, bid)));
  await logEvent(tx, { businessId: bid, userId: session.user.id, entity: "ledger", entityId: id, action: "deleted", changes: { name: cur.name, openingBalance: cur.openingBalance, openingDc: cur.openingDc } });
}

async function lockLedger(tx: Tx, businessId: number, id: number) {
  const [l] = await tx.select().from(s.ledgers).where(and(eq(s.ledgers.id, id), eq(s.ledgers.businessId, businessId), isNull(s.ledgers.deletedAt))).for("update");
  if (!l) throw new AppError("Ledger not found");
  return l;
}
