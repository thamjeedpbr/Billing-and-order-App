"use client";
import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Button, Input, Select } from "@/components/ui";
import { toast } from "@/components/ui/toast";
import { useBusinessCountry, usePublicOrigin } from "@/components/phone/CountryContext";
import { waLink } from "@/lib/phone-core";
import { useMessages } from "@/components/messages/MessageTemplates";
import type { FeedbackSource } from "@/lib/db/schema/feedback";
import { addFollowUp, askFeedback } from "@/app/(app)/feedback/actions";

/** "★★★★☆" in the brand blue. */
export function StarsText({ n }: { n: number }) {
  return <span aria-label={`${n} of 5 stars`} className="whitespace-nowrap"><span className="text-brand">{"★".repeat(n)}</span><span className="text-line">{"★".repeat(Math.max(0, 5 - n))}</span></span>;
}

/** Log a call / WhatsApp / note on a rating, set the next call, close or reopen (feedback.follow_up). */
export function FollowUpBox({ id, state, mobile }: { id: number; state: string; mobile: string | null }) {
  const router = useRouter();
  const country = useBusinessCountry();
  const [kind, setKind] = useState<"call" | "whatsapp" | "note">("call");
  const [note, setNote] = useState("");
  const [nextAt, setNextAt] = useState("");
  const [pending, start] = useTransition();
  const save = (close: boolean, reopen = false) => start(async () => {
    const r = await addFollowUp({ id, kind: reopen ? "reopen" : kind, note, nextAt, close });
    if (r.ok) { setNote(""); setNextAt(""); toast(close ? "Closed" : "Saved"); router.refresh(); } else toast(r.error.message, "error");
  });
  if (state === "closed") return <Button type="button" variant="secondary" disabled={pending} onClick={() => save(false, true)}>Reopen</Button>;
  return (
    <div className="flex flex-col gap-2 rounded-md border border-line-soft p-2">
      <div className="flex flex-wrap gap-1.5">
        <Select value={kind} onChange={(e) => setKind(e.target.value as typeof kind)} className="!w-auto" aria-label="What you did"><option value="call">Called</option><option value="whatsapp">WhatsApp</option><option value="note">Note</option></Select>
        {mobile && <a className="inline-flex h-[38px] items-center rounded-md border border-line px-3 text-[13px] hover:bg-zebra" href={`tel:${mobile}`}>Call</a>}
        {mobile && <a className="inline-flex h-[38px] items-center rounded-md border border-line px-3 text-[13px] hover:bg-zebra" target="_blank" rel="noreferrer" href={waLink(mobile, country, "Hello, this is about your recent feedback —")}>WhatsApp</a>}
      </div>
      <Input value={note} onChange={(e) => setNote(e.target.value)} placeholder="What happened (e.g. offered a free re-check)" aria-label="Note" />
      <div className="flex flex-wrap items-center gap-1.5">
        <label className="text-[12.5px]">Next call <input type="date" value={nextAt} onChange={(e) => setNextAt(e.target.value)} className="h-[32px] rounded border border-line px-2 text-[13px]" /></label>
        <span className="flex-1" />
        <Button type="button" variant="secondary" disabled={pending} onClick={() => save(false)}>Save</Button>
        <Button type="button" disabled={pending} onClick={() => save(true)}>Save and close</Button>
      </div>
    </div>
  );
}

/**
 * The rating on a record's page (repair job, rental, used device, bill) and "Ask for feedback": makes the link, then
 * opens WhatsApp with it or copies it.
 */
export function FeedbackChip({ source, sourceId, existing, mobile, canAsk, customer }: {
  source: FeedbackSource; sourceId: number; existing: { id: number; path: string; rating: number | null; answered: boolean; followUp: string } | null;
  mobile: string | null; canAsk: boolean; customer?: string | null;
}) {
  const router = useRouter();
  const country = useBusinessCountry(); const origin = usePublicOrigin(); const { fill } = useMessages();
  const [pending, start] = useTransition();
  if (existing?.answered) {
    return <a href={`/feedback?id=${existing.id}`} className="inline-flex items-center gap-1 rounded-full border border-line-soft bg-white px-2.5 py-0.5 text-[12.5px] hover:bg-zebra">
      <StarsText n={existing.rating ?? 0} />{existing.followUp === "open" && <span className="font-semibold text-stop">call back</span>}</a>;
  }
  if (!canAsk) return existing ? <span className="text-[12.5px] text-ink-soft">Feedback asked</span> : null;
  const ask = (via: "whatsapp" | "link") => start(async () => {
    // open the window first: browsers block a pop-up opened after an await
    const win = via === "whatsapp" && mobile ? window.open("about:blank", "_blank") : null;
    const r = existing ? { ok: true as const, data: { path: existing.path } } : await askFeedback({ source, sourceId, channel: via });
    if (!r.ok) { win?.close(); toast(r.error.message, "error"); return; }
    const url = `${origin}${r.data.path}`;
    if (win) win.location.href = waLink(mobile, country, fill("feedback.ask", { customer, link: url }));
    else { await navigator.clipboard?.writeText(url).catch(() => undefined); toast("Feedback link copied"); }
    router.refresh();
  });
  return (
    <span className="inline-flex items-center gap-1">
      {mobile && <Button type="button" variant="secondary" disabled={pending} onClick={() => ask("whatsapp")}>{existing ? "Send feedback link again" : "Ask for feedback"}</Button>}
      <Button type="button" variant="ghost" disabled={pending} onClick={() => ask("link")}>{mobile ? "Copy link" : existing ? "Copy feedback link" : "Ask for feedback (copy link)"}</Button>
    </span>
  );
}
