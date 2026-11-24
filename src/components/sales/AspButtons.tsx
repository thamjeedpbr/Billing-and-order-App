"use client";
import { useTransition } from "react";
import { useRouter } from "next/navigation";
import { toast } from "@/components/ui/toast";
import { aspCheckAction, aspSendNowAction } from "@/app/(app)/sales/[id]/asp-actions";

/** Sale page › UAE e-invoice row: send to the ASP (again), or ask the ASP for the status. */
export function AspButtons({ id, status, hasAspId }: { id: number; status: string | null; hasAspId: boolean }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const send = () => start(async () => {
    const r = await aspSendNowAction({ id });
    if (!r.ok) { toast(r.error.message, "error"); return; }
    toast("Queued for your ASP — it goes in the next minute"); router.refresh();
  });
  const check = () => start(async () => {
    const r = await aspCheckAction({ id });
    if (!r.ok) { toast(r.error.message, "error"); return; }
    toast(`ASP: ${r.data.aspStatus ?? r.data.status}`); router.refresh();
  });
  return (
    <>
      {status !== "delivered" && status !== "sent" && status !== "queued" && <button className="text-brand hover:underline" disabled={pending} onClick={send}>{status ? "Send again" : "Send to ASP"}</button>}
      {hasAspId && status !== "delivered" && <button className="text-brand hover:underline" disabled={pending} onClick={check}>Check status</button>}
    </>
  );
}
