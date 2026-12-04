"use server";
import { and, eq, inArray, sql } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { AppError, superAction } from "@/lib/actions";
import { requireSuperAdmin } from "@/lib/auth/session";
import { getControlDb, schema as s } from "@/lib/db/client";
import { logPlatform } from "@/lib/db/log";
import { seal } from "@/lib/db/secret-box";
import { countryByCode } from "@/lib/countries";
import { EINV_CATALOGUE, PRACTICE_PROVIDER } from "@/lib/uae/provider-catalogue";
import { accountFields, connectionProblems, EINV_ADAPTERS, EINV_MODES, EINV_SUPPORT, GENERIC_SETUP_KEYS, newPublicId, participantIdOf } from "@/lib/uae/providers";
import { connectorForAccount, noteAccountHealth } from "./uae-einv";
import { chargePayments, chargeStatement, chargesNow, UAE_TZ } from "./uae-einv-charges";
import { releaseWaitingBills } from "./asp";
import { periodOf } from "@/lib/uae/charges";

/**
 * docs/37 §12 — Super admin › E-invoicing (UAE): the provider list (catalogue of the Ministry's 91), our own provider
 * accounts, and each UAE company's choice — Quikpair's provider / its own / not yet — set on the business's
 * E-invoicing (UAE) tab or in the new-business wizard. Everything is in the control database; keys are sealed and
 * never sent back to the browser (a blank key keeps the saved one). Every change goes to the platform log.
 */

const AE_ID = () => countryByCode("AE")?.id ?? -1;
const bizId = z.number().int().positive();
const desktopRefuse = () => { if (process.env.APP_RUNTIME === "desktop") throw new AppError("E-invoicing providers are set up on the website."); };
const einvHookUrl = async (publicId: string) => `${(process.env.APP_URL ?? "").replace(/\/+$/, "")}/api/uae-einv/hook/${publicId}`;

/** Add the Ministry's providers (and the practice provider) that are not in the table yet. Never overwrites a row. */
async function ensureCatalogue(): Promise<number> {
  const ctl = await getControlDb();
  const rows = [PRACTICE_PROVIDER, ...EINV_CATALOGUE].map((e) => ({
    code: e.code, name: e.name, mofNo: e.mofNo, kind: e.kind, support: e.support, adapter: e.adapter ?? "generic", docsUrl: e.docsUrl ?? null, notes: e.notes,
  }));
  const added = await ctl.insert(s.einvProviders).values(rows).onConflictDoNothing({ target: s.einvProviders.code }).returning({ id: s.einvProviders.id });
  // a built-in adapter that arrived after the list was saved: switch the provider over, unless Super admin set it up by hand
  for (const e of EINV_CATALOGUE.filter((x) => x.adapter && x.adapter !== "generic")) {
    await ctl.update(s.einvProviders).set({ adapter: e.adapter!, support: e.support, docsUrl: e.docsUrl ?? null, notes: e.notes, updatedAt: new Date() })
      .where(and(eq(s.einvProviders.code, e.code), eq(s.einvProviders.adapter, "generic"), eq(s.einvProviders.support, "unchecked")));
  }
  return added.length;
}

async function uaeBusiness(bid: number) {
  const [b] = await (await getControlDb()).select({ id: s.businesses.id, name: s.businesses.name, countryId: s.businesses.countryId, trn: s.businesses.taxNumber1, timeZone: s.businesses.timeZone })
    .from(s.businesses).where(eq(s.businesses.id, bid));
  if (!b) throw new AppError("No such business");
  if (b.countryId !== AE_ID()) throw new AppError("E-invoicing providers are for businesses in the United Arab Emirates");
  return b;
}

// ───────────────────────────── views ─────────────────────────────

export type EinvProviderView = Awaited<ReturnType<typeof providerRows>>[number];
async function providerRows() {
  const ctl = await getControlDb();
  const rows = await ctl.select().from(s.einvProviders).orderBy(sql`${s.einvProviders.mofNo} nulls first`, s.einvProviders.name);
  const used = await ctl.select({ providerId: s.einvAccounts.providerId, n: sql<number>`count(distinct ${s.einvAssignments.businessId})::int` })
    .from(s.einvAssignments).innerJoin(s.einvAccounts, eq(s.einvAccounts.id, s.einvAssignments.accountId))
    .where(inArray(s.einvAssignments.mode, ["quikpair", "own"])).groupBy(s.einvAccounts.providerId);
  const n = new Map(used.map((u) => [u.providerId, u.n]));
  return rows.map((p) => ({ ...p, companies: n.get(p.id) ?? 0, fields: accountFields(p) }));
}

