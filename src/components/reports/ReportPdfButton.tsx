"use client";
import { useTransition } from "react";
import { Button } from "@/components/ui";
import { toast } from "@/components/ui/toast";
import { saveBlob } from "@/lib/download";
import { reportPdfData } from "@/lib/reports/pdf-action";

/** "Download PDF" (key D) on a report with a `pdf` hook: the filters on screen → an A4 PDF saved to the device. */
export function ReportPdfButton({ slug, qs }: { slug: string; qs: string }) {
  const [busy, start] = useTransition();
  return (
    <Button type="button" variant="secondary" hotkey="D" disabled={busy} onClick={() => start(async () => {
      try {
        const r = await reportPdfData({ slug, qs });
        if (!r.ok) { toast(r.error.message, "error"); return; }
        const { reportPdf } = await import("@/lib/pdf/report-pdf");
        saveBlob(await reportPdf(r.data), `${r.data.filename}.pdf`);
        toast("PDF downloaded");
      } catch { toast("Could not create the PDF", "error"); }
    })}>{busy ? "Making PDF…" : "Download PDF"}</Button>
  );
}
