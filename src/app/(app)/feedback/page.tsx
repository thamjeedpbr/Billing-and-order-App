import Link from "next/link";
import { Suspense } from "react";
import { notFound } from "next/navigation";
import { requirePermission, can, type Session } from "@/lib/auth/session";
import { getDb } from "@/lib/db/client";
import { Badge, Button, EmptyState, LinkButton, LinkTabs, PageHeader, Pager, SearchBox, Select, SidePanel, Stat, StatsSkeleton, TableSkeleton, Toolbar, STAT_STRIP } from "@/components/ui";
import type { SP } from "@/components/crud/SimpleCrudPage";
import { linker, num, str } from "@/lib/list-params";
import { cleanFeedbackFilter, feedbackSummary, getFeedback, listFeedback, staffRatings, FEEDBACK_TABS, type FeedbackFilter, type FeedbackTab } from "@/lib/services/feedback";
import { SOURCE_SHORT } from "@/lib/services/feedback-config";
import { fmtDate, fmtDateTime } from "@/lib/format";
import { PhoneText } from "@/components/phone/PhoneText";
import { FollowUpBox, StarsText } from "@/components/feedback/FeedbackUI";
import type { FeedbackSource } from "@/lib/db/schema/feedback";

/**
 * Feedback (docs/30 §3, mock-up B2): what customers said about repairs, rentals, used devices and bills. KPIs, tabs by
 * kind plus "Call back" (open follow-ups) and "Waiting" (asked, not answered), filters, and a side panel per rating
 * with the follow-up log. URL: tab · q · stars · staff · from · to · page · id.
 */
const TAB_LABEL: Record<FeedbackTab, string> = { all: "All", repair: "Repairs", rental: "Rentals", used_device: "Used devices", sale: "Bills", follow_up: "Call back", waiting: "Waiting for answer" };
const recordPath = (source: FeedbackSource, id: number) => ({ repair: `/repairs/${id}`, rental: `/rentals/${id}`, used_device: `/used-devices/${id}`, sale: `/sales/${id}` })[source];

export default async function FeedbackPage({ searchParams }: { searchParams: SP }) {
  const session = await requirePermission("feedback.view");
  const sp = await searchParams;
  const f = cleanFeedbackFilter({ tab: str(sp, "tab", "all"), q: str(sp, "q"), stars: num(sp, "stars"), staff: num(sp, "staff"), from: str(sp, "from"), to: str(sp, "to") });
  const page = Math.max(1, num(sp, "page") ?? 1);
  const openId = num(sp, "id");
  const cur = { tab: f.tab, q: f.q, stars: f.stars, staff: f.staff, from: f.from, to: f.to, page: page > 1 ? page : null };
  const link = linker("/feedback", cur, { tab: "all" });
  const db = await getDb();
  const summary = await feedbackSummary(db, session, f);
  return (
    <div>
      <PageHeader title="Feedback" subtitle="What customers said about repairs, rentals, used devices and bills — and the ones to call back"
        actions={<>
          {can(session, "feedback.report") && <LinkButton href="/feedback?view=staff">Staff ratings</LinkButton>}
          {can(session, "feedback.settings") && <LinkButton href="/settings/feedback">Settings</LinkButton>}
        </>} />
      <div className={`mb-2 grid grid-cols-2 gap-2 md:grid-cols-5 ${STAT_STRIP}`}>
        <Stat label="Average" value={summary.average == null ? "—" : `${summary.average} ★`} hint={`${summary.answered} answers`} tone="blue" />
        <Stat label="Answered" value={summary.asked ? `${Math.round((100 * summary.answered) / summary.asked)}%` : "—"} hint={`of ${summary.asked} asked`} />
        <Stat label="Would recommend" value={summary.recommend == null ? "—" : `${summary.recommend}%`} />
        <Stat label="To call back" value={summary.followOpen} tone={summary.followOpen ? "red" : "neutral"} href={link({ tab: "follow_up", page: "" })} />
        <div className="gbox flex flex-col justify-center gap-0.5 px-3 py-2 text-[12px]">
          {([5, 4, 3, 2, 1] as const).map((n) => {
            const max = Math.max(1, ...Object.values(summary.dist));
            return <Link key={n} href={link({ stars: f.stars === n ? "" : n, page: "" })} className="flex items-center gap-1.5 hover:text-accent-2">
              <span className="w-6">{n}★</span><span className="h-1.5 flex-1 rounded-full bg-zebra"><span className="block h-1.5 rounded-full bg-brand" style={{ width: `${(100 * summary.dist[n]) / max}%` }} /></span><span className="w-6 text-right">{summary.dist[n]}</span></Link>;
          })}
        </div>
      </div>
      {summary.aspects.length > 0 && (
        <div className="mb-2 flex flex-wrap gap-1.5 text-[12.5px]">{summary.aspects.map((a) => <span key={a.key} className="rounded-full border border-line-soft bg-white px-2.5 py-0.5">{a.label} <b>{a.average}</b>★ <span className="text-ink-soft">({a.n})</span></span>)}</div>
      )}
      <Toolbar>
        <form className="flex flex-wrap items-center gap-1.5">
          {f.tab !== "all" && <input type="hidden" name="tab" value={f.tab} />}
          <SearchBox defaultValue={f.q} placeholder="Customer, mobile, job / bill no., comment" />
          <Select name="stars" defaultValue={f.stars ?? ""} className="!h-[30px] !w-auto"><option value="">Any stars</option>{[5, 4, 3, 2, 1].map((n) => <option key={n} value={n}>{n} ★</option>)}</Select>
          <input type="date" name="from" defaultValue={f.from ?? ""} aria-label="From" className="h-[30px] rounded border border-line bg-white px-2 text-[13px]" />
          <input type="date" name="to" defaultValue={f.to ?? ""} aria-label="To" className="h-[30px] rounded border border-line bg-white px-2 text-[13px]" />
          <Button type="submit" variant="secondary">Find</Button>
        </form>
        {(f.q || f.stars || f.from || f.to || f.staff) && <LinkButton href={link({ q: "", stars: "", from: "", to: "", staff: "", page: "" })} variant="ghost">Clear</LinkButton>}
        <LinkTabs label="Kind" value={f.tab} href={(v) => link({ tab: v, page: "" })} tabs={FEEDBACK_TABS.filter((t) => { const m = session.business!.enabledModules ?? {}; return t === "repair" ? !!m.repair : t === "rental" ? !!m.rental : t === "used_device" ? !!m.used_devices : t === "follow_up" ? can(session, "feedback.follow_up") : true; }).map((t) => ({ value: t, label: `${TAB_LABEL[t]} (${summary.tabs[t]})` }))} />
      </Toolbar>
      {str(sp, "view") === "staff" && can(session, "feedback.report")
        ? <Suspense fallback={<TableSkeleton cols={5} />}><StaffTable session={session} f={f} link={link} /></Suspense>
        : <Suspense key={JSON.stringify(cur)} fallback={<TableSkeleton cols={6} />}><Grid session={session} f={f} page={page} link={link} /></Suspense>}
      {openId && <Suspense fallback={null}><Panel session={session} id={openId} closeHref={link({})} /></Suspense>}
    </div>
  );
}

