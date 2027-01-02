import { endPushHere } from "@/lib/push-here";
import { redirect } from "next/navigation";
import { cookies } from "next/headers";
import { HINT_COOKIE } from "@/lib/db/tenant";
import { getSession, can, supabaseServer, clearImpersonation, endImpersonation, impersonation } from "@/lib/auth/session";
import { getDb, schema } from "@/lib/db/client";
import { eq, and, isNull } from "drizzle-orm";
import { AppShell } from "@/components/shell/AppShell";
import { NAV_GROUPS, QUICK_NEW } from "@/components/shell/nav";
import { desktopReachesWebsite, isDesktop } from "@/lib/runtime";
import type { SubInfo } from "@/lib/platform/subscription";
import { DesktopHosts } from "@/components/shell/DesktopHosts";
import { NewVersionNotice } from "@/components/shell/NewVersionNotice";
import { offlineHosts } from "@/lib/offline-hosts";
import { canOpen, homeLabel, landingPath } from "@/lib/auth/landing";
import { CountryProvider } from "@/components/phone/CountryContext";
import { MessageTemplatesProvider } from "@/components/messages/MessageTemplates";
import { editedMessages } from "@/lib/message-templates";
import { companyLinkOrigin } from "@/lib/company-origin";
import { taxWords } from "@/lib/tax-system";
import { fmtTime } from "@/lib/format";
import { businessCountry } from "@/lib/countries";
import { WhatsappUnreadProvider } from "@/components/whatsapp/UnreadBadge";
import { PushAddress } from "@/components/shell/PushAddress";
import { OrderAlertsProvider, type AlertConfig } from "@/components/orders/OrderAlerts";
import { OrderRulesProvider } from "@/components/orders/OrderRules";
import { alertAfter, canAlert, orderAcceptOf, orderAlertsOf, outsideOrders, usesNewOrders } from "@/lib/order-alerts";
import { unreadChats } from "@/lib/services/whatsapp-inbox";
import { liveTopic } from "@/lib/live";

/** The banner over every screen while the plan needs attention (docs/19 §6). */
function planNotice(sub: SubInfo | undefined): { tone: "info" | "warn" | "error"; text: string } | null {
  if (!sub || sub.state === "unmanaged") return null;
  const d = (n: number | null) => `${n} day${n === 1 ? "" : "s"}`;
  if (sub.source === "licence") {
    // the desktop app: its licence renews over the internet (docs/19 §6)
    if (sub.state === "past_due") return { tone: "warn", text: `This PC's licence couldn't renew — connect it to the internet within ${d(sub.daysLeft)} (read-only after that)` };
    if (sub.licenceStatus === "clock") return { tone: "error", text: "This PC's date and time are behind — read-only until the clock is set right (Settings › Date & time on the PC)" };
    if (sub.readOnly) return { tone: "error", text: sub.state === "suspended" ? "This PC has been blocked or the account suspended — read-only. Contact us" : "This PC's licence has ended — read-only: you can view and print, but not enter anything new. Connect to the internet to renew, or This PC › Renew licence without internet" };
    return null;
  }
  if (sub.state === "trial" && sub.daysLeft != null && sub.daysLeft <= 7) return { tone: "info", text: `Free trial ends in ${d(sub.daysLeft)}` };
  if (sub.state === "active" && sub.daysLeft != null && sub.daysLeft <= 5) return { tone: "info", text: `Your plan renews in ${d(sub.daysLeft)} — renew to keep billing without a break` };
  if (sub.state === "past_due") return { tone: "warn", text: `Payment due — billing stops in ${d(sub.daysLeft)} (read-only after that)` };
  if (sub.readOnly) return { tone: "error", text: sub.state === "expired" ? "Your plan has ended — read-only: you can view and print, but not enter anything new. Renew to continue" : `Your account is ${sub.state} — read-only. Contact us to reactivate` };
  return null;
}

