"use client";
import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { changePurchaseStatus } from "@/lib/services/purchases";
import { Button } from "@/components/ui";
import { ConfirmDialog } from "@/components/ui/ConfirmDialog";
import { toast } from "@/components/ui/toast";

export function PurchaseStatusActions({ id, status, canCancel }: { id: number; status: string; canCancel: boolean }) {
  const [dlg, setDlg] = useState<"revert" | "cancel" | null>(null); const [pending, start] = useTransition(); const router = useRouter();
  const go = (to: "ordered" | "cancelled") => start(async () => { const r = await changePurchaseStatus({ id, to, reason: null }); setDlg(null); if (r.ok) { toast(to === "cancelled" ? "Purchase cancelled" : "Receipt reverted — stock removed"); router.refresh(); } else toast(r.error.message, "error"); });
  const received = status === "received" || status === "partially_received";
  return (<>
    {received && <Button variant="ghost" onClick={() => setDlg("revert")}>Revert receipt</Button>}
    {canCancel && status !== "cancelled" && <Button variant="ghost" className="!text-red-700" onClick={() => setDlg("cancel")}>Cancel purchase</Button>}
    <ConfirmDialog open={dlg === "revert"} title="Revert receipt" message="Remove the received stock and put this purchase back to 'ordered'? Blocked if any batch is already used." confirmLabel="Revert" pending={pending} onCancel={() => setDlg(null)} onConfirm={() => go("ordered")} />
    <ConfirmDialog open={dlg === "cancel"} title="Cancel purchase" message="Cancel this purchase? Received stock (if any) is reversed. Payments must be removed first." confirmLabel="Cancel purchase" pending={pending} onCancel={() => setDlg(null)} onConfirm={() => go("cancelled")} />
  </>);
}