export type EinvAccountView = Awaited<ReturnType<typeof accountRows>>[number];
async function accountRows(where: "platform" | number) {
  const ctl = await getControlDb();
  const rows = await ctl.select({ a: s.einvAccounts, p: s.einvProviders }).from(s.einvAccounts).innerJoin(s.einvProviders, eq(s.einvProviders.id, s.einvAccounts.providerId))
    .where(where === "platform" ? eq(s.einvAccounts.owner, "platform") : and(eq(s.einvAccounts.owner, "business"), eq(s.einvAccounts.businessId, where)))
    .orderBy(s.einvAccounts.label);
  const on = await ctl.select({ accountId: s.einvAssignments.accountId, n: sql<number>`count(*)::int` }).from(s.einvAssignments)
    .where(inArray(s.einvAssignments.mode, ["quikpair", "own"])).groupBy(s.einvAssignments.accountId);
  const n = new Map(on.map((x) => [x.accountId, x.n]));
  return Promise.all(rows.map(async ({ a, p }) => ({
    id: a.id, owner: a.owner, businessId: a.businessId, label: a.label, env: a.env, providerId: p.id, provider: p.name, adapter: p.adapter, support: p.support,
    status: a.status, lastOkAt: a.lastOkAt, lastError: a.lastError, partnerRef: a.partnerRef, allowanceMonth: a.allowanceMonth, warnPct: a.warnPct,
    settings: { username: (a.settings?.username as string) ?? "", apiKeyHeader: (a.settings?.apiKeyHeader as string) ?? "", participantId: (a.settings?.participantId as string) ?? "" },
    hasSecret: Boolean(a.credentialsSealed), hookUrl: await einvHookUrl(a.publicId), companies: n.get(a.id) ?? 0,
    problems: connectionProblems(p, a, Boolean(a.credentialsSealed)),
  })));
}

/** Super admin › E-invoicing: companies, our accounts, provider list. */
export async function adminEinvOverview() {
  await requireSuperAdmin();
  await ensureCatalogue();
  const ctl = await getControlDb();
  const companies = await ctl.select({
    id: s.businesses.id, name: s.businesses.name, trn: s.businesses.taxNumber1, active: s.businesses.isActive,
    mode: s.einvAssignments.mode, accountId: s.einvAssignments.accountId, locked: s.einvAssignments.lockedByAdmin, billing: s.einvAssignments.billing,
    pricePerBill: s.einvAssignments.pricePerBill, billsIncluded: s.einvAssignments.billsIncluded, billsPer: s.einvAssignments.billsPer, revenueGroup: s.einvAssignments.revenueGroup, participantId: s.einvAssignments.participantId, registration: s.einvAssignments.registration,
  }).from(s.businesses).leftJoin(s.einvAssignments, eq(s.einvAssignments.businessId, s.businesses.id))
    .where(eq(s.businesses.countryId, AE_ID())).orderBy(s.businesses.name);
  const [platformAccounts, providers] = await Promise.all([accountRows("platform"), providerRows()]);
  const ownIds = companies.map((c) => c.accountId).filter((x): x is number => x != null);
  const accounts = new Map<number, { label: string; provider: string; owner: string; status: string; lastError: string | null; env: string }>();
  if (ownIds.length) {
    for (const r of await ctl.select({ id: s.einvAccounts.id, label: s.einvAccounts.label, owner: s.einvAccounts.owner, status: s.einvAccounts.status, lastError: s.einvAccounts.lastError, env: s.einvAccounts.env, provider: s.einvProviders.name })
      .from(s.einvAccounts).innerJoin(s.einvProviders, eq(s.einvProviders.id, s.einvAccounts.providerId)).where(inArray(s.einvAccounts.id, ownIds))) accounts.set(r.id, r);
  }
  return {
    companies: companies.map((c) => ({ ...c, mode: c.mode ?? null, account: c.accountId ? accounts.get(c.accountId) ?? null : null, participantId: c.participantId ?? participantIdOf(c.trn) })),
    accounts: platformAccounts, providers,
  };
}

