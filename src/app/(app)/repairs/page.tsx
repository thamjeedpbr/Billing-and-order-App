import { getDb } from "@/lib/db/client";
import { issueNames } from "@/lib/services/repair-prices";
import Link from "next/link";
import { notFound } from "next/navigation";
import { can, requireSession } from "@/lib/auth/session";
import { listJobs, payState, repairScope, repairUsers } from "@/lib/services/repair";
import { lookupOne } from "@/lib/services/lookups";
import { AsyncSelect } from "@/components/ui/AsyncSelect";
import { repairLocations, repairPayOptions } from "@/lib/services/repair-options";
import { RepairCard, RepairRowMenu } from "@/components/repairs/RepairRowMenu";
import { chipsFor, REPAIR_WARRANTY_FILTERS, isOpenStatus, repairSettings, statusLabels } from "@/lib/services/repair-settings";
import { TransferList, TransferTick } from "@/components/repairs/RepairTransfer";
import { transferBranches } from "@/lib/services/repair-transfer";
import { TechFilter } from "@/components/repairs/TechFilter";
import { RepairScan } from "@/components/repairs/RepairScan";
import { Button, EmptyState, Input, LinkButton, PageHeader, Pager, SearchBox, Segmented, Select, Toolbar, Badge } from "@/components/ui";
import { Icon } from "@/components/shell/icons";
import type { SP } from "@/components/crud/SimpleCrudPage";
import { fmt } from "@/components/documents/money";
import { linker, str } from "@/lib/list-params";
import { RepairStatusPill, deviceName } from "@/components/repairs/status";
import { LiveRefresh } from "@/components/sales-orders/LiveRefresh";
import { repairChannels } from "@/lib/services/repair-live";
import { displayTimeZone, fmtDate } from "@/lib/format";

/**
 * Repair jobs (modules/repair.md §6). Tabs with counts: All · In shop · Waiting for parts · Ready · Overdue · Delivered ·
 * Cancelled. Search (F3): job no, batch no, IMEI, customer name or mobile. URL params: tab · q · page · tech · warranty ·
 * from / to (received, shop days) · due (1 = money still due) · pay (unpaid / part / paid) · problem · customer (contact id) · loc (location id) ·
 * resolved (yes / no). warranty = claims · claimed · active · ending · intake (1 = claims, old links).
 */
