import { dayStartNote, dayStartOf } from "@/lib/dates";
import { Fragment, Suspense } from "react";
import { RepairWidget } from "@/components/dashboard/widgets/RepairWidget";
import { UsedDevicesWidget } from "@/components/dashboard/widgets/UsedDevicesWidget";
import { RentalWidget } from "@/components/dashboard/widgets/RentalWidget";
import { HrWidget } from "@/components/dashboard/widgets/HrWidget";
import { LaneWidget } from "@/components/dashboard/widgets/LaneWidget";
import { MoneyOnTheWay } from "@/components/dashboard/MoneyOnTheWay";
import { ZatcaExpiryNotice } from "@/components/dashboard/ZatcaExpiryNotice";
import { taxWords } from "@/lib/tax-system";
import Link from "next/link";
import { redirect } from "next/navigation";
import { requireSession, can, type Session } from "@/lib/auth/session";
import { canOpen, landingPath } from "@/lib/auth/landing";
import { Button, Key, Keyed, KeyLine, PageHeader, Segmented, Select, StatsSkeleton, Toolbar } from "@/components/ui";
import { displayTimeZone, fmtDate } from "@/lib/format";
import { Icon } from "@/components/shell/icons";
import { homeKeys } from "@/lib/home-shortcuts";
import { StatementButton } from "@/components/money/StatementModal";
import { displayScreens } from "@/lib/services/screens";
import { reportLocations } from "@/lib/reports/sql";
import { RANGE_LABELS } from "@/lib/reports/range";
import { linker, type SPRec } from "@/lib/list-params";
import { DASH_RANGES, dashAccess, dashFilters } from "@/lib/services/dashboard";
import { KpiTiles, RevenueWidget, CreditWidget, DuesWidget, StockWidget, RecentWidget, TopWidget, SystemWidget, WidgetSkeleton } from "@/components/dashboard/widgets";

const CHIP = "group inline-flex h-9 shrink-0 items-center gap-2 whitespace-nowrap rounded-lg border border-line bg-white pl-1.5 pr-3 text-[13.5px] font-medium hover:border-accent";
const CHIP_ICON = "flex h-6 w-6 items-center justify-center rounded";
/** In the shop's time zone: the Worker's clock is UTC. */
const greeting = (tz?: string | null) => { const h = Number(new Intl.DateTimeFormat("en-GB", { hour: "numeric", hourCycle: "h23", timeZone: tz || displayTimeZone() }).format(new Date())); return h < 12 ? "Good morning" : h < 17 ? "Good afternoon" : "Good evening"; };

/** Display-screen shortcuts: each location's customer order-status screen and each kitchen station's display (open in a new tab for the TV / tablet). */
async function ScreenShortcuts({ session }: { session: Session }) {
  const locations = await displayScreens(session);
  if (!locations.length) return null;
  const many = locations.length > 1;
  const canKds = can(session, "kitchen.kds.access");
  const canQueue = can(session, "kitchen.queue_screen.access") || can(session, "kitchen.stations.manage");
  return (
    <>
      {locations.map((l) => (
        <Fragment key={l.id}>
          {canQueue && <a href={l.queuePath} target="_blank" rel="noopener" className={CHIP} title="Customer order status screen — opens in a new tab">
            <span className={`${CHIP_ICON} bg-slate-800 text-white group-hover:text-slate-800`}><Icon name="tv" className="h-4 w-4" /></span>Order status{many && ` · ${l.name}`}
          </a>}
          {canKds && l.stations.map((st) => (
            <a key={st.id} href={`/kds/${st.id}`} target="_blank" rel="noopener" className={CHIP} title={`${st.name} kitchen display${many ? ` · ${l.name}` : ""} — opens in a new tab`}>
              <span className={`${CHIP_ICON} text-[10px] font-bold uppercase text-white`} style={{ backgroundColor: st.color ?? "#e11d48" }}>{st.code ?? st.name.slice(0, 2)}</span>{st.name} display
              {st.open > 0 && <span className="rounded-full bg-accent px-1.5 text-[11px] font-semibold text-white">{st.open}</span>}
            </a>
          ))}
        </Fragment>
      ))}
      {can(session, "kitchen.stations.manage") && <Link href="/kitchen/screens" className="inline-flex h-9 shrink-0 items-center whitespace-nowrap px-2 text-[13.5px] font-medium text-accent hover:underline">All screens</Link>}
    </>
  );
}

