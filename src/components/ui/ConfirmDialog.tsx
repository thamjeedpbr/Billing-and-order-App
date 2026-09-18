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
    <dialog ref={ref} onClose={onCancel} onKeyDown={(e) => e.stopPropagation()} className="m-auto w-[380px] rounded-lg border border-line bg-white p-0 text-ink shadow-[0_16px_48px_rgba(16,24,40,.28)] backdrop:bg-[#0f172a]/40">
      <header className="flex h-9 items-center border-b border-line-soft px-4 text-[13px] font-semibold">{title}</header>
      <form method="dialog" onSubmit={(e) => { e.preventDefault(); onConfirm(); }} className="p-4">
        <p className="mb-4 whitespace-pre-line text-[13px]">{message}</p>
        <div className="flex justify-end gap-1.5">
          <Button type="button" variant="secondary" onClick={onCancel} hotkey="Esc">Cancel</Button>
          <Button type="submit" variant={danger ? "danger" : "primary"} disabled={pending} autoFocus hotkey="Enter">{pending ? "Working…" : confirmLabel}</Button>
        </div>
      </form>
    </dialog>
  );
}
