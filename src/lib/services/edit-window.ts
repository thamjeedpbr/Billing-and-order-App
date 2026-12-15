import { sql } from "drizzle-orm";
import { inEditWindow } from "@/lib/sale-rules";
import type { Session } from "@/lib/auth/session";
import type { Tx } from "./stock";
import * as s from "@/lib/db/schema";

/** Billed inside Settings › Business "Edit / delete bills for (days)" — sale-rules `inEditWindow`, in SQL. */
export function editWindowSql(days: number) {
  return days > 0 ? sql`coalesce(${s.documents.finalisedAt}, ${s.documents.docDate}) > now() - make_interval(days => ${days})` : sql`false`;
}

/**
 * Sent to a tax portal: signed for ZATCA, a live IRN or e-way bill (India), or with the UAE ASP. Such a bill is never
 * edited or cancelled, only returned — the SQL twin of zatca.ts `assertNotWithZatca`, for lists that hide Edit / Delete.
 */
export const portalLockedSql = sql`(exists (select 1 from zatca_documents zd where zd.document_id = ${s.documents.id})
  or ${s.documents.meta}->'einvoice'->>'status' = 'generated' or coalesce(${s.documents.meta}->'einvoice'->>'ewbNo', '') <> ''
  or ${s.documents.meta}->'pintAe'->>'status' in ('sent', 'delivered'))`;

/**
 * Can this purchase be opened in the edit form? An order (not yet in stock) always; a fully received one inside the edit
 * window, with no open return and none of its stock used — what editReceivedPurchaseTx accepts (it re-checks).
 */
export async function purchaseEditable(db: Pick<Tx, "execute">, session: Session, p: { id: number; status: string; finalisedAt: Date | null; docDate: Date }) {
  if (p.status === "ordered") return true;
  if (p.status !== "received" || !inEditWindow(p.finalisedAt ?? p.docDate, session.business!.transactionEditDays ?? 30)) return false;
  const [r] = await db.execute<{ blocked: boolean }>(sql`select exists (select 1 from stock_layers where source_document_id = ${p.id} and qty_remaining < qty_in)
    or exists (select 1 from documents where parent_id = ${p.id} and type = 'purchase_return' and status <> 'cancelled') as blocked`);
  return !r?.blocked;
}
