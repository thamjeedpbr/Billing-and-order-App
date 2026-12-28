import Link from "next/link";
import { notFound } from "next/navigation";
import { can, requireSession } from "@/lib/auth/session";
import { listJobs, payState, repairScope, repairUsers } from "@/lib/services/repair";
import { lookupOne } from "@/lib/services/lookups";
import { AsyncSelect } from "@/components/ui/AsyncSelect";
import { repairLocations, repairPayOptions } from "@/lib/services/repair-options";
import { RepairCard, RepairRowMenu } from "@/components/repairs/RepairRowMenu";
import { chipsFor, REPAIR_WARRANTY_FILTERS, isOpenStatus, repairSettings, statusLabels } from "@/lib/services/repair-settings";
import { TechFilter } from "@/components/repairs/TechFilter";
import { Button, EmptyState, Input, LinkButton, LinkTabs, PageHeader, Pager, SearchBox, Select, Toolbar, Badge } from "@/components/ui";
import { Icon } from "@/components/shell/icons";
import type { SP } from "@/components/crud/SimpleCrudPage";
import { fmt } from "@/components/documents/money";
import { linker, str } from "@/lib/list-params";
import { RepairStatusPill, deviceName } from "@/components/repairs/status";
import { LiveRefresh } from "@/components/sales-orders/LiveRefresh";
import { repairChannels } from "@/lib/services/repair-live";
import { displayTimeZone, fmtDate } from "@/lib/format";

/**
 * Repair jobs (modules/repair.md §6). Tabs with counts: In shop · Waiting for parts · Ready · Overdue · Delivered ·
 * Cancelled. Search (F3): job no, batch no, IMEI, customer name or mobile. URL params: tab · q · page · tech · warranty ·
 * from / to (received, shop days) · due (1 = money still due) · pay (unpaid / part / paid) · problem · customer (contact id) · loc (location id) ·
 * resolved (yes / no). warranty = claims · active · ending · intake (1 = claims, old links).
 */
const TABS = [["open", "In shop"], ["waiting_parts", "Waiting for parts"], ["ready", "Ready"], ["overdue", "Overdue"], ["delivered", "Delivered"], ["cancelled", "Cancelled"], ["follow_up", "Follow up"]] as const;
const when = (v: string | null) => (v ? new Date(v).toLocaleString("en-IN", { day: "2-digit", month: "short", hour: "numeric", minute: "2-digit", timeZone: displayTimeZone() }) : "—");
const day = (v: string) => new Date(v).toLocaleDateString("en-IN", { day: "2-digit", month: "short", timeZone: displayTimeZone() });

