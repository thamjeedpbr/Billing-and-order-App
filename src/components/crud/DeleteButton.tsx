"use client";
import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { deleteSimpleAction } from "@/lib/crud/actions";
import { ConfirmDialog } from "@/components/ui/ConfirmDialog";
import { toast } from "@/components/ui/toast";

export function DeleteButton({ cfgKey, id, path, label }: { cfgKey: string; id: number; path: string; label: string }) {
  const [pending, start] = useTransition();
  const [open, setOpen] = useState(false);
  const router = useRouter();
  return (
    <>
      <button type="button" disabled={pending} onClick={() => setOpen(true)} className="rounded-[3px] px-2 py-1 text-[12px] font-semibold text-red-700 hover:bg-red-50 disabled:opacity-50">Delete</button>
      <ConfirmDialog open={open} title="Confirm delete" message={`Delete "${label}"? This cannot be undone.`} pending={pending} onCancel={() => setOpen(false)}
        onConfirm={() => start(async () => { const r = await deleteSimpleAction(cfgKey, id, path); setOpen(false); if (!r.ok) toast(r.error.message, "error"); else { toast(`Deleted "${label}"`); router.refresh(); } })} />
    </>
  );
}
