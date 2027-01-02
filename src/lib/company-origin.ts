import "server-only";
import { isNotNull } from "drizzle-orm";
import { getControlDb } from "@/lib/db/client";
import * as s from "@/lib/db/schema";
import { publicLinkOrigin } from "@/lib/public-origin";
import { isDesktop } from "@/lib/runtime";

/**
 * Where a company's customer links point (docs/45): its own domain, else its subdomain — only once the server serves it
 * over HTTPS (`live_at`) — else the shared website. A shop PC always uses the website's address.
 *
 * The live addresses are few, so each process keeps them all for a minute. A list up to ten minutes old is used while it
 * is read again: links are also made inside transactions, which should not wait for a second connection.
 */
const FRESH = 60_000, USABLE = 600_000;
let kept: { at: number; map: Map<number, string> } | null = null;
let loading: Promise<Map<number, string>> | null = null;

async function load(): Promise<Map<number, string>> {
  const rows = await (await getControlDb()).select({ businessId: s.businessAddresses.businessId, kind: s.businessAddresses.kind, host: s.businessAddresses.host })
    .from(s.businessAddresses).where(isNotNull(s.businessAddresses.liveAt));
  const map = new Map<number, string>();
  for (const r of rows) if (r.kind === "domain" || !map.has(r.businessId)) map.set(r.businessId, `https://${r.host}`);
  kept = { at: Date.now(), map };
  return map;
}

/** An address was changed or went live: read the list again at the next link. */
export function forgetCompanyOrigins() { kept = null; }

export async function companyLinkOrigin(businessId: number | null | undefined): Promise<string | null> {
  const shared = publicLinkOrigin();
  if (isDesktop() || businessId == null) return shared;
  const age = kept ? Date.now() - kept.at : Infinity;
  if (kept && age < FRESH) return kept.map.get(businessId) ?? shared;
  const reading = (loading ??= load().finally(() => { loading = null; }));
  const failed = (e: unknown) => { console.error("[company address]", e instanceof Error ? e.message : e); return null; };
  if (kept && age < USABLE) { void reading.catch(failed); return kept.map.get(businessId) ?? shared; }
  return (await reading.catch(failed))?.get(businessId) ?? shared;
}
