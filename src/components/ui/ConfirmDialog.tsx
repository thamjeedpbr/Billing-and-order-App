"use client";
import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui";

/**
 * Desktop-style modal confirm (native <dialog>). Esc = cancel. Enter goes ahead only when the action is harmless;
 * a destructive one (`danger`) opens with Cancel focused, so a stray Enter — a barcode scanner ends every scan with
 * one — can never delete or clear anything.
 *
 * No <form> of its own: screens render it inside theirs, and in a form within a form the browser closes the dialog
 * without React's onSubmit ever running, so the action was silently dropped. Both buttons are type="button" and Enter in
 * the reason box is kept here, so the form around it is never submitted from the box.
 */
export function ConfirmDialog({ open, title, message, confirmLabel = "Delete", danger = true, pending, onConfirm, onCancel, reasonLabel }: {
  open: boolean; title: string; message: string; confirmLabel?: string; danger?: boolean; pending?: boolean; onConfirm: (reason?: string) => void; onCancel: () => void;
  /** Ask why (audit trail): a text box under the message; going ahead needs at least three characters. */
  reasonLabel?: string;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const [reason, setReason] = useState("");
  // a fresh box each time it opens: reset while rendering on the open change, not in an effect
  const [wasOpen, setWasOpen] = useState(open);
  if (open !== wasOpen) { setWasOpen(open); if (open) setReason(""); }
  const needs = !!reasonLabel && reason.trim().length < 3;
  const go = () => { if (!pending && !needs) onConfirm(reasonLabel ? reason.trim() : undefined); };
  const cancel = useRef<HTMLButtonElement>(null);
  const confirm = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    const d = ref.current; if (!d) return;
    if (open && !d.open) { d.showModal(); (danger ? cancel : confirm).current?.focus(); }
    if (!open && d.open) d.close();
  }, [open, danger]);
  return (
    <dialog ref={ref} onClose={onCancel} onKeyDown={(e) => e.stopPropagation()} className="m-auto w-[380px] max-w-[calc(100vw-2rem)] rounded-lg border border-line bg-white p-0 text-ink shadow-[0_16px_48px_rgba(16,24,40,.28)] backdrop:bg-[#0f172a]/40">
      <header className="flex h-9 items-center border-b border-line-soft px-4 text-[13px] font-semibold">{title}</header>
      <div className="p-4">
        <p className="mb-4 whitespace-pre-line text-[13px]">{message}</p>
        {reasonLabel && <label className="mb-4 block text-[12px] text-ink-soft">{reasonLabel}
          <input value={reason} onChange={(e) => { e.stopPropagation(); setReason(e.target.value); }} onKeyDown={(e) => { if (e.key === "Enter" && !e.nativeEvent.isComposing) { e.preventDefault(); if (!danger) go(); } }} maxLength={300} className="mt-1 block w-full rounded-md border border-line px-2 py-1.5 text-[13px] text-ink" /></label>}
        <div className="flex justify-end gap-1.5">
          <Button ref={cancel} type="button" variant="secondary" onClick={onCancel} hotkey="Esc">Cancel</Button>
          <Button ref={confirm} type="button" onClick={go} variant={danger ? "danger" : "primary"} disabled={pending || needs} hotkey={danger ? undefined : "Enter"}>{pending ? "Working…" : confirmLabel}</Button>
        </div>
      </div>
    </dialog>
  );
}
