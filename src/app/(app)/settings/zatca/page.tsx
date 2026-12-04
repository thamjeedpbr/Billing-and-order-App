import { Suspense } from "react";
import { notFound } from "next/navigation";
import { requirePermission, type Session } from "@/lib/auth/session";
import { Button, EmptyState, Input, LinkButton, LinkTabs, PageHeader, SearchBox, Select, StatsSkeleton, TableSkeleton, Toolbar } from "@/components/ui";
import { taxWords } from "@/lib/tax-system";
import { linker, str, type SPRec } from "@/lib/list-params";
import { RANGE_LABELS, resolveRange } from "@/lib/reports/range";
import { sellerAddressFor, sellerProblems, zatcaOverview, zatcaSettings } from "@/lib/services/zatca";
import { billRowView, BILL_TABS, cleanBillFilter, listZatcaBills, zatcaAlerts, zatcaBillCounts, zatcaDevices, zatcaProblems, zatcaStats, type BillFilter, type BillTab } from "@/lib/services/zatca-monitor";
import { ZatcaSettingsForm } from "./ZatcaSettingsForm";
import { ZatcaMonitor } from "./ZatcaMonitor";
import { ZatcaBills } from "./ZatcaBills";
import { zatcaBillsPage } from "./actions";

const TABS = ["monitor", "bills", "devices", "seller"] as const;
type Tab = (typeof TABS)[number];
const TAB_LABEL: Record<Tab, string> = { monitor: "Monitor", bills: "Bills", devices: "Devices & setup", seller: "Seller details" };
const BILL_LABEL: Record<BillTab, string> = { all: "All", waiting: "Waiting", accepted: "Accepted", warning: "Warnings", rejected: "Rejected", b2b_waiting: "B2B not cleared", not_signed: "Not signed" };
const PERIODS = ["today", "yesterday", "week", "this_month", "month", "all"] as const;
const iso = (d: Date | string | null) => (d == null ? null : new Date(d).toISOString());

/** Settings › ZATCA e-invoicing — Saudi Arabia only (docs/modules/tax-and-invoice-templates.md §ZATCA; docs/mockups/zatca-monitor.html). */
export default async function ZatcaSettingsPage({ searchParams }: { searchParams: Promise<SPRec> }) {
  const session = await requirePermission("settings.business");
  const b = session.business!;
  if (!taxWords(b).zatca) notFound();
  const sp = await searchParams;
  const tab: Tab = (TABS as readonly string[]).includes(str(sp, "tab")) ? (str(sp, "tab") as Tab) : "monitor";
  return (
    <div>
      <PageHeader title="ZATCA e-invoicing" subtitle="Saudi Arabia — Phase 1 QR on every bill; Phase 2 signs each bill and reports (B2C) or clears (B2B) it with ZATCA."
        tabs={<LinkTabs label="ZATCA" value={tab} href={(v) => (v === "monitor" ? "/settings/zatca" : `/settings/zatca?tab=${v}`)} tabs={TABS.map((t) => ({ value: t, label: TAB_LABEL[t] }))} />} />
      {tab === "monitor" && <MonitorTab session={session} sp={sp} />}
      {tab === "bills" && <BillsTab session={session} sp={sp} />}
      {(tab === "devices" || tab === "seller") && <SetupTab session={session} section={tab} />}
    </div>
  );
}

