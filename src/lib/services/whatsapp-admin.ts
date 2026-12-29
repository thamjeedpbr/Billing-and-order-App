"use server";
import { and, eq, gte, ne, sql } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { AppError, superAction } from "@/lib/actions";
import { requireSuperAdmin } from "@/lib/auth/session";
import { getControlDb, getDb, schema as s } from "@/lib/db/client";
import { withBusiness } from "@/lib/db/tenant";
import { logPlatform } from "@/lib/db/log";
import { seal } from "@/lib/db/secret-box";
import { allowedModules, normaliseEnabled, OPTIONAL_MODULES } from "@/lib/modules/registry";
import { channelOfBusiness, credentialsOf, driverFor, hookUrl, newPublicId, webhookSecretOf, type WaCredentials } from "@/lib/whatsapp/channels";
import { WA_PROVIDER_LABEL, WA_PROVIDERS, WaError, type WaAccount, type WaProvider } from "@/lib/whatsapp/types";

/**
 * docs/31 §B1, §B8 — Super admin › Businesses › (business) › WhatsApp: switch the module on, connect the business's
 * number (Quikpair or Meta direct), test it, disconnect. Keys are sealed in the control DB and never sent back to the
 * browser; a blank key on a reconnect keeps the saved one. Online businesses only (webhooks land on the website).
 */
const bizId = z.number().int().positive();
const desktopRefuse = () => { if (process.env.APP_RUNTIME === "desktop") throw new AppError("WhatsApp is set up on the website."); };

async function tenantKind(bid: number): Promise<"cloud" | "offline" | null> {
  const [b] = await (await getControlDb()).select({ id: s.businesses.id }).from(s.businesses).where(eq(s.businesses.id, bid));
  if (!b) throw new AppError("No such business");
  const [t] = await (await getControlDb()).select({ kind: s.tenantDatabases.kind }).from(s.tenantDatabases).where(eq(s.tenantDatabases.businessId, bid));
  return (t?.kind as "cloud" | "offline" | undefined) ?? null;
}
async function onlineOnly(bid: number) {
  if ((await tenantKind(bid)) === "offline") throw new AppError("This business works offline only — WhatsApp needs it online (cloud or hybrid)");
}

// ───────────────────────────── view ─────────────────────────────

export type WhatsappAdminView = {
  businessId: number;
  offline: boolean;
  moduleOn: boolean;
  hookUrl: string | null;
  channel: null | {
    provider: WaProvider; providerLabel: string; label: string | null; number: string | null; name: string | null; phoneNumberId: string | null; wabaId: string | null;
    status: string; lastError: string | null; lastEventAt: Date | null; createdAt: Date;
    /** Meta: what to paste into the Meta app (Quikpair registers itself) */
    verifyToken: string | null; webhookRegistered: boolean; hasSecret: boolean;
  };
  usage: { chats: number; inMonth: number; outMonth: number; failedMonth: number } | null;
};

async function moduleOnFor(bid: number, offline: boolean, cloud: boolean): Promise<boolean> {
  if (offline) return false;
  return withBusiness(cloud ? bid : null, async () => {
    const [b] = await (await getDb()).select({ m: s.businesses.enabledModules }).from(s.businesses).where(eq(s.businesses.id, bid));
    return Boolean((b?.m as Record<string, boolean> | null)?.whatsapp);
  });
}

export async function adminWhatsappView(bid: number): Promise<WhatsappAdminView> {
  await requireSuperAdmin();
  const kind = await tenantKind(bid);
  const offline = kind === "offline";
  const ch = await channelOfBusiness(bid);
  const moduleOn = await moduleOnFor(bid, offline, kind === "cloud");
  let usage: WhatsappAdminView["usage"] = null;
  if (!offline && ch) {
    usage = await withBusiness(kind === "cloud" ? bid : null, async () => {
      const db = await getDb();
      const month = new Date(); month.setUTCDate(1); month.setUTCHours(0, 0, 0, 0);
      const [c] = await db.select({ n: sql<number>`count(*)::int` }).from(s.waConversations).where(eq(s.waConversations.businessId, bid));
      const [m] = await db.select({
        inM: sql<number>`count(*) filter (where direction = 'in')::int`, outM: sql<number>`count(*) filter (where direction = 'out')::int`,
        failed: sql<number>`count(*) filter (where status = 'failed')::int`,
      }).from(s.waMessages).where(and(eq(s.waMessages.businessId, bid), gte(s.waMessages.sentAt, month)));
      return { chats: c?.n ?? 0, inMonth: m?.inM ?? 0, outMonth: m?.outM ?? 0, failedMonth: m?.failed ?? 0 };
    });
  }
  return {
    businessId: bid, offline, moduleOn, hookUrl: ch ? hookUrl(ch.publicId) : null, usage,
    channel: ch ? {
      provider: ch.provider as WaProvider, providerLabel: WA_PROVIDER_LABEL[ch.provider as WaProvider] ?? ch.provider, label: ch.label, number: ch.displayNumber, name: ch.verifiedName,
      phoneNumberId: ch.phoneNumberId, wabaId: ch.wabaId, status: ch.status, lastError: ch.lastError, lastEventAt: ch.lastEventAt, createdAt: ch.createdAt,
      verifyToken: ch.provider === "meta" ? ch.verifyToken : null, webhookRegistered: ch.provider === "quikpair" ? Boolean(ch.webhookEndpointId) : Boolean(ch.lastEventAt), hasSecret: Boolean(ch.webhookSecretSealed),
    } : null,
  };
}

