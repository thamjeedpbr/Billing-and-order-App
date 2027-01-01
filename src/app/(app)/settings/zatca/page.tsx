import { Suspense } from "react";
import { pcLabel, zatcaDocLabel, zatcaPdfReady } from "@/lib/zatca/labels";
import { notFound } from "next/navigation";
import { requirePermission, type Session } from "@/lib/auth/session";
import Link from "next/link";
import { Badge, Button, EmptyState, Input, LinkButton, LinkTabs, PageHeader, SearchBox, Select, SidePanel, StatsSkeleton, TableSkeleton, Toolbar } from "@/components/ui";
import { taxWords } from "@/lib/tax-system";
import { linker, num, str, type SPRec } from "@/lib/list-params";
import { fmtDateTime } from "@/lib/format";
import { AppError } from "@/lib/errors";
import { RANGE_LABELS, resolveRange } from "@/lib/reports/range";
import { sellerAddressFor, sellerProblems, zatcaOverview, zatcaSettings, zatcaTestSigned } from "@/lib/services/zatca";
import { billRowView, BILL_TABS, cleanBillFilter, listZatcaBills, zatcaBillDetail, zatcaAlerts, zatcaBillCounts, zatcaDevices, zatcaProblems, zatcaStats, type BillFilter, type BillTab } from "@/lib/services/zatca-monitor";
import { ZatcaSettingsForm } from "./ZatcaSettingsForm";
import { ZatcaMonitor } from "./ZatcaMonitor";
import { ZatcaGuide } from "./ZatcaGuide";
import { ResignButton, SendNowButton, StatusPill, ZatcaBills } from "./ZatcaBills";
import { zatcaBillsPage } from "./actions";
import { EinvoicePdfButton } from "@/components/sales/EinvoicePdf";
import { ArchiveButton } from "./ArchiveDialog";
import { SendScheduleCard } from "@/components/einv/SendScheduleCard";
import { sendScheduleOf } from "@/lib/einv/send-schedule";
import { zatcaDeadline, zatcaDeviceLinks, zatcaQueueHealth, zatcaTrend } from "@/lib/services/zatca-watch";

const TABS = ["monitor", "bills", "devices", "seller", "guide"] as const;
type Tab = (typeof TABS)[number];
const TAB_LABEL: Record<Tab, string> = { monitor: "Monitor", bills: "Bills", devices: "Devices & setup", seller: "Seller details", guide: "Guide" };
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
      <PageHeader title="ZATCA e-invoicing" subtitle="Phase 1 QR on every bill · Phase 2 reports B2C, clears B2B"
        tabs={<LinkTabs label="ZATCA" value={tab} href={(v) => (v === "monitor" ? "/settings/zatca" : `/settings/zatca?tab=${v}`)} tabs={TABS.map((t) => ({ value: t, label: TAB_LABEL[t] }))} />} />
      {tab === "monitor" && <MonitorTab session={session} sp={sp} />}
      {tab === "bills" && <BillsTab session={session} sp={sp} />}
      {(tab === "devices" || tab === "seller") && <SetupTab session={session} section={tab} />}
      {tab === "guide" && <GuideTab session={session} />}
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
        <span className="text-[12.5px] text-ink-soft max-sm:hidden">Period:</span>
        {PERIODS.map((p) => <LinkButton key={p} href={p === "today" ? "/settings/zatca" : `/settings/zatca?range=${p}`} variant={r.range === p ? "primary" : "ghost"} className="!h-7 !px-2 !text-[12.5px]">{RANGE_LABELS[p]}</LinkButton>)}
        <form className="flex items-center gap-1 max-sm:hidden" action="/settings/zatca">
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
  const [stats, devices, problems, deadline, trend, links, queue] = await Promise.all([zatcaStats(businessId, range, tz), zatcaDevices(businessId, range, tz), zatcaProblems(businessId, range, tz),
    zatcaDeadline(businessId), zatcaTrend(businessId, range, tz), zatcaDeviceLinks(businessId), zatcaQueueHealth(businessId)]);
  const alerts = await zatcaAlerts(businessId, settings, devices, queue);
  return (
    <ZatcaMonitor alerts={alerts} stats={{ ...stats, ...deadline }} problems={problems} rangeLabel={label} allTime={!range.from && !range.to} trend={trend}
      queue={{ ...queue, lastTick: iso(queue.lastTick), nextAt: iso(queue.nextAt) }}
      devices={devices.map((d) => ({
        id: d.id, shop: d.shop, env: d.env, status: d.status, common_name: d.common_name, serial_number: d.serial_number, icv: d.icv, certExpiresAt: iso(d.cert_expires_at), certDays: d.certDays,
        in_range: d.in_range, waiting: d.waiting, rejected: d.rejected, warnings: d.warnings, last_doc_no: d.last_doc_no, lastBillAt: iso(d.last_bill_at), lastOkAt: iso(d.last_ok_at),
        downSince: iso(d.down_since), down_http: d.down_http, down_msg: d.down_msg, health: d.health, pc: pcLabel(d.node, d.node_name), copiedAt: iso(d.copied_at),
        sends24: links.get(d.id)?.sends24 ?? 0, ok24: links.get(d.id)?.ok24 ?? 0, avgMs: links.get(d.id)?.avg_ms ?? links.get(d.id)?.avg_ms7 ?? null,
      }))} />
  );
}

