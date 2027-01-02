import Link from "next/link";
import { Suspense } from "react";
import { notFound } from "next/navigation";
import { companyDetailsPcs, getBusinessAdmin, licensingOf, listPlans } from "@/lib/services/platform";
import { WebAddress } from "@/components/admin/WebAddress";
import { addressesOf } from "@/lib/services/business-addresses";
import { CompanyDetails } from "@/components/admin/CompanyDetails";
import { companyDetailsOf } from "@/lib/platform/company-details";
import { describeActivity, listActivity } from "@/lib/services/platform-overview";
import { AdminDevices } from "@/components/admin/AdminDevices";
import { OfflineActivation } from "@/components/admin/OfflineActivation";
import { SubscriptionActions } from "@/components/admin/SubscriptionActions";
import { CompanyModules } from "@/components/admin/CompanyModules";
import { CompanySetup } from "@/components/admin/CompanySetup";
import { allowedSetups } from "@/lib/platform/constants";
import { CompanyLocations } from "@/components/admin/CompanyLocations";
import { CompanyPrice } from "@/components/admin/CompanyPrice";
import { companyPrice, locationLimit, planLocations } from "@/lib/platform/subscription";
import { TenantActions } from "@/components/admin/TenantActions";
import { MoveBusiness } from "@/components/admin/MoveBusiness";
import { BusinessUsers } from "@/components/admin/BusinessUsers";
import { ChangeDatabaseAddress } from "@/components/admin/ChangeDatabaseAddress";
import { DirectDatabaseLogin } from "@/components/admin/DirectDatabaseLogin";
import { LogDatabaseSection } from "@/components/admin/LogDatabaseSection";
import { MainDatabaseSection } from "@/components/admin/MainDatabaseSection";
import { BusinessHeaderActions } from "@/components/admin/BusinessHeaderActions";
import { Box, Empty, Facts, LinkTabs, Pill, StatusPill, Sub } from "@/components/admin/ui";
import { StorageBackupTab } from "@/components/admin/StorageBackupTab";
import { WhatsappTab } from "@/components/admin/WhatsappTab";
import { adminWhatsappView } from "@/lib/services/whatsapp-admin";
import { EinvoicingTab } from "@/components/admin/EinvoicingTab";
import { adminEinvBusinessView } from "@/lib/services/uae-einv-admin";
import { activeCountries, countryById, countryLabel, DEFAULT_COUNTRY } from "@/lib/countries";
import { taxWords } from "@/lib/tax-system";
import { adminStorageBackupView, platformStoreLabel } from "@/lib/services/storage-backup-admin";
import { SCHEMA_VERSION } from "@/lib/db/migrate";
import { inr, priceLabel } from "@/lib/platform/admin-format";
import { fmtDateShort, fmtDateTime } from "@/lib/format";

export const dynamic = "force-dynamic";

const TABS = ["overview", "plan", "users", "data", "storage", "whatsapp", "einvoicing", "pcs", "activity"] as const;
type Tab = (typeof TABS)[number];
const METHOD: Record<string, string> = { upi: "UPI", bank: "Bank transfer", cash: "Cash", card: "Card", other: "Other" };

