import "server-only";
import { and, eq, isNotNull, sql } from "drizzle-orm";
import { getControlDb, type Db } from "@/lib/db/client";
import * as s from "@/lib/db/schema";
import { AppError } from "@/lib/errors";
import { cleanDomain, subdomainProblem } from "@/lib/platform/address";
import { forgetCompanyOrigins } from "@/lib/company-origin";

/**
 * A company's own web addresses (docs/45), control database only. `business_addresses` is what the server must serve:
 * deploy/vps/domains-runner.mjs reads it (GET /api/cron/addresses), sets up nginx and the certificate, and reports back.
 */
type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];
type Kind = "subdomain" | "domain";
const base = () => process.env.APP_BASE_DOMAIN?.toLowerCase() || null;

/** One address of a company. The same host keeps its state; a new one starts waiting for the server. */
async function putAddress(tx: Tx, businessId: number, kind: Kind, host: string | null) {
  const a = s.businessAddresses;
  const [old] = await tx.select({ id: a.id, host: a.host }).from(a).where(and(eq(a.businessId, businessId), eq(a.kind, kind)));
  if (old?.host === (host ?? undefined)) return;
  if (old) await tx.delete(a).where(eq(a.id, old.id));
  if (host) await tx.insert(a).values({ businessId, kind, host });
}

export async function checkSubdomain(tx: Tx | Db, name: string, businessId: number | null) {
  const problem = subdomainProblem(name);
  if (problem) throw new AppError(problem, "subdomain");
  const [b] = await tx.select({ id: s.businesses.id }).from(s.businesses).where(eq(s.businesses.subdomain, name));
  if (b && b.id !== businessId) throw new AppError("That subdomain is taken", "subdomain");
}

/** Saves both addresses. Returns what they were, for the log. */
export async function setAddressesTx(tx: Tx, businessId: number, input: { subdomain: string | null; domain: string | null }) {
  const [b] = await tx.select({ id: s.businesses.id, subdomain: s.businesses.subdomain }).from(s.businesses).where(eq(s.businesses.id, businessId)).for("update");
  if (!b) throw new AppError("Business not found");
  // an address given before a name became reserved stays as it is
  if (input.subdomain && input.subdomain !== b.subdomain) await checkSubdomain(tx, input.subdomain, businessId);
  let host: string | null = null;
  if (input.domain) {
    const c = cleanDomain(input.domain, { baseDomain: base(), appUrl: process.env.APP_URL });
    if ("problem" in c) throw new AppError(c.problem, "domain");
    host = c.host;
    const [other] = await tx.select({ businessId: s.businessAddresses.businessId }).from(s.businessAddresses).where(eq(s.businessAddresses.host, host));
    if (other && other.businessId !== businessId) throw new AppError("Another company already uses that domain", "domain");
  }
  const [was] = await tx.select({ host: s.businessAddresses.host }).from(s.businessAddresses).where(and(eq(s.businessAddresses.businessId, businessId), eq(s.businessAddresses.kind, "domain")));
  if (input.subdomain !== b.subdomain) await tx.update(s.businesses).set({ subdomain: input.subdomain, updatedAt: new Date() }).where(eq(s.businesses.id, businessId));
  await putAddress(tx, businessId, "subdomain", input.subdomain && base() ? `${input.subdomain}.${base()}` : null);
  await putAddress(tx, businessId, "domain", host);
  return { from: { subdomain: b.subdomain, domain: was?.host ?? null }, to: { subdomain: input.subdomain, domain: host } };
}

export type AddressRow = { kind: Kind; host: string; liveAt: Date | null; checkedAt: Date | null; lastError: string | null };
export async function addressesOf(businessId: number): Promise<AddressRow[]> {
  const a = s.businessAddresses;
  return (await (await getControlDb()).select({ kind: a.kind, host: a.host, liveAt: a.liveAt, checkedAt: a.checkedAt, lastError: a.lastError }).from(a).where(eq(a.businessId, businessId))) as AddressRow[];
}

/** Every address the server should serve. Subdomains given before this table existed get their row here. */
export async function addressesForServer(): Promise<{ baseDomain: string | null; hosts: Array<{ host: string; kind: Kind }> }> {
  const db = await getControlDb(), b = base(), a = s.businessAddresses;
  if (b) await db.execute(sql`insert into business_addresses (business_id, kind, host)
    select id, 'subdomain', subdomain || '.' || ${b} from businesses where subdomain is not null on conflict do nothing`);
  const hosts = await db.select({ host: a.host, kind: a.kind }).from(a).orderBy(a.id);
  return { baseDomain: b, hosts: hosts as Array<{ host: string; kind: Kind }> };
}

/** What the server found for each address. One that stops working is no longer used for new links. */
export async function reportAddresses(results: Array<{ host: string; live: boolean; error: string | null }>) {
  const db = await getControlDb(), a = s.businessAddresses;
  await db.transaction(async (tx) => {
    for (const r of results) {
      await tx.update(a).set({ checkedAt: new Date(), lastError: r.live ? null : (r.error ?? "Not working yet").slice(0, 500), updatedAt: new Date(),
        liveAt: r.live ? sql`coalesce(${a.liveAt}, now())` : null }).where(eq(a.host, r.host));
    }
  });
  forgetCompanyOrigins();
  return { live: (await db.select({ id: a.id }).from(a).where(isNotNull(a.liveAt))).length };
}