/** Super admin › Business › E-invoicing (UAE). */
export async function adminEinvBusinessView(bid: number) {
  await requireSuperAdmin();
  await ensureCatalogue();
  const b = await uaeBusiness(bid);
  const ctl = await getControlDb();
  const [a] = await ctl.select().from(s.einvAssignments).where(eq(s.einvAssignments.businessId, bid));
  const [ours, own, providers] = await Promise.all([accountRows("platform"), accountRows(bid), providerRows()]);
  const current = a?.accountId ? [...ours, ...own].find((x) => x.id === a.accountId) ?? null : null;
  const charged = a?.mode === "quikpair";
  const charges = charged ? { now: await chargesNow(bid, b.timeZone, new Date(), a), statement: await chargeStatement(bid, a, b.timeZone), payments: await chargePayments(bid) } : null;
  return {
    business: { id: b.id, name: b.name, trn: b.trn, participantId: participantIdOf(b.trn) },
    assignment: a ? { ...a, pricePerBill: a.pricePerBill } : null, charges,
    current, ourAccounts: ours.filter((x) => x.status !== "off"), ownAccounts: own,
    providers: providers.filter((p) => p.enabled).map((p) => ({ id: p.id, name: p.name, mofNo: p.mofNo, support: p.support, adapter: p.adapter, fields: p.fields })),
  };
}

// ───────────────────────────── provider list ─────────────────────────────

const httpsOrEmpty = z.string().trim().max(300).refine((v) => !v || /^https:\/\/[^\s]+$/.test(v), "An https:// address");
const genericInput = z.object({
  baseUrl: httpsOrEmpty.default(""), testBaseUrl: httpsOrEmpty.default(""),
  sendPath: z.string().trim().max(200).default("/invoices"), statusPath: z.string().trim().max(200).default(""),
  authType: z.enum(["api_key", "bearer", "basic", "oauth2"]).default("api_key"), apiKeyHeader: z.string().trim().max(60).regex(/^[A-Za-z0-9-]*$/).default("X-API-Key"),
  tokenUrl: httpsOrEmpty.default(""), scope: z.string().trim().max(200).default(""),
  body: z.enum(["xml", "json_base64", "json_xml"]).default("xml"), jsonField: z.string().trim().max(80).regex(/^[A-Za-z0-9_.]*$/).default("document"),
  extraHeaders: z.string().max(1000).default(""), idPath: z.string().trim().max(80).default("id"), statusField: z.string().trim().max(80).default("status"),
  errorsPath: z.string().trim().max(80).default("errors"), deliveredWords: z.string().trim().max(200).default(""), rejectedWords: z.string().trim().max(200).default(""),
});

export const adminSaveEinvProvider = superAction({
  schema: z.object({
    id: z.number().int().positive().nullish(),
    name: z.string().trim().min(2).max(120), mofNo: z.number().int().positive().max(999).nullish(),
    support: z.enum(EINV_SUPPORT), adapter: z.enum(EINV_ADAPTERS),
    kind: z.string().trim().max(80).nullish(), notes: z.string().trim().max(500).nullish(), docsUrl: httpsOrEmpty.nullish(), enabled: z.boolean().default(true),
    generic: genericInput.nullish(),
  }),
  run: async (i, session) => {
    desktopRefuse();
    if (i.generic && /authorization\s*:/i.test(i.generic.extraHeaders)) throw new AppError("Keys go on the account, not in the extra headers", "generic.extraHeaders");
    const ctl = await getControlDb();
    const genericConfig = i.generic ? Object.fromEntries(GENERIC_SETUP_KEYS.map((k) => [k, (i.generic as Record<string, unknown>)[k]])) : undefined;
    const values = { name: i.name, mofNo: i.mofNo ?? null, support: i.support, adapter: i.adapter, kind: i.kind ?? null, notes: i.notes ?? null, docsUrl: i.docsUrl || null, enabled: i.enabled,
      ...(genericConfig ? { genericConfig } : {}), updatedBy: session.user.id, updatedAt: new Date() };
    let id: number;
    if (i.id) { await ctl.update(s.einvProviders).set(values).where(eq(s.einvProviders.id, i.id)); id = i.id; }
    else id = (await ctl.insert(s.einvProviders).values({ ...values, code: `custom-${newPublicId().slice(0, 8)}` }).returning({ id: s.einvProviders.id }))[0]!.id;
    await logPlatform(ctl, { businessId: 0, userId: session.user.id, entity: "einv_providers", entityId: id, action: i.id ? "updated" : "created", changes: { name: i.name, support: i.support, adapter: i.adapter } });
    revalidatePath("/admin/einvoicing");
    return { id };
  },
});

