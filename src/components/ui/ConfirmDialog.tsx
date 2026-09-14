"use client";
import { useEffect, useRef } from "react";
import { Button } from "@/components/ui";

/** Desktop-style modal confirm (native <dialog>): Enter = confirm, Esc = cancel. */
export function ConfirmDialog({ open, title, message, confirmLabel = "Delete", danger = true, pending, onConfirm, onCancel }: {
  open: boolean; title: string; message: string; confirmLabel?: string; danger?: boolean; pending?: boolean; onConfirm: () => void; onCancel: () => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => { const d = ref.current; if (!d) return; if (open && !d.open) d.showModal(); if (!open && d.open) d.close(); }, [open]);
  return (
    <dialog ref={ref} onClose={onCancel} onKeyDown={(e) => e.stopPropagation()} className="w-[380px] rounded-[3px] border border-line bg-white p-0 text-ink shadow-[0_12px_40px_rgba(0,0,0,.3)] backdrop:bg-black/30">
      <header className="flex h-7 items-center bg-brand px-3 text-[12.5px] font-semibold text-white">{title}</header>
      <form method="dialog" onSubmit={(e) => { e.preventDefault(); onConfirm(); }} className="p-4">
        <p className="mb-4 text-[13px]">{message}</p>
        <div className="flex justify-end gap-1.5">
          <Button type="button" variant="secondary" onClick={onCancel} hotkey="Esc">Cancel</Button>
          <Button type="submit" variant={danger ? "danger" : "primary"} disabled={pending} autoFocus hotkey="Enter">{pending ? "Working…" : confirmLabel}</Button>
        </div>
      </form>
    </dialog>
  );
}
