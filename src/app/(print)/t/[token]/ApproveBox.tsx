"use client";
import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { approveFromLinkAction } from "./actions";

/** "Approve ₹X" on the tracking page while the job waits for the customer's go-ahead. */
export function ApproveBox({ token, total, totalText, estimateText }: { token: string; total: string; totalText: string; estimateText: string | null }) {
  const router = useRouter(); const [pending, start] = useTransition();
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const approve = () => start(async () => {
    const r = await approveFromLinkAction(token, total);
    if (!r.ok) { setMsg({ ok: false, text: r.message }); router.refresh(); return; }
    setMsg({ ok: true, text: "Thank you — the shop will carry on with the repair." });
    router.refresh();
  });
  return (
    <div className="rounded-xl border-2 border-[#1f45d1] bg-[#f3f6ff] p-4">
      <div className="text-[15px] font-semibold text-[#1e3a8a]">Your approval is needed</div>
      <p className="mt-1 text-[14px]">The repair now comes to <b>{totalText}</b>{estimateText ? <> (estimate was {estimateText})</> : null}. Tap below to let the shop go ahead, or call the shop.</p>
      {msg && <p className={`mt-2 text-[13.5px] font-semibold ${msg.ok ? "text-[#166534]" : "text-[#b91c1c]"}`}>{msg.text}</p>}
      {!msg?.ok && <button type="button" disabled={pending} onClick={approve} className="mt-3 w-full rounded-lg bg-[#1f45d1] px-4 py-2.5 text-[15px] font-semibold text-white disabled:opacity-60">{pending ? "Saving…" : `Approve ${totalText}`}</button>}
    </div>
  );
}
