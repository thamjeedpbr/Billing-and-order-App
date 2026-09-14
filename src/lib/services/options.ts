import { and, eq, isNull } from "drizzle-orm";
import { getDb } from "@/lib/db/client";
import * as s from "@/lib/db/schema";

/** Small dropdown loaders shared by forms. */
export async function contactFormOptions(businessId: number) {
  const db = await getDb();
  const [cg, pg] = await Promise.all([
    db.select({ id: s.customerGroups.id, name: s.customerGroups.name }).from(s.customerGroups).where(and(eq(s.customerGroups.businessId, businessId), isNull(s.customerGroups.deletedAt))),
    db.select({ id: s.priceGroups.id, name: s.priceGroups.name }).from(s.priceGroups).where(and(eq(s.priceGroups.businessId, businessId), isNull(s.priceGroups.deletedAt))),
  ]);
  const opt = (r: { id: number; name: string }) => ({ value: String(r.id), label: r.name });
  return { customerGroups: cg.map(opt), priceGroups: pg.map(opt) };
}
