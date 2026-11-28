import "server-only";
import { and, eq, ne } from "drizzle-orm";
import { getControlDb, schema as s } from "@/lib/db/client";
import { open } from "@/lib/db/secret-box";
import { quikpairDriver, type QuikpairCredentials } from "./drivers/quikpair";
import { metaDriver, type MetaCredentials } from "./drivers/meta";
import type { WaDriver, WaProvider } from "./types";

/**
 * docs/31 §B2 — the numbers Super admin connected (control DB `wa_channels`) and their drivers. Never cached at module
 * scope: every call reads the row and opens its sealed keys.
 */
export type WaChannel = typeof s.waChannels.$inferSelect;
export type WaCredentials = QuikpairCredentials | MetaCredentials;

/** Our webhook URL for one channel. */
export const hookUrl = (publicId: string) => `${(process.env.APP_URL ?? "").replace(/\/+$/, "")}/api/whatsapp/hook/${publicId}`;

/** A fresh random id for the webhook URL (24 lower-case letters and digits). */
export function newPublicId(): string {
  const a = crypto.getRandomValues(new Uint8Array(24));
  return Array.from(a, (x) => "abcdefghijklmnopqrstuvwxyz0123456789"[x % 36]).join("");
}

export function driverFor(provider: WaProvider | string, creds: WaCredentials): WaDriver {
  if (provider === "quikpair") return quikpairDriver(creds as QuikpairCredentials);
  if (provider === "meta") return metaDriver(creds as MetaCredentials);
  throw new Error(`Unknown WhatsApp provider ${provider}`);
}

export async function credentialsOf(ch: WaChannel): Promise<WaCredentials> {
  return JSON.parse(await open(ch.credentialsSealed)) as WaCredentials;
}
export async function driverOf(ch: WaChannel): Promise<WaDriver> {
  return driverFor(ch.provider, await credentialsOf(ch));
}
export async function webhookSecretOf(ch: WaChannel): Promise<string | null> {
  return ch.webhookSecretSealed ? open(ch.webhookSecretSealed) : null;
}

export async function channelByPublicId(publicId: string): Promise<WaChannel | null> {
  if (!/^[0-9a-z]{16,40}$/.test(publicId)) return null;
  const db = await getControlDb();
  const [ch] = await db.select().from(s.waChannels).where(and(eq(s.waChannels.publicId, publicId), ne(s.waChannels.status, "disconnected")));
  return ch ?? null;
}

export async function channelById(id: number): Promise<WaChannel | null> {
  const db = await getControlDb();
  const [ch] = await db.select().from(s.waChannels).where(eq(s.waChannels.id, id));
  return ch ?? null;
}

/** The business's connected number (W1: one per business), or null. */
export async function channelOfBusiness(businessId: number): Promise<WaChannel | null> {
  const db = await getControlDb();
  const [ch] = await db.select().from(s.waChannels).where(and(eq(s.waChannels.businessId, businessId), ne(s.waChannels.status, "disconnected"))).orderBy(s.waChannels.id).limit(1);
  return ch ?? null;
}