// ───────────────────────────── the module switch ─────────────────────────────

/** Switch the module on or off for one business: its own switch, and the plan's allowance where the plan leaves it out. */
async function setModule(bid: number, on: boolean, userId: number) {
  const ctl = await getControlDb();
  const kind = await tenantKind(bid);
  if (on && kind === "offline") throw new AppError("This business works offline only — WhatsApp needs it online (cloud or hybrid)");
  if (on) {
    const [row] = await ctl.select({ sub: s.subscriptions, plan: s.plans }).from(s.subscriptions).innerJoin(s.plans, eq(s.plans.id, s.subscriptions.planId)).where(eq(s.subscriptions.businessId, bid));
    const allowed = row ? allowedModules(row.plan.features.modules ?? null, row.sub.moduleOverrides) : null;
    if (row && allowed && !allowed.includes("whatsapp")) {
      const o = row.sub.moduleOverrides ?? {};
      await ctl.update(s.subscriptions).set({ moduleOverrides: { ...o, add: [...new Set([...(o.add ?? []), "whatsapp"])], remove: (o.remove ?? []).filter((m) => m !== "whatsapp") }, updatedAt: new Date() }).where(eq(s.subscriptions.id, row.sub.id));
    }
  }
  if (kind !== "offline") await withBusiness(kind === "cloud" ? bid : null, async () => {
    const db = await getDb();
    const [b] = await db.select({ m: s.businesses.enabledModules }).from(s.businesses).where(eq(s.businesses.id, bid));
    const cur = (b?.m ?? {}) as Record<string, boolean>;
    await db.update(s.businesses).set({ enabledModules: normaliseEnabled({ ...Object.fromEntries(OPTIONAL_MODULES.map((k) => [k, Boolean(cur[k])])), whatsapp: on }), updatedAt: new Date() }).where(eq(s.businesses.id, bid));
  });
  await logPlatform(ctl, { businessId: bid, userId, entity: "business", entityId: bid, action: on ? "whatsapp_module_on" : "whatsapp_module_off", changes: {} });
}

export const adminSetWhatsappModule = superAction({
  schema: z.object({ businessId: bizId, on: z.boolean() }),
  run: async ({ businessId, on }, session) => {
    desktopRefuse();
    await setModule(businessId, on, session.user.id);
    revalidatePath(`/admin/businesses/${businessId}`);
    return { ok: true };
  },
});

// ───────────────────────────── connect ─────────────────────────────

const connectInput = z.object({
  businessId: bizId,
  provider: z.enum(WA_PROVIDERS),
  label: z.string().trim().max(60).nullish(),
  apiKey: z.string().trim().max(300).nullish(),          // Quikpair
  token: z.string().trim().max(1000).nullish(),          // Meta: permanent token
  phoneNumberId: z.string().trim().max(40).nullish(),    // Meta
  wabaId: z.string().trim().max(40).nullish(),           // Meta
  appSecret: z.string().trim().max(200).nullish(),       // Meta: signs webhooks
});
type ConnectInput = z.infer<typeof connectInput>;

/** The keys to use: what was typed, else (same provider) what is saved. */
async function credentialsFrom(i: ConnectInput): Promise<{ creds: WaCredentials; appSecret: string | null }> {
  const saved = await channelOfBusiness(i.businessId);
  const same = saved && saved.provider === i.provider ? saved : null;
  const old = same ? (await credentialsOf(same)) as Record<string, string | null | undefined> : {};
  if (i.provider === "quikpair") {
    const apiKey = i.apiKey || old.apiKey;
    if (!apiKey) throw new AppError("Paste the Quikpair API key", "apiKey");
    if (!/^qp_wa_[A-Za-z0-9_]+$/.test(apiKey)) throw new AppError("A Quikpair WhatsApp key starts with qp_wa_", "apiKey");
    return { creds: { apiKey }, appSecret: null };
  }
  const token = i.token || old.token, phoneNumberId = i.phoneNumberId || old.phoneNumberId;
  if (!phoneNumberId || !/^\d{6,30}$/.test(phoneNumberId)) throw new AppError("Phone number ID: the digits from WhatsApp › API setup in the Meta app", "phoneNumberId");
  if (!token) throw new AppError("Paste the permanent access token", "token");
  const appSecret = i.appSecret || (same ? await webhookSecretOf(same) : null);
  if (!appSecret) throw new AppError("Paste the Meta app's App secret (it checks that webhook calls come from Meta)", "appSecret");
  return { creds: { token, phoneNumberId, wabaId: i.wabaId || old.wabaId || null }, appSecret };
}

