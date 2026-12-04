import "server-only";
import { and, eq } from "drizzle-orm";
import { getControlDb, schema as s } from "@/lib/db/client";
import { open, seal } from "@/lib/db/secret-box";
import { logPlatform } from "@/lib/db/log";
import { AppError } from "@/lib/errors";
import { taxWords } from "@/lib/tax-system";
import type { AspConnector } from "@/lib/uae/asp";
import { accountFields, connectionProblems, connectorOf, newPublicId, type EinvMode } from "@/lib/uae/providers";
import type { TokenStore } from "@/lib/uae/adapters/token";
import { chargesNow } from "./uae-einv-charges";

/**
 * docs/37 §12 — where one UAE company's e-invoices go. Super admin's choice (einv_assignments, control DB) wins:
 * "Quikpair's provider" or "Its own provider" → that account; "Not yet" → nothing is sent. A company with no choice
 * saved keeps the set-up it already has in Settings › UAE VAT & e-invoicing (settings.uae.asp, the "legacy" route), so
 * nothing changes for it until Super admin chooses.
 */

type Biz = { id?: number; countryId?: number | null; settings?: unknown; timeZone?: string | null } | null | undefined;

export type EinvAssignment = typeof s.einvAssignments.$inferSelect;
export type EinvAccount = typeof s.einvAccounts.$inferSelect;
export type EinvProvider = typeof s.einvProviders.$inferSelect;

export type EinvRoute =
  | { kind: "off"; reason: string }
  | { kind: "legacy" }
  | { kind: "account"; mode: Exclude<EinvMode, "off">; account: EinvAccount; provider: EinvProvider; autoSend: boolean; problems: string[]; companyRef: string | null };

export async function assignmentOf(businessId: number): Promise<EinvAssignment | null> {
  const [a] = await (await getControlDb()).select().from(s.einvAssignments).where(eq(s.einvAssignments.businessId, businessId));
  return a ?? null;
}

export async function accountWithProvider(accountId: number): Promise<{ account: EinvAccount; provider: EinvProvider } | null> {
  const [r] = await (await getControlDb()).select({ account: s.einvAccounts, provider: s.einvProviders }).from(s.einvAccounts)
    .innerJoin(s.einvProviders, eq(s.einvProviders.id, s.einvAccounts.providerId)).where(eq(s.einvAccounts.id, accountId));
  return r ?? null;
}

/** Where this company's bills go now. */
export async function einvRoute(b: Biz): Promise<EinvRoute> {
  if (!b?.id || !taxWords(b).uae) return { kind: "off", reason: "Not a UAE business" };
  const a = await assignmentOf(b.id);
  if (!a) return { kind: "legacy" };
  if (a.mode === "off") return { kind: "off", reason: "E-invoicing is not set up yet" };
  if (!a.accountId) return { kind: "off", reason: a.mode === "own" ? "Its own provider has no keys yet" : "No provider account chosen" };
  const r = await accountWithProvider(a.accountId);
  if (!r) return { kind: "off", reason: "The provider account was removed" };
  if (r.account.status === "off") return { kind: "off", reason: "The provider account is switched off" };
  const problems = connectionProblems(r.provider, r.account, !!r.account.credentialsSealed);
  return { kind: "account", mode: a.mode as "quikpair" | "own", account: r.account, provider: r.provider, autoSend: a.autoSend, problems, companyRef: a.providerCompanyRef ?? null };
}

/**
 * Where an adapter keeps its sign-in token between requests: sealed on the account row with its expiry (A-Cube's 24 h
 * JWT). Read once per connector; a new token is saved for the next request.
 */
async function accountTokens(account: EinvAccount): Promise<TokenStore> {
  let kept = account.accessTokenSealed && account.tokenExpiresAt ? { value: await open(account.accessTokenSealed).catch(() => ""), expiresAt: account.tokenExpiresAt } : null;
  if (kept && !kept.value) kept = null;
  const write = async (sealed: string | null, expiresAt: Date | null) =>
    (await getControlDb()).update(s.einvAccounts).set({ accessTokenSealed: sealed, tokenExpiresAt: expiresAt, updatedAt: new Date() }).where(eq(s.einvAccounts.id, account.id));
  return {
    get: () => kept,
    save: async (value, expiresAt) => { kept = { value, expiresAt }; await write(await seal(value), expiresAt); },
    clear: async () => { kept = null; await write(null, null); },
  };
}

/**
 * The connector for one account (bills already sent keep asking the account that sent them). `companyRef` is the
 * company's own id at the provider ("Company at the provider") — a Qvalia partner account sends as that child account.
 */
export async function connectorForAccount(account: EinvAccount, provider: EinvProvider, f: typeof fetch = fetch, companyRef?: string | null): Promise<AspConnector> {
  const creds = account.credentialsSealed ? JSON.parse(await open(account.credentialsSealed)) as { secret?: string } : {};
  const tokens = provider.adapter === "acube" ? await accountTokens(account) : undefined;
  return connectorOf(provider, account, creds.secret ?? "", (url, init) => f(url, init), { companyRef, tokens });
}

/** After a call: remember on the account whether the provider let us in (Super admin › Our provider accounts). */
export async function noteAccountHealth(accountId: number, ok: boolean, error?: string | null) {
  const ctl = await getControlDb();
  await ctl.update(s.einvAccounts).set(ok
    ? { status: "connected", lastOkAt: new Date(), lastError: null, updatedAt: new Date() }
    : { status: "failing", lastError: (error ?? "").slice(0, 300) || "Refused", updatedAt: new Date() })
    .where(eq(s.einvAccounts.id, accountId));
}

