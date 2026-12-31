"use client";
import Link from "next/link";
import { useState, useTransition, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import { crmCallAction, crmMessageAction, crmReviewAction } from "@/app/(app)/repairs/crm/actions";
import { Button, Checkbox, Choice, Field, Input, Textarea } from "@/components/ui";
import { PhoneCard } from "@/components/ui/PhoneCard";
import { toast } from "@/components/ui/toast";
import { PhoneText } from "@/components/phone/PhoneText";
import { useBusinessCountry, usePublicOrigin, useTimeZone } from "@/components/phone/CountryContext";
import { StarsText } from "@/components/feedback/FeedbackUI";
import { waLink } from "@/lib/phone-core";
import { fmtDate, fmtDateTime } from "@/lib/format";
import type { CrmJob } from "@/lib/services/repair-crm";

const words = (customer: string, device: string, link: string) => `Hi ${customer}, how is your ${device} after the repair? Could you tell us how we did? It takes 10 seconds: ${link}`;
const reviewWords = (customer: string, link: string) => `Hi ${customer}, thank you for choosing us. Please rate us on Google: ${link}`;

/** Notes the send on the server, then opens WhatsApp with the words it gives back. */
function useWhatsApp() {
  const router = useRouter(), country = useBusinessCountry();
  const [pending, start] = useTransition();
  const open = (mobile: string | null, message: () => Promise<{ ok: true; text: string } | { ok: false; error: string }>, done?: () => void) => start(async () => {
    // open the window first: browsers block one opened after an await
    const win = window.open("about:blank", "_blank");
    const res = await message();
    if (!res.ok) { win?.close(); toast(res.error, "error"); return; }
    const url = waLink(mobile, country, res.text);
    if (win) win.location.href = url; else window.location.href = url;
    if (done) done(); else router.refresh();
  });
  return { pending, open };
}

/** Marks the customer as asked and sends the feedback link. */
function useSend() {
  const origin = usePublicOrigin();
  const { pending, open } = useWhatsApp();
  const send = (r: { id: number; customer: string; mobile: string | null; device: string }, done?: () => void) => open(r.mobile, async () => {
    const res = await crmMessageAction({ jobId: r.id });
    return res.ok ? { ok: true, text: words(r.customer, r.device, `${origin}${res.data.path}`) } : { ok: false, error: res.error.message };
  }, done);
  return { pending, send };
}

/** Phones: a customer as a card with the same four buttons on every one. */
export function CrmCard({ r, pills, openHref, canAsk }: { r: { id: number; customer: string; mobile: string | null; jobNo: string; device: string; delivered: string; technician: string | null; last: string | null; optOut: boolean; answered: boolean }; pills: ReactNode; openHref: string; canAsk: boolean }) {
  const { pending, send } = useSend();
  const btn = "flex min-h-11 items-center justify-center rounded-lg text-[14px] font-semibold disabled:opacity-40";
  return (
    <div>
      <PhoneCard name={r.customer} no={`${r.jobNo} · ${r.device}`} lines={[r.delivered, r.technician ? `With ${r.technician}` : null, r.last]} pills={<>{pills}
        <span className="mt-1.5 grid w-full grid-cols-4 gap-1.5 border-t border-line-soft pt-2.5">
          {r.mobile ? <a href={`tel:${r.mobile}`} className={`${btn} bg-accent text-white`}>Call</a> : <span className={`${btn} bg-zebra text-ink-soft`}>Call</span>}
          <button type="button" disabled={pending || !canAsk || !r.mobile || r.optOut || r.answered} onClick={() => send(r)} className={`${btn} bg-brand-soft text-accent-2`}>Message</button>
          <Link href={openHref} scroll={false} className={`${btn} bg-brand-soft text-accent-2`}>Write</Link>
          <Link href={`/repairs/${r.id}`} className={`${btn} bg-brand-soft text-accent-2`}>Job</Link>
        </span></>} />
    </div>
  );
}

const RESULTS = [["answered", "Answered"], ["no_answer", "No answer"], ["later", "Call later"]] as const;

/** The customer in hand: call, send the message, write down the call, and what happened before. A sheet on phones. */
export function CrmPanel({ job, picked, closeHref, today, canAsk, googleUrl, canSetup }: { job: CrmJob & { device: string; deliveredText: string }; /** opened by the user (phones show it only then) */ picked: boolean; closeHref: string; today: string; canAsk: boolean; /** the company's Google review link, "" when not set */ googleUrl: string; canSetup: boolean }) {
  const router = useRouter(), tz = useTimeZone();
  const { pending: sending, send } = useSend();
  const review = useWhatsApp();
  const askReview = () => review.open(job.mobile, async () => {
    const res = await crmReviewAction({ jobId: job.id });
    return res.ok ? { ok: true, text: reviewWords(job.customer, res.data.url) } : { ok: false, error: res.error.message };
  });
  const [result, setResult] = useState<(typeof RESULTS)[number][0]>("answered");
  const [rating, setRating] = useState(0); const [noRating, setNoRating] = useState(false);
  const [note, setNote] = useState(""); const [nextAt, setNextAt] = useState(""); const [close, setClose] = useState(job.state === "callback");
  const [errors, setErrors] = useState<Record<string, string[]>>({});
  const [pending, start] = useTransition();
  const done = () => { router.push(closeHref, { scroll: false }); router.refresh(); };
  const save = () => start(async () => {
    const r = await crmCallAction({ jobId: job.id, result, rating: result === "answered" && !noRating && rating ? rating : null, noRating: result === "answered" && noRating, note, nextAt: result === "later" ? nextAt : null, close: result === "answered" && close });
    if (!r.ok) { setErrors(r.error.fieldErrors ?? {}); if (!Object.keys(r.error.fieldErrors ?? {}).length) toast(r.error.message, "error"); return; }
    toast("Saved"); done();
  });
  const canSend = canAsk && !!job.mobile && !job.optOut && !job.answered;
  return (<>
    {picked && <Link href={closeHref} scroll={false} aria-label="Close" className="fixed inset-0 z-[60] bg-slate-900/25 lg:hidden" />}
    <aside aria-label={job.customer} className={`flex flex-col gap-3 overflow-y-auto border-line bg-white p-4 max-lg:fixed max-lg:inset-x-0 max-lg:bottom-0 max-lg:z-[61] max-lg:max-h-[88dvh] max-lg:rounded-t-[18px] lg:rounded-[10px] lg:border ${picked ? "" : "max-lg:hidden"}`}>
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0"><h2 className="truncate text-[16px] font-semibold">{job.customer}</h2>
          <div className="text-[13px] text-ink-soft"><PhoneText value={job.mobile} fallback="No mobile" /></div>
          <div className="text-[13px] text-ink-soft"><Link href={`/repairs/${job.id}`} className="font-medium text-accent hover:underline">{job.jobNo}</Link> · {job.device}{job.problems.length ? ` · ${job.problems.join(", ")}` : ""}</div>
          <div className="text-[13px] text-ink-soft">{job.deliveredText}</div></div>
        <Link href={closeHref} scroll={false} aria-label="Close" className="flex h-11 w-11 shrink-0 items-center justify-center text-ink-soft lg:hidden">✕</Link>
      </div>
      <div className="grid grid-cols-2 gap-2">
        {job.mobile ? <a href={`tel:${job.mobile}`} className="flex h-[38px] items-center justify-center rounded-lg bg-brand text-[14px] font-semibold text-white max-sm:h-11">Call</a> : <Button type="button" disabled>Call</Button>}
        <Button type="button" variant="secondary" disabled={!canSend || sending} onClick={() => send(job, done)}>{job.state === "waiting" ? "Send again" : "Send message"}</Button>
        {googleUrl && <Button type="button" variant="secondary" className="col-span-2" disabled={!canAsk || !job.mobile || job.optOut || review.pending} onClick={askReview}>Ask for Google review</Button>}
      </div>
      {!googleUrl && canSetup && <p className="text-[13px] text-ink-soft">To ask for Google reviews, add your review link in <Link href="/settings/feedback" className="font-medium text-accent hover:underline">Settings › Feedback</Link>.</p>}
      {canSend ? <p className="rounded-lg bg-zebra px-3 py-2 text-[13px] text-ink-soft">{words(job.customer, job.device, "(link)")}</p>
        : job.optOut && <p className="text-[13px] text-ink-soft">This customer asked not to get messages.</p>}
      {(job.rating || job.comment || job.due) && <div className="border-t border-line-soft pt-3">
        {job.rating && <div className="text-[20px] leading-tight"><StarsText n={job.rating} /></div>}
        {job.comment && <blockquote className="mt-1 text-[14px]">“{job.comment}”</blockquote>}
        {job.state === "callback" && job.due && <div className={`mt-1 text-[13px] ${job.due < today ? "font-semibold text-stop" : "text-ink-soft"}`}>Call back by {fmtDate(job.due, tz)}</div>}
      </div>}
      <div className="flex flex-col gap-2.5 border-t border-line-soft pt-3">
        <h3 className="text-[14.5px] font-semibold">Write down the call</h3>
        <div className="grid grid-cols-3 gap-1.5">{RESULTS.map(([v, l]) => <Choice key={v} on={result === v} onClick={() => { setResult(v); setErrors({}); }}>{l}</Choice>)}</div>
        {result === "answered" && !job.answered && <div>
          <div role="group" aria-label="Stars" className="flex">{[1, 2, 3, 4, 5].map((n) => (
            <button key={n} type="button" aria-label={`${n} star${n > 1 ? "s" : ""}`} aria-pressed={!noRating && n <= rating} onClick={() => { setRating(n); setNoRating(false); setErrors({}); }}
              className={`h-11 w-11 text-[30px] leading-none ${!noRating && n <= rating ? "text-brand" : "text-line hover:text-accent"}`}>★</button>))}</div>
          {errors.rating && <p className="text-[13px] text-stop">{errors.rating[0]}</p>}
          <Checkbox label="Customer gave no rating" checked={noRating} onChange={(e) => { setNoRating(e.target.checked); setErrors({}); }} />
        </div>}
        {result === "later" && <Field label="Call again on" required error={errors.nextAt}><Input type="date" min={today} value={nextAt} onChange={(e) => setNextAt(e.target.value)} /></Field>}
        <Field label={result === "answered" ? "What the customer said" : "Note"} error={errors.note}><Textarea rows={2} maxLength={1000} value={note} onChange={(e) => setNote(e.target.value)} /></Field>
        {result === "answered" && job.answered && job.state === "callback" && <Checkbox label="Settled, close this call back" checked={close} onChange={(e) => setClose(e.target.checked)} />}
        <Button type="button" disabled={pending} onClick={save}>{pending ? "Saving…" : "Save"}</Button>
      </div>
      {job.history.length > 0 && <div className="border-t border-line-soft pt-3">
        <h3 className="mb-1.5 text-[14.5px] font-semibold">History</h3>
        <ol className="flex flex-col gap-2">{job.history.map((h) => (
          <li key={h.id} className="text-[13.5px]">{h.note ?? (h.kind === "closed" ? "Call back closed" : h.kind)}{h.nextAt && ` (${fmtDate(h.nextAt, tz)})`}
            <div className="text-[12.5px] text-ink-soft">{fmtDateTime(h.at, tz)} · {h.by ?? "Automatic"}</div></li>))}</ol>
      </div>}
    </aside>
  </>);
}
