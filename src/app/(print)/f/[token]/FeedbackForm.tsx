"use client";
import { useState, useTransition } from "react";
import type { PublicFeedback } from "@/lib/services/feedback";
import { STAR_WORD } from "@/lib/services/feedback-config";
import { googleClickedAction, submitFeedbackAction } from "./actions";

function Stars({ value, onChange, size = 36, label }: { value: number; onChange: (n: number) => void; size?: number; label: string }) {
  return (
    <div role="radiogroup" aria-label={label} className="flex gap-1">
      {[1, 2, 3, 4, 5].map((n) => (
        <button key={n} type="button" role="radio" aria-checked={value === n} aria-label={`${n} star${n > 1 ? "s" : ""}`} onClick={() => onChange(n)}
          className="leading-none" style={{ fontSize: size, color: n <= value ? "#1f45d1" : "#d1d5db" }}>★</button>
      ))}
    </div>
  );
}

export function FeedbackForm({ token, data }: { token: string; data: PublicFeedback }) {
  const a = data.answer;
  const [rating, setRating] = useState(a?.rating ?? 0);
  const [aspects, setAspects] = useState<Record<string, number>>(a?.aspects ?? {});
  const [comment, setComment] = useState(a?.comment ?? "");
  const [recommend, setRecommend] = useState<boolean | null>(a?.recommend ?? null);
  const [sent, setSent] = useState(!!a);
  const [editing, setEditing] = useState(!a);
  const [err, setErr] = useState("");
  const [pending, start] = useTransition();

  if (sent && !editing) {
    const google = data.googleUrl && rating >= 4;
    return (
      <div className="flex flex-col items-center gap-3 p-6 text-center text-[15px]">
        <div className="text-[34px] text-[#1f45d1]">{"★".repeat(rating)}<span className="text-[#d1d5db]">{"★".repeat(5 - rating)}</span></div>
        <p className="font-semibold">Thank you{data.customer ? `, ${data.customer}` : ""}!</p>
        <p className="text-[#4b5563]">{rating <= 3 ? "We're sorry it wasn't better. Someone from the shop will call you." : "We're glad you liked it."}</p>
        {google && (
          <a href={data.googleUrl!} target="_blank" rel="noopener noreferrer" onClick={() => void googleClickedAction(token)}
            className="mt-1 rounded-lg bg-[#1f45d1] px-5 py-3 font-semibold text-white">Rate us on Google too</a>
        )}
        {data.editable && <button type="button" className="text-[13.5px] text-[#1f45d1] underline" onClick={() => setEditing(true)}>Change my answer</button>}
      </div>
    );
  }
  if (!data.editable) return <p className="p-6 text-center">This feedback can&apos;t be changed any more — thank you!</p>;

  const send = () => {
    setErr("");
    if (!rating) { setErr("Tap the stars first"); return; }
    start(async () => {
      const r = await submitFeedbackAction(token, { rating, aspects, comment, recommend });
      if (r.ok) { setSent(true); setEditing(false); } else setErr(r.message);
    });
  };

  return (
    <div className="flex flex-col gap-5 p-5 text-[15px]">
      <div className="flex flex-col items-center gap-1">
        <Stars value={rating} onChange={setRating} size={42} label="Overall" />
        <div className="h-5 text-[14px] text-[#4b5563]">{STAR_WORD[rating] ?? ""}</div>
      </div>
      {data.questions.length > 0 && (
        <div className="flex flex-col gap-2">
          {data.questions.map((q) => (
            <div key={q.key} className="flex items-center justify-between gap-2">
              <span>{q.label}</span>
              <Stars value={aspects[q.key] ?? 0} onChange={(n) => setAspects({ ...aspects, [q.key]: n })} size={24} label={q.label} />
            </div>
          ))}
        </div>
      )}
      {data.recommendAsked && (
        <div>
          <div className="mb-1">Would you recommend us to a friend?</div>
          <div className="flex gap-2">
            {([[true, "Yes"], [false, "No"]] as const).map(([v, l]) => (
              <button key={l} type="button" onClick={() => setRecommend(recommend === v ? null : v)}
                className={`flex-1 rounded-lg border px-3 py-2 font-semibold ${recommend === v ? "border-[#1f45d1] bg-[#e8f0ff] text-[#1e3a8a]" : "border-[#d1d5db]"}`}>{l}</button>
            ))}
          </div>
        </div>
      )}
      {data.commentAsked && (
        <label className="flex flex-col gap-1">
          <span>Anything to tell us? <span className="text-[#6b7280]">(optional)</span></span>
          <textarea value={comment} onChange={(e) => setComment(e.target.value)} maxLength={2000} rows={3} className="rounded-lg border border-[#d1d5db] p-2" />
        </label>
      )}
      {err && <p className="text-[14px] font-semibold text-[#b91c1c]">{err}</p>}
      <button type="button" disabled={pending} onClick={send} className="rounded-lg bg-[#1f45d1] px-5 py-3 font-semibold text-white disabled:opacity-60">{pending ? "Sending…" : a ? "Save my answer" : "Send"}</button>
    </div>
  );
}
