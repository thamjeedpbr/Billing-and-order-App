"use client";
import { useState } from "react";
import { saveBlob } from "@/lib/download";
import { toast } from "@/components/ui/toast";

/** Fetch the e-invoice PDF (api/zatca/[id]/pdf) and save it; what stops it (not cleared yet, …) shows as a message. */
export function useEinvoicePdf() {
  const [busy, setBusy] = useState<number | null>(null);
  const download = async (id: number) => {
    if (busy != null) return;
    setBusy(id);
    toast("Making the e-invoice PDF…");
    try {
      const r = await fetch(`/api/zatca/${id}/pdf`);
      if (!r.ok) { toast(((await r.json().catch(() => null)) as { error?: string } | null)?.error ?? "The PDF could not be made.", "error"); return; }
      saveBlob(await r.blob(), /filename="([^"]+)"/.exec(r.headers.get("Content-Disposition") ?? "")?.[1] ?? `${id}.pdf`);
    } catch { toast("The PDF could not be downloaded. Check the connection.", "error"); } finally { setBusy(null); }
  };
  return { busy, download };
}

/** "E-invoice PDF": the A4 print with the ZATCA XML attached inside (PDF/A-3), as B2B buyers in Saudi Arabia ask for. */
export function EinvoicePdfButton({ id, ready, className = "text-brand hover:underline disabled:cursor-default disabled:text-ink-soft disabled:no-underline" }: { id: number; /** false: ZATCA has not cleared it, or rejected it */ ready: boolean; className?: string }) {
  const { busy, download } = useEinvoicePdf();
  return (
    <button type="button" disabled={!ready || busy != null} onClick={() => void download(id)} className={className}
      title={ready ? "The invoice as a PDF with the ZATCA XML inside it" : "Ready once ZATCA has cleared this bill"}>
      {busy != null ? "Making PDF…" : "E-invoice PDF"}
    </button>
  );
}