export default async function BusinessAdminPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ tab?: string }> }) {
  const id = Number((await params).id);
  const tab: Tab = (TABS as readonly string[]).includes((await searchParams).tab ?? "") ? (await searchParams).tab as Tab : "overview";
  if (!Number.isInteger(id) || id <= 0) notFound();
  // only what the open tab shows: plans on "Plan & payments", the activity list on Overview / Activity
  const [d, plans, lic, activity] = await Promise.all([
    getBusinessAdmin(id),
    tab === "plan" ? listPlans() : Promise.resolve([] as Awaited<ReturnType<typeof listPlans>>),
    licensingOf(id),
    tab === "overview" || tab === "activity" ? listActivity({ businessId: id, limit: tab === "activity" ? 200 : 6, businessLog: true }) : Promise.resolve([] as Awaited<ReturnType<typeof listActivity>>),
  ]);
  if (!d) notFound();
  const { business: b, subscription: sub, plan, state, tenant } = d;
  // docs/37 §12: the E-invoicing (UAE) tab only for a business in the United Arab Emirates
  const uae = countryById(b.countryId)?.code === "AE";
  if (tab === "einvoicing" && !uae) notFound();
  const kind = tenant?.kind ?? "main";
  // the plan's setups with this company's own changes (Plan tab › Setup)
  const setups = plan ? allowedSetups(plan.setups, sub?.moduleOverrides) : [];
  const offline = kind === "offline";
  const activePcs = lic.devices.filter((x) => !x.revokedAt).length;
  const owner = d.users.find((u) => u.isOwner);
  const usersCount = d.users.length;
  const of = (n: number, max: number | null | undefined) => (max ? `${n} of ${max}` : `${n}`);
  const maxLocations = locationLimit(state);
  const link = (t: Tab) => `/admin/businesses/${b.id}${t === "overview" ? "" : `?tab=${t}`}`;
  const graceRed = state.state === "past_due" || state.readOnly;
  // what this company pays: its own price / period, else the plan's
  const pays = plan ? companyPrice(plan, sub) : null;
  const paysLabel = pays ? `${priceLabel(pays.price, pays.period)}${pays.custom ? " (own price)" : ""}` : null;

  const activityList = (
    activity.length === 0 ? <Empty>Nothing recorded yet.</Empty> : (
      <ul>{activity.map((a) => (
        <li key={a.key} className="flex gap-3 border-t border-line-soft px-3.5 py-2 text-[13px] text-ink-soft first:border-t-0">
          <div className="min-w-0"><b className="text-ink">{a.who ?? "System"}</b> {describeActivity(a)}</div>
          <span className="ml-auto shrink-0 text-[12px]">{fmtDateTime(a.created_at)}</span>
        </li>
      ))}</ul>
    )
  );

  return (
    <div className="flex flex-col gap-3.5">
      <div className="rounded-[10px] border border-line bg-white px-4 pt-3.5">
        <Link href="/admin/businesses" className="text-[13px] text-accent hover:underline">‹ Businesses</Link>
        <div className="mt-1 flex flex-wrap items-center gap-2.5">
          <h1 className="text-[22px] font-semibold tracking-tight">{b.name}</h1>
          <StatusPill state={state.state} active={b.isActive} />
          <Pill tone={offline ? "grey" : kind === "cloud" ? "soft" : "grey"}>{offline ? "Offline (PCs)" : kind === "cloud" ? "Own database" : "Main database"}</Pill>
          {tenant && tenant.kind === "cloud" && tenant.status !== "ready" && <Pill tone="redsoft">Database: {tenant.status === "needs_attention" ? "needs update" : tenant.status}</Pill>}
          <div className="ml-auto"><BusinessHeaderActions businessId={b.id} name={b.name} active={b.isActive} canLogin={!offline} hasPlan={!!sub} cloud={kind === "cloud"} /></div>
        </div>
        <p className="mt-1 text-[13px] text-ink-soft">
          #{b.id} · since {fmtDateShort(b.createdAt)}
          {b.subdomain && <> · {b.subdomain}.{process.env.APP_BASE_DOMAIN ?? "quikpair.com"}</>}
          {b.taxNumber1 && <> · {taxWords(b).number} {b.taxNumber1}</>}
          {!b.isActive && <> · <span className="font-semibold text-stop">switched off — nobody can sign in</span></>}
        </p>
        <div className="mt-2.5">
          <LinkTabs active={tab} href={(k) => link(k as Tab)} tabs={[
            { key: "overview", label: "Overview" }, { key: "plan", label: "Plan & payments" }, { key: "users", label: "Users", count: offline ? null : usersCount },
            { key: "data", label: "Data" }, { key: "storage", label: "Storage & backup" }, { key: "whatsapp", label: "WhatsApp" },
            ...(uae ? [{ key: "einvoicing", label: "E-invoicing (UAE)" }] : []), { key: "pcs", label: "PCs & keys", count: activePcs }, { key: "activity", label: "Activity" },
          ]} />
        </div>
      </div>

      {tab === "overview" && <>
        <Facts items={[
          { label: "Plan", value: plan?.name ?? "No plan", hint: paysLabel ?? `Every module and ${maxLocations} locations until one is set` },
          { label: "Paid until", value: sub?.periodEnd ? fmtDateShort(sub.periodEnd) : plan ? "No end" : "—", tone: graceRed ? "red" : undefined,
            hint: state.state === "past_due" ? `Read-only after ${fmtDateShort(state.graceUntil)}` : state.state === "trial" ? "Free trial" : state.readOnly ? "Read-only now" : state.daysLeft != null ? `${state.daysLeft} days left` : undefined },
          { label: "Users", value: offline ? "On its PCs" : of(d.usage.users, plan?.features.maxUsers), bar: !offline && plan?.features.maxUsers ? d.usage.users / plan.features.maxUsers : null },
          { label: "Locations", value: offline ? `Up to ${maxLocations}` : of(d.usage.locations, maxLocations), bar: !offline ? d.usage.locations / maxLocations : null, hint: d.usage.shopNames ?? undefined },
          { label: "PCs", value: of(activePcs, sub?.devicesAllowed), bar: sub?.devicesAllowed ? activePcs / sub.devicesAllowed : null },
          { label: "Last sale", value: d.usage.lastSale ? fmtDateShort(d.usage.lastSale) : "—", hint: offline ? "Bills stay on its PCs" : `${d.usage.salesThisMonth} bill${d.usage.salesThisMonth === 1 ? "" : "s"} this month` },
        ]} />
        <div className="grid gap-3.5 xl:grid-cols-[1.4fr_1fr]">
          <div className="flex flex-col gap-3.5">
            <BusinessUsers businessId={b.id} users={d.users.slice(0, 5)} canManage={!offline} unreadable={d.usersUnreadable && !offline} more={usersCount > 5 ? { href: link("users"), count: usersCount } : undefined} />
            <Box title="Where the data lives" link={{ href: link("data"), label: "Data tab" }} pad>
              <dl className="grid grid-cols-2 gap-x-6 gap-y-2 text-[13.5px] sm:grid-cols-4">
                <div><dt className="text-[12px] text-ink-soft">Kind</dt><dd>{offline ? "Offline only (PCs)" : kind === "cloud" ? "Own cloud database" : "This server's main database"}</dd></div>
                {tenant?.kind === "cloud" && <>
                  <div className="min-w-0"><dt className="text-[12px] text-ink-soft">Host</dt><dd className="truncate font-mono text-[12.5px]">{tenant.host ?? "—"}</dd></div>
                  <div><dt className="text-[12px] text-ink-soft">Status</dt><dd><Pill tone={tenant.status === "ready" ? "blue" : "redsoft"}>{tenant.status === "ready" ? "Ready" : tenant.status}</Pill></dd></div>
                  <div><dt className="text-[12px] text-ink-soft">Version</dt><dd>{tenant.schemaVersion} of {SCHEMA_VERSION}</dd></div>
                </>}
              </dl>
            </Box>
          </div>
          <div className="flex flex-col gap-3.5">
            {offline && <CompanyDetails businessId={b.id} details={companyDetailsOf(b, (countryById(b.countryId) ?? DEFAULT_COUNTRY).code)} countryId={b.countryId ?? null}
              countries={activeCountries(b.countryId).map((c) => ({ id: c.id, code: c.code, dialCode: c.dialCode, label: countryLabel(c) }))} taxLabel={taxWords(b).number}
              pcs={tab === "overview" ? await companyDetailsPcs(b.id) : []} />}
            {!offline && <WebAddress businessId={b.id} subdomain={b.subdomain} baseDomain={process.env.APP_BASE_DOMAIN ?? null} serverIp={process.env.SERVER_IP ?? null}
              addresses={(await addressesOf(b.id)).map((a) => ({ kind: a.kind, host: a.host, live: !!a.liveAt, checked: !!a.checkedAt, error: a.lastError }))} />}
            <Box title="Owner" pad>
              {owner ? (
                <dl className="grid grid-cols-2 gap-x-4 gap-y-2 text-[13.5px]">
                  <div><dt className="text-[12px] text-ink-soft">Name</dt><dd>{owner.name}</dd></div>
                  <div><dt className="text-[12px] text-ink-soft">Sign-in</dt><dd>{owner.username}</dd></div>
                  <div className="col-span-2 min-w-0"><dt className="text-[12px] text-ink-soft">Email</dt><dd className="truncate">{owner.email ?? "—"}</dd></div>
                  <div><dt className="text-[12px] text-ink-soft">Last sign-in</dt><dd>{owner.lastLoginAt ? fmtDateTime(owner.lastLoginAt) : "never"}</dd></div>
                  <div><dt className="text-[12px] text-ink-soft">Shops</dt><dd>{d.usage.shopNames ?? "—"}</dd></div>
                </dl>
              ) : <p className="text-[13px] text-ink-soft">{offline ? "Its users live on its PCs." : "No owner found."}</p>}
            </Box>
            <Box title="Activity" link={{ href: link("activity"), label: "All" }}>{activityList}</Box>
          </div>
        </div>
      </>}

      {tab === "plan" && (
        <div className="grid gap-3.5 lg:grid-cols-[1fr_380px]">
          <div className="flex flex-col gap-3.5">
            <Box title={<>Subscription <StatusPill state={state.state} active={b.isActive} /></>} pad>
              {!sub || !plan ? <p className="text-[13px] text-ink-soft">No plan yet: the business has every module and up to {maxLocations} locations until one is assigned.</p> : (
                <dl className="grid grid-cols-2 gap-x-6 gap-y-2 text-[13.5px] sm:grid-cols-4">
                  <div><dt className="text-[12px] text-ink-soft">Plan</dt><dd className="font-semibold">{plan.name}</dd><Sub>{paysLabel}</Sub>{pays?.shops && <Sub>{inr(pays.shops.base)} + {pays.shops.charged} extra shop{pays.shops.charged === 1 ? "" : "s"} × {inr(pays.shops.each)}</Sub>}{pays?.custom && <Sub>Plan: {priceLabel(plan.price, plan.period)}{sub.priceNote ? ` · ${sub.priceNote}` : ""}</Sub>}</div>
                  <div><dt className="text-[12px] text-ink-soft">Paid until</dt><dd className={`font-semibold ${graceRed ? "text-stop" : ""}`}>{sub.periodEnd ? fmtDateShort(sub.periodEnd) : "No end"}</dd></div>
                  <div><dt className="text-[12px] text-ink-soft">Read-only after</dt><dd className="font-semibold">{state.graceUntil ? fmtDateShort(state.graceUntil) : "—"}</dd></div>
                  <div><dt className="text-[12px] text-ink-soft">PCs allowed</dt><dd className="font-semibold">{sub.devicesAllowed}</dd></div>
                  <div><dt className="text-[12px] text-ink-soft">Users</dt><dd>{of(d.usage.users, plan.features.maxUsers)}</dd></div>
                  <div><dt className="text-[12px] text-ink-soft">Locations</dt><dd>{offline ? `Up to ${maxLocations}` : of(d.usage.locations, maxLocations)}</dd></div>
                  <div><dt className="text-[12px] text-ink-soft">Updates until</dt><dd>{sub.updatesUntil ? fmtDateShort(sub.updatesUntil) : "—"}</dd></div>
                  <div><dt className="text-[12px] text-ink-soft">Started</dt><dd>{fmtDateShort(sub.periodStart)}</dd></div>
                </dl>
              )}
            </Box>
            {sub && plan && <CompanyPrice subscriptionId={sub.id} plan={{ name: plan.name, price: plan.price, period: plan.period }} custom={{ price: sub.customPrice, period: sub.customPeriod, note: sub.priceNote }} />}
            <CompanyLocations businessId={b.id} plan={sub && plan ? { name: plan.name, price: plan.price, period: plan.period } : null} planLimit={planLocations(plan?.features)}
              custom={{ customPrice: sub?.customPrice ?? null, customPeriod: sub?.customPeriod ?? null }} overrides={sub?.moduleOverrides ?? {}} shops={offline || d.usersUnreadable ? null : d.shops} offline={offline}
              india={(countryById(b.countryId) ?? DEFAULT_COUNTRY).code === "IN"} />
            <CompanyModules businessId={b.id} planName={sub && plan ? plan.name : null} planModules={plan?.features.modules ?? null} overrides={sub?.moduleOverrides ?? {}} />
            <CompanySetup businessId={b.id} planName={sub && plan ? plan.name : null} planSetups={plan?.setups ?? []} overrides={sub?.moduleOverrides ?? {}} pcs={lic.devices} offlineOnly={offline} />
            <Box title="Payments">
              {d.payments.length === 0 ? <Empty>No payments recorded.</Empty> : (
                <div className="max-lg:overflow-x-auto">
                  <table className="dt"><thead><tr><th>Paid on</th><th className="num">Amount</th><th>Method</th><th>Reference</th><th className="num">Periods</th><th>Paid until</th><th>By</th></tr></thead>
                    <tbody>{d.payments.map(({ p, by }) => <tr key={p.id}><td>{fmtDateShort(p.paidAt)}</td><td className="num font-semibold">{inr(p.amount)}</td><td>{METHOD[p.method] ?? p.method}</td><td className="font-mono text-[12.5px]">{p.reference ?? "—"}</td><td className="num">{p.periods}</td><td>{p.periodEndAfter ? fmtDateShort(p.periodEndAfter) : "—"}</td><td>{by ?? "—"}</td></tr>)}</tbody></table>
                </div>
              )}
            </Box>
          </div>
          <div id="payment">
            <SubscriptionActions businessId={b.id} subscription={sub ? { id: sub.id, status: sub.status, devicesAllowed: sub.devicesAllowed } : null} pays={pays} currentPlanId={plan?.id ?? null}
              plans={plans.filter(({ p }) => p.isActive || p.id === plan?.id).map(({ p }) => ({ id: p.id, name: p.name, trialDays: p.trialDays, price: p.price, period: p.period, devicesIncluded: p.devicesIncluded }))} />
          </div>
        </div>
      )}

      {tab === "users" && <BusinessUsers businessId={b.id} users={d.users} canManage={!offline} unreadable={d.usersUnreadable && !offline} />}

      {tab === "data" && (
        <div className="flex max-w-[900px] flex-col gap-3.5">
          <Box pad>
            <div className="flex flex-wrap items-center gap-3 pt-3.5">
              <div className="min-w-0 flex-1">
                <b className="text-[14.5px]">{offline ? "Offline only: on the shop's PCs" : kind === "cloud" ? "In its own cloud database" : "In this server's main database"}</b>
                <p className="mt-0.5 text-[13px] text-ink-soft">{offline ? "There is no cloud database. The website keeps only its plan, PCs and licences." : kind === "cloud" ? "Nothing in it is shared with any other business." : "Kept next to the plans and logins. Fine for trying out; a paying business is better in its own database."}</p>
              </div>
              {!offline && <a className="inline-flex h-[38px] items-center rounded-lg border border-line bg-white px-3.5 text-[14px] font-semibold hover:bg-zebra" href={`/api/admin/export/${b.id}`}>⬇ Export data</a>}
            </div>
            {tenant?.kind === "cloud" && (
              <dl className="mt-3 grid grid-cols-2 gap-x-6 gap-y-2 border-t border-line-soft pt-3 text-[13.5px] sm:grid-cols-4">
                <div className="min-w-0"><dt className="text-[12px] text-ink-soft">Database host</dt><dd className="truncate font-mono text-[12.5px]">{tenant.host ?? "—"}</dd></div>
                <div><dt className="text-[12px] text-ink-soft">Status</dt><dd><Pill tone={tenant.status === "ready" ? "blue" : "redsoft"}>{tenant.status === "ready" ? "Ready" : tenant.status}</Pill></dd></div>
                <div><dt className="text-[12px] text-ink-soft">Version</dt><dd>{tenant.schemaVersion} of {SCHEMA_VERSION}</dd></div>
                <div><dt className="text-[12px] text-ink-soft">Subdomain</dt><dd>{b.subdomain ?? "—"}</dd></div>
              </dl>
            )}
            {tenant?.lastError && <p className="mt-2 rounded-md bg-stop-soft px-2.5 py-1.5 text-[12.5px] text-stop">{tenant.lastError}</p>}
            {!offline && <MainDatabaseSection owner={b.id} canMove={tenant?.kind === "cloud" && tenant.status === "ready"} />}
            {tenant?.kind === "cloud" && <div className="mt-3 flex flex-col items-stretch gap-2 [&>div:first-child]:self-start"><TenantActions businessId={b.id} behind={tenant.schemaVersion < SCHEMA_VERSION || tenant.status !== "ready"} /><ChangeDatabaseAddress businessId={b.id} /></div>}
          </Box>
          {!offline && (
            <Suspense fallback={<div className="rounded-[10px] border border-line bg-white px-3.5 py-3 text-[13px] text-ink-soft">Log database — reading…</div>}>
              <LogDatabaseSection owner={b.id} />
            </Suspense>
          )}
          {(tenant?.kind === "cloud" || setups.includes("direct")) && (
            <Box title="Setup D · PCs straight on the database" pad>
              {tenant?.kind === "cloud"
                ? <DirectDatabaseLogin businessId={b.id} host={tenant.deviceHost ?? null} planHasD={setups.includes("direct")} />
                : <p className="pt-3 text-[13px] text-ink-soft">The plan includes setup D, but the business has no database of its own yet — move it to its own database first.</p>}
            </Box>
          )}
          {(!tenant || (tenant.kind === "cloud" && tenant.status === "ready")) && (
            <Box title={tenant ? "After the move" : "Move to its own database"} pad><MoveBusiness businessId={b.id} mode={tenant ? "moved" : "shared"} /></Box>
          )}
        </div>
      )}

      {tab === "storage" && (offline
        ? <Box title="Storage & backup" pad><p className="text-[13px] text-ink-soft">This business keeps its data and files on its own PCs; the desktop app backs them up there. Storage and backups here are for businesses with cloud data.</p></Box>
        : <StorageBackupTab v={await adminStorageBackupView(b.id)} defaultLabel={await platformStoreLabel()} />)}

      {tab === "einvoicing" && <EinvoicingTab v={await adminEinvBusinessView(b.id)} timeZone={b.timeZone ?? "Asia/Dubai"} />}
      {tab === "whatsapp" && <WhatsappTab v={await adminWhatsappView(b.id)} timeZone={b.timeZone ?? "Asia/Kolkata"} />}

      {tab === "pcs" && (
        <div className="flex flex-col gap-3.5">
          <AdminDevices businessId={b.id} devices={lic.devices} keys={lic.keys} />
          <OfflineActivation businessId={b.id} />
        </div>
      )}

      {tab === "activity" && <Box title="Activity">{activityList}</Box>}
    </div>
  );
}