/** The company's Settings › UAE e-invoicing › Provider card (never keys; only whether one is saved). */
export async function companyEinvView(b: Biz) {
  if (!b?.id || !taxWords(b).uae) return null;
  const a = await assignmentOf(b.id);
  if (!a) return null; // no choice by Quikpair yet: the hand set-up in Settings stays
  const r = a.accountId ? await accountWithProvider(a.accountId) : null;
  const canEdit = a.mode === "own" && a.keysBy === "company" && !a.lockedByAdmin;
  const ctl = await getControlDb();
  const providers = canEdit
    ? (await ctl.select({ id: s.einvProviders.id, name: s.einvProviders.name, support: s.einvProviders.support, adapter: s.einvProviders.adapter, genericConfig: s.einvProviders.genericConfig })
        .from(s.einvProviders).where(eq(s.einvProviders.enabled, true)).orderBy(s.einvProviders.name))
        .map((p) => ({ id: p.id, name: p.name, support: p.support, adapter: p.adapter, fields: accountFields(p) }))
    : [];
  return {
    mode: a.mode as EinvMode, canEdit, locked: a.lockedByAdmin, keysBy: a.keysBy, participantId: a.participantId, registration: a.registration, autoSend: a.autoSend,
    provider: r ? { id: r.provider.id, name: r.provider.name, support: r.provider.support, fields: accountFields(r.provider) } : null,
    account: r ? { env: r.account.env, status: r.account.status, lastOkAt: r.account.lastOkAt, lastError: r.account.lastError, hasSecret: Boolean(r.account.credentialsSealed),
      username: (r.account.settings?.username as string) ?? "", participantId: (r.account.settings?.participantId as string) ?? "",
      problems: connectionProblems(r.provider, r.account, Boolean(r.account.credentialsSealed)) } : null,
    providers,
    /** e-invoices used / included this period — only on Quikpair's provider (docs/37 §12.6) */
    charges: a.mode === "quikpair" ? await chargesNow(b.id, b.timeZone, new Date(), a) : null,
  } as const;
}
export type CompanyEinvView = Awaited<ReturnType<typeof companyEinvView>>;

/** The company enters its own provider's keys (only when Super admin left that to it and didn't lock it). */
export async function saveCompanyProvider(b: Biz, userId: number, i: { providerId: number; env: "test" | "live"; username: string; participantId: string; secret: string }) {
  if (!b?.id || !taxWords(b).uae) throw new AppError("These settings are for a business in the UAE");
  const a = await assignmentOf(b.id);
  if (!a || a.mode !== "own" || a.keysBy !== "company" || a.lockedByAdmin) throw new AppError("Your provider is set up by Quikpair — ask support to change it");
  const ctl = await getControlDb();
  const [p] = await ctl.select().from(s.einvProviders).where(and(eq(s.einvProviders.id, i.providerId), eq(s.einvProviders.enabled, true)));
  if (!p) throw new AppError("Choose your provider", "providerId");
  if (p.support === "not_supported") throw new AppError(`${p.name} works only with its own software — it can't send bills from Quikpair. Choose another provider in EmaraTax.`, "providerId");
  const [mine] = await ctl.select().from(s.einvAccounts).where(and(eq(s.einvAccounts.owner, "business"), eq(s.einvAccounts.businessId, b.id), eq(s.einvAccounts.providerId, p.id)));
  if (!i.secret && !mine?.credentialsSealed && p.adapter !== "sandbox") throw new AppError("Enter the key your provider gave you", "secret");
  const settings = { ...(mine?.settings ?? {}), username: i.username || undefined, participantId: i.participantId || undefined };
  const sealed = i.secret ? { credentialsSealed: await seal(JSON.stringify({ secret: i.secret })), accessTokenSealed: null, tokenExpiresAt: null, status: "new" } : {};
  let accountId: number;
  if (mine) { await ctl.update(s.einvAccounts).set({ env: i.env, settings, accessTokenSealed: null, tokenExpiresAt: null, ...sealed, updatedAt: new Date() }).where(eq(s.einvAccounts.id, mine.id)); accountId = mine.id; }
  else accountId = (await ctl.insert(s.einvAccounts).values({ publicId: newPublicId(), owner: "business", businessId: b.id, providerId: p.id, env: i.env, label: p.name, settings, ...sealed, createdBy: userId })
    .returning({ id: s.einvAccounts.id }))[0]!.id;
  if (a.accountId !== accountId) await ctl.update(s.einvAssignments).set({ accountId, previousAccountId: a.accountId ?? a.previousAccountId, updatedAt: new Date() }).where(eq(s.einvAssignments.businessId, b.id));
  await logPlatform(ctl, { businessId: b.id, userId, entity: "einv_accounts", entityId: accountId, action: "company_saved", changes: { provider: p.name, env: i.env, keyChanged: Boolean(i.secret) } });
  return { accountId };
}

/** Test connection for the account the company is on now. */
export async function testCompanyProvider(b: Biz) {
  const r = await einvRoute(b);
  if (r.kind !== "account") return { ok: false, message: r.kind === "off" ? r.reason : "No provider chosen by Quikpair yet" };
  const res = await (await connectorForAccount(r.account, r.provider, fetch, r.companyRef)).test();
  await noteAccountHealth(r.account.id, res.ok, res.ok ? null : res.message);
  return res;
}