/** "Update from Ministry list": adds the providers the table doesn't have yet. */
export const adminSyncEinvCatalogue = superAction({
  schema: z.object({}),
  run: async (_i, session) => {
    const added = await ensureCatalogue();
    await logPlatform(await getControlDb(), { businessId: 0, userId: session.user.id, entity: "einv_providers", entityId: 0, action: "catalogue_synced", changes: { added } });
    revalidatePath("/admin/einvoicing");
    return { added };
  },
});

// ───────────────────────────── accounts ─────────────────────────────

const accountInput = z.object({
  id: z.number().int().positive().nullish(),
  providerId: z.number().int().positive(), env: z.enum(["test", "live"]), label: z.string().trim().min(2).max(80),
  partnerRef: z.string().trim().max(120).nullish(), allowanceMonth: z.number().int().min(0).max(100_000_000).nullish(), warnPct: z.number().int().min(1).max(100).default(80),
  username: z.string().trim().max(200).default(""), apiKeyHeader: z.string().trim().max(60).regex(/^[A-Za-z0-9-]*$/, "Letters, digits and -").default(""),
  participantId: z.string().trim().max(120).default(""),
  /** blank = keep the saved one */
  secret: z.string().max(4000).default(""),
  off: z.boolean().default(false),
});
type AccountInput = z.infer<typeof accountInput>;

async function saveAccount(i: AccountInput, owner: { owner: "platform" } | { owner: "business"; businessId: number }, userId: number): Promise<number> {
  const ctl = await getControlDb();
  const [p] = await ctl.select().from(s.einvProviders).where(eq(s.einvProviders.id, i.providerId));
  if (!p) throw new AppError("Choose a provider", "providerId");
  if (p.support === "not_supported") throw new AppError(`${p.name} can't be used with Quikpair — it serves its own software only`, "providerId");
  const settings = { username: i.username || undefined, apiKeyHeader: i.apiKeyHeader || undefined, participantId: i.participantId || undefined };
  const values = {
    providerId: p.id, env: i.env, label: i.label, partnerRef: i.partnerRef ?? null, allowanceMonth: i.allowanceMonth ?? null, warnPct: i.warnPct, settings,
    // any change (key, email, live / test) drops a kept sign-in token: the next call signs in again
    accessTokenSealed: null, tokenExpiresAt: null,
    ...(i.secret ? { credentialsSealed: await seal(JSON.stringify({ secret: i.secret })) } : {}),
    ...(i.off ? { status: "off" } : {}), updatedAt: new Date(),
  };
  let id: number;
  if (i.id) {
    const [cur] = await ctl.select().from(s.einvAccounts).where(eq(s.einvAccounts.id, i.id));
    if (!cur) throw new AppError("No such account");
    if (owner.owner === "business" && (cur.owner !== "business" || cur.businessId !== owner.businessId)) throw new AppError("Not this business's account");
    const keepSecret = cur.providerId === p.id;
    if (!keepSecret && !i.secret && p.adapter !== "sandbox") throw new AppError("A different provider: enter its key", "secret");
    await ctl.update(s.einvAccounts).set({ ...values, ...(!i.off && cur.status === "off" ? { status: "new" } : {}) }).where(eq(s.einvAccounts.id, i.id));
    id = i.id;
  } else {
    if (!i.secret && p.adapter !== "sandbox") throw new AppError("Enter the key the provider gave you", "secret");
    id = (await ctl.insert(s.einvAccounts).values({ ...values, publicId: newPublicId(), owner: owner.owner, businessId: owner.owner === "business" ? owner.businessId : null, createdBy: userId })
      .returning({ id: s.einvAccounts.id }))[0]!.id;
  }
  await logPlatform(ctl, { businessId: owner.owner === "business" ? owner.businessId : 0, userId, entity: "einv_accounts", entityId: id, action: i.id ? "updated" : "created",
    changes: { provider: p.name, env: i.env, label: i.label, keyChanged: Boolean(i.secret) } });
  return id;
}