async function MonitorTab({ session, sp }: { session: Session; sp: SPRec }) {
  const b = session.business!;
  const tz = b.timeZone || "Asia/Riyadh";
  const r = resolveRange(sp, tz, b.fyStartMonth ?? 1, "today");
  const label = r.range === "custom" ? `${r.from || "…"} → ${r.to || "…"}` : RANGE_LABELS[r.range as keyof typeof RANGE_LABELS];
  return (
    <>
      <Toolbar>
        <span className="text-[12.5px] text-ink-soft">Period:</span>
        {PERIODS.map((p) => <LinkButton key={p} href={p === "today" ? "/settings/zatca" : `/settings/zatca?range=${p}`} variant={r.range === p ? "primary" : "ghost"} className="!h-7 !px-2 !text-[12.5px]">{RANGE_LABELS[p]}</LinkButton>)}
        <form className="flex items-center gap-1" action="/settings/zatca">
          <Input type="date" name="from" defaultValue={r.range === "custom" ? r.from : ""} className="w-36" />
          <Input type="date" name="to" defaultValue={r.range === "custom" ? r.to : ""} className="w-36" />
          <Button type="submit" variant="secondary">Show</Button>
        </form>
      </Toolbar>
      <Suspense key={`${r.from}|${r.to}`} fallback={<><StatsSkeleton n={6} /><TableSkeleton cols={8} rows={3} /></>}>
        <Monitor businessId={b.id} settings={b.settings} range={{ from: r.from, to: r.to }} tz={tz} label={label} />
      </Suspense>
    </>
  );
}

async function Monitor({ businessId, settings, range, tz, label }: { businessId: number; settings: unknown; range: { from: string; to: string }; tz: string; label: string }) {
  const [stats, devices, problems] = await Promise.all([zatcaStats(businessId, range, tz), zatcaDevices(businessId, range, tz), zatcaProblems(businessId, range, tz)]);
  const alerts = await zatcaAlerts(businessId, settings, devices);
  return (
    <ZatcaMonitor alerts={alerts} stats={stats} problems={problems} rangeLabel={label}
      devices={devices.map((d) => ({
        id: d.id, shop: d.shop, env: d.env, status: d.status, common_name: d.common_name, serial_number: d.serial_number, icv: d.icv, certExpiresAt: iso(d.cert_expires_at), certDays: d.certDays,
        in_range: d.in_range, waiting: d.waiting, rejected: d.rejected, warnings: d.warnings, last_doc_no: d.last_doc_no, lastBillAt: iso(d.last_bill_at), lastOkAt: iso(d.last_ok_at),
        downSince: iso(d.down_since), down_http: d.down_http, down_msg: d.down_msg, health: d.health,
      }))} />
  );
}

