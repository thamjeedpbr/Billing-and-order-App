"use client";
import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { cancelAdjustment, cancelTransfer, sendTransfer } from "@/lib/services/inventory";
import { Button } from "@/components/ui";
import { ConfirmDialog } from "@/components/ui/ConfirmDialog";
import { toast } from "@/components/ui/toast";

export function StockDocActions({ id, type, status, can }: { id: number; type: string; status: string; can: { cancel: boolean; send: boolean } }) {
  const [dlg, setDlg] = useState<"cancel" | null>(null); const [pending, start] = useTransition(); const router = useRouter();
  const isTr = type === "stock_transfer";
  const run = (fn: () => Promise<{ ok: boolean; error?: { message: string } }>, msg: string) => start(async () => { const r = await fn(); setDlg(null); if (r.ok) { toast(msg); router.refresh(); } else toast(r.error!.message, "error"); });
  return (<>
    {isTr && status === "draft" && can.send && <Button variant="primary" onClick={() => run(() => sendTransfer({ id }), "Transfer sent — stock left the source")}>Send now</Button>}
    {can.cancel && status !== "cancelled" && !(isTr && (status === "received" || status === "partially_received")) && <Button variant="ghost" className="!text-red-700" onClick={() => setDlg("cancel")}>Cancel</Button>}
    <ConfirmDialog open={dlg === "cancel"} title="Cancel document" message="Cancel and reverse its stock effect? Blocked if received stock is already used." confirmLabel="Cancel document" pending={pending} onCancel={() => setDlg(null)} onConfirm={() => run(() => (isTr ? cancelTransfer({ id }) : cancelAdjustment({ id })), "Cancelled — stock reversed")} />
  </>);
}