async function BillsTab({ session, sp }: { session: Session; sp: SPRec }) {
  const b = session.business!;
  const tz = b.timeZone || "Asia/Riyadh";
  const f = cleanBillFilter(sp);
  const bill = num(sp, "bill");
  const cur = { tab: "bills", status: f.status, q: f.q, from: f.from, to: f.to, loc: f.loc, unit: f.unit, kind: f.kind, type: f.type, node: f.node };
  const link = linker("/settings/zatca", cur, { status: "all" });
  const [counts, view] = await Promise.all([zatcaBillCounts(b.id, tz, f), zatcaOverview(b.id)]);
  const exportHref = linker("/settings/zatca/export", { ...cur, tab: null }, { status: "all" })();
  const filtered = !!(f.from || f.to || f.loc || f.unit || f.kind || f.type || f.node);
  // docs/36 §9: on the website, the PCs' devices too — each named with its PC
  const devices = [...view.units, ...view.pcUnits].map((u) => ({ id: u.id, name: [u.commonName, u.shop, pcLabel(u.node, u.nodeName)].filter(Boolean).join(" · ") }));
  const pcs = [...new Map(view.pcUnits.map((u) => [u.node!, pcLabel(u.node, u.nodeName)!])).entries()];
  return (
    <>
      <Toolbar>
        <form className="flex items-center gap-2" action="/settings/zatca"><SearchBox defaultValue={f.q} placeholder="Bill no, customer or UUID" className="w-72" hidden={{ tab: "bills", status: f.status !== "all" ? f.status : undefined }} /></form>
        <div className="max-w-full overflow-x-auto [&_a]:whitespace-nowrap">
          <LinkTabs label="ZATCA status" value={f.status} href={(v) => link({ status: v })} tabs={BILL_TABS.map((t) => ({ value: t, label: BILL_LABEL[t], count: t === "all" ? undefined : counts[t] }))} />
        </div>
        <LinkButton href={exportHref} variant="ghost">Export CSV</LinkButton>
        <ArchiveButton shops={view.shops.map((l) => ({ id: l.id, name: l.name }))} units={devices} from={f.from} to={f.to} />
      </Toolbar>
      <details className="mb-2 rounded-md border border-line bg-white px-3 py-1.5 text-[12.5px]" open={filtered}>
        <summary className="cursor-pointer select-none font-semibold text-ink-soft">Filters</summary>
        <form className="mt-2 flex flex-wrap items-end gap-2" action="/settings/zatca">
          <input type="hidden" name="tab" value="bills" />
          {f.status !== "all" && <input type="hidden" name="status" value={f.status} />}{f.q && <input type="hidden" name="q" value={f.q} />}
          <label className="flex flex-col gap-0.5"><span className="text-[11px] text-ink-soft">Bill date from</span><Input type="date" name="from" defaultValue={f.from} className="w-36" /></label>
          <label className="flex flex-col gap-0.5"><span className="text-[11px] text-ink-soft">to</span><Input type="date" name="to" defaultValue={f.to} className="w-36" /></label>
          {view.shops.length > 1 && <label className="flex flex-col gap-0.5"><span className="text-[11px] text-ink-soft">Shop</span><Select name="loc" defaultValue={f.loc ?? ""} className="w-36"><option value="">All</option>{view.shops.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}</Select></label>}
          {pcs.length > 0 && <label className="flex flex-col gap-0.5"><span className="text-[11px] text-ink-soft">Signed on</span><Select name="node" defaultValue={f.node ?? ""} className="w-44"><option value="">Everywhere</option><option value="here">This website</option>{pcs.map(([code, name]) => <option key={code} value={code}>{name}</option>)}</Select></label>}
          {devices.length > 1 && <label className="flex flex-col gap-0.5"><span className="text-[11px] text-ink-soft">Device</span><Select name="unit" defaultValue={f.unit ?? ""} className="w-48"><option value="">All</option>{devices.map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}</Select></label>}
          <label className="flex flex-col gap-0.5"><span className="text-[11px] text-ink-soft">Kind</span><Select name="kind" defaultValue={f.kind} className="w-32"><option value="">B2B and B2C</option><option value="standard">B2B (standard)</option><option value="simplified">B2C (simplified)</option></Select></label>
          <label className="flex flex-col gap-0.5"><span className="text-[11px] text-ink-soft">Document</span><Select name="type" defaultValue={f.type} className="w-32"><option value="">All</option><option value="invoice">Invoices</option><option value="credit">Credit notes</option><option value="debit">Debit notes</option><option value="advance">Advance invoices</option></Select></label>
          <Button type="submit" variant="secondary">Apply</Button>
          {filtered && <LinkButton href={linker("/settings/zatca", { tab: "bills", status: f.status, q: f.q }, { status: "all" })()} variant="ghost">Clear</LinkButton>}
        </form>
      </details>
      <Suspense key={JSON.stringify(f)} fallback={<TableSkeleton cols={9} />}><BillsGrid businessId={b.id} tz={tz} f={f} sym={b.currencySymbol || b.currencyCode || ""} detailHref={link({ bill: "__ID__" })} /></Suspense>
      {bill && <Suspense key={bill} fallback={null}><BillPanel businessId={b.id} tz={tz} id={bill} closeHref={link()} /></Suspense>}
    </>
  );
}

