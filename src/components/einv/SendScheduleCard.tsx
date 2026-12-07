"use client";
import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Button, Card, Input } from "@/components/ui";
import { toast } from "@/components/ui/toast";
import { useTimeZone } from "@/components/phone/CountryContext";
import { fmtDateTime } from "@/lib/format";
import { LATEST_SEND_HOURS, MAX_SEND_TIMES, scheduleOfKind, scheduleWords, sendAt, type ScheduleKey, type SendSchedule } from "@/lib/einv/send-schedule";
import { saveZatcaScheduleAction } from "@/app/(app)/settings/zatca/actions";
import { saveUaeScheduleAction } from "@/app/(app)/settings/uae/actions";

const TEXT: Record<ScheduleKey, { to: string; what: string; note: string }> = {
  zatca: {
    to: "ZATCA", what: "B2C bills",
    note: `A bill that waits goes at the next set time, and never later than ${LATEST_SEND_HOURS} hours after the sale (ZATCA's limit for B2C is 24 hours).`,
  },
  uae: {
    to: "your provider", what: "e-invoices",
    note: `An e-invoice goes at the next set time, and never later than ${LATEST_SEND_HOURS} hours after the bill. Pressing Send on a bill sends it straight away.`,
  },
};

/**
 * Settings › ZATCA and Settings › UAE: when signed bills are sent (docs/36 §7, docs/37 §12.8). Only the sending waits:
 * the bill is still signed, printed and synced when it is made. A PC or tablet that is off or offline at the set time
 * sends when it is back.
 */
export function SendScheduleCard({ kind, schedule }: { kind: ScheduleKey; schedule: SendSchedule }) {
  const router = useRouter();
  const tz = useTimeZone();
  const t = TEXT[kind];
  const [mode, setMode] = useState(schedule.mode);
  const [b2b, setB2b] = useState<"instant" | "scheduled">(schedule.b2b ?? "instant");
  const [times, setTimes] = useState<string[]>(schedule.times.length ? schedule.times : ["23:00"]);
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const draft: SendSchedule = { mode, times: times.filter(Boolean), ...(kind === "zatca" ? { b2b } : {}) };
  const timed = mode === "scheduled" || (kind === "zatca" && b2b === "scheduled");
  const example = sendAt({ mode: timed ? "scheduled" : "instant", times: draft.times }, tz, new Date()); // cheap: a few date sums per render

  const setAt = (i: number, v: string) => setTimes(times.map((x, j) => (j === i ? v : x)));
  const save = () => start(async () => {
    const r = await (kind === "zatca" ? saveZatcaScheduleAction : saveUaeScheduleAction)(draft);
    if (!r.ok) { setError(r.error.fieldErrors?.times?.[0] ?? r.error.message); toast(r.error.message, "error"); return; }
    setError(null);
    toast(kind === "zatca" ? `B2C bills go to ZATCA ${scheduleWords(scheduleOfKind(r.data, "simplified")).toLowerCase()}, B2B invoices ${scheduleWords(scheduleOfKind(r.data, "standard")).toLowerCase()}`
      : `${t.what[0]!.toUpperCase()}${t.what.slice(1)} go to ${t.to}: ${scheduleWords(r.data).toLowerCase()}`);
    router.refresh();
  });

  return (
    <Card className="flex flex-col gap-3">
      <h2 id="send-times" className="font-bold">When bills are sent to {t.to}</h2>
      {kind === "zatca" && <div className="text-[12px] font-semibold uppercase tracking-wide text-ink-soft">B2C bills</div>}
      <label className="flex items-start gap-2 text-[13px]">
        <input type="radio" name={`send-${kind}`} className="mt-1" checked={mode === "instant"} onChange={() => setMode("instant")} />
        <span><b>Straight away</b> <span className="text-ink-soft">(recommended)</span><br /><span className="text-[12px] text-ink-soft">Each bill is sent as soon as it is made — or as soon as the internet is back.</span></span>
      </label>
      <label className="flex items-start gap-2 text-[13px]">
        <input type="radio" name={`send-${kind}`} className="mt-1" checked={mode === "scheduled"} onChange={() => setMode("scheduled")} />
        <span><b>At set times of the day</b><br /><span className="text-[12px] text-ink-soft">{t.what[0]!.toUpperCase()}{t.what.slice(1)} wait and go together at these times (shop time).</span></span>
      </label>
      {kind === "zatca" && (
        <>
          <div className="text-[12px] font-semibold uppercase tracking-wide text-ink-soft">B2B invoices</div>
          <label className="flex items-start gap-2 text-[13px]">
            <input type="radio" name="send-zatca-b2b" className="mt-1" checked={b2b === "instant"} onChange={() => setB2b("instant")} />
            <span><b>Straight away</b> <span className="text-ink-soft">(recommended)</span><br /><span className="text-[12px] text-ink-soft">ZATCA clears each invoice as soon as it is made, so it can be handed to the buyer at once.</span></span>
          </label>
          <label className="flex items-start gap-2 text-[13px]">
            <input type="radio" name="send-zatca-b2b" className="mt-1" checked={b2b === "scheduled"} onChange={() => setB2b("scheduled")} />
            <span><b>At the set times below</b><br /><span className="text-[12px] text-ink-soft">B2B invoices wait and go with the others.</span></span>
          </label>
          {b2b === "scheduled" && <div className="ml-6 rounded border border-amber-300 bg-amber-50 px-2 py-1.5 text-[12px] text-amber-900">A B2B invoice is not a valid tax invoice until ZATCA clears it. Until its send time it prints as <b>awaiting clearance</b> — don&apos;t hand it to the buyer before then, or press <b>Send now</b> on the bill.</div>}
          {timed && <div className="text-[12px] font-semibold uppercase tracking-wide text-ink-soft">Set times</div>}
        </>
      )}
      {timed && (
        <div className="ml-6 flex flex-col gap-2">
          <div className="flex flex-wrap items-center gap-2">
            {times.map((x, i) => (
              <span key={i} className="flex items-center gap-1">
                <Input type="time" value={x} onChange={(e) => setAt(i, e.target.value)} className="w-[120px]" aria-label={`Send time ${i + 1}`} />
                {times.length > 1 && <Button variant="ghost" className="!h-7 !px-2" onClick={() => setTimes(times.filter((_, j) => j !== i))} aria-label={`Remove ${x}`}>×</Button>}
              </span>
            ))}
            {times.length < MAX_SEND_TIMES && <Button variant="secondary" className="!h-7 !px-2 !text-[12px]" onClick={() => setTimes([...times, ""])}>Add a time</Button>}
          </div>
          {error && <div className="text-[12px] text-stop">{error}</div>}
          {example && <div className="text-[12px]">A bill made now goes at <b>{fmtDateTime(example, tz)}</b>.</div>}
        </div>
      )}
      <div className="text-[12px] text-ink-soft">{t.note} A PC or tablet that is off or offline at the set time sends when it is back. Bills are still signed, printed and synced when they are made.</div>
      <div><Button onClick={save} disabled={pending}>Save</Button></div>
    </Card>
  );
}