const TABS = [["all", "All"], ["open", "In shop"], ["waiting_parts", "Waiting for parts"], ["ready", "Ready"], ["overdue", "Overdue"], ["delivered", "Delivered"], ["cancelled", "Cancelled"], ["follow_up", "Follow up"]] as const;
const when = (v: string | null) => (v ? new Date(v).toLocaleString("en-IN", { day: "2-digit", month: "short", hour: "numeric", minute: "2-digit", timeZone: displayTimeZone() }) : "—");
const initials = (n: string) => n.trim().split(/\s+/).slice(0, 2).map((w) => w[0]?.toUpperCase() ?? "").join("") || "?";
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
  const [list, users, channels, customerOpt, locations, pay, branches] = await Promise.all([
    listJobs(session, { tab, q, page, tech, warranty: warranty || undefined, resolved: resolved || undefined, from, to, due, pay: pay_ || undefined, problem, item: item || undefined, contactId: customer, locationId: loc }),
    scope === "assigned" ? Promise.resolve([]) : repairUsers(session), repairChannels(session), lookupOne("repairCustomers", customer), repairLocations(session), repairPayOptions(session), transferBranches(session),
  ]);
  /** the user sees jobs of more than one branch · jobs can be sent to another branch */
  const showBranch = locations.length > 1, canMove = branches.length > 0;
  const extra = { more: str(sp, "more") === "1" ? "1" : "", from, to, due: due ? "1" : "", pay: pay_, problem, item, customer: customer ?? "", loc: loc ?? "", resolved };
  const link = linker("/repairs", { tab: list.tab, q, page, tech, warranty, ...extra }, { tab: "open", page: 1 });
  const filtered = Boolean(q || tech || warranty || from || to || due || pay_ || problem || item || customer || loc || resolved);
  const rowPerms = { advance: can(session, "repair.create"), changeStatus: can(session, "repair.change_status"), print: can(session, "repair.print"), update: can(session, "repair.update"), delete: can(session, "repair.delete"),
    collect: can(session, "sale.add_payment"), deliver: can(session, "repair.deliver"), share: can(session, "repair.share"), backdate: can(session, "repair.backdate"), photo: ["repair.create", "repair.update", "repair.change_status"].some((k) => can(session, k)) };
  const settings = { ...repairSettings(session.business!.settings), issues: await issueNames((await getDb()) as never, session.business!.id) };
  const itemTypes = settings.itemTypes.filter((t) => t.on || t.key === item);
  const problems = [...new Set([...(item ? chipsFor(settings, item).problems : [...settings.issues.map((i) => i.name), ...settings.problems, ...itemTypes.flatMap((t) => t.problems ?? [])]), ...(problem ? [problem] : [])])];
  const L = statusLabels(repairSettings(session.business!.settings));
  const sym = session.business!.currencySymbol;
  const menuRow = (r: (typeof list.rows)[number]) => ({ id: r.id, jobNo: r.jobNo, locationId: r.locationId, status: r.status, customer: r.customer, isInternal: r.isInternal, open: isOpenStatus(r.status), deletable: r.status === "received" && !Number(r.total) && !Number(r.paid),
    contactId: r.contactId, mobile: r.mobile, bill: r.billFinal && r.saleId && !r.isInternal ? { id: r.saleId, no: r.billNo, due: Number(r.due) } : null });
  const more = str(sp, "more") === "1";
  /** filters set behind the Filters button */
  const hiddenOn = [tech, from || to, warranty, resolved, item, problem, customer, loc, pay_ === "unpaid"].filter(Boolean).length;
  const filters = (<>
        {scope !== "assigned" && <TechFilter key="tech" aria-label="Technician" value={tech} users={users} baseHref={link({ tech: "", page: 1 })} />}
        <form key="fields" className="flex flex-wrap items-center gap-1.5">
          {list.tab !== "open" && <input type="hidden" name="tab" value={list.tab} />}
          {q && <input type="hidden" name="q" value={q} />}
          {tech && <input type="hidden" name="tech" value={tech} />}
          {due && <input type="hidden" name="due" value="1" />}
          <input type="hidden" name="more" value="1" />
          <Input type="date" name="from" defaultValue={from} aria-label="Received from" className="!w-36" />
          <span className="text-[12.5px] text-ink-soft">to</span>
          <Input type="date" name="to" defaultValue={to} aria-label="Received to" className="!w-36" />
          <Select name="pay" defaultValue={pay_} aria-label="Payment" className="!w-36"><option value="">Paid or not</option><option value="unpaid">Not paid</option><option value="part">Part paid</option><option value="paid">Paid</option></Select>
          <Select name="warranty" defaultValue={warranty} aria-label="Warranty" className="!w-44"><option value="">Any warranty</option>{REPAIR_WARRANTY_FILTERS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</Select>
          <Select name="resolved" defaultValue={resolved} aria-label="Resolved" className="!w-44"><option value="">Resolved or not</option><option value="yes">Resolved</option><option value="no">Not resolved</option></Select>
          {itemTypes.length > 1 && <Select name="item" defaultValue={item} aria-label="Kind of item" className="!w-36"><option value="">Any item</option>{itemTypes.map((t) => <option key={t.key} value={t.key}>{t.icon} {t.label}</option>)}</Select>}
          <Select name="problem" defaultValue={problem} aria-label="Problem" className="!w-40"><option value="">Any problem</option>{problems.map((p) => <option key={p} value={p}>{p}</option>)}</Select>
          <AsyncSelect source="repairCustomers" name="customer" defaultValue={customerOpt} placeholder="Any customer" searchPlaceholder="Name or mobile" aria-label="Customer" className="!w-44" emptyText="No customer with jobs" />
          {locations.length > 1 && <Select name="loc" defaultValue={loc ?? ""} aria-label="Shop" className="!w-36"><option value="">Every shop</option>{locations.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}</Select>}
          <Button type="submit" variant="secondary">Filter</Button>
        </form>
  </>);
  return (
    <div>
      {/* a job changing at one of these locations re-renders this page (services/repair-live.ts) */}
      <LiveRefresh topics={channels} />
      <PageHeader title="Repair jobs" subtitle="Items in for repair — open one to add parts, mark it ready and deliver"
        actions={<>
          {can(session, "repair.board") && <LinkButton href="/repairs/board">Board</LinkButton>}
          {can(session, "feedback.follow_up") && <LinkButton href="/repairs/crm">CRM</LinkButton>}
          {(can(session, "repair.report.all") || can(session, "repair.report.own")) && <LinkButton href="/reports?find=Repairs">Reports</LinkButton>}
          {can(session, "repair.settings") && <LinkButton href="/settings/repair">Settings</LinkButton>}
          {can(session, "repair.create") && <LinkButton href="/repairs/import">Import</LinkButton>}
          {can(session, "repair.create") && <LinkButton href="/repairs/new" variant="primary" hotkey="F2" data-hotkey="new"><Icon name="plus" className="h-4 w-4" />New job</LinkButton>}
        </>} />
      <Toolbar filters={more ? null : filters}>
        {/* like Quikpair's list: status and payment tabs, then one search bar with scan and filters */}
        <Segmented label="Job status" value={list.tab} href={(v) => link({ tab: v, page: 1 })} options={TABS.map(([v, l]) => ({ value: v, label: `${l} (${list.counts[v] ?? 0})` }))} />
        <Segmented label="Payment" value={due ? "due" : pay_} href={(v) => link(v === "due" ? { due: "1", pay: "", page: 1 } : { due: "", pay: v, page: 1 })} options={[{ value: "", label: "All" }, { value: "due", label: "Due" }, { value: "part", label: "Partial" }, { value: "paid", label: "Paid" }]} />
        <div className="flex w-full items-center gap-2 sm:rounded-[10px] sm:border sm:border-line sm:bg-white sm:p-2 sm:shadow-[var(--shadow)]">
          <form className="flex min-w-0 flex-1"><SearchBox defaultValue={q} placeholder="Job no, customer, mobile, reg. or serial no." className="w-full" hidden={{ tab: list.tab !== "open" ? list.tab : undefined, tech: tech || undefined, warranty: warranty || undefined, resolved: resolved || undefined, from: from || undefined, to: to || undefined, due: due ? "1" : undefined, pay: pay_ || undefined, more: more ? "1" : undefined, problem: problem || undefined, item: item || undefined, customer: customer ? String(customer) : undefined, loc: loc ? String(loc) : undefined }} /></form>
          <RepairScan base={link({ q: "", page: 1 })} />
          {filtered && <LinkButton href={link({ q: "", tech: "", warranty: "", from: "", to: "", due: "", pay: "", problem: "", item: "", customer: "", loc: "", resolved: "", page: 1 })} variant="ghost" className="max-sm:hidden">Clear</LinkButton>}
          <LinkButton href={link({ more: more ? "" : "1" })} aria-expanded={more} variant={more || hiddenOn ? "primary" : "secondary"} className="max-sm:hidden"><Icon name="sliders" className="h-4 w-4" />Filters{hiddenOn ? ` (${hiddenOn})` : ""}</LinkButton>
        </div>
        {more && filters}
      </Toolbar>
      {!list.rows.length ? (
        <EmptyState title={q ? "No job matches" : "No jobs here"} hint={q ? "Try the job number, the item's number or the customer's mobile." : "Press F2 to take an item in."} />
      ) : (
        <TransferList jobs={!canMove ? [] : list.rows.filter((r) => isOpenStatus(r.status) && !r.isInternal).map((r) => ({ id: r.id, jobNo: r.jobNo, locationId: r.locationId }))} branches={branches}>
        {/* phones: one card per job (components/repairs/RepairCard), the table from 640 px */}
        <ul className="flex flex-col gap-2.5 sm:hidden">
          {list.rows.map((r) => (
            <li key={r.id} data-card-href={`/repairs/${r.id}`}>
              <RepairCard r={{ ...menuRow(r), device: deviceName(r), imei: r.imei, batchNo: r.batchNo, problems: r.problems.join(", "), date: day(r.createdAt), promised: r.promisedAt ? when(r.promisedAt) : null, overdue: !!r.overdue, technician: r.technician, branch: showBranch ? r.branch : null,
                total: Number(r.total) ? fmt(r.total, sym) : null, due: Number(r.due) > 0.005 ? fmt(r.due, sym) : null, warranty: r.isWarranty ? (r.warrantyKind === "product" ? "Product warranty" : "Warranty") : r.claims ? `Warranty claimed${r.claims > 1 ? ` ${r.claims} times` : ""}` : null, resolved: r.isResolved, business: r.business, discount: Number(r.discount) > 0.005 ? fmt(r.discount, sym) : null, rating: r.rating, paid: payMark(r) }}
                perms={rowPerms} labels={L} sym={sym} methods={pay.methods} accounts={pay.accounts} />
            </li>
          ))}
        </ul>
        <div className="overflow-auto rounded-[10px] border border-line bg-white max-sm:mt-2.5 max-sm:border-0 max-sm:bg-transparent">
          <table className="dt max-sm:hidden">
            <thead><tr>{canMove && <th className="!w-10 !px-0" aria-label="Select" />}<th className="w-60">Job</th><th>Customer</th><th>Item</th><th className="w-44">Technician</th>{showBranch && <th className="w-36">Branch</th>}<th className="w-36 num">Amount</th><th className="w-[212px]" /></tr></thead>
            <tbody>
              {list.rows.map((r) => (
                <tr key={r.id} className="[&>td]:!py-2.5">
                  {canMove && <td className="!p-0"><TransferTick id={r.id} jobNo={r.jobNo} className="h-11 w-10" /></td>}
                  <td><Link href={`/repairs/${r.id}`} className="text-[14.5px] font-semibold text-accent hover:underline">{r.jobNo}</Link>{r.batchNo ? <span className="ml-1.5 whitespace-nowrap text-[11.5px] text-ink-soft" title="Handed in together">⧉ batch {r.batchNo}</span> : null}
                    <div className="mt-1 flex flex-wrap items-center gap-1.5"><span className="text-[12.5px] text-ink-soft">{day(r.createdAt)}</span><RepairStatusPill status={r.status} labels={L} />
                      {r.isWarranty && <Badge tone="blue">{r.warrantyKind === "product" ? "Product warranty" : "Warranty"}</Badge>}{r.isResolved === false && <Badge tone="red">Not resolved</Badge>}{r.isResolved === true && <Badge tone="blue">✓ Resolved</Badge>}{r.rating && <> <span className="whitespace-nowrap text-[12px] font-semibold text-accent-2" title={`The customer gave ${r.rating} of 5`}>★ {r.rating}</span></>}</div>
                    {r.status === "delivered" && r.warrantyUntil ? <div className="mt-0.5 text-[11.5px] text-ink-soft">warranty till {fmtDate(r.warrantyUntil)}</div> : null}{r.claims > 0 && <div className="mt-0.5 text-[11.5px] font-semibold text-accent-2">Warranty claimed{r.claims > 1 ? ` ${r.claims} times` : ""}</div>}</td>
                  <td><div className="flex items-center gap-2.5"><span aria-hidden className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-brand-soft text-[12.5px] font-semibold text-accent-2">{initials(r.customer)}</span>
                    <div className="min-w-0"><div className="font-medium">{r.customer}</div>{r.business && <div className="text-[12px] text-ink-soft">{r.business}</div>}<div className="text-[12.5px] text-ink-soft">{r.isInternal ? "Refurbish" : r.mobile && <a href={`tel:${r.mobile}`} className="hover:text-accent hover:underline" title="Call">{r.mobile}</a>}</div></div></div></td>
                  <td><div className="font-medium">{deviceName(r)}</div>{r.imei ? <div className="font-mono text-[11.5px] text-ink-soft">{r.imei}</div> : null}
                    {r.problems.length > 0 && <div className="mt-1 flex flex-wrap gap-1" title={r.problems.join(", ")}>{r.problems.slice(0, 2).map((p) => <span key={p} className="rounded bg-brand-soft px-1.5 py-0.5 text-[12px] font-medium text-accent-2">{p}</span>)}{r.problems.length > 2 && <span className="rounded bg-zebra px-1.5 py-0.5 text-[12px] font-medium text-ink-soft">+{r.problems.length - 2}</span>}</div>}</td>
                  <td>{r.technician ?? <span className="text-ink-soft">Nobody yet</span>}{r.promisedAt && <div className={`whitespace-nowrap text-[12px] ${r.overdue ? "font-semibold text-stop" : "text-ink-soft"}`}>Promised {when(r.promisedAt)}</div>}</td>
                  {showBranch && <td className="text-[13.5px]">{r.branch}</td>}
                  <td className="num"><div className="font-semibold">{Number(r.total) ? fmt(r.total, sym) : "—"}</div>{Number(r.discount) > 0.005 && <div className="text-[12px] text-ink-soft">Discount {fmt(r.discount, sym)}</div>}{Number(r.due) > 0.005 && <div className="text-[12.5px] font-semibold text-stop">Due {fmt(r.due, sym)}</div>}<PayMark r={r} /></td>
                  <td><RepairRowMenu r={menuRow(r)}
                    perms={rowPerms} labels={L} sym={sym} methods={pay.methods} accounts={pay.accounts} /></td>
                </tr>
              ))}
            </tbody>
          </table>
          <Pager page={list.page} pages={list.pages} href={(p) => link({ page: p })} />
        </div></TransferList>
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