export default async function RepairsPage({ searchParams }: { searchParams: SP }) {
  const session = await requireSession();
  if (repairScope(session) === "none") notFound();
  const sp = await searchParams;
  const tab = str(sp, "tab", "open"), q = str(sp, "q"), page = Math.max(1, Number(str(sp, "page", "1")) || 1);
  const scope = repairScope(session);
  const tech = scope === "assigned" ? "" : str(sp, "tech"), warrantyRaw = str(sp, "warranty"), warranty = warrantyRaw === "1" ? "claims" : REPAIR_WARRANTY_FILTERS.some((w) => w[0] === warrantyRaw) ? warrantyRaw : "";
  const resolved = ["yes", "no"].includes(str(sp, "resolved")) ? str(sp, "resolved") : "";
  const from = str(sp, "from"), to = str(sp, "to"), due = str(sp, "due") === "1", pay_ = ["unpaid", "part", "paid"].includes(str(sp, "pay")) ? str(sp, "pay") : "", problem = str(sp, "problem"), item = str(sp, "item"), customer = Number(str(sp, "customer")) || null, loc = Number(str(sp, "loc")) || null;
  const [list, users, channels, customerOpt, locations, pay] = await Promise.all([
    listJobs(session, { tab, q, page, tech, warranty: warranty || undefined, resolved: resolved || undefined, from, to, due, pay: pay_ || undefined, problem, item: item || undefined, contactId: customer, locationId: loc }),
    scope === "assigned" ? Promise.resolve([]) : repairUsers(session), repairChannels(session), lookupOne("repairCustomers", customer), repairLocations(session), repairPayOptions(session),
  ]);
  const extra = { from, to, due: due ? "1" : "", pay: pay_, problem, item, customer: customer ?? "", loc: loc ?? "", resolved };
  const link = linker("/repairs", { tab: list.tab, q, page, tech, warranty, ...extra }, { tab: "open", page: 1 });
  const filtered = Boolean(q || tech || warranty || from || to || due || pay_ || problem || item || customer || loc || resolved);
  const rowPerms = { advance: can(session, "repair.create"), changeStatus: can(session, "repair.change_status"), print: can(session, "repair.print"), update: can(session, "repair.update"), delete: can(session, "repair.delete"),
    collect: can(session, "sale.add_payment"), deliver: can(session, "repair.deliver"), share: can(session, "repair.share"), backdate: can(session, "repair.backdate"), photo: ["repair.create", "repair.update", "repair.change_status"].some((k) => can(session, k)) };
  const settings = repairSettings(session.business!.settings);
  const itemTypes = settings.itemTypes.filter((t) => t.on || t.key === item);
  const problems = [...new Set([...(item ? chipsFor(settings, item).problems : [...settings.problems, ...itemTypes.flatMap((t) => t.problems ?? [])]), ...(problem ? [problem] : [])])];
  const L = statusLabels(repairSettings(session.business!.settings));
  const sym = session.business!.currencySymbol;
  const menuRow = (r: (typeof list.rows)[number]) => ({ id: r.id, jobNo: r.jobNo, status: r.status, customer: r.customer, isInternal: r.isInternal, open: isOpenStatus(r.status), deletable: r.status === "received" && !Number(r.total) && !Number(r.paid),
    contactId: r.contactId, mobile: r.mobile, bill: r.billFinal && r.saleId && !r.isInternal ? { id: r.saleId, no: r.billNo, due: Number(r.due) } : null });
  return (
    <div>
      {/* a job changing at one of these locations re-renders this page (services/repair-live.ts) */}
      <LiveRefresh topics={channels} />
      <PageHeader title="Repair jobs" subtitle="Items in for repair — open one to add parts, mark it ready and deliver"
        actions={<>
          {can(session, "repair.board") && <LinkButton href="/repairs/board">Board</LinkButton>}
          {(can(session, "repair.report.all") || can(session, "repair.report.own")) && <LinkButton href="/reports?find=Repairs">Reports</LinkButton>}
          {can(session, "repair.settings") && <LinkButton href="/settings/repair">Settings</LinkButton>}
          {can(session, "repair.create") && <LinkButton href="/repairs/new" variant="primary" hotkey="F2" data-hotkey="new"><Icon name="plus" className="h-4 w-4" />New job</LinkButton>}
        </>} />
      <Toolbar>
        <form className="flex gap-1.5"><SearchBox defaultValue={q} placeholder="Job no, customer, mobile, reg. or serial no." className="w-96" hidden={{ tab: list.tab !== "open" ? list.tab : undefined, tech: tech || undefined, warranty: warranty || undefined, resolved: resolved || undefined, from: from || undefined, to: to || undefined, due: due ? "1" : undefined, problem: problem || undefined, item: item || undefined, customer: customer ? String(customer) : undefined, loc: loc ? String(loc) : undefined }} /></form>
        {scope !== "assigned" && <TechFilter aria-label="Technician" value={tech} users={users} baseHref={link({ tech: "", page: 1 })} />}
        <LinkButton href={link({ due: due ? "" : "1", page: 1 })} variant={due ? "primary" : "ghost"}>Payment due</LinkButton>
        {filtered && <LinkButton href={link({ q: "", tech: "", warranty: "", from: "", to: "", due: "", pay: "", problem: "", item: "", customer: "", loc: "", resolved: "", page: 1 })} variant="ghost">Clear</LinkButton>}
        {/* received between / problem / customer / shop: a plain GET form, so the filters live in the URL */}
        <form className="flex flex-wrap items-center gap-1.5">
          {list.tab !== "open" && <input type="hidden" name="tab" value={list.tab} />}
          {q && <input type="hidden" name="q" value={q} />}
          {tech && <input type="hidden" name="tech" value={tech} />}
          {due && <input type="hidden" name="due" value="1" />}
          <Input type="date" name="from" defaultValue={from} aria-label="Received from" className="!w-36" />
          <span className="text-[12.5px] text-ink-soft">to</span>
          <Input type="date" name="to" defaultValue={to} aria-label="Received to" className="!w-36" />
          <Select name="pay" defaultValue={pay_} aria-label="Payment" className="!w-32"><option value="">Paid or not</option><option value="unpaid">Not paid</option><option value="part">Part paid</option><option value="paid">Paid</option></Select>
          <Select name="warranty" defaultValue={warranty} aria-label="Warranty" className="!w-44"><option value="">Any warranty</option>{REPAIR_WARRANTY_FILTERS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</Select>
          <Select name="resolved" defaultValue={resolved} aria-label="Resolved" className="!w-36"><option value="">Resolved or not</option><option value="yes">Resolved</option><option value="no">Not resolved</option></Select>
          {itemTypes.length > 1 && <Select name="item" defaultValue={item} aria-label="Kind of item" className="!w-36"><option value="">Any item</option>{itemTypes.map((t) => <option key={t.key} value={t.key}>{t.icon} {t.label}</option>)}</Select>}
          <Select name="problem" defaultValue={problem} aria-label="Problem" className="!w-36"><option value="">Any problem</option>{problems.map((p) => <option key={p} value={p}>{p}</option>)}</Select>
          <AsyncSelect source="repairCustomers" name="customer" defaultValue={customerOpt} placeholder="Any customer" searchPlaceholder="Name or mobile" aria-label="Customer" className="!w-44" emptyText="No customer with jobs" />
          {locations.length > 1 && <Select name="loc" defaultValue={loc ?? ""} aria-label="Shop" className="!w-36"><option value="">Every shop</option>{locations.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}</Select>}
          <Button type="submit" variant="secondary">Filter</Button>
        </form>
        <LinkTabs label="Job status" value={list.tab} href={(v) => link({ tab: v, page: 1 })} tabs={TABS.map(([v, l]) => ({ value: v, label: `${l} (${list.counts[v] ?? 0})` }))} />
      </Toolbar>
      {!list.rows.length ? (
        <EmptyState title={q ? "No job matches" : "No jobs here"} hint={q ? "Try the job number, the item's number or the customer's mobile." : "Press F2 to take an item in."} />
      ) : (
        <>
        {/* phones: one card per job (components/repairs/RepairCard), the table from 640 px */}
        <ul className="flex flex-col gap-2.5 sm:hidden">
          {list.rows.map((r) => (
            <li key={r.id} data-card-href={`/repairs/${r.id}`}>
              <RepairCard r={{ ...menuRow(r), device: deviceName(r), imei: r.imei, batchNo: r.batchNo, problems: r.problems.join(", "), date: day(r.createdAt), promised: r.promisedAt ? when(r.promisedAt) : null, overdue: !!r.overdue, technician: r.technician,
                total: Number(r.total) ? fmt(r.total, sym) : null, due: Number(r.due) > 0.005 ? fmt(r.due, sym) : null, warranty: r.isWarranty ? (r.warrantyKind === "product" ? "Product warranty" : "Warranty") : null, resolved: r.isResolved, business: r.business, discount: Number(r.discount) > 0.005 ? fmt(r.discount, sym) : null, rating: r.rating, paid: payMark(r) }}
                perms={rowPerms} labels={L} sym={sym} methods={pay.methods} accounts={pay.accounts} />
            </li>
          ))}
        </ul>
        <div className="overflow-auto rounded-[10px] border border-line bg-white max-sm:mt-2.5 max-sm:border-0 max-sm:bg-transparent">
          <table className="dt max-sm:hidden">
            <thead><tr><th className="w-32">Job</th><th className="w-20">Date</th><th>Customer</th><th>Item</th><th>Problem</th><th className="w-32">Technician</th><th className="w-36">Status</th><th className="w-32">Promised</th><th className="w-28 num">Total</th><th className="w-28 num">Due</th><th className="w-[196px]" /></tr></thead>
            <tbody>
              {list.rows.map((r) => (
                <tr key={r.id}>
                  <td><Link href={`/repairs/${r.id}`} className="font-semibold text-accent hover:underline">{r.jobNo}</Link>{r.batchNo ? <div className="text-[11.5px] text-ink-soft" title="Handed in together">⧉ batch {r.batchNo}</div> : null}</td>
                  <td className="text-ink-soft">{day(r.createdAt)}</td>
                  <td><div className="font-medium">{r.customer}</div>{r.business && <div className="text-[12px] text-ink-soft">{r.business}</div>}<div className="text-[12px] text-ink-soft">{r.isInternal ? "Refurbish" : r.mobile && <a href={`tel:${r.mobile}`} className="hover:text-accent hover:underline" title="Call">{r.mobile}</a>}</div></td>
                  <td>{deviceName(r)}{r.imei ? <div className="font-mono text-[11.5px] text-ink-soft">{r.imei}</div> : null}</td>
                  <td className="text-[13px]">{r.problems.join(", ") || "—"} {r.isWarranty && <Badge tone="blue">{r.warrantyKind === "product" ? "Product warranty" : "Warranty"}</Badge>}{r.isResolved === false && <Badge tone="red">Not resolved</Badge>}{r.isResolved === true && <Badge tone="blue">✓ Resolved</Badge>}{r.rating && <> <span className="whitespace-nowrap text-[12px] font-semibold text-accent-2" title={`The customer gave ${r.rating} of 5`}>★ {r.rating}</span></>}</td>
                  <td>{r.technician ?? <span className="text-ink-soft">—</span>}</td>
                  <td><RepairStatusPill status={r.status} labels={L} />{r.status === "delivered" && r.warrantyUntil ? <div className="text-[11.5px] text-ink-soft">warranty till {fmtDate(r.warrantyUntil)}</div> : null}</td>
                  <td className={r.overdue ? "font-semibold text-stop" : "text-ink-soft"}>{when(r.promisedAt)}</td>
                  <td className="num">{Number(r.total) ? fmt(r.total, sym) : "—"}{Number(r.discount) > 0.005 && <div className="text-[11.5px] text-ink-soft">disc. {fmt(r.discount, sym)}</div>}</td>
                  <td className={`num ${Number(r.due) > 0.005 ? "font-semibold" : "text-ink-soft"}`}>{Number(r.due) > 0.005 ? fmt(r.due, sym) : "—"}<PayMark r={r} /></td>
                  <td><RepairRowMenu r={menuRow(r)}
                    perms={rowPerms} labels={L} sym={sym} methods={pay.methods} accounts={pay.accounts} /></td>
                </tr>
              ))}
            </tbody>
          </table>
          <Pager page={list.page} pages={list.pages} href={(p) => link({ page: p })} />
        </div></>
      )}
    </div>
  );
}

type Paid = { total: string; due: string; paid: string; refunded: string; isInternal: boolean };
/** Paid / part paid / refunded at a glance; nothing for a job without money yet, or simply due. */
function payMark(r: Paid) {
  if (r.isInternal) return null;
  const s = payState(r);
  return s.key === "none" || s.key === "due" ? null : { label: s.label, warn: s.key !== "paid" && s.key !== "part_paid", part: s.key === "part_paid" };
}
/** The same under the Due amount on the table. */
function PayMark({ r }: { r: Paid }) {
  const m = payMark(r);
  return m && <div className={`text-[11.5px] font-semibold ${m.warn ? "text-stop" : m.part ? "text-ink-soft" : "text-accent-2"}`}>{m.label}</div>;
}