async function BillsGrid({ businessId, tz, f, sym, detailHref }: { businessId: number; tz: string; f: BillFilter; sym: string; detailHref: string }) {
  const list = await listZatcaBills(businessId, tz, f, 1);
  return <ZatcaBills sym={sym} detailHref={detailHref} initial={{ ...list, rows: list.rows.map(billRowView) }} loadMore={zatcaBillsPage.bind(null, { ...f })}
    empty={<EmptyState title={f.q || f.status !== "all" ? "Nothing matches" : "No signed bills yet"} hint={f.status === "not_signed" ? "Every bill that should be signed is signed." : "Bills signed with ZATCA show here."} />} />;
}

const BTN = "inline-flex h-[34px] items-center rounded-lg border border-line px-3 text-[13px] hover:bg-zebra";

/** One bill's ZATCA details in the side panel (`?bill=<document id>`; docs/mockups/zatca-monitor.html, Bills). */
async function BillPanel({ businessId, tz, id, closeHref }: { businessId: number; tz: string; id: number; closeHref: string }) {
  const d = await zatcaBillDetail(businessId, id).catch((e) => { if (e instanceof AppError) return null; throw e; });
  if (!d) return <SidePanel title="Bill not found" closeHref={closeHref}><p className="text-[13px] text-ink-soft">This bill is not signed for ZATCA.</p></SidePanel>;
  const kind = `${d.kind === "standard" ? "B2B" : "B2C"} ${zatcaDocLabel(d.docType)}`;
  const row = (k: string, v: React.ReactNode, mono = false) => <><dt className="text-ink-soft">{k}</dt><dd className={mono ? "break-all font-mono text-[11.5px]" : ""}>{v}</dd></>;
  return (
    <SidePanel title={d.docNo ?? `Bill ${d.documentId}`} subtitle={kind} closeHref={closeHref}>
      <div className="flex flex-col gap-3 text-[13px]">
        <div className="flex flex-wrap items-center gap-2"><StatusPill r={{ status: d.status, kind: d.kind, has_cleared: d.hasCleared, attempts: d.attempts, signed_at: iso(d.createdAt) }} />
          {d.status === "rejected" && <b className="text-stop">Not a valid tax invoice</b>}</div>
        {d.kind === "standard" && !d.hasCleared && d.status !== "rejected" && <p className="rounded bg-brand-soft px-2.5 py-1.5 text-[12.5px]">Standard (B2B): don&apos;t hand it to the buyer until ZATCA clears it.</p>}
        <dl className="grid grid-cols-[110px_1fr] gap-x-3 gap-y-1 text-[12.5px]">
          {row("Device", `${d.unit} · counter #${d.icv}${d.env !== "production" ? ` · ${d.env} (test)` : ""}`)}
          {d.node && row("Signed on", <b className="text-brand">{pcLabel(d.node, d.nodeName)}</b>)}
          {row("Signed", fmtDateTime(d.createdAt, tz))}
          {row("Sent", d.submittedAt ? `${fmtDateTime(d.submittedAt, tz)} · ${d.attempts} tr${d.attempts === 1 ? "y" : "ies"}${d.http ? ` · HTTP ${d.http}` : ""}` : "not yet")}
          {row("UUID", d.uuid, true)}
          {row("Invoice hash", d.hash, true)}
          {row("Previous hash", d.pih, true)}
        </dl>
        {d.messages.length === 0 && <p className="text-ink-soft">ZATCA had nothing to add.</p>}
        {d.messages.map((m, i) => (
          <div key={i} className={`rounded border-l-[3px] px-2.5 py-1.5 ${m.level === "error" ? "border-stop bg-stop-soft" : "border-brand bg-brand-soft"}`}>
            <b>{m.code}</b> <span className="text-ink-soft">({m.level})</span><div className="text-[12.5px]">{m.message}</div>
            {m.hint && <div className="mt-1 text-[12.5px]"><b>What to do:</b> {m.hint}</div>}
          </div>
        ))}
        {d.node && (d.status === "pending" || d.status === "error") && <p className="rounded bg-brand-soft px-2.5 py-1.5 text-[12.5px]">Signed on {pcLabel(d.node, d.nodeName)}. That PC sends it when it is online; if it still waits an hour after it was due, this website sends the same signed bill with that PC&apos;s login. <b>Send now</b> sends it from here straight away.</p>}
        {d.node && d.status === "rejected" && <p className="rounded bg-zebra px-2.5 py-1.5 text-[12.5px]">Signed on {pcLabel(d.node, d.nodeName)}: fix the cause, then <b>Fix and sign again</b> on that PC — only the PC that signed a bill can sign it again.</p>}
        {d.status === "rejected" && !d.node && <p className="rounded bg-zebra px-2.5 py-1.5 text-[12.5px]">A rejected invoice was never valid, so no credit note is needed: fix the cause (often the customer&apos;s details or Seller details), then <b>Fix and sign again</b> — it checks the details first, signs the same bill as a new entry in the device&apos;s chain and sends it. The rejected version stays in the history below.</p>}
        <div className="flex flex-wrap gap-2">
          {(d.status === "pending" || d.status === "error") && <SendNowButton documentId={d.documentId} />}
          {d.status === "rejected" && !d.node && <ResignButton documentId={d.documentId} />}
          {d.status === "rejected" && d.contactId && <Link href={`/contacts/${d.contactId}/edit`} className={BTN} target="_blank">Edit customer</Link>}
          <Link href={d.saleHref} className={BTN}>Open the bill</Link>
          {zatcaPdfReady(d) && <EinvoicePdfButton id={d.documentId} ready className={BTN} />}
          <a href={`/api/zatca/${d.documentId}?v=own`} className={BTN}>XML sent</a>
          {d.hasCleared && <a href={`/api/zatca/${d.documentId}`} className={BTN}>Cleared XML</a>}
        </div>
        {d.history.length > 0 && <div>
          <b className="text-[12.5px]">History</b>
          <table className="mt-1 w-full text-[12px]"><thead><tr className="text-left text-ink-soft"><th className="py-1 pr-2 font-medium">When</th><th className="py-1 pr-2 font-medium">What</th><th className="py-1 font-medium">ZATCA said</th></tr></thead>
            <tbody>{d.history.map((h, i) => <tr key={i} className="border-t border-rule-soft align-top"><td className="whitespace-nowrap py-1 pr-2">{fmtDateTime(h.at, tz)}</td><td className="py-1 pr-2">{h.what}</td>
              <td className="py-1">{h.http != null && <Badge tone={h.http === 200 || h.http === 202 || h.http === 409 ? "blue" : "red"}>{h.http || "—"}</Badge>} {h.said}</td></tr>)}</tbody></table>
        </div>}
      </div>
    </SidePanel>
  );
}

