"use client";
import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { cancelProduction } from "@/lib/services/manufacturing";
import { Button } from "@/components/ui";
import { ConfirmDialog } from "@/components/ui/ConfirmDialog";
import { toast } from "@/components/ui/toast";

export function ProductionActions({ id, status, canCancel }: { id: number; status: string; canCancel: boolean }) {
  const [open, setOpen] = useState(false); const [pending, start] = useTransition(); const router = useRouter();
  if (!canCancel || status === "cancelled") return null;
  return (<>
    <Button variant="ghost" className="!text-red-700" onClick={() => setOpen(true)}>Cancel</Button>
    <ConfirmDialog open={open} title="Cancel production" message={status === "final" ? "Reverse this batch? Consumed materials go back to stock and the produced batch is removed. Blocked if the produced stock is already used." : "Discard this draft?"} confirmLabel="Cancel production" pending={pending}
      onCancel={() => setOpen(false)} onConfirm={() => start(async () => { const r = await cancelProduction({ id }); setOpen(false); if (r.ok) { toast("Production cancelled"); if (r.data.costExpense?.state === "paid") toast(`Its production-cost expense ${r.data.costExpense.docNo ?? ""} is already paid, so it was left. Cancel it under Expenses if the money comes back.`, "info"); router.refresh(); } else toast(r.error.message, "error"); })} />
  </>);
}