async function BillsTab({ session, sp }: { session: Session; sp: SPRec }) {
  const b = session.business!;
  const tz = b.timeZone || "Asia/Riyadh";
  const f = cleanBillFilter(sp);
  const cur = { tab: "bills", status: f.status, q: f.q, from: f.from, to: f.to, loc: f.loc, unit: f.unit, kind: f.kind, type: f.type };
  const link = linker("/settings/zatca", cur, { status: "all" });
  const [counts, view] = await Promise.all([zatcaBillCounts(b.id, tz, f), zatcaOverview(b.id)]);
  const exportHref = linker("/settings/zatca/export", { ...cur, tab: null }, { status: "all" })();
  const filtered = !!(f.from || f.to || f.loc || f.unit || f.kind || f.type);
  return (
    <>
      <Toolbar>
        <form className="flex items-center gap-2" action="/settings/zatca"><SearchBox defaultValue={f.q} placeholder="Bill no, customer or UUID" className="w-72" hidden={{ tab: "bills", status: f.status !== "all" ? f.status : undefined }} /></form>
        <div className="max-w-full overflow-x-auto [&_a]:whitespace-nowrap">
          <LinkTabs label="ZATCA status" value={f.status} href={(v) => link({ status: v })} tabs={BILL_TABS.map((t) => ({ value: t, label: BILL_LABEL[t], count: t === "all" ? undefined : counts[t] }))} />
        </div>
        <LinkButton href={exportHref} variant="ghost">Export CSV</LinkButton>
      </Toolbar>
      <details className="mb-2 rounded-md border border-line bg-white px-3 py-1.5 text-[12.5px]" open={filtered}>
        <summary className="cursor-pointer select-none font-semibold text-ink-soft">Filters</summary>
        <form className="mt-2 flex flex-wrap items-end gap-2" action="/settings/zatca">
          <input type="hidden" name="tab" value="bills" />
          {f.status !== "all" && <input type="hidden" name="status" value={f.status} />}{f.q && <input type="hidden" name="q" value={f.q} />}
          <label className="flex flex-col gap-0.5"><span className="text-[11px] text-ink-soft">Bill date from</span><Input type="date" name="from" defaultValue={f.from} className="w-36" /></label>
          <label className="flex flex-col gap-0.5"><span className="text-[11px] text-ink-soft">to</span><Input type="date" name="to" defaultValue={f.to} className="w-36" /></label>
          {view.shops.length > 1 && <label className="flex flex-col gap-0.5"><span className="text-[11px] text-ink-soft">Shop</span><Select name="loc" defaultValue={f.loc ?? ""} className="w-36"><option value="">All</option>{view.shops.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}</Select></label>}
          {view.units.length > 1 && <label className="flex flex-col gap-0.5"><span className="text-[11px] text-ink-soft">Device</span><Select name="unit" defaultValue={f.unit ?? ""} className="w-40"><option value="">All</option>{view.units.map((u) => <option key={u.id} value={u.id}>{u.commonName}{u.shop ? ` · ${u.shop}` : ""}</option>)}</Select></label>}
          <label className="flex flex-col gap-0.5"><span className="text-[11px] text-ink-soft">Kind</span><Select name="kind" defaultValue={f.kind} className="w-32"><option value="">B2B and B2C</option><option value="standard">B2B (standard)</option><option value="simplified">B2C (simplified)</option></Select></label>
          <label className="flex flex-col gap-0.5"><span className="text-[11px] text-ink-soft">Document</span><Select name="type" defaultValue={f.type} className="w-32"><option value="">All</option><option value="invoice">Invoices</option><option value="credit">Credit notes</option></Select></label>
          <Button type="submit" variant="secondary">Apply</Button>
          {filtered && <LinkButton href={linker("/settings/zatca", { tab: "bills", status: f.status, q: f.q }, { status: "all" })()} variant="ghost">Clear</LinkButton>}
        </form>
      </details>
      <Suspense key={JSON.stringify(f)} fallback={<TableSkeleton cols={9} />}><BillsGrid businessId={b.id} tz={tz} f={f} sym={b.currencySymbol || b.currencyCode || ""} /></Suspense>
    </>
  );
}

async function BillsGrid({ businessId, tz, f, sym }: { businessId: number; tz: string; f: BillFilter; sym: string }) {
  const list = await listZatcaBills(businessId, tz, f, 1);
  return <ZatcaBills sym={sym} initial={{ ...list, rows: list.rows.map(billRowView) }} loadMore={zatcaBillsPage.bind(null, { ...f })}
    empty={<EmptyState title={f.q || f.status !== "all" ? "Nothing matches" : "No signed bills yet"} hint={f.status === "not_signed" ? "Every bill that should be signed is signed." : "Bills signed with ZATCA show here."} />} />;
}

async function SetupTab({ session, section }: { session: Session; section: "devices" | "seller" }) {
  const b = session.business!;
  const z = zatcaSettings(b.settings);
  const view = await zatcaOverview(b.id);
  const seller = { name: b.name, taxNumber1: b.taxNumber1 ?? null };
  // what is still missing before a unit can be set up: for the whole business ("") and for each shop (its own address, else the business's)
  const problemsFor: Record<string, string[]> = { "": sellerProblems(seller, z) };
  for (const l of view.shops) problemsFor[String(l.id)] = sellerProblems(seller, z, sellerAddressFor(z, l.address));
  return (
    <ZatcaSettingsForm section={section} settings={z} problemsFor={problemsFor} vatNumber={b.taxNumber1 ?? ""}
      overview={{ units: view.units.map((u) => ({ ...u, certExpiresAt: iso(u.certExpiresAt) })), shops: view.shops }} />
  );
}