async function SetupTab({ session, section }: { session: Session; section: "devices" | "seller" }) {
  const b = session.business!;
  const z = zatcaSettings(b.settings);
  const [view, testSigned] = await Promise.all([zatcaOverview(b.id), zatcaTestSigned(b.id)]);
  const seller = { name: b.name, taxNumber1: b.taxNumber1 ?? null };
  // what is still missing before a unit can be set up: for the whole business ("") and for each shop (its own address, else the business's)
  const problemsFor: Record<string, string[]> = { "": sellerProblems(seller, z) };
  for (const l of view.shops) problemsFor[String(l.id)] = sellerProblems(seller, z, sellerAddressFor(z, l.address));
  return (
    <ZatcaSettingsForm section={section} settings={z} aside={<SendScheduleCard kind="zatca" schedule={sendScheduleOf(b.settings, "zatca")} />} problemsFor={problemsFor} vatNumber={b.taxNumber1 ?? ""} businessName={b.name} currency={b.currencyCode || "SAR"}
      overview={{ units: view.units.map((u) => ({ ...u, certExpiresAt: iso(u.certExpiresAt) })), shops: view.shops, testSigned,
        pcUnits: view.pcUnits.map((u) => ({ id: u.id, shop: u.shop, env: u.env, status: u.status, commonName: u.commonName, icv: u.icv, certExpiresAt: iso(u.certExpiresAt), pc: pcLabel(u.node, u.nodeName)!, copiedAt: iso(u.updatedAt) })) }} />
  );
}

async function GuideTab({ session }: { session: Session }) {
  const b = session.business!;
  const z = zatcaSettings(b.settings);
  const view = await zatcaOverview(b.id);
  return <ZatcaGuide sellerMissing={sellerProblems({ name: b.name, taxNumber1: b.taxNumber1 ?? null }, z)} phase2={!!z.phase2}
    units={view.units.map((u) => ({ env: u.env, status: u.status, shop: u.shop, commonName: u.commonName }))} />;
}