async function signOut() {
  "use server";
  (await cookies()).delete(HINT_COOKIE); // a screen link's business hint must not outlive the sign-in (lib/db/tenant.ts)
  if (isDesktop()) { await (await import("@/lib/desktop/login")).desktopSignOut(); redirect("/login"); }
  // while a super admin uses "Log in as", Sign out takes them back to Super admin (their own sign-in stays)
  if (await impersonation()) {
    const s = await getSession().catch(() => null);
    redirect(await endImpersonation(s?.business?.id ?? null));
  }
  await endPushHere();
  await clearImpersonation();
  await (await supabaseServer()).auth.signOut();
  redirect("/login");
}

export default async function AppLayout({ children }: { children: React.ReactNode }) {
  const s = await getSession().catch(async (e) => {
    // "Log in as" a business that can't be opened: back to Super admin (the stop route), never stuck on an error screen
    if (await impersonation().catch(() => null)) { console.error("[log in as] the business can't be opened:", e); redirect("/admin/impersonate/stop"); }
    // the business's own database can't be used now (offline only, setting up, updating): say so, not an error (docs/20)
    const { TenantUnavailableError } = await import("@/lib/db/tenant");
    if (e instanceof TenantUnavailableError) redirect(`/unavailable?r=${e.reason}`);
    throw e;
  });
  if (!s) redirect("/login");
  // a platform user with no business of their own works in the super admin area (docs/19 §9)
  if (!s.business) redirect(s.user.isSuperAdmin ? "/admin" : "/login");
  const db = await getDb();
  const nav = NAV_GROUPS.map((g) => ({ ...g, items: g.items.filter((i) => canOpen(s, i)) })).filter((g) => g.items.length);
  const quickNew = QUICK_NEW.filter((q) => can(s, q.perm) && (!q.also || can(s, q.also)));
  // the website: the shop PC a desktop counter falls back to offline (docs/18 §7d); the global id only when there is one
  const hosts = isDesktop() ? null : offlineHosts(s.business.settings);
  // the unread count beside "WhatsApp" (docs/31 §B4): only for those who see the inbox
  const waOn = can(s, "whatsapp.inbox.view") && !isDesktop();
  // the new-order alert and the count on Orders (docs/modules/sales-orders.md §Order alerts). Not while a super admin looks around.
  const settings = s.business.settings as Record<string, unknown>;
  const alerts = orderAlertsOf(settings), accept = orderAcceptOf(settings), store = outsideOrders(s.business.enabledModules);
  const ordersOn = can(s, "sales_order.view_all") && !s.impersonatedBy && usesNewOrders(alerts, accept, store);
  // independent lookups at once: this layout renders on every full load and every router.refresh()
  const [loc, roleRows, landing, bu, wa, orderTopics] = await Promise.all([
    s.user.defaultLocationId ? db.query.locations.findFirst({ where: and(eq(schema.locations.id, s.user.defaultLocationId), eq(schema.locations.businessId, s.business!.id)) }) : null,
    db.select({ id: schema.roles.id, name: schema.roles.name, isSystem: schema.roles.isSystem }).from(schema.userRoles).innerJoin(schema.roles, eq(schema.roles.id, schema.userRoles.roleId)).where(eq(schema.userRoles.userId, s.user.id)),
    // a POS / kitchen user's own screen: every other screen offers a way back to it (Settings › Users › Start screen)
    landingPath(s),
    hosts?.enabled ? db.$client<{ uid: string }[]>`select uid::text as uid from businesses where id = ${s.business.id}`.then((r) => r[0]) : undefined,
    waOn ? Promise.all([unreadChats(s).catch(() => 0), liveTopic(0, "whatsapp")]) : null,
    ordersOn ? db.select({ id: schema.locations.id }).from(schema.locations).where(and(eq(schema.locations.businessId, s.business.id), isNull(schema.locations.deletedAt)))
      .then((l) => Promise.all(l.map((x) => Number(x.id)).filter((id) => can(s, "location.access_all") || s.locationIds.includes(id)).map((id) => liveTopic(id)))) : [],
  ]);
  const homeName = homeLabel(landing);
  const home = { href: can(s, "dashboard.view") ? "/dashboard" : landing, back: homeName ? { href: landing, label: homeName } : null };
  const after = ordersOn && canAlert(alerts, store) ? alertAfter(alerts, { roleIds: roleRows.map((r) => r.id), admin: s.user.isSuperAdmin || roleRows.some((r) => r.isSystem), accepts: can(s, "sales_order.confirm") }) : null;
  const orderAlert: AlertConfig | null = after === null ? null : { after, ring: alerts.ring, sound: alerts.sound };
  const orderRules = {
    sym: s.business.currencySymbol, reasons: accept.reasons, askTime: accept.askTime, minutes: accept.minutes, walkInUnpaid: accept.walkInUnpaid,
    can: {
      accept: can(s, "sales_order.confirm"), reject: can(s, "pos.access") && (can(s, "sales_order.cancel") || can(s, "kitchen.cancel_sent")), refund: can(s, "ecommerce.refund"),
      kitchen: s.business.enabledModules?.kitchen ? can(s, "kitchen.kds.access") || can(s, "kitchen.confirm_from_counter") : can(s, "sales_order.confirm"), bill: can(s, "sales_order.create_invoice") && can(s, "sale.create"), give: can(s, "kitchen.orders.mark_served") || can(s, "sales_order.confirm"),
      payLater: can(s, "sales_order.create_invoice") && can(s, "sale.create") && can(s, "sale.credit_sale"), receive: can(s, "sale.add_payment"),
    },
  };
  return (
    <OrderRulesProvider value={orderRules}>
    <OrderAlertsProvider topics={orderTopics} alerts={after !== null}>
    <WhatsappUnreadProvider topic={wa?.[1] ?? null} initial={wa?.[0] ?? 0}>
    <CountryProvider country={businessCountry(s.business)} timeZone={s.business?.timeZone} tax={taxWords(s.business)} publicOrigin={await companyLinkOrigin(s.business?.id)}
      currency={s.business ? { currencyCode: s.business.currencyCode, currencySymbol: s.business.currencySymbol, currencyPlacement: s.business.currencyPlacement } : null}>
    <MessageTemplatesProvider edited={editedMessages(settings)} shop={s.business.name}>
    <AppShell orderAlert={orderAlert} phoneBill={can(s, "sale.create") && can(s, "pos.access")} nav={nav} quickNew={quickNew} business={s.business?.name ?? "Billing App"} location={loc?.name ?? "No location"} user={`${s.user.firstName} ${s.user.lastName ?? ""}`.trim()} roles={roleRows.map((r) => r.name).join(", ") || "—"} signOut={signOut} notice={planNotice(s.sub)} home={home}
      ai={can(s, "ai.connect") && !s.impersonatedBy && (!isDesktop() || desktopReachesWebsite())} clock={can(s, "hrm.attendance.clock") && !s.impersonatedBy} video={s.business.enabledModules?.video_evidence && can(s, "video_evidence.record") ? `${s.business.id}:${s.user.id}` : null} myHr={can(s, "hrm.self") && !s.impersonatedBy}>
      {s.impersonatedBy && (
        <div className="mb-2 flex flex-wrap items-center gap-x-3 gap-y-1 rounded-lg border border-[#c9d9f8] bg-brand-soft px-3 py-2 text-[13px] text-accent-2">
          <span><b>Super admin view</b> — you are signed in as {`${s.user.firstName} ${s.user.lastName ?? ""}`.trim()} ({s.user.username}) of {s.business.name}. Everything you do is done as this user.</span>
          <span className="text-ink-soft">Ends {fmtTime(s.impersonatedBy.until)}</span>
          {/* a plain link: the stop route is a route handler, not a page */}
          <a href={`/admin/impersonate/stop?b=${s.business.id}`} className="ml-auto rounded-md border border-[#c9d9f8] bg-white px-2.5 py-1 font-medium hover:bg-sel">Back to Super admin</a>
        </div>
      )}
      {hosts && <DesktopHosts business={bu?.uid ?? ""} name={s.business.name} hosts={hosts} />}
      {children}
      <NewVersionNotice />
      {!s.impersonatedBy && !isDesktop() && <PushAddress />}
    </AppShell>
    </MessageTemplatesProvider>
    </CountryProvider>
    </WhatsappUnreadProvider>
    </OrderAlertsProvider>
    </OrderRulesProvider>
  );
}
