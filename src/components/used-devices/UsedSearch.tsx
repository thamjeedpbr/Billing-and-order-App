"use client";
import { useRef } from "react";
import { CameraScan } from "@/components/shared/CameraScan";

/** The used phones search box (part of the list's GET form) with a camera scan: a scanned IMEI searches at once. */
export function UsedSearch({ defaultValue }: { defaultValue: string }) {
  const input = useRef<HTMLInputElement>(null);
  return (
    <span className="flex items-center gap-1">
      <input ref={input} name="q" defaultValue={defaultValue} placeholder="IMEI, model, UD no., seller or buyer name / mobile" className="h-[30px] w-80 max-w-[60vw] rounded border border-line bg-white px-2 text-[13px] focus:border-brand focus:outline-none" data-hotkey="search" autoComplete="off" />
      <CameraScan label="" title="Scan an IMEI" onScan={(v) => { const el = input.current; if (!el) return; el.value = v; el.form?.requestSubmit(); }} />
    </span>
  );
}