export const adminSaveEinvAccount = superAction({
  schema: accountInput,
  run: async (i, session) => {
    desktopRefuse();
    const id = await saveAccount(i, { owner: "platform" }, session.user.id);
    revalidatePath("/admin/einvoicing");
    return { id };
  },
});

/** Test connection: signs in to the provider with the saved keys. */
export const adminTestEinvAccount = superAction({
  schema: z.object({ id: z.number().int().positive() }),
  run: async ({ id }) => testAccount(id),
});

async function testAccount(id: number, companyRef?: string | null) {
  const ctl = await getControlDb();
  const [r] = await ctl.select({ a: s.einvAccounts, p: s.einvProviders }).from(s.einvAccounts).innerJoin(s.einvProviders, eq(s.einvProviders.id, s.einvAccounts.providerId)).where(eq(s.einvAccounts.id, id));
  if (!r) throw new AppError("No such account");
  const res = await (await connectorForAccount(r.a, r.p, fetch, companyRef)).test();
  await noteAccountHealth(id, res.ok, res.ok ? null : res.message);
  return res;
}

// ───────────────────────────── a company's choice ─────────────────────────────

const assignInput = z.object({
  businessId: bizId,
  mode: z.enum(EINV_MODES),
  /** quikpair: which of our accounts */
  accountId: z.number().int().positive().nullish(),
  /** own: the company's provider and (when we enter them) its keys */
  own: z.object({
    providerId: z.number().int().positive(), env: z.enum(["test", "live"]).default("live"),
    username: z.string().trim().max(200).default(""), apiKeyHeader: z.string().trim().max(60).regex(/^[A-Za-z0-9-]*$/).default(""),
    participantId: z.string().trim().max(120).default(""), secret: z.string().max(4000).default(""),
  }).nullish(),
  keysBy: z.enum(["admin", "company"]).default("admin"),
  lockedByAdmin: z.boolean().default(false),
  billing: z.enum(["included", "per_bill", "none"]).default("included"),
  pricePerBill: z.string().trim().regex(/^\d{0,6}(\.\d{1,4})?$/, "A price like 0.25").nullish(),
  billsIncluded: z.number().int().min(0).max(10_000_000).nullish(),
  billsPer: z.enum(["month", "year"]).default("month"),
  overLimit: z.enum(["charge", "hold"]).default("charge"),
  warnPct: z.number().int().min(1).max(100).default(80),
  revenueGroup: z.enum(["large", "small", "government"]).nullish(),
  providerCompanyRef: z.string().trim().max(120).nullish(),
  participantId: z.string().trim().max(60).regex(/^(0235:\d{10})?$/, "0235: and 10 digits").nullish(),
  registration: z.enum(["none", "pending_emaratax", "registered"]).default("none"),
  autoSend: z.boolean().default(true),
  receive: z.boolean().default(false),
});
export type EinvAssignInput = z.infer<typeof assignInput>;

