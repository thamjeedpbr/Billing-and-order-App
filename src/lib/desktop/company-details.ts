import "server-only";
import { asc, eq } from "drizzle-orm";
import { getDb } from "@/lib/db/client";
import * as s from "@/lib/db/schema";
import { logEvent } from "@/lib/db/log";
import type { CompanyDetails } from "@/lib/platform/company-details";

/**
 * docs/39 §12.6 (V2) on the PC: an offline company's registered details arrive inside the licence. The business was
 * built from them at "Confirm and start" (settings.registeredV); a newer version is applied here — the business name
 * and tax number, and the registered shop's name, address, phone and state. Nothing else on the PC changes.
 */
type Settings = Record<string, unknown> & { registeredV?: number; registeredLocationId?: number };

/** What the PC holds now: its registered version and shop (null before setup, or a business set up by hand). */
export async function registeredOnPc() {
  const db = await getDb();
  const [b] = await db.select({ id: s.businesses.id, settings: s.businesses.settings }).from(s.businesses).orderBy(asc(s.businesses.id)).limit(1);
  if (!b) return null;
  const st = (b.settings ?? {}) as Settings;
  return { businessId: b.id, v: typeof st.registeredV === "number" ? st.registeredV : null, locationId: typeof st.registeredLocationId === "number" ? st.registeredLocationId : null };
}

/** Apply a newer version of the details. Returns true when something was written. */
export async function applyCompanyDetails(c: CompanyDetails): Promise<boolean> {
  const db = await getDb();
  return db.transaction(async (tx) => {
    const [b] = await tx.select().from(s.businesses).orderBy(asc(s.businesses.id)).limit(1).for("update");
    if (!b) return false; // not set up yet: "Confirm and start" builds it from the same details
    const st = (b.settings ?? {}) as Settings;
    if (typeof st.registeredV === "number" && st.registeredV >= c.v) return false;
    // the registered shop: the one made at setup; a business set up by hand before V2 → its first shop
    const [loc] = st.registeredLocationId
      ? await tx.select().from(s.locations).where(eq(s.locations.id, st.registeredLocationId))
      : await tx.select().from(s.locations).where(eq(s.locations.businessId, b.id)).orderBy(asc(s.locations.id)).limit(1);
    const india = c.country === "IN";
    await tx.update(s.businesses).set({
      name: c.name, taxNumber1: c.taxNumber,
      settings: { ...st, registeredV: c.v, ...(loc ? { registeredLocationId: loc.id } : {}) }, updatedAt: new Date(),
    }).where(eq(s.businesses.id, b.id));
    if (loc) await tx.update(s.locations).set({
      name: c.shopName, addressLine1: c.address, mobile: c.phone, ...(india ? { state: c.state, stateCode: c.stateCode } : {}), updatedAt: new Date(),
    }).where(eq(s.locations.id, loc.id));
    await logEvent(tx, { businessId: b.id, userId: null, entity: "business", entityId: b.id, action: "company_details_applied",
      changes: { v: c.v, from: st.registeredV ?? null, name: c.name, taxNumber: c.taxNumber, shop: c.shopName } });
    return true;
  });
}

/** The read-only rule: true when this PC's business takes its details from Quikpair. */
export async function detailsFromQuikpair(): Promise<boolean> {
  return (await registeredOnPc())?.v != null;
}
