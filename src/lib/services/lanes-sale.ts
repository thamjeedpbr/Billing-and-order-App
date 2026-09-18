import "server-only";
import { and, eq, isNull } from "drizzle-orm";
import { getDb } from "@/lib/db/client";
import * as s from "@/lib/db/schema";
import { assertServerSession, type Session } from "@/lib/auth/session";

/**
 * The lane/trip banner and hidden fields for a sale started from a round (modules/lanes-field-sales.md §2).
 *
 * Query strings are user input, so nothing here is trusted: the lane must be this business's, and a trip must be one
 * the signed-in rep is actually running. Anything else comes back null and the invoice is an ordinary counter sale —
 * the sale service re-checks the same rules before stamping the document.
 */
export async function laneStampFor(session: Session, q: { laneId: number | null; tripId: number | null; contactId: number | null }) {
  assertServerSession(session);
  if (!q.laneId) return null;
  const db = await getDb(); const bid = session.business!.id;

  const [lane] = await db.select({ id: s.lanes.id, name: s.lanes.name })
    .from(s.lanes).where(and(eq(s.lanes.id, q.laneId), eq(s.lanes.businessId, bid), isNull(s.lanes.deletedAt)));
  if (!lane) return null;

  let tripId: number | null = null;
  if (q.tripId) {
    const [t] = await db.select({ id: s.trips.id })
      .from(s.trips).where(and(eq(s.trips.id, q.tripId), eq(s.trips.businessId, bid), eq(s.trips.laneId, lane.id),
        eq(s.trips.repUserId, session.user.id), eq(s.trips.status, "in_progress")));
    tripId = t?.id ?? null;
  }

  let contactName: string | null = null;
  if (q.contactId) {
    const [c] = await db.select({ name: s.contacts.displayName })
      .from(s.contacts).where(and(eq(s.contacts.id, q.contactId), eq(s.contacts.businessId, bid), isNull(s.contacts.deletedAt)));
    contactName = c?.name ?? null;
  }

  return { laneId: lane.id, tripId, laneName: lane.name, contactName };
}
