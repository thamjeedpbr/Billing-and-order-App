"use client";
import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { changePurchaseStatus } from "@/lib/services/purchases";
import { Button } from "@/components/ui";
import { ConfirmDialog } from "@/components/ui/ConfirmDialog";
import { toast } from "@/components/ui/toast";
import { CancelPurchaseDialog } from "./CancelPurchaseDialog";

export function PurchaseStatusActions({ id, status, canCancel, sym }: { id: number; status: string; canCancel: boolean; sym: string }) {
  const [dlg, setDlg] = useState<"revert" | "cancel" | null>(null); const [pending, start] = useTransition(); const router = useRouter();
  const revert = () => start(async () => { const r = await changePurchaseStatus({ id, to: "ordered", reason: null }); setDlg(null); if (r.ok) { toast("Receipt reverted — stock removed"); router.refresh(); } else toast(r.error.message, "error"); });
  const received = status === "received" || status === "partially_received";
  return (<>
    {received && <Button variant="ghost" onClick={() => setDlg("revert")}>Revert receipt</Button>}
    {canCancel && status !== "cancelled" && <Button variant="ghost" className="!text-red-700" onClick={() => setDlg("cancel")}>Cancel purchase</Button>}
    <ConfirmDialog open={dlg === "revert"} title="Revert receipt" message="Remove the received stock and put this purchase back to 'ordered'? Blocked if any batch is already used." confirmLabel="Revert" pending={pending} onCancel={() => setDlg(null)} onConfirm={revert} />
    {dlg === "cancel" && <CancelPurchaseDialog id={id} sym={sym} onClose={() => setDlg(null)} onDone={() => { setDlg(null); router.refresh(); }} />}
  </>);
}
