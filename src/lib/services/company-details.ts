import "server-only";
import { and, eq, sql } from "drizzle-orm";
import * as s from "@/lib/db/schema";
import { AppError } from "@/lib/errors";
import { countryById, newBusinessFields } from "@/lib/countries";
import { normalizePhone } from "@/lib/phone";
import { logPlatform } from "@/lib/db/log";
import type { getControlDb } from "@/lib/db/client";
import { registeredOf, type CompanyDetailsInput, type Registered } from "@/lib/platform/company-details";

/**
 * docs/39 §12.6 (V2): an offline company's registered details in the control database. Every save raises the version
 * `v`; its PCs get the new details inside their licence at the next check (services/licensing.ts) and apply them.
 */
type Root = Awaited<ReturnType<typeof getControlDb>>;
type Db = Root | Parameters<Parameters<Root["transaction"]>[0]>[0];

export async function saveCompanyDetailsIn(db: Db, input: CompanyDetailsInput, by: number | null): Promise<{ v: number }> {
  const country = countryById(input.countryId);
  if (!country) throw new AppError("Pick a country", "countryId");
  const [b] = await db.select().from(s.businesses).where(eq(s.businesses.id, input.businessId));
  if (!b) throw new AppError("Business not found");
  const [tenant] = await db.select({ kind: s.tenantDatabases.kind }).from(s.tenantDatabases).where(eq(s.tenantDatabases.businessId, b.id));
  if (tenant?.kind !== "offline") throw new AppError("Company details are kept here only for offline companies — the others edit them in their Settings › Business");
  // a PC builds bills, taxes and money in the company's country: it can't change once a PC has activated
  const [pcs] = await db.select({ n: sql<number>`count(*)::int` }).from(s.devices).where(eq(s.devices.businessId, b.id));
  const countryChanged = (b.countryId ?? null) !== country.id;
  if (countryChanged && Number(pcs?.n ?? 0) > 0) throw new AppError("The country can't change once a PC has activated — its money, taxes and bills are in that country", "countryId");
  const phone = normalizePhone(input.phone, country, { label: "Phone" });
  if (!phone.ok) throw new AppError(phone.message, "phone");
  const india = country.code === "IN";
  const was = registeredOf(b.settings);
  const registered: Registered = {
    v: (was?.v ?? 0) + 1, shopName: input.shopName, address: input.address, phone: phone.value,
    state: india ? input.state : null, stateCode: india ? input.stateCode : null, ownerName: input.ownerName, ownerEmail: input.ownerEmail,
  };
  await db.update(s.businesses).set({
    name: input.name, taxNumber1: input.taxNumber,
    ...(countryChanged ? { ...newBusinessFields(country) } : {}),
    settings: { ...((b.settings as Record<string, unknown>) ?? {}), registered },
    updatedAt: new Date(),
  }).where(and(eq(s.businesses.id, b.id)));
  await logPlatform(db, { businessId: b.id, userId: by, entity: "business", entityId: b.id, action: "company_details_saved",
    changes: { v: registered.v, name: input.name, taxNumber: input.taxNumber, shop: input.shopName, country: country.code } });
  return { v: registered.v };
}

/** Which details version each PC of the company was last sent (from its newest licence). */
export async function detailsOnPcs(db: Db, businessId: number) {
  const rows = await db.execute<{ id: number; name: string | null; node: string | null; revoked: boolean; last_seen: string | null; v: number | null }>(sql`
    select d.id, d.name, d.node_code as node, d.revoked_at is not null as revoked, d.last_seen_at as last_seen,
           (select (l.payload->'company'->>'v')::int from licences l where l.device_id = d.id order by l.issued_at desc, l.id desc limit 1) as v
      from devices d where d.business_id = ${businessId} order by d.id`);
  return (rows as unknown as { id: number; name: string | null; node: string | null; revoked: boolean; last_seen: string | null; v: number | null }[]).map((r) => ({
    id: Number(r.id), name: r.name, node: r.node, revoked: !!r.revoked, lastSeen: r.last_seen ? new Date(r.last_seen) : null, v: r.v == null ? null : Number(r.v),
  }));
}