export const adminAssignEinv = superAction({
  schema: assignInput,
  run: async (i, session) => {
    desktopRefuse();
    const b = await uaeBusiness(i.businessId);
    const ctl = await getControlDb();
    const [cur] = await ctl.select().from(s.einvAssignments).where(eq(s.einvAssignments.businessId, b.id));
    let accountId: number | null = null;
    if (i.mode === "quikpair") {
      if (!i.accountId) throw new AppError("Choose one of our provider accounts", "accountId");
      const [a] = await ctl.select().from(s.einvAccounts).where(and(eq(s.einvAccounts.id, i.accountId), eq(s.einvAccounts.owner, "platform")));
      if (!a) throw new AppError("Choose one of our provider accounts", "accountId");
      if (a.status === "off") throw new AppError("That account is switched off", "accountId");
      accountId = a.id;
    } else if (i.mode === "own") {
      if (!i.own) throw new AppError("Choose the company's provider", "own.providerId");
      // the company's own account for this provider: reuse it (blank key keeps the saved one), else a new one
      const [mine] = await ctl.select().from(s.einvAccounts).where(and(eq(s.einvAccounts.owner, "business"), eq(s.einvAccounts.businessId, b.id), eq(s.einvAccounts.providerId, i.own.providerId)));
      const [p] = await ctl.select({ name: s.einvProviders.name, adapter: s.einvProviders.adapter }).from(s.einvProviders).where(eq(s.einvProviders.id, i.own.providerId));
      if (!p) throw new AppError("Choose the company's provider", "own.providerId");
      const needKeysNow = i.keysBy === "admin" && !mine?.credentialsSealed && !i.own.secret && p.adapter !== "sandbox";
      if (needKeysNow) throw new AppError("Enter the company's key, or let the company enter it in its Settings", "own.secret");
      if (i.keysBy === "company" && !mine && !i.own.secret) {
        // a place for the company's keys, filled from its Settings
        accountId = (await ctl.insert(s.einvAccounts).values({ publicId: newPublicId(), owner: "business", businessId: b.id, providerId: i.own.providerId, env: i.own.env,
          label: `${b.name} — ${p.name}`, settings: { participantId: i.own.participantId || undefined }, createdBy: session.user.id }).returning({ id: s.einvAccounts.id }))[0]!.id;
      } else {
        accountId = await saveAccount({ id: mine?.id ?? null, providerId: i.own.providerId, env: i.own.env, label: `${b.name} — ${p.name}`, warnPct: 80, username: i.own.username,
          apiKeyHeader: i.own.apiKeyHeader, participantId: i.own.participantId, secret: i.own.secret, off: false }, { owner: "business", businessId: b.id }, session.user.id);
      }
    }
    const values = {
      mode: i.mode, accountId: i.mode === "off" ? cur?.accountId ?? null : accountId,
      previousAccountId: cur?.accountId && cur.accountId !== accountId ? cur.accountId : cur?.previousAccountId ?? null,
      keysBy: i.keysBy, lockedByAdmin: i.lockedByAdmin, billing: i.billing, pricePerBill: i.billing === "none" ? null : i.pricePerBill || null,
      billsIncluded: i.billing === "included" ? i.billsIncluded ?? null : null, billsPer: i.billsPer, overLimit: i.overLimit, warnPct: i.warnPct,
      revenueGroup: i.revenueGroup ?? null, providerCompanyRef: i.providerCompanyRef || null, participantId: i.participantId || participantIdOf(b.trn),
      registration: i.registration, autoSend: i.autoSend, receive: i.receive, assignedBy: session.user.id, updatedAt: new Date(),
    };
    if (cur) await ctl.update(s.einvAssignments).set(values).where(eq(s.einvAssignments.businessId, b.id));
    else await ctl.insert(s.einvAssignments).values({ ...values, businessId: b.id });
    await logPlatform(ctl, { businessId: b.id, userId: session.user.id, entity: "einv_assignments", entityId: b.id, action: "assigned",
      changes: { mode: i.mode, accountId, locked: i.lockedByAdmin, billing: i.billing, pricePerBill: values.pricePerBill, billsIncluded: values.billsIncluded, billsPer: i.billsPer, overLimit: i.overLimit } });
    // a higher limit, "keep sending" or another mode: bills that were waiting may go now
    if (i.mode === "quikpair" || cur?.mode === "quikpair") await releaseWaitingBills(b.id).catch(() => 0);
    revalidatePath(`/admin/businesses/${b.id}`);
    revalidatePath("/admin/einvoicing");
    return { ok: true, accountId };
  },
});

// ───────────────────────────── charges (Quikpair's provider only, docs/37 §12.6) ─────────────────────────────