export default async function Dashboard({ searchParams }: { searchParams: Promise<SPRec> }) {
  const s = await requireSession();
  if (!can(s, "dashboard.view")) redirect(await landingPath(s)); // e.g. a cutter → their KDS
  const sp = await searchParams;
  const f = dashFilters(s, sp);
  const a = dashAccess(s); // every widget = dashboard.widget.* AND the permission of the data behind it
  const locations = await reportLocations(s);
  const current = { range: f.range === "custom" ? null : f.range, from: f.range === "custom" ? f.from : null, to: f.range === "custom" ? f.to : null, locationId: f.locationId };
  const href = linker("/dashboard", current, { range: "month" });
  const key = `${f.from}|${f.to}|${f.locationId ?? ""}`; // re-suspend the widgets when the filters change
  const anyTile = a.kpis && Object.values(a.tiles).some(Boolean);
  // The business's own start keys (Settings › Home shortcuts), else the standard six; everything else is in the Actions panel.
  const keys = homeKeys(s.business?.settings, (x) => canOpen(s, x));
  // phones have no POS: New bill takes its place (lib/phone-sale.ts) — as the first, full-width key when selling comes first
  const phoneBill = can(s, "sale.create") && keys.some((x) => x.href === "/pos");
  const hasBill = keys.some((x) => x.href === "/sales/new");
  const phoneKey = (href: string) => !phoneBill ? undefined : href === "/pos" ? "hide" as const : href === "/sales/new" && keys[0]!.href === "/pos" ? "first" as const : undefined;
  const screens = can(s, "sales_order.view_all");
  const location = f.locationId ? locations.find((l) => l.id === f.locationId)?.name : null;
  const first = s.user.firstName?.trim() || s.user.username || "there";

  return (
    <div>
      <PageHeader phoneBar={false} title={`${greeting(s.business?.timeZone)}, ${first}`} subtitle={[`${fmtDate(new Date())}, ${location ?? s.business?.name}`, dayStartNote(dayStartOf(s.business))].filter(Boolean).join(" · ")} />
      {keys.length > 0 && (
        <nav aria-label="Start" className={`mb-3 grid gap-2 grid-cols-2 sm:grid-cols-3 ${keys.length === 5 || keys.length === 6 ? "xl:grid-cols-6" : "xl:grid-cols-4"}`}>
          {keys.map((x, i) => <Keyed key={x.href} k={String(i + 1)} label={x.label.toLowerCase()}><Key href={x.href} icon={<Icon name={x.icon} />} label={x.label} hint={x.desc} go={i === 0} n={i + 1} phone={phoneKey(x.href)} /></Keyed>)}
          {phoneBill && !hasBill && <div className="contents sm:hidden"><Key href="/sales/new" icon={<Icon name="invoice" />} label="New bill" hint="Make a bill" phone={keys[0]!.href === "/pos" ? "first" : undefined} /></div>}
        </nav>
      )}
      {keys.length > 0 && <KeyLine keys={[[`1–${keys.length}`, "the start keys above"]]} />}
      {(screens || ["contact.view_ledger", "account.view", "expense.view_all"].some((k) => can(s, k))) && (
        <nav aria-label="Screens and statements" className="-mx-1 mb-3 flex gap-2 overflow-x-auto px-1 pb-1 sm:flex-wrap sm:overflow-visible">
          {["contact.view_ledger", "account.view", "expense.view_all"].some((k) => can(s, k)) && (
            <StatementButton variant="chip" className={CHIP} sym={s.business?.currencySymbol}>
              <span className={`${CHIP_ICON} bg-brand-soft text-accent`}><Icon name="chart" className="h-4 w-4" /></span>Statement
            </StatementButton>
          )}
          {screens && <Suspense fallback={null}><ScreenShortcuts session={s} /></Suspense>}
        </nav>
      )}
      {(a.revenue || a.top || locations.length > 1) && (
        <Toolbar>
          {(a.revenue || a.top) && <div className="max-w-full overflow-x-auto whitespace-nowrap"><Segmented value={f.range} href={(v) => href({ range: v, from: null, to: null })} options={DASH_RANGES.map((k) => ({ value: k, label: RANGE_LABELS[k] }))} /></div>}
          {locations.length > 1 && (
            <form className="flex items-center gap-1.5">
              {f.range === "custom" ? (<><input type="hidden" name="from" value={f.from} /><input type="hidden" name="to" value={f.to} /></>) : <input type="hidden" name="range" value={f.range} />}
              <Select name="locationId" defaultValue={f.locationId ?? ""} className="!w-44" aria-label="Location">
                <option value="">All locations</option>
                {locations.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}
              </Select>
              <Button type="submit" variant="secondary">Apply</Button>
            </form>
          )}
        </Toolbar>
      )}

      {taxWords(s.business).zatca && can(s, "settings.business") && <Suspense fallback={null}><ZatcaExpiryNotice session={s} /></Suspense>}
      {can(s, "payment.create") && <Suspense fallback={null}><MoneyOnTheWay session={s} /></Suspense>}
      {anyTile && <Suspense key={`k${key}`} fallback={<StatsSkeleton n={4} />}><KpiTiles session={s} f={f} access={a} /></Suspense>}

      <div className="grid grid-cols-1 gap-3 lg:grid-cols-[minmax(0,1fr)_380px]">
        <div className="grid min-w-0 grid-cols-1 content-start gap-3">
          {a.revenue && <Suspense key={`r${key}`} fallback={<WidgetSkeleton h={300} />}><RevenueWidget session={s} f={f} /></Suspense>}
          {a.dues && <Suspense key={`d${key}`} fallback={<WidgetSkeleton />}><DuesWidget session={s} f={f} access={a} /></Suspense>}
          {a.recent && <Suspense key={`a${key}`} fallback={<WidgetSkeleton />}><RecentWidget session={s} f={f} /></Suspense>}
        </div>
        <div className="grid min-w-0 grid-cols-1 content-start gap-3">
          {/* shop-type modules (docs/25 M4): each tile shows only when its module is on and the user may see it */}
          {s.business?.enabledModules?.lanes && can(s, "lanes.dashboard_widget") && can(s, "lanes.view") && <Suspense fallback={<WidgetSkeleton h={140} />}><LaneWidget session={s} /></Suspense>}
          {s.business?.enabledModules?.repair && ["repair.view_all", "repair.view_own", "repair.view_assigned_only"].some((k) => can(s, k)) && <Suspense fallback={<WidgetSkeleton h={140} />}><RepairWidget session={s} /></Suspense>}
          {s.business?.enabledModules?.used_devices && can(s, "used_devices.view") && <Suspense fallback={<WidgetSkeleton h={140} />}><UsedDevicesWidget session={s} /></Suspense>}
          {s.business?.enabledModules?.rental && ["rental.view_all", "rental.view_own"].some((k) => can(s, k)) && <Suspense fallback={<WidgetSkeleton h={140} />}><RentalWidget session={s} /></Suspense>}
          {/* docs/32 §6: staff papers expiring, contracts ending, reminders due (hidden when there is nothing to do) */}
          {s.business?.enabledModules?.hrm && can(s, "hrm.view") && <Suspense fallback={null}><HrWidget session={s} /></Suspense>}
          {a.credit && <Suspense key={`c${key}`} fallback={<WidgetSkeleton />}><CreditWidget session={s} f={f} /></Suspense>}
          {a.top && <Suspense key={`t${key}`} fallback={<WidgetSkeleton />}><TopWidget session={s} f={f} /></Suspense>}
          {a.stock && <Suspense key={`s${key}`} fallback={<WidgetSkeleton />}><StockWidget session={s} f={f} /></Suspense>}
          {a.system && <Suspense key={`y${key}`} fallback={<WidgetSkeleton h={140} />}><SystemWidget session={s} f={f} /></Suspense>}
        </div>
      </div>
    </div>
  );
}
