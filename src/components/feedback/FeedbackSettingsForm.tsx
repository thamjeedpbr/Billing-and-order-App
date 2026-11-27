"use client";
import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Button, Checkbox, Field, Input, Select } from "@/components/ui";
import { toast } from "@/components/ui/toast";
import { DELAY_LABEL, SEND_DELAYS, SOURCE_LABEL, type FeedbackSettings, type SendDelay } from "@/lib/services/feedback-config";
import { FEEDBACK_SOURCES, type FeedbackSource } from "@/lib/db/schema/feedback";
import { saveFeedbackSettings } from "@/app/(app)/feedback/actions";

const slug = (v: string) => v.toLowerCase().replace(/[^a-z0-9_]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 40);

/** Settings › Feedback (mock-up B3): per kind on/off, when, title and star questions; answer options; low-rating call back; Google. */
export function FeedbackSettingsForm({ initial, users, waAuto }: { initial: FeedbackSettings; users: Array<{ id: number; name: string }>; waAuto: boolean }) {
  const router = useRouter();
  const [v, setV] = useState(initial);
  const [err, setErr] = useState<Record<string, string[]>>({});
  const [pending, start] = useTransition();
  const setSrc = (k: FeedbackSource, p: Partial<FeedbackSettings["sources"][FeedbackSource]>) => setV({ ...v, sources: { ...v.sources, [k]: { ...v.sources[k], ...p } } });
  const save = () => start(async () => {
    const r = await saveFeedbackSettings(v);
    if (r.ok) { setErr({}); toast("Saved"); router.refresh(); } else { setErr(r.error.fieldErrors ?? {}); toast(r.error.message, "error"); }
  });
  return (
    <div className="flex flex-col gap-3 pb-16">
      <div className="gbox p-3">
        <h3 className="mb-1 font-semibold">When to ask</h3>
        <p className="mb-2 text-[12.5px] text-ink-soft">{waAuto ? "The link goes out on WhatsApp automatically (Settings › Messaging, event “Feedback”)." : "Turn on the “Feedback” event in Settings › Messaging to send the link on WhatsApp automatically. Until then, staff press “Ask for feedback” on the record."} Walk-in customers and customers who said no to WhatsApp are never asked.</p>
        <div className="grid gap-3 lg:grid-cols-2">
          {FEEDBACK_SOURCES.map((k) => {
            const src = v.sources[k];
            return (
              <div key={k} className={`rounded-lg border p-3 ${src.on ? "border-brand/40" : "border-line-soft"}`}>
                <div className="mb-2 flex items-center gap-2">
                  <Checkbox label={SOURCE_LABEL[k]} checked={src.on} onChange={(e) => setSrc(k, { on: e.target.checked })} />
                  <span className="flex-1" />
                  <Select value={src.delay} onChange={(e) => setSrc(k, { delay: e.target.value as SendDelay })} className="!w-auto" aria-label="When">{SEND_DELAYS.map((d) => <option key={d} value={d}>{DELAY_LABEL[d]}</option>)}</Select>
                </div>
                {src.on && <>
                  <Field label="Title on the page"><Input value={src.title} onChange={(e) => setSrc(k, { title: e.target.value })} /></Field>
                  <div className="mt-2 text-[12.5px] font-semibold">Star questions</div>
                  {src.questions.map((q, i) => (
                    <div key={i} className="mt-1 flex items-center gap-1.5">
                      <input type="checkbox" checked={q.on} onChange={(e) => setSrc(k, { questions: src.questions.map((x, j) => (j === i ? { ...x, on: e.target.checked } : x)) })} aria-label="Ask this" />
                      <Input value={q.label} onChange={(e) => setSrc(k, { questions: src.questions.map((x, j) => (j === i ? { ...x, label: e.target.value, ...(x.key.startsWith("q_") ? { key: slug(e.target.value) || x.key } : {}) } : x)) })} aria-label="Question" />
                      <button type="button" className="rounded px-2 text-ink-soft hover:bg-zebra hover:text-stop" aria-label="Remove" onClick={() => setSrc(k, { questions: src.questions.filter((_, j) => j !== i) })}>✕</button>
                    </div>
                  ))}
                  {src.questions.length < 10 && <Button type="button" variant="ghost" className="mt-1" onClick={() => { let n = src.questions.length + 1; while (src.questions.some((x) => x.key === `q_${n}`)) n++; setSrc(k, { questions: [...src.questions, { key: `q_${n}`, label: "", on: true }] }); }}>+ Question</Button>}
                  {k === "sale" && <Field label="Ask the same customer at most once in" hint="days"><Input type="number" min={0} max={365} value={v.saleOnceInDays} onChange={(e) => setV({ ...v, saleOnceInDays: Number(e.target.value) })} className="!w-24" /></Field>}
                </>}
              </div>
            );
          })}
        </div>
      </div>
      <div className="grid gap-3 lg:grid-cols-2">
        <div className="gbox flex flex-col gap-2 p-3">
          <h3 className="font-semibold">The answer</h3>
          <Checkbox label="Ask “Would you recommend us?”" checked={v.recommend} onChange={(e) => setV({ ...v, recommend: e.target.checked })} />
          <Checkbox label="Let them write a comment" checked={v.comment} onChange={(e) => setV({ ...v, comment: e.target.checked })} />
          <Field label="They can change it for" hint="days (0 = can't change)"><Input type="number" min={0} max={365} value={v.editDays} onChange={(e) => setV({ ...v, editDays: Number(e.target.value) })} className="!w-24" /></Field>
          <h3 className="mt-2 font-semibold">Google reviews</h3>
          <Field label="Your Google review link" hint="Google Business Profile › Ask for reviews" error={err.googleReviewUrl}><Input value={v.googleReviewUrl} onChange={(e) => setV({ ...v, googleReviewUrl: e.target.value })} placeholder="https://g.page/r/…/review" /></Field>
          <Checkbox label="After 4 or 5 stars, offer “Rate us on Google too”" checked={v.googleAsk} onChange={(e) => setV({ ...v, googleAsk: e.target.checked })} />
        </div>
        <div className="gbox flex flex-col gap-2 p-3">
          <h3 className="font-semibold">Low ratings</h3>
          <Checkbox label="Open a call back for a low rating" checked={v.lowRating.on} onChange={(e) => setV({ ...v, lowRating: { ...v.lowRating, on: e.target.checked } })} />
          {v.lowRating.on && <>
            <Field label="At or below"><Select value={v.lowRating.atOrBelow} onChange={(e) => setV({ ...v, lowRating: { ...v.lowRating, atOrBelow: Number(e.target.value) } })} className="!w-28">{[1, 2, 3, 4].map((n) => <option key={n} value={n}>{n} ★</option>)}</Select></Field>
            <Field label="Who calls back"><Select value={v.lowRating.assignTo ?? ""} onChange={(e) => setV({ ...v, lowRating: { ...v.lowRating, assignTo: e.target.value ? Number(e.target.value) : null } })}><option value="">Anyone who can follow up</option>{users.map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}</Select></Field>
            <Field label="Call within" hint="days"><Input type="number" min={0} max={30} value={v.lowRating.withinDays} onChange={(e) => setV({ ...v, lowRating: { ...v.lowRating, withinDays: Number(e.target.value) } })} className="!w-24" /></Field>
          </>}
        </div>
      </div>
      <div className="fixed inset-x-0 bottom-0 z-20 flex justify-end gap-2 border-t border-line-soft bg-white/95 px-4 py-2">
        <Button type="button" disabled={pending} onClick={save} hotkey="Ctrl+S" data-hotkey="save">{pending ? "Saving…" : "Save"}</Button>
      </div>
    </div>
  );
}
