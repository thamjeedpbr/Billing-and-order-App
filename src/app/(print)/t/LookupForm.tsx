"use client";
import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { lookupJobAction } from "./lookup-actions";

/** Job number + last 4 digits of the mobile → that job's tracking page. */
export function LookupForm() {
  const router = useRouter(); const [pending, start] = useTransition();
  const [jobNo, setJobNo] = useState(""); const [four, setFour] = useState(""); const [err, setErr] = useState<string | null>(null);
  const submit = (e: React.FormEvent) => {
    e.preventDefault(); setErr(null);
    start(async () => {
      const r = await lookupJobAction(jobNo, four);
      if (!r.ok) { setErr(r.message); return; }
      router.push(`/t/${r.token}`);
    });
  };
  const input = "h-11 w-full rounded-lg border border-[#d1d5db] px-3 text-[16px] outline-none focus:border-[#1f45d1]";
  return (
    <form onSubmit={submit} className="flex flex-col gap-3 text-[14.5px]">
      <label className="flex flex-col gap-1"><span className="text-[13px] text-[#6b7280]">Job number (on your receipt)</span>
        <input className={`${input} uppercase`} value={jobNo} onChange={(e) => setJobNo(e.target.value)} autoFocus autoComplete="off" maxLength={40} required /></label>
      <label className="flex flex-col gap-1"><span className="text-[13px] text-[#6b7280]">Last 4 digits of your mobile</span>
        <input className={input} value={four} onChange={(e) => setFour(e.target.value.replace(/\D/g, "").slice(0, 4))} inputMode="numeric" autoComplete="off" pattern="\d{4}" required /></label>
      {err && <p className="text-[13.5px] font-semibold text-[#b91c1c]">{err}</p>}
      <button type="submit" disabled={pending || four.length !== 4 || jobNo.trim().length < 3} className="h-11 rounded-lg bg-[#1f45d1] text-[15px] font-semibold text-white disabled:opacity-60">{pending ? "Looking…" : "Show my repair"}</button>
    </form>
  );
}