async function check(provider: WaProvider, creds: WaCredentials): Promise<WaAccount> {
  try { return await driverFor(provider, creds).checkAccount(); }
  catch (e) { if (e instanceof WaError) throw new AppError(e.message); throw e; }
}

export const adminTestWhatsapp = superAction({
  schema: connectInput,
  run: async (i) => {
    desktopRefuse();
    const { creds } = await credentialsFrom(i);
    return check(i.provider, creds);
  },
});

export const adminConnectWhatsapp = superAction({
  schema: connectInput,
  run: async (i, session) => {
    desktopRefuse();
    await onlineOnly(i.businessId);
    if (!process.env.APP_URL) throw new AppError("APP_URL isn't set on this server — the webhook needs the website's address");
    const { creds, appSecret } = await credentialsFrom(i);
    const acct = await check(i.provider, creds);
    const ctl = await getControlDb();
    const saved = await channelOfBusiness(i.businessId);
    const publicId = saved?.publicId ?? newPublicId();
    const driver = driverFor(i.provider, creds);
    // a different provider than before: take the old hook down first (best effort)
    if (saved && saved.provider !== i.provider && saved.provider === "quikpair" && saved.webhookEndpointId) {
      await driverFor("quikpair", await credentialsOf(saved)).removeWebhook?.(saved.webhookEndpointId).catch(() => {});
    }
    let secret = appSecret, endpointId: string | null = null;
    if (i.provider === "quikpair") {
      try { const hook = await driver.registerWebhook!(hookUrl(publicId)); secret = hook.secret; endpointId = hook.id; }
      catch (e) { if (e instanceof WaError) throw new AppError(`The number works, but Quikpair refused the webhook: ${e.message}. Give the key the "webhooks:manage" ability.`); throw e; }
    }
    const values = {
      provider: i.provider, label: i.label ?? null, displayNumber: acct.number, verifiedName: acct.name, phoneNumberId: acct.phoneNumberId, wabaId: acct.wabaId,
      credentialsSealed: await seal(JSON.stringify(creds)), webhookSecretSealed: secret ? await seal(secret) : null,
      verifyToken: i.provider === "meta" ? (saved?.provider === "meta" && saved.verifyToken ? saved.verifyToken : newPublicId()) : null,
      webhookEndpointId: endpointId, status: "connected", lastError: null, updatedAt: new Date(),
    };
    let id: number;
    if (saved) { await ctl.update(s.waChannels).set(values).where(eq(s.waChannels.id, saved.id)); id = saved.id; }
    else id = (await ctl.insert(s.waChannels).values({ ...values, publicId, businessId: i.businessId, createdBy: session.user.id }).returning({ id: s.waChannels.id }))[0]!.id;
    await setModule(i.businessId, true, session.user.id);
    await logPlatform(ctl, { businessId: i.businessId, userId: session.user.id, entity: "wa_channels", entityId: id, action: saved ? "reconnected" : "connected", changes: { provider: i.provider, number: acct.number } });
    revalidatePath(`/admin/businesses/${i.businessId}`);
    return { number: acct.number, name: acct.name, hookUrl: hookUrl(publicId), verifyToken: values.verifyToken };
  },
});

export const adminDisconnectWhatsapp = superAction({
  schema: z.object({ businessId: bizId }),
  run: async ({ businessId }, session) => {
    desktopRefuse();
    const ch = await channelOfBusiness(businessId);
    if (!ch) return { ok: true };
    let note: string | null = null;
    if (ch.provider === "quikpair" && ch.webhookEndpointId) {
      try { await driverFor("quikpair", await credentialsOf(ch)).removeWebhook?.(ch.webhookEndpointId); }
      catch (e) { note = `The webhook in Quikpair couldn't be removed (${e instanceof Error ? e.message : String(e)}); remove it there.`; }
    }
    const ctl = await getControlDb();
    // keys are dropped; the chats stay in the business's database
    await ctl.update(s.waChannels).set({ status: "disconnected", credentialsSealed: await seal("{}"), webhookSecretSealed: null, webhookEndpointId: null, lastError: note, updatedAt: new Date() }).where(eq(s.waChannels.id, ch.id));
    await logPlatform(ctl, { businessId, userId: session.user.id, entity: "wa_channels", entityId: ch.id, action: "disconnected", changes: { number: ch.displayNumber } });
    revalidatePath(`/admin/businesses/${businessId}`);
    return { ok: true, note };
  },
});

/** Super admin › WhatsApp: every connected number. */
export async function whatsappOverview() {
  await requireSuperAdmin();
  const ctl = await getControlDb();
  return ctl.select({
    id: s.waChannels.id, businessId: s.waChannels.businessId, business: s.businesses.name, provider: s.waChannels.provider, number: s.waChannels.displayNumber,
    status: s.waChannels.status, lastError: s.waChannels.lastError, lastEventAt: s.waChannels.lastEventAt,
  }).from(s.waChannels).leftJoin(s.businesses, eq(s.businesses.id, s.waChannels.businessId)).where(ne(s.waChannels.status, "disconnected")).orderBy(s.businesses.name);
}