type Link_ = (p: Record<string, string | number | null>) => string;

async function Grid({ session, f, page, link }: { session: Session; f: FeedbackFilter; page: number; link: Link_ }) {
  const tz = session.business!.timeZone;
  const r = await listFeedback(await getDb(), session, f, page);
  if (!r.rows.length) return <EmptyState title={f.tab === "waiting" ? "Nobody is waiting to answer" : "No feedback yet"} hint="Links go out when a repair is delivered, a rental comes back or a used device is sold (Settings › Feedback). You can also press “Ask for feedback” on any of them." />;
  const pages = Math.ceil(r.total / r.pageSize);
  return (
    <>
      <div className="overflow-x-auto rounded-lg border border-line bg-white">
        <table className="dt">
          <thead><tr><th>{f.tab === "waiting" ? "Asked" : "When"}</th><th>Stars</th><th>For</th><th>Customer</th><th>Staff</th><th>Comment</th><th>Call back</th></tr></thead>
          <tbody>
            {r.rows.map((x) => (
              <tr key={x.id}>
                <td className="whitespace-nowrap"><Link href={link({ id: x.id })} scroll={false} className="text-accent-2 hover:underline">{fmtDateTime(x.submittedAt ?? x.requestedAt, tz)}</Link></td>
                <td className="whitespace-nowrap">{x.rating ? <StarsText n={x.rating} /> : <span className="text-ink-soft">—</span>}{x.edited && <span className="ml-1 text-[11px] text-ink-soft">edited</span>}</td>
                <td><span className="text-[11.5px] text-ink-soft">{SOURCE_SHORT[x.source]}</span> <Link href={recordPath(x.source, x.sourceId)} className="hover:underline">{x.subject}</Link></td>
                <td>{x.customer ?? "—"}</td>
                <td>{x.staff ?? "—"}</td>
                <td className="max-w-[320px] truncate" title={x.comment ?? ""}>{x.comment ?? ""}</td>
                <td>{x.followUp === "open" ? <Badge tone="red">Call{x.followUpDue ? ` by ${fmtDate(x.followUpDue, tz)}` : ""}</Badge> : x.followUp === "closed" ? <Badge tone="blue">Done</Badge> : ""}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {pages > 1 && <div className="mt-2"><Pager page={page} pages={pages} href={(p) => link({ page: p > 1 ? p : "" })} /></div>}
    </>
  );
}

async function StaffTable({ session, f, link }: { session: Session; f: FeedbackFilter; link: Link_ }) {
  const rows = await staffRatings(await getDb(), session, f);
  if (!rows.length) return <EmptyState title="No ratings in this period" />;
  return (
    <div className="overflow-x-auto rounded-lg border border-line bg-white">
      <table className="dt">
        <thead><tr><th>Staff</th><th className="text-right">Ratings</th><th className="text-right">Average</th><th className="text-right">3★ or less</th><th className="text-right">Recommend</th></tr></thead>
        <tbody>{rows.map((r, i) => (
          <tr key={i}>
            <td>{r.staff_id ? <Link href={link({ staff: r.staff_id, view: "" } as never)} className="hover:underline">{r.staff ?? "—"}</Link> : "Not set"}</td>
            <td className="text-right">{r.n}</td><td className="text-right">{Number(r.avg).toFixed(2)} ★</td><td className="text-right">{r.low}</td><td className="text-right">{r.recommend == null ? "—" : `${r.recommend}%`}</td>
          </tr>))}</tbody>
      </table>
    </div>
  );
}

async function Panel({ session, id, closeHref }: { session: Session; id: number; closeHref: string }) {
  const d = await getFeedback(await getDb(), session, id);
  if (!d) notFound();
  const tz = session.business!.timeZone;
  return (
    <SidePanel title={d.rating ? `${d.rating} ★ — ${d.customer ?? "Customer"}` : `Waiting — ${d.customer ?? "Customer"}`} subtitle={`${SOURCE_SHORT[d.source]} · ${d.subject}`} closeHref={closeHref}>
      <div className="flex flex-col gap-3 text-[13.5px]">
        <div className="flex flex-wrap gap-x-4 gap-y-1">
          <span>Mobile: <PhoneText value={d.mobile} fallback="—" /></span>
          <span>Staff: {d.staff ?? "—"}</span>
          <Link href={recordPath(d.source, d.sourceId)} className="text-accent-2 hover:underline">Open the record</Link>
          <a href={`/f/${d.token}`} target="_blank" rel="noreferrer" className="text-accent-2 hover:underline">Customer&apos;s page</a>
        </div>
        {d.rating ? (
          <>
            <div className="text-[22px]"><StarsText n={d.rating} /></div>
            {Object.keys(d.aspects).length > 0 && (
              <table className="dt"><tbody>{(d.questions.length ? d.questions : Object.keys(d.aspects).map((k) => ({ key: k, label: k }))).filter((q) => d.aspects[q.key]).map((q) => (
                <tr key={q.key}><td>{q.label}</td><td className="text-right"><StarsText n={d.aspects[q.key]!} /></td></tr>))}</tbody></table>
            )}
            {d.recommend != null && <div>Would recommend: <b>{d.recommend ? "Yes" : "No"}</b></div>}
            {d.comment && <blockquote className="rounded-md border-l-4 border-brand bg-brand-soft px-3 py-2">{d.comment}</blockquote>}
            <div className="text-[12px] text-ink-soft">Sent {fmtDateTime(d.submittedAt, tz)}{d.edited ? " · changed later" : ""}{d.googleClicked ? " · opened the Google review" : ""}</div>
          </>
        ) : <p className="text-ink-soft">Asked {fmtDateTime(d.requestedAt, tz)} — not answered yet.</p>}
        <div>
          <h3 className="mb-1 font-semibold">Follow-up {d.followUp === "open" ? <Badge tone="red">Open{d.followUpDue ? ` · by ${fmtDate(d.followUpDue, tz)}` : ""}</Badge> : d.followUp === "closed" ? <Badge tone="blue">Closed</Badge> : null}</h3>
          {d.followUpUser && <div className="mb-1 text-[12.5px]">With {d.followUpUser}</div>}
          <ol className="mb-2 flex flex-col gap-1 border-l border-line-soft pl-3">
            {d.history.map((h) => <li key={h.id}><span className="text-[12px] text-ink-soft">{fmtDateTime(h.at, tz)} · {h.by ?? "System"} · {h.kind}</span>{h.note && <div>{h.note}</div>}{h.nextAt && <div className="text-[12px]">Next: {fmtDate(h.nextAt, tz)}</div>}</li>)}
            {!d.history.length && <li className="text-ink-soft">Nothing yet.</li>}
          </ol>
          {can(session, "feedback.follow_up") && <FollowUpBox id={d.id} state={d.followUp} mobile={d.mobile} />}
        </div>
      </div>
    </SidePanel>
  );
}
