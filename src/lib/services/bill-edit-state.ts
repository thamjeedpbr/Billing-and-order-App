import "server-only";
import { hasTakenBackParts } from "./repair-claims";
import { and, eq, sql } from "drizzle-orm";
import * as s from "@/lib/db/schema";
import { AppError } from "@/lib/errors";
import { getDb } from "@/lib/db/client";
import { can, type Session } from "@/lib/auth/session";
import { editDaysOf, finalEditable, inEditWindow } from "@/lib/sale-rules";
import { assertNotWithZatca } from "./zatca";

/**
 * May this person edit a repair job's / rental's billed invoice now? `why` = what locks it, for the page (null = nothing
 * to say). The same limits as any billed invoice; the save (sale-post editFinalSaleTx) checks them again.
 */
export async function finalBillEditState(session: Session, documentId: number): Promise<{ can: boolean; why: string | null }> {
  const no = (why: string | null = null) => ({ can: false, why });
  if (!can(session, "sale.update")) return no();
  const db = await getDb();
  const [d] = await db.select().from(s.documents).where(and(eq(s.documents.id, documentId), eq(s.documents.businessId, session.business!.id)));
  if (!d || d.status !== "final" || (!can(session, "sale.view_all") && d.createdBy !== session.user.id)) return no();
  const days = editDaysOf(session);
  if (days <= 0) return no("Locked: editing bills is turned off for your role.");
  if (!inEditWindow(d.finalisedAt ?? d.docDate, days)) return no(`Locked: bills can be edited for ${days} day${days === 1 ? "" : "s"}. Ask an Admin.`);
  const returns = await db.select({ status: s.documents.status }).from(s.documents).where(and(eq(s.documents.parentId, d.id), eq(s.documents.type, "sale_return"), sql`${s.documents.status} <> 'cancelled'`));
  if (returns.length) return no("Locked: this bill has a return or refund.");
  if (!finalEditable({ ...d, returns }, days)) return no();
  if (await hasTakenBackParts(db as never, session.business!.id, d.id)) return no("Locked: a part of this bill was taken back into stock.");
  try { await assertNotWithZatca(db as never, d.id); } catch (e) { return no(e instanceof AppError ? e.message : null); }
  return { can: true, why: null };
}