const moneyIn = z.string().trim().regex(/^\d{1,8}(\.\d{1,2})?$/, "An amount like 100 or 99.50");
const payInput = z.object({
  businessId: bizId,
  /** bills added (a pack); 0 = a payment for extra bills */
  bills: z.number().int().min(0).max(10_000_000).default(0),
  amount: moneyIn,
  method: z.enum(["cash", "bank", "card", "upi", "other"]).default("bank"),
  reference: z.string().trim().max(120).nullish(),
  note: z.string().trim().max(300).nullish(),
});

async function chargedCompany(businessId: number) {
  const b = await uaeBusiness(businessId);
  const [a] = await (await getControlDb()).select().from(s.einvAssignments).where(eq(s.einvAssignments.businessId, b.id));
  if (!a || a.mode !== "quikpair") throw new AppError("Charges are only for a company on Quikpair's provider — an own provider is paid by the company directly");
  if (a.billing === "none") throw new AppError("This company is set to “Not charged” — change Charges first");
  return { b, a };
}

/** Add bills: a pack for this period, paid. Bills that were waiting go out at once. */
export const adminEinvAddBills = superAction({
  schema: payInput.extend({ bills: z.number().int().min(1, "How many bills?").max(10_000_000) }),
  run: async (i, session) => {
    desktopRefuse();
    const { b, a } = await chargedCompany(i.businessId);
    const ctl = await getControlDb();
    const period = periodOf(new Date(), b.timeZone || UAE_TZ, a.billsPer);
    const [row] = await ctl.insert(s.einvPayments).values({ businessId: b.id, period, bills: i.bills, amount: i.amount, method: i.method,
      reference: i.reference || null, note: i.note || null, recordedBy: session.user.id }).returning({ id: s.einvPayments.id });
    await logPlatform(ctl, { businessId: b.id, userId: session.user.id, entity: "einv_payments", entityId: row!.id, action: "bills_added", changes: { period, bills: i.bills, amount: i.amount, method: i.method } });
    const released = await releaseWaitingBills(b.id).catch(() => 0);
    revalidatePath(`/admin/businesses/${b.id}`);
    return { ok: true, period, released };
  },
});

/** A payment for extra bills (this period's statement). */
export const adminEinvRecordPayment = superAction({
  schema: payInput.omit({ bills: true }).extend({ period: z.string().regex(/^\d{4}(-\d{2})?$/).nullish() }),
  run: async (i, session) => {
    desktopRefuse();
    const { b, a } = await chargedCompany(i.businessId);
    const ctl = await getControlDb();
    const period = i.period || periodOf(new Date(), b.timeZone || UAE_TZ, a.billsPer);
    const [row] = await ctl.insert(s.einvPayments).values({ businessId: b.id, period, bills: 0, amount: i.amount, method: i.method,
      reference: i.reference || null, note: i.note || null, recordedBy: session.user.id }).returning({ id: s.einvPayments.id });
    await logPlatform(ctl, { businessId: b.id, userId: session.user.id, entity: "einv_payments", entityId: row!.id, action: "payment", changes: { period, amount: i.amount, method: i.method } });
    revalidatePath(`/admin/businesses/${b.id}`);
    return { ok: true, period };
  },
});

/** Test the account a company is on (business tab). */
export const adminTestEinvForBusiness = superAction({
  schema: z.object({ businessId: bizId }),
  run: async ({ businessId }) => {
    const [a] = await (await getControlDb()).select({ accountId: s.einvAssignments.accountId, companyRef: s.einvAssignments.providerCompanyRef }).from(s.einvAssignments).where(eq(s.einvAssignments.businessId, businessId));
    if (!a?.accountId) throw new AppError("Save a provider first");
    return testAccount(a.accountId, a.companyRef);
  },
});


/** New-business wizard, step "E-invoicing (UAE)": our accounts and the providers to choose from. */
export async function adminEinvWizardChoices() {
  await requireSuperAdmin();
  await ensureCatalogue();
  const [ours, providers] = await Promise.all([accountRows("platform"), providerRows()]);
  return {
    accounts: ours.filter((a) => a.status !== "off").map((a) => ({ id: a.id, label: a.label, provider: a.provider, env: a.env })),
    providers: providers.filter((p) => p.enabled && p.support !== "not_supported").map((p) => ({ id: p.id, name: p.name, mofNo: p.mofNo, support: p.support })),
  };
}
