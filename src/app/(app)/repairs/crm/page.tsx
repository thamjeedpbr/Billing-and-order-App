import Link from "next/link";
import { notFound } from "next/navigation";
import { can, requireSession } from "@/lib/auth/session";
import { canCrm, cleanCrmFilter, crmJob, listCrm, CRM_DAYS, type CrmRow, type CrmState, type CrmTab } from "@/lib/services/repair-crm";
import { repairScope, repairUsers } from "@/lib/services/repair";
import { Badge, Button, EmptyState, Input, LinkButton, PageHeader, Pager, SearchBox, Segmented, Toolbar } from "@/components/ui";
import { TechFilter } from "@/components/repairs/TechFilter";
import { CrmCard, CrmPanel } from "@/components/repairs/RepairCrm";
import { StarsText } from "@/components/feedback/FeedbackUI";
import { PhoneText } from "@/components/phone/PhoneText";
import { deviceName } from "@/components/repairs/status";
import type { SP } from "@/components/crud/SimpleCrudPage";
import { linker, num, str } from "@/lib/list-params";
import { localDay } from "@/lib/dates";
import { fmtDate } from "@/lib/format";
import { feedbackSettings, GOOGLE_ASK_NOTE } from "@/lib/services/feedback-config";

/**
 * Repair CRM (modules/repair.md, mock-up docs/mockups/repair-crm.html): every delivered repair by how far its feedback
 * is, with a side panel to call, send the message and write down what was said (a sheet on phones).
 * URL: tab · q · tech · from · to (delivered) · page · job (the open one).
 */
const TABS: Record<CrmTab, string> = { contact: "To contact", waiting: "Message sent", callback: "Call back", done: "Feedback received", all: "All delivered" };
const STATE: Record<CrmState, { label: string; tone: "blue" | "red" | "neutral" }> = { contact: { label: "Not contacted", tone: "neutral" }, waiting: { label: "Message sent", tone: "blue" }, callback: { label: "Call back", tone: "red" }, done: { label: "Done", tone: "blue" } };
const EMPTY: Record<CrmTab, string> = { contact: "Everyone has been contacted", waiting: "Nobody is waiting to answer", callback: "Nobody to call back", done: "No feedback yet", all: "No delivered repairs" };

