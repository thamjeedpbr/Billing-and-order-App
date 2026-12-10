"use client";
import { useEffect, useState, useTransition } from "react";
import { clock, clockState } from "@/lib/services/attendance-actions";
import { toast } from "@/components/ui/toast";
import { useTimeZone } from "@/components/phone/CountryContext";
import { fmtTime } from "@/lib/format";

/**
 * docs/32 H3 — the top bar's Clock in / out, for staff who sign in (hrm.attendance.clock). Never required: a day
 * nobody clocked still counts as worked. Clocking puts the times and hours on today in Attendance.
 */
export function ClockButton({ phone }: { /** in the phone menu (the top bar shows it from 768 px) */ phone?: boolean }) {
  const tz = useTimeZone();
  const [st, setSt] = useState<{ inAt: string | null; outAt: string | null } | null>(null);
  const [pending, start] = useTransition();
  useEffect(() => { clockState().then(setSt, () => setSt(null)); }, []);
  if (!st) return null;
  const isIn = !!st.inAt && !st.outAt;
  const go = () => start(async () => {
    const r = await clock({ dir: isIn ? "out" : "in" });
    if (!r.ok) { toast(r.error.message, "error"); return; }
    setSt({ inAt: r.data.inAt, outAt: r.data.outAt });
    toast(isIn ? `Clocked out at ${fmtTime(r.data.outAt, tz)}${"hours" in r.data && r.data.hours != null ? ` · ${r.data.hours} h` : ""}` : `Clocked in at ${fmtTime(r.data.inAt, tz)}`);
  });
  const label = isIn ? "Clock out" : "Clock in";
  const title = isIn ? `In since ${fmtTime(st.inAt, tz)}` : st.outAt ? `Today: ${fmtTime(st.inAt, tz)} – ${fmtTime(st.outAt, tz)}` : "Clock in for today";
  return (
    <button type="button" onClick={go} disabled={pending} title={title}
      className={`my-[7px] ${phone ? "flex h-10" : "hidden md:flex"} items-center gap-1.5 rounded-lg border px-2.5 text-[13.5px] font-semibold transition-colors ${isIn ? "border-white bg-white text-brand hover:bg-white/90" : "border-white/20 bg-white/10 text-white hover:bg-white/20"}`}>
      <span aria-hidden>⏱</span>{label}{isIn && st.inAt && <span className="font-normal opacity-75">· {fmtTime(st.inAt, tz)}</span>}
    </button>
  );
}