export default async function RepairCrmPage({ searchParams }: { searchParams: SP }) {
  const session = await requireSession();
  if (!canCrm(session)) notFound();
  const sp = await searchParams;
  const f = cleanCrmFilter({ tab: str(sp, "tab"), q: str(sp, "q"), tech: str(sp, "tech"), from: str(sp, "from"), to: str(sp, "to") });
  const page = Math.max(1, num(sp, "page") ?? 1), asked = num(sp, "job"), one = repairScope(session) === "assigned";
  const [list, users] = await Promise.all([listCrm(session, f, page), one ? [] : repairUsers(session)]);
  // on a computer the panel is always there: the first customer until one is picked
  const job = asked ? await crmJob(session, asked) : list.rows[0] ? await crmJob(session, list.rows[0].id) : null;
  const link = linker("/repairs/crm", { ...f, page }, { tab: "contact", page: 1 });
  const tz = session.business!.timeZone, day = (v: string) => fmtDate(v, tz);
  const ago = (v: string) => { const n = Math.round((Date.parse(list.today) - Date.parse(localDay(new Date(v), tz))) / 86400_000); return n <= 0 ? "today" : n === 1 ? "yesterday" : `${n} days ago`; };
  const last = (r: CrmRow) => (r.lastKind === "whatsapp" && r.lastNote !== GOOGLE_ASK_NOTE ? "Message sent" : r.lastNote ?? null);
  const stateOf = (r: CrmRow) => <Badge tone={STATE[r.state].tone}>{STATE[r.state].label}{r.state === "callback" && r.due ? ` ${r.due <= list.today ? (r.due === list.today ? "today" : "late") : day(r.due)}` : ""}</Badge>;
  const canAsk = can(session, "feedback.ask");
  const filtered = Boolean(f.q || f.tech || f.from || f.to);
  return (
    <div>
      <PageHeader title="Repair CRM" subtitle="Every delivered repair: who to call, who was messaged, what they said"
        actions={can(session, "feedback.view") && <LinkButton href="/feedback?tab=repair">Feedback</LinkButton>} />
      <Toolbar>
        <Segmented label="Show" value={f.tab} href={(v) => link({ tab: v, page: 1 })} options={(Object.keys(TABS) as CrmTab[]).map((v) => ({ value: v, label: `${TABS[v]} (${list.counts[v]})` }))} />
        <form className="flex min-w-0 flex-1 sm:min-w-64"><SearchBox defaultValue={f.q} placeholder="Customer, mobile, job no. or item" className="w-full" hidden={{ tab: f.tab !== "contact" ? f.tab : undefined, tech: f.tech || undefined, from: f.from ?? undefined, to: f.to ?? undefined }} /></form>
        {!one && <TechFilter aria-label="Technician" value={f.tech} users={users} baseHref={link({ tech: "", page: 1 })} />}
        <form className="flex flex-wrap items-center gap-1.5" title={`Without dates: the last ${CRM_DAYS} days`}>
          {f.tab !== "contact" && <input type="hidden" name="tab" value={f.tab} />}{f.q && <input type="hidden" name="q" value={f.q} />}{f.tech && <input type="hidden" name="tech" value={f.tech} />}
          <Input type="date" name="from" defaultValue={f.from ?? ""} aria-label="Delivered from" className="!w-36" />
          <span className="text-[12.5px] text-ink-soft">to</span>
          <Input type="date" name="to" defaultValue={f.to ?? ""} aria-label="Delivered to" className="!w-36" />
          <Button type="submit" variant="secondary">Show</Button>
        </form>
        {filtered && <LinkButton href={link({ q: "", tech: "", from: "", to: "", page: 1 })} variant="ghost" className="max-sm:hidden">Clear</LinkButton>}
      </Toolbar>
      <div className="grid items-start gap-3 lg:grid-cols-[minmax(0,1fr)_340px]">
        <div className="min-w-0">
          {!list.rows.length ? <EmptyState title={filtered ? "Nothing matches" : EMPTY[f.tab]} hint={f.from || f.to ? undefined : `Repairs delivered in the last ${CRM_DAYS} days are here. Pick dates for older ones.`} /> : <>
            <div className="flex flex-col gap-2.5 sm:hidden">
              {list.rows.map((r) => <CrmCard key={r.id} r={{ id: r.id, customer: r.customer, mobile: r.mobile, jobNo: r.jobNo, device: deviceName(r), delivered: `Delivered ${day(r.deliveredAt)}, ${ago(r.deliveredAt)}`, technician: r.technician, last: last(r), optOut: r.optOut, answered: r.answered }}
                pills={<>{stateOf(r)}{r.rating && <StarsText n={r.rating} />}</>} openHref={link({ job: r.id })} canAsk={canAsk} />)}
            </div>
            <div className="overflow-x-auto rounded-[10px] border border-line bg-white max-sm:hidden">
              <table className="dt">
                <thead><tr><th>Customer</th><th>Repair</th><th className="w-28">Delivered</th><th className="w-32">Technician</th><th className="w-36">Feedback</th><th>Last contact</th></tr></thead>
                <tbody>{list.rows.map((r) => (
                  <tr key={r.id} data-href={link({ job: r.id })} className={r.id === job?.id ? "[&>td]:!bg-brand-soft" : undefined}>
                    <td><Link href={link({ job: r.id })} scroll={false} className="font-semibold text-accent hover:underline">{r.customer}</Link><div className="text-[12.5px] text-ink-soft"><PhoneText value={r.mobile} fallback="No mobile" /></div></td>
                    <td><div className="font-medium">{deviceName(r)}</div><div className="text-[12.5px] text-ink-soft">{[r.jobNo, r.problems[0]].filter(Boolean).join(" · ")}</div></td>
                    <td className="whitespace-nowrap">{day(r.deliveredAt)}<div className="text-[12.5px] text-ink-soft">{ago(r.deliveredAt)}</div></td>
                    <td>{r.technician ?? <span className="text-ink-soft">Nobody</span>}</td>
                    <td>{stateOf(r)}{r.rating && <div className="mt-0.5"><StarsText n={r.rating} /></div>}</td>
                    <td className="max-w-[220px]">{last(r) ? <><div className="truncate" title={last(r) ?? ""}>{last(r)}</div>{r.lastAt && <div className="text-[12.5px] text-ink-soft">{day(r.lastAt)}</div>}</> : <span className="text-ink-soft">None</span>}</td>
                  </tr>))}</tbody>
              </table>
            </div>
            <Pager page={page} pages={list.pages} href={(p) => link({ page: p })} />
          </>}
        </div>
        {job && <CrmPanel key={`${job.id}-${job.history.length}`} job={{ ...job, device: deviceName(job), deliveredText: `Delivered ${day(job.deliveredAt)}${job.technician ? ` · ${job.technician}` : ""}` }} picked={!!asked} closeHref={link()} today={list.today} canAsk={canAsk} googleUrl={feedbackSettings(session.business!.settings as Record<string, unknown>).googleReviewUrl} canSetup={can(session, "feedback.settings")} />}
      </div>
    </div>
  );
}
